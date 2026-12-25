// Ways of choosing from a friend's library, compared by scripts/compare.ts and scripts/discovery-review.ts.
import type { Interest, Side } from '../src/analytics/compare.ts'
import { compareIds } from '../src/analytics/events.ts'
import { discover, shelfSize, tagsOnly } from '../src/analytics/discovery.ts'
import type { Candidate, Signals } from '../src/analytics/discovery.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { fold } from '../src/domain/names.ts'
import { discover as genreBaseline } from './genre-baseline.ts'

export type Choice = { key: string; artist: Interest; candidate?: Candidate; start: string | null; weak: boolean }

/** Artists the recipient barely plays, ordered by one number. Uses no reason at all. */
function unfamiliar(a: Side, b: Side, order: (x: Interest) => number): Choice[] {
  return [...b.items.artist.values()].filter(x => {
    const here = a.items.artist.get(x.key)
    return x.plays >= 8 && x.plays / b.plays >= .0005 && !(here && here.plays > 2) && !a.excludedArtists.has(x.key) && !a.unmatchedNames.has(fold(x.name))
  }).sort((x, y) => order(x) - order(y) || compareIds(x.key, y.key)).slice(0, shelfSize)
    .map(artist => ({ key: artist.key, artist, start: null, weak: true }))
}
const engine = (use?: Signals) => (a: Side, b: Side, overlay: Overlay): Choice[] => discover(a, b, overlay, use).map(candidate => ({
  key: candidate.key, artist: candidate.artist, candidate, start: candidate.albums[0]?.fact.title ?? candidate.songs[0]?.name ?? null,
  weak: tagsOnly(candidate) }))

export const strategies = {
  'M5 genre method': (a: Side, b: Side, overlay: Overlay): Choice[] => genreBaseline(a, b).map(x => ({ key: x.artist.key, artist: x.artist,
    start: x.recording?.name ?? null, weak: x.kind !== 'deeper' && (overlay.context?.tagReach.get(x.genre ?? '') ?? 1) > .01 })),
  'MusicBrainz links and tags': engine({ similarity: false }),
  'ListenBrainz similarity': engine({ links: false, tags: false }),
  Hybrid: engine(),
  'Friend’s favorites': (a: Side, b: Side): Choice[] => unfamiliar(a, b, x => -x.plays),
  'Public popularity': (a: Side, b: Side, overlay: Overlay): Choice[] => unfamiliar(a, b, x => overlay.similarity?.audience.get(x.key) ?? 1e9),
  'Hybrid without links': engine({ links: false }),
  'Hybrid without tags': engine({ tags: false }),
}
export type Strategy = keyof typeof strategies
export const names = Object.keys(strategies) as Strategy[]
