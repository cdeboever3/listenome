// Offline, context-scoped JSON lines. Stdout is private. Never pipe to an external service.
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { collection } from '../src/analytics/compare.ts'
import type { Interest, Side } from '../src/analytics/compare.ts'
import { discover, shortlist } from '../src/analytics/discovery.ts'
import { compareIds } from '../src/analytics/events.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { initialQuery } from '../src/app/query.ts'
import { cachedArtwork, groupArtworkId } from '../src/data/artwork.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import type { Overlay, Level } from '../src/data/harmonization.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import type { History } from '../src/domain/model.ts'
import { fold } from '../src/domain/names.ts'
import { records, researchVersion } from '../src/editorial/research.ts'
import { supportFor } from '../src/editorial/packet.ts'
import { hasValidCoverFile, loadCache } from './artwork-cache.ts'
import { directionIds, listenerId } from './editorial.ts'
import { openPrivate } from './private.ts'

export type Pair = { recipient: Side; friend: Side; overlay: Overlay; covers: Set<string> }
export function pair(history: History, overlay: Overlay, direction: string, covers = new Set<string>()): Pair {
  const [ids] = directionIds(history, [direction])
  if (direction.split(':').length !== 2 || ids[0] === ids[1]) throw Error('Choose two different listeners')
  const side = (id: string) => collection(history, overlay, initialQuery(history, history.listeners.find(l => l.id === id)!))
  return { recipient: side(ids[0]), friend: side(ids[1]), overlay, covers }
}

export type ResearchContext = Omit<Pair, 'friend'> & { friend: Side | null }
export function personal(history: History, overlay: Overlay, name: string, covers = new Set<string>()) {
  if (!name || name.includes(':')) throw Error('Choose one listener')
  const id = listenerId(history, name)
  return { recipient: collection(history, overlay, initialQuery(history, history.listeners.find(l => l.id === id)!)),
    friend: null, overlay, covers }
}

export function catalog(overlay: Overlay, query: { neighbors: string; version: string } | { search: string } | { artists: string[]; groups?: string[] }) {
  if (!overlay.provenance) throw Error('Requires a local MusicBrainz catalog')
  return JSON.parse(execFileSync(process.env.LISTENOME_PYTHON || 'python', ['-m', 'catalog.research'], {
    input: JSON.stringify({ ...query, fingerprint: overlay.provenance.catalog_fingerprint }), stdio: ['pipe', 'pipe', 'ignore'],
  }).toString()) as unknown[]
}

export async function preparedResearch() {
  const { history, overlay, digest } = openPrivate()
  const albums = await loadCache(), art = cachedArtwork({ version: 1, albums }, history.albums)
  const covers = new Set<string>()
  for (const [id, row] of Object.entries(albums)) {
    const key = overlay.album.get(id)?.key ?? (row.releaseGroupMbid && groupArtworkId(row.releaseGroupMbid) === id ? row.releaseGroupMbid : null)
    if (key && art.lookup(id) && await hasValidCoverFile(row)) covers.add(key)
  }
  return { history, overlay, digest, covers }
}

export async function privateContext(direction: string) {
  const { history, overlay, digest, covers } = await preparedResearch()
  return { ...(direction.includes(':') ? pair : personal)(history, overlay, direction, covers), digest }
}

const rank = (a: Interest, b: Interest) => b.plays - a.plays || compareIds(a.key, b.key)
const summary = ({ key, name, plays, first, last, credit }: Interest) =>
  ({ key, name, credit: credit || undefined, plays, firstMonth: first.slice(0, 7), lastMonth: last.slice(0, 7) })
const coverage = (s: Side) => ({
  plays: s.plays, from: s.first.slice(0, 7), through: s.last.slice(0, 7), activeDays: s.activeDays,
  unknownDays: s.unknownDays, partialDays: s.partialDays, namedAlbumPlays: s.namedPlays, matched: s.resolved,
})
type Query = { op: 'profile' | 'favorites' | 'artist' | 'candidates' | 'reference' | 'catalog' | 'neighbors'
  side?: 'recipient' | 'friend'; level?: Level; search?: string; key?: string; limit?: number; offset?: number; pool?: boolean }
export function research({ recipient, friend, overlay, covers }: ResearchContext, q: Query) {
  const { limit = 10, offset = 0, level = 'artist', side = 'recipient', search = '' } = q
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0 ||
    !['artist', 'album', 'recording'].includes(level) || !['recipient', 'friend'].includes(side) || typeof search !== 'string')
    throw Error('Invalid filter')
  const page = <T>(rows: T[]) => rows.slice(offset, offset + limit)
  const selected = side === 'recipient' ? recipient : friend
  if (!selected) throw Error('No friend in personal discovery')
  const { context, similarity, provenance } = overlay
  const source = { version: researchVersion, snapshot: provenance?.snapshot_id ?? 'demo', similarity: similarity?.version ?? null,
    scope: 'Personal, verified + probable. Missing matches or coverage do not imply no listening.' }
  if (q.op === 'neighbors') {
    if (!q.key || !similarity) throw Error('Requires an exact key and a local similarity dataset')
    return { source, algorithm: similarity.algorithm, limits: 'Public session ranks, unordered. Missing reverse rank is unknown.',
      neighbors: page(catalog(overlay, { neighbors: q.key, version: similarity.version })) }
  }
  if (q.op === 'catalog') {
    if (!q.key && !search) throw Error('Provide an exact artist name or MBID')
    return { source, catalog: page(catalog(overlay, q.key ? { artists: [q.key] } : { search })) }
  }
  if (q.op === 'profile' || q.op === 'favorites') {
    const top = (kind: Level | 'genre') => page([...selected.items[kind].values()]
      .filter(x => !search || fold(x.name + ' ' + x.credit).includes(fold(search))).sort(rank))
    return { source, side, coverage: coverage(selected), ...(q.op === 'profile'
      ? { artists: top('artist').map(summary), tags: top('genre').map(x => x.name) }
      : { level, rows: top(level).map(summary) }) }
  }
  if (q.op === 'candidates') {
    if (!friend) throw Error('No personal automatic shelf')
    const shelf = discover(recipient, friend, overlay)
    const rows = q.pool ? shortlist(recipient, friend, overlay, 32) : shelf
    return { source, total: rows.length, rows: page(rows).map(c => ({
      key: c.key, artist: c.artist.name, category: c.category, automatic: shelf.some(x => x.key === c.key),
      start: c.albums[0]?.fact.title ?? c.songs[0]?.name,
      reasons: c.evidence.slice(0, 3).map(e => e.kind === 'depth' ? e : {
        familiar: e.anchor.name, kind: e.kind, basis: e.kind === 'link' ? e.link.kind : e.kind === 'style' ? e.tags : e.neighbor.rank,
      }),
    })) }
  }
  const artists = new Map([...recipient.items.artist, ...friend?.items.artist ?? []])
  const key = q.key ?? ''
  if (!artists.has(key)) throw Error('Use an artist key from the selected libraries')
  const artist = artists.get(key)!
  if (q.op === 'artist') {
    function history(s: Side) {
      const item = s.items.artist.get(key)
      if (!item) return { coverage: coverage(s), matched: null, unresolvedName: s.unmatchedNames.has(fold(artist.name)) }
      const songs = [...item.families].map(k => s.items.recording.get(k)!).filter(x => x.artistKey === key).sort(rank)
      return { coverage: coverage(s), matched: summary(item), songs: page(songs).map(summary),
        observedAlbums: page([...item.sleeves.values()].sort((x, y) => y.plays - x.plays)).map(({ name, plays }) => ({ name, plays })),
        inferredGroups: page(records(s, item, overlay).filter(x => x.songs).sort((x, y) => y.plays - x.plays))
          .map(x => ({ title: x.fact.title, group: x.fact.group, matchingSongs: x.songs })) }
    }
    return { source, recipient: history(recipient), friend: friend ? history(friend) : null }
  }
  if (q.op !== 'reference') throw Error('Unknown operation')
  const other = (id: string) => artists.get(id)?.name
  const links = (context?.links.get(key) ?? []).filter(l => other(l.from) && other(l.to))
  const near = [...similarity?.near.get(key) ?? []].filter(([k]) => artists.has(k)).sort((a, b) => a[1].rank - b[1].rank)
  const s = friend?.items.artist.has(key) ? friend : recipient
  return { source, key, name: artist.name, musicBrainz: context?.artists.get(key) ?? null, tags: artist.labels,
    limits: 'Partial studio groups and selected artists only. ListenBrainz rank is the better place, farther the worse or null for one-sided coverage. Association proves neither style nor contact.',
    releases: page(records(s, artist, overlay).filter(x => fold(x.fact.title).includes(fold(search))).sort((a,b) => (a.fact.year ?? 9999) - (b.fact.year ?? 9999)))
      .map(x => ({ ...x.fact, cached: covers.has(x.fact.group), support: s === friend ? supportFor(x) : undefined })),
    // The projection's reach, credit counts and example titles can reflect other libraries.
    relationships: page(links).map(({ kind, from, to, via, begin, end, early }) =>
      ({ kind, from, to, via, begin, end, early, fromName: other(from), toName: other(to) })),
    algorithm: similarity?.algorithm, associations: page(near).map(([id, n]) => ({ key: id, name: other(id), ...n })) }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { pair: { type: 'string' }, personal: { type: 'string' }, demo: { type: 'boolean' } } })
  if ([values.demo, values.pair, values.personal].filter(Boolean).length !== 1 ||
    (values.pair && !values.pair.includes(':')) || values.personal?.includes(':'))
    throw Error('Use --demo, --personal recipient, or --pair recipient:friend')
  const demo = () => {
    const history = reconcile(generateLibrary()).history
    return pair(history, demoOverlay(history), 'mira:rowan')
  }
  const data = values.demo ? demo() : await privateContext(values.personal ?? values.pair!)
  for await (const line of createInterface({ input: process.stdin })) {
    try { console.log(JSON.stringify(research(data, JSON.parse(line)))) }
    catch { console.log(JSON.stringify({ error: 'Check operation, context, limits, exact artist key and local catalog availability' })) }
  }
}
