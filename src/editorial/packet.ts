import { compareIds } from '../analytics/events.ts'
import type { Interest, Side } from '../analytics/compare.ts'
import { evidenceId, shortlist } from '../analytics/discovery.ts'
import type { AlbumStart, Candidate, Evidence } from '../analytics/discovery.ts'
import { evidenceText, list, songTitle } from '../app/discoveryText.ts'
import type { Overlay } from '../data/harmonization.ts'
import { packetVersion } from './contract.ts'
import type { Packet, Pick, ReleasedPick, Strength, Support } from './contract.ts'

/** Stays local. Translates the packet's short IDs back into artists, songs, albums and evidence. */
export type PacketKeys = {
  familiar: Record<string, string>
  candidates: Record<string, { artist: string; evidence: Record<string, string>; starts: Record<string, ReleasedPick['start']> }>
}

const strength = (s: number): Strength => s >= .4 ? 'strong' : s >= .2 ? 'moderate' : 'weak'
const basis = { link: 'reference', similarity: 'co-listening', style: 'tags', depth: 'listening' } as const
const share = (side: Side, item: Interest) => item.plays / side.plays
const byName = (a: Interest, b: Interest) => compareIds(a.name, b.name) || compareIds(a.key, b.key)

/**
 * The smallest description a curator can work from. Artists, songs and documented facts are public.
 * Listening appears only as broad levels. Names, accounts, plays, dates, times and catalog IDs stay here.
 */
export function buildPacket(a: Side, b: Side, overlay: Overlay, limit = 32): { packet: Packet; keys: PacketKeys } {
  // Alphabetical order avoids hinting at our own ranking.
  const pool = shortlist(a, b, overlay, limit).sort((x, y) => byName(x.artist, y.artist))
  const chosen = new Map(pool.map(c => [c.key, evidenceFor(c)]))
  const top = [...a.items.artist.values()].sort((x, y) => y.plays - x.plays || compareIds(x.key, y.key)).slice(0, 12)
  const anchors = [...chosen.values()].flat().flatMap(e => 'anchor' in e ? [e.anchor] : [])
  const familiar = [...new Map([...top, ...anchors].map(x => [x.key, x])).values()].sort(byName)
  const ids = new Map(familiar.map((x, i) => [x.key, 'f' + String(i + 1).padStart(2, '0')]))
  const names = new Map([...familiar, ...pool.map(c => c.artist)].map(x => [x.key, x.name]))
  const name = (key: string) => names.get(key) ?? 'another artist'
  const keys: PacketKeys = { familiar: Object.fromEntries(familiar.map(x => [ids.get(x.key)!, x.key])), candidates: {} }
  const packet: Packet = {
    packet_version: packetVersion,
    recipient: { familiar_artists: familiar.map(x => ({ id: ids.get(x.key)!, name: x.name,
      affinity: share(a, x) >= .01 ? 'core' : share(a, x) >= .002 ? 'regular' : 'occasional', tags: [...x.labels] })) },
    candidates: pool.map((c, i) => {
      const id = 'c' + String(i + 1).padStart(2, '0')
      const fact = overlay.context?.artists.get(c.key)
      const evidence = chosen.get(c.key)!
      const starts: (ReleasedPick['start'] & { year: number | null })[] = [
        ...c.songs.slice(0, 2).map(s => ({ kind: 'song' as const, key: s.key, title: songTitle(s.name), year: null, support: 'friend_plays_song' as const })),
        ...c.albums.slice(0, 2).map(x => ({ kind: 'album' as const, key: x.fact.group, title: x.fact.title, year: x.fact.year, support: supportFor(x) })),
      ]
      keys.candidates[id] = { artist: c.key, evidence: Object.fromEntries(evidence.map((e, n) => [id + '-e' + (n + 1), evidenceId(e)])),
        starts: Object.fromEntries(starts.map(({ kind, key, title, support }, n) => [id + '-s' + (n + 1), { kind, key, title, support }])) }
      return {
        id, artist: c.artist.name, origin: fact?.area ?? null,
        // MusicBrainz stores a person's birth year in the same place, which says nothing about a career.
        group_formed: fact?.type && fact.type !== 'Person' ? fact.begin : null, tags: [...c.artist.labels],
        recipient_exposure: c.novelty === 'familiar' ? 'familiar' : c.here ? 'slight' : 'none_recorded',
        friend_affinity: c.rank <= 10 || share(b, c.artist) >= .01 ? 'essential' : share(b, c.artist) >= .003 ? 'favorite' : 'regular',
        suggested_category: c.category,
        evidence: evidence.map((e, n) => ({ id: id + '-e' + (n + 1), basis: basis[e.kind], strength: strength(e.strength),
          text: describe(e, c, name), familiar_artist: 'anchor' in e ? ids.get(e.anchor.key)! : null })),
        starts: starts.map(({ kind, title, year, support }, n) => ({ id: id + '-s' + (n + 1), kind, title, year, support })),
      }
    }),
  }
  return { packet, keys }
}

export const supportFor = (x: AlbumStart): Support => x.observed ? 'friend_export_names_album' : x.songs ? 'album_contains_songs_friend_plays' : 'our_suggestion'
// The strongest reason of each kind, then the next best. Six reasons are plenty for a short note.
function evidenceFor(c: Candidate): Evidence[] {
  const first = c.evidence.filter((e, i) => c.evidence.findIndex(x => x.kind === e.kind) === i)
  return [...new Set([...first, ...c.evidence])].slice(0, 6)
}
function describe(e: Evidence, c: Candidate, name: (key: string) => string) {
  if (e.kind === 'depth') return 'The recipient plays a few songs by ' + c.artist.name + '. The friend plays many more.'
  if (e.kind === 'style') return 'Shares the specific tags ' + list(e.tags) + ' with ' + e.anchor.name + '.'
  // Places in public listening say how close two artists are. Raw scores would invite false precision.
  if (e.kind === 'similarity') {
    const { rank, farther } = e.neighbor
    const near = (place: number) => place <= 10 ? 'ten' : place <= 30 ? 'thirty' : 'hundred'
    return evidenceText(e, c, name, '', '') + (farther !== null && farther <= 100 ? ' Each is among the other’s ' + near(farther) + ' closest neighbors.'
      : ' One is among the other’s ' + near(rank) + ' closest neighbors.')
  }
  return evidenceText(e, c, name, 'the recipient', 'the friend')
}

/** Turn a checked pick back into local identities. */
export function resolvePick(pick: Pick, keys: PacketKeys): ReleasedPick {
  const own = keys.candidates[pick.candidate_id]
  return {
    artist: own.artist, category: pick.category, headline: pick.headline.trim(), description: pick.description.trim(),
    start: own.starts[pick.start_id], familiar: pick.familiar_artist_ids.map(id => keys.familiar[id]),
    evidence: pick.evidence_ids.map(id => own.evidence[id]), confidence: pick.confidence, limitations: pick.limitations.trim(),
    claims: pick.claims.map(({ text, basis }) => ({ text, basis })),
  }
}
