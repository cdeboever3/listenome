import { fold } from '../src/domain/names.ts'
import { compareIds } from '../src/analytics/events.ts'
import type { Interest, Side } from '../src/analytics/compare.ts'

export type Suggestion = {
  kind: 'artist' | 'genre' | 'deeper'
  artist: Interest
  here?: Interest
  recording?: Interest
  anchor?: Interest
  genre?: string
  score: number
}
const rank = (a: Interest, b: Interest) => b.plays - a.plays || compareIds(a.key, b.key)
const byEvidence = (a: Suggestion, b: Suggestion) => b.score - a.score || compareIds(a.artist.key, b.artist.key)
const playShare = (side: Side, item?: Interest) => item ? item.plays / side.plays : 0

function entryTrack(a: Side, b: Side, artist: Interest, here?: Interest) {
  return [...artist.families].filter(key => !a.items.recording.has(key))
    .map(key => b.items.recording.get(key)!)
    .filter(row => row.plays >= 3 && row.artistKey === artist.key && !here?.titles?.has(fold(row.name)))
    .sort(rank)[0]
}

/** Play-based throughout, so an absent duration cannot create a discovery. */
export function discover(a: Side, b: Side) {
  const bridges: Suggestion[] = [], genres: Suggestion[] = [], deeper: Suggestion[] = []
  if (a.plays < 100 || b.plays < 100) return []
  const anchors = new Map<string, Interest>()
  for (const x of a.items.artist.values()) {
    const y = b.items.artist.get(x.key)
    if (!y || Math.min(x.plays, y.plays) < 5) continue
    const common = (i: Interest) => Math.min(playShare(a, i), playShare(b, b.items.artist.get(i.key)))
    if (common(x) < 0.001) continue
    for (const label of x.labels) {
      const prev = anchors.get(label)
      if (!prev || common(x) > common(prev) || (common(x) === common(prev) && x.key < prev.key)) anchors.set(label, x)
    }
  }
  for (const artist of b.items.artist.values()) {
    const here = a.items.artist.get(artist.key)
    const thereShare = playShare(b, artist), hereShare = playShare(a, here)
    if (a.excludedArtists.has(artist.key) || a.unmatchedNames.has(fold(artist.name))) continue
    const localBreadth = here?.localRecordings?.size ?? 0
    if (artist.plays < 8 || thereShare < 0.001) continue
    if (here && here.plays >= 5 && here.families.size && artist.families.size >= Math.max(localBreadth + 2, 1.5 * localBreadth)) {
      const recording = entryTrack(a,b,artist,here)
      if (recording) deeper.push({ kind: 'deeper', artist, here, recording,
        score: Math.sqrt(hereShare * thereShare) * Math.log1p(recording.plays) * Math.log(artist.families.size / localBreadth) })
    }
    if ((here && here.plays > 2 && hereShare > 0.0005) || thereShare < 4 * hereShare) continue
    let best: Suggestion | undefined
    for (const genre of artist.labels) {
      // Require independent genre support on both sides, excluding the proposed artist.
      const support = (s: Side, own?: Interest) =>
        (s.items.genre.get(genre)?.plays ?? 0) - (own?.plays ?? 0) / artist.labels.length
      const l = support(a, here), r = support(b, artist)
      if (Math.min(l, r) < 5 || Math.min(l / a.plays, r / b.plays) < 0.002) continue
      const anchor = anchors.get(genre)
      const affinity = Math.sqrt(l / a.plays * (r / b.plays))
      const score = Math.sqrt(thereShare - hereShare) * Math.sqrt(affinity) *
        (anchor ? 1 + Math.min(1, Math.sqrt(playShare(a, anchor) * 100)) : 1) / Math.sqrt(artist.labels.length)
      if (!best || score > best.score) best = { kind: anchor ? 'artist' : 'genre', artist, here, anchor, genre, score }
    }
    if (best) (best.anchor ? bridges : genres).push(best)
  }
  const picks: Suggestion[] = []
  const used = new Set<string>()
  function take(list: Suggestion[], kind: Suggestion['kind'], limit: number) {
    const labels = new Set<string>()
    let n = 0
    for (const row of list.sort(byEvidence)) {
      if (used.has(row.artist.key) || (row.genre && labels.has(row.genre))) continue
      const recording = row.recording ?? entryTrack(a, b, row.artist, row.here)
      picks.push({ ...row, kind, recording })
      used.add(row.artist.key)
      if (row.genre) labels.add(row.genre)
      if (++n === limit) break
    }
  }
  take(bridges, 'artist', bridges.length === 2 && !genres.length ? 1 : 2)
  take(deeper, 'deeper', 2)
  take([...genres, ...bridges], 'genre', 2)
  return picks
}
