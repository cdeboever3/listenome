import { fold as name } from '../domain/names.ts'
import type {
  CanonicalEvent,
  Duration,
  History,
  Library,
  ListenerStats,
  Observation,
} from '../domain/model.ts'

export type Candidate = {
  left: string
  right: string
  superseded?: true
  reason: 'timing' | 'competing' | 'identity' | 'spotify-conflict'
}
type Evidence = CanonicalEvent['evidence'][number]
type Group = { primary: Observation; others?: Observation[]; evidence?: Evidence[]; absorbed?: boolean }
type Pair = { left: Group; right: Group; strong: boolean; method?: Evidence; reason: Candidate['reason'] }
const observed = (o: Observation) => (o.duration.kind === 'observed' ? o.duration.ms : undefined)
function label(row: Observation) {
  const n = row.original
  return n?.artist && n.title ? JSON.stringify([name(n.artist), name(n.title)]) : row.trackId
}

function combine(left: Group, right: Group, method: Evidence) {
  ;(left.others ??= []).push(right.primary, ...(right.others ?? []))
  ;(left.evidence ??= []).push(method, ...(right.evidence ?? []))
  right.absorbed = true
}

// Equal rows in a single export retain their multiplicity. Across imports use the largest
// multiplicity, attaching each corroborating observation to a different occurrence.
function repeatGroups(rows: Observation[], repeatable: Set<string>) {
  const groups: Group[] = []
  const bySignature = new Map<string, Group[]>()
  for (const o of rows) {
    if (!repeatable.has(o.accountId)) {
      groups.push({ primary: o })
      continue
    }
    const key = JSON.stringify([
      o.accountId,
      o.precision,
      o.atMs,
      o.duration,
      o.original ?? o.trackId,
      o.context,
    ])
    const slots = bySignature.get(key) ?? []
    const slot = slots.find(
      (g) => g.primary.importId !== o.importId && !g.others?.some((r) => r.importId === o.importId),
    )
    if (slot) combine(slot, { primary: o }, 'repeat')
    else {
      const group = { primary: o }
      groups.push(group)
      slots.push(group)
      bySignature.set(key, slots)
    }
  }
  return groups
}

// A newer Spotify export can restate an old play: timestamps move by a second, blank flags get
// filled in and catalog names change. The track and exact listening time still agree.
// One export can also list a play twice. Two plays of a track can't overlap, so those merge too.
// Very short plays may truly repeat within a second, so those keep their count.
function restatedGroups(groups: Group[]) {
  const waiting = new Map<string, Group[]>()
  const imports = (g: Group) => [g.primary, ...(g.others ?? [])].map((o) => o.importId)
  for (const g of groups) {
    const o = g.primary
    const track = o.original?.spotifyUri ?? label(o)
    if (o.kind !== 'playback' || o.precision !== 'second' || !track || observed(o) === undefined) continue
    const key = JSON.stringify([o.accountId, track, observed(o)])
    const recent = (waiting.get(key) ?? []).filter((x) => o.atMs - x.primary.atMs <= 1000)
    const own = new Set(imports(g))
    const at = recent.findIndex(
      (x) => observed(o)! > o.atMs - x.primary.atMs + 1000 || !imports(x).some((id) => own.has(id)),
    )
    if (at < 0) recent.push(g)
    else combine(recent[at], g, 'repeat')
    waiting.set(key, recent)
  }
  return groups.filter((g) => !g.absorbed)
}

function pairUnique(pairs: Pair[], method: Evidence, candidates: Candidate[]) {
  const degree = new Map<Group, number>()
  for (const { left, right, strong } of pairs)
    if (strong) {
      for (const g of [left, right]) degree.set(g, (degree.get(g) ?? 0) + 1)
    }
  let matches = 0
  const accepted = new Set<Group>()
  for (const { left, right, strong, method: override } of pairs) {
    if (strong && degree.get(left) === 1 && degree.get(right) === 1) {
      combine(left, right, override ?? method)
      accepted.add(left)
      accepted.add(right)
      matches++
    }
  }
  for (const { left, right, strong, reason } of pairs) {
    if (strong && accepted.has(left)) continue
    const superseded = accepted.has(left) || accepted.has(right)
    candidates.push({
      left: left.primary.id,
      right: right.primary.id,
      reason: strong ? 'competing' : reason,
      ...(superseded ? { superseded: true as const } : {}),
    })
  }
  return matches
}

// Exports can word one play differently, so any of its rows may agree with another source.
const wordings = (g: Group) => (g.others ? [g.primary, ...g.others] : [g.primary])

function spotifyPairs(groups: Group[]) {
  const standard = new Map<string, Group[]>()
  const minuteKey = (o: Observation, atMs = o.atMs) =>
    JSON.stringify([o.accountId, Math.floor(atMs / 60000), label(o)])
  for (const g of groups) {
    const o = g.primary
    if (o.kind !== 'playback' || o.precision !== 'minute' || !label(o)) continue
    const key = minuteKey(o)
    if (!standard.has(key)) standard.set(key, [])
    standard.get(key)!.push(g)
  }
  const pairs: Pair[] = []
  if (!standard.size) return pairs
  for (const left of groups) {
    const o = left.primary
    if (o.kind !== 'playback' || o.precision !== 'second') continue
    // An end time on the minute can fall in the previous minute of a standard export.
    const keys = new Set(
      wordings(left).flatMap((x) => (label(x) ? [minuteKey(x), minuteKey(x, x.atMs - 1000)] : [])),
    )
    for (const right of new Set([...keys].flatMap((key) => standard.get(key) ?? []))) {
      const strong = observed(o) !== undefined && observed(o) === observed(right.primary)
      pairs.push({ left, right, strong, reason: 'spotify-conflict' })
    }
  }
  return pairs
}

function crossPairs(groups: Group[]) {
  const scrobbles = new Map<string, Group[]>()
  for (const g of groups) {
    if (g.primary.kind !== 'scrobble') continue
    const key = label(g.primary)
    if (!key) continue
    if (!scrobbles.has(key)) scrobbles.set(key, [])
    scrobbles.get(key)!.push(g)
  }
  const pairs: Pair[] = []
  if (!scrobbles.size) return pairs
  for (const left of groups) {
    if (left.absorbed || left.primary.kind !== 'playback') continue
    const found = new Map<Group, Pair>()
    for (const o of wordings(left)) {
      const duration = observed(o)
      if (duration === 0 || !o.trackId) continue
      const list = scrobbles.get(label(o)!)
      if (!list) continue
      const start = o.atMs - (duration ?? 0)
      // Rows sorted by UTC. Search a wider neighborhood for review than for acceptance.
      let lo = 0,
        hi = list.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (list[mid].primary.atMs < start - 90000) lo = mid + 1
        else hi = mid
      }
      for (let i = lo; i < list.length; i++) {
        const right = list[i],
          other = right.primary
        const delta = start - other.atMs
        if (delta < -90000) break
        const timing =
          duration !== undefined && delta >= (o.precision === 'minute' ? -61000 : -4000) && delta <= 6000
        const same =
          o.trackId === other.trackId && o.identity !== 'ambiguous' && other.identity !== 'ambiguous'
        // Multiple releases can share a title. A unique same-album match within a few
        // seconds corroborates the event without equating the catalog entities.
        const sameRelease = Boolean(
          o.original?.album &&
          name(o.original.album) === name(other.original?.album) &&
          o.precision === 'second' &&
          Math.abs(delta) <= 4000 &&
          other.trackId,
        )
        const identity = same || sameRelease
        const strong = timing && identity
        if (found.has(right) && !strong) continue
        if (found.get(right)?.strong) continue
        found.set(right, {
          left,
          right,
          strong,
          method: same ? 'cross-start' : 'cross-release',
          reason: !identity ? 'identity' : 'timing',
        })
      }
    }
    pairs.push(...found.values())
  }
  return pairs
}

// A repeated mode resists isolated long sessions and skips. Catalog lengths take priority.
function inferLengths(groups: Group[], library: Library) {
  const known = new Map(library.recordings.map((r) => [r.id, r.durationMs]))
  const lengths = new Map<string, { ms: number; method: string }>()
  const votes = new Map<string, Map<number, number>>()
  for (const t of library.tracks) {
    const ms = known.get(t.recordingId)
    if (ms && Number.isSafeInteger(ms) && ms > 0) lengths.set(t.id, { ms, method: 'catalog' })
  }
  for (const g of groups) {
    const o = g.primary,
      ms = observed(o)
    if (
      g.absorbed ||
      !o.trackId ||
      lengths.has(o.trackId) ||
      o.kind !== 'playback' ||
      o.identity === 'ambiguous' ||
      o.context?.skipped ||
      !ms ||
      ms < 30000 ||
      ms > 3600000
    )
      continue
    if (!votes.has(o.trackId)) votes.set(o.trackId, new Map())
    const track = votes.get(o.trackId)!
    track.set(ms, (track.get(ms) ?? 0) + 1)
  }
  for (const [id, counts] of votes) {
    const [[ms, n]] = Array.from(counts).sort((a, b) => b[1] - a[1])
    if (n >= 3 && n > Array.from(counts.values()).reduce((a, b) => a + b, 0) / 2)
      lengths.set(id, { ms, method: 'playback-mode' })
  }
  return lengths
}

function canonical(g: Group, listenerId: string, lengths: ReturnType<typeof inferLengths>): CanonicalEvent {
  const o = g.primary
  const length = o.trackId && o.identity !== 'ambiguous' ? lengths.get(o.trackId) : undefined
  const scrobble = o.kind === 'scrobble'
  const duration: Duration = scrobble && length ? { kind: 'estimated', ...length } : o.duration
  const supports = [o, ...(g.others ?? [])]
  const qualifies = o.original?.media !== 'episode' && (scrobble || observed(o) !== 0)
  const alternatives = [
    ...new Set(supports.flatMap((s) => (s.trackId && s.trackId !== o.trackId ? [s.trackId] : []))),
  ]
  return {
    ...(alternatives.length ? { alternateTrackIds: alternatives } : {}),
    confidence: supports.length > 1 ? 'high' : 'single',
    id: o.id,
    listenerId,
    atMs: o.atMs,
    trackId: o.trackId,
    accountIds: [...new Set(supports.map((s) => s.accountId))],
    observationIds: supports.map((s) => s.id),
    duration,
    qualifies,
    completion: scrobble
      ? 'assumed'
      : !length || duration.kind !== 'observed'
        ? 'unknown'
        : duration.ms < length.ms * 0.95
          ? 'partial'
          : duration.ms <= length.ms * 1.05
            ? 'likely'
            : 'unknown',
    evidence: g.evidence ?? [],
  }
}

export function reconcile(library: Library) {
  const { observations, ...catalog } = library
  const events: CanonicalEvent[] = []
  const diagnostics: Record<string, ListenerStats> = Object.create(null)
  const candidates: Candidate[] = []
  for (const listener of library.listeners) {
    const accounts = library.accounts.filter((a) => a.listenerId === listener.id)
    const ids = new Set(accounts.map((a) => a.id))
    const repeatable = new Set(
      accounts.filter((a) => library.imports.filter((b) => b.accountId === a.id).length > 1).map((a) => a.id),
    )
    const rows = observations
      .filter((o) => ids.has(o.accountId))
      .sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id))
    const groups = restatedGroups(repeatGroups(rows, repeatable))
    const before = candidates.length
    const spotifyOverlap = pairUnique(spotifyPairs(groups), 'spotify-overlap', candidates)
    const cross = pairUnique(crossPairs(groups), 'cross-start', candidates)
    const lengths = inferLengths(groups, library)
    for (const g of groups) if (!g.absorbed) events.push(canonical(g, listener.id, lengths))
    const sources = accounts.flatMap((a) => {
      const source = rows.filter((o) => o.accountId === a.id)
      return source.length
        ? [{ provider: a.provider, rows: source.length, startMs: source[0].atMs, endMs: source.at(-1)!.atMs }]
        : []
    })
    diagnostics[listener.id] = {
      raw: rows.length,
      repeats: rows.length - groups.length,
      spotifyOverlap,
      cross,
      ambiguous: candidates.slice(before).filter((c) => !c.superseded).length,
      canonical: groups.length - spotifyOverlap - cross,
      sources,
    }
  }
  const history: History = { ...catalog, events, diagnostics }
  return { history, candidates }
}
