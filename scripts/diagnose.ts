import type { History, Observation } from '../src/domain/model.ts'
import type { Candidate } from '../src/analytics/reconcile.ts'
import { analyze } from '../src/analytics/report.ts'

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
function distribution(values: number[]) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  return [0.1, 0.5, 0.9].map((q) => values[Math.floor(q * (values.length - 1))])
}
function span(times: number[]) {
  times.sort((a, b) => a - b)
  return times.length
    ? {
        start: day(times[0]),
        end: day(times.at(-1)!),
        rows: times.length,
        months: new Set(times.map((t) => day(t).slice(0, 7))).size,
      }
    : null
}

// Check timestamp semantics independently of reconciliation. Use only isolated,
// unambiguous track pairs in a broad symmetric window around the reported times.
// Duration plays no part in selecting the pairs.
export function calibrate(rows: readonly Observation[]) {
  const byTrack = new Map<string, Observation[]>()
  for (const row of rows) {
    if (!row.trackId || row.identity === 'ambiguous' || row.precision !== 'second') continue
    if (!byTrack.has(row.trackId)) byTrack.set(row.trackId, [])
    byTrack.get(row.trackId)!.push(row)
  }
  const end: number[] = [],
    start: number[] = []
  const windowMs = 15 * 60000
  for (const group of byTrack.values()) {
    group.sort((a, b) => a.atMs - b.atMs)
    for (let i = 1; i < group.length; i++) {
      const a = group[i - 1],
        b = group[i]
      if (
        a.kind === b.kind ||
        b.atMs - a.atMs > windowMs ||
        (i >= 2 && a.atMs - group[i - 2].atMs <= windowMs) ||
        (i + 1 < group.length && group[i + 1].atMs - b.atMs <= windowMs)
      )
        continue
      const [play, heard] = a.kind === 'playback' ? [a, b] : [b, a]
      if (play.duration.kind !== 'observed') continue
      const delta = play.atMs - heard.atMs
      end.push(delta)
      start.push(delta - play.duration.ms)
    }
  }
  return { pairs: end.length, endMs: distribution(end), startMs: distribution(start) }
}

export function diagnostics(history: History, observations: readonly Observation[], candidates: Candidate[]) {
  const stats = history.diagnostics![history.listeners[0].id]
  const byId = new Map(observations.map((o) => [o.id, o]))
  const rawByFormat = history.imports.reduce<Record<string, number>>((acc, b) => {
    acc[b.format] = (acc[b.format] ?? 0) + observations.filter((o) => o.importId === b.id).length
    return acc
  }, {})
  const ends: number[] = [],
    scrobbles: number[] = [],
    residual: number[] = [],
    standardResidual: number[] = [],
    endDelta: number[] = []
  const spotifyOffsets: number[] = []
  const monthSets = [new Set<string>(), new Set<string>()]
  const openCross = candidates.filter((c) => !c.superseded && byId.get(c.right)?.kind === 'scrobble')
  const unresolved = {
    crossPairs: openCross.length,
    scrobbles: new Set(openCross.map((c) => c.right)).size,
    withinPairs: stats.ambiguous - openCross.length,
  }
  const reasons: Record<string, number> = {}
  for (const c of candidates) if (!c.superseded) reasons[c.reason] = (reasons[c.reason] ?? 0) + 1
  let support = 0,
    plays = 0,
    estimated = 0,
    unknown = 0,
    observed = 0,
    likely = 0,
    partial = 0,
    episodes = 0,
    zeros = 0
  let observedMs = 0,
    estimatedMs = 0
  const years: Record<string, { scrobbles: number; matched: number }> = {}
  for (const event of history.events) {
    const primary = byId.get(event.id)!
    const ms = event.atMs
    support += event.observationIds.length
    if (event.qualifies) {
      plays++
      if (event.duration.kind === 'estimated') {
        estimated++
        estimatedMs += event.duration.ms
      } else if (event.duration.kind === 'observed') {
        observed++
        observedMs += event.duration.ms
      } else unknown++
      if (event.completion === 'likely') likely++
      if (event.completion === 'partial') partial++
    }
    if (primary.original?.media === 'episode') episodes++
    if (primary.duration.kind === 'observed' && primary.duration.ms === 0) zeros++
    if (primary.kind === 'playback') {
      ends.push(ms)
      monthSets[0].add(day(ms).slice(0, 7))
    }
    if (event.evidence.includes('spotify-overlap')) {
      const standard = event.observationIds.map((id) => byId.get(id)!).find((o) => o.precision === 'minute')!
      spotifyOffsets.push(ms - standard.atMs)
    }
    const scrobble =
      primary.kind === 'scrobble'
        ? primary
        : event.evidence.includes('cross-start') || event.evidence.includes('cross-release')
          ? event.observationIds.map((id) => byId.get(id)!).find((o) => o.kind === 'scrobble')
          : undefined
    if (!scrobble) continue
    const year = day(scrobble.atMs).slice(0, 4)
    const counts = (years[year] ??= { scrobbles: 0, matched: 0 })
    counts.scrobbles++
    scrobbles.push(scrobble.atMs)
    monthSets[1].add(day(scrobble.atMs).slice(0, 7))
    if (primary.kind === 'playback' && primary.duration.kind === 'observed') {
      counts.matched++
      const delta = ms - scrobble.atMs
      endDelta.push(delta)
      ;(primary.precision === 'minute' ? standardResidual : residual).push(delta - primary.duration.ms)
    }
  }
  const spotify = span(ends),
    lastfm = span(scrobbles)
  const overlapStart = Math.max(ends[0], scrobbles[0]),
    overlapEnd = Math.min(ends.at(-1)!, scrobbles.at(-1)!)
  const inWindow = (ms: number) => ms >= overlapStart && ms <= overlapEnd
  const matched = history.events.filter(
    (e) => e.evidence.includes('cross-start') || e.evidence.includes('cross-release'),
  )
  const matchedScrobbles = matched.filter((e) =>
    e.observationIds.some((id) => byId.get(id)?.kind === 'scrobble' && inWindow(byId.get(id)!.atMs)),
  ).length
  const matchedPlayback = matched.filter((e) => inWindow(e.atMs)).length
  const inBoth =
    spotify && lastfm && overlapEnd >= overlapStart
      ? {
          start: day(overlapStart),
          end: day(overlapEnd),
          spotify: ends.filter(inWindow).length,
          lastfm: scrobbles.filter(inWindow).length,
          matchedScrobbles,
          matchedPlayback,
          scrobbleMatchRate: matchedScrobbles / scrobbles.filter(inWindow).length,
          playbackMatchRate: matchedPlayback / ends.filter(inWindow).length,
          releaseMatches: matched.filter((e) => e.evidence.includes('cross-release')).length,
          activeMonths: [...monthSets[0]].filter((m) => monthSets[1].has(m)).length,
        }
      : null
  const onlyMonths = monthSets.map((set, i) => [...set].filter((m) => !monthSets[1 - i].has(m)).sort())
  const times = [...ends, ...scrobbles].sort((a, b) => a - b)
  const listener = history.listeners[0]
  const startDate = day(times[0] - 86400000),
    endDate = day(times.at(-1)! + 172800000)
  const query = {
    listenerId: listener.id,
    startDate,
    endDate,
    timeZone: listener.timeZone,
    view: 'complete',
    artistId: null,
  } as const
  const queryMs = []
  for (const metric of ['count', 'duration', 'count'] as const) {
    const start = performance.now()
    const report = analyze(history, { ...query, metric })
    queryMs.push(Math.round(performance.now() - start))
    if (
      report.count !== plays ||
      report.rawCount !== support ||
      report.estimatedMs !== estimatedMs ||
      report.observedMs !== observedMs ||
      (report.total ?? 0) !== report.artists.reduce((s, a) => s + a.value, report.unknownTrackValue)
    )
      throw Error('Analytical totals do not reconcile')
  }
  if (
    support !== observations.length ||
    support !== stats.repeats + stats.spotifyOverlap + stats.cross + stats.canonical ||
    new Set(history.events.flatMap((e) => e.observationIds)).size !== support
  )
    throw Error('Support conservation failed')
  return {
    rawByFormat,
    raw: stats.raw,
    repeats: stats.repeats,
    spotifyOverlap: stats.spotifyOverlap,
    afterWithin: stats.raw - stats.repeats - stats.spotifyOverlap,
    spotify,
    lastfm,
    inBoth,
    onlyMonths,
    cross: stats.cross,
    candidates: reasons,
    unresolved,
    superseded: candidates.filter((c) => c.superseded).length,
    canonical: stats.canonical,
    plays,
    episodes,
    zeros,
    estimated,
    observed,
    unknown,
    observedMs,
    estimatedMs,
    likely,
    partial,
    calibration: lastfm && spotify ? calibrate(observations) : null,
    offsetsMs: {
      spotify: distribution(spotifyOffsets),
      endDelta: distribution(endDelta),
      residual: distribution(residual),
      standardResidual: distribution(standardResidual),
      secondPairs: residual.length,
      minutePairs: standardResidual.length,
    },
    years,
    queryMs,
    artists: history.artists.length,
    tracks: history.tracks.length,
  }
}
