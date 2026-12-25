import { fold } from '../domain/names.ts'
import type { Overlay } from '../data/harmonization.ts'
import type { AlbumFact, Link, LinkKind, Neighbor } from '../data/context.ts'
import { compareIds } from './events.ts'
import type { Interest, Side } from './compare.ts'

/** Bump whenever a rule below can change a candidate, its evidence or its order. */
export const engineVersion = 'hybrid-1'

export type Category = 'connection' | 'similar' | 'deeper' | 'genre' | 'essential'
export type Evidence =
  | { kind: 'link'; anchor: Interest; link: Link; strength: number }
  | { kind: 'similarity'; anchor: Interest; neighbor: Neighbor; strength: number }
  | { kind: 'style'; anchor: Interest; tags: string[]; strength: number }
  | { kind: 'genre'; genre: string; shares: [number, number]; strength: number }
  | { kind: 'depth'; songs: [number, number]; strength: number }
export type AlbumStart = { fact: AlbumFact; songs: number; plays: number; observed: Interest | null }
export type Candidate = {
  key: string
  artist: Interest
  here?: Interest
  category: Category
  novelty: 'new' | 'light' | 'familiar'
  /** Position among the friend's most-played artists, starting at 1. */
  rank: number
  evidence: Evidence[]
  score: number
  songs: Interest[]
  albums: AlbumStart[]
}
export type Signals = { links?: boolean; similarity?: boolean; tags?: boolean }

// Tags on more than 1% of tagged artists say little about sound. That excludes rock, pop, electronic, jazz and folk.
export const specificReach = 0.01
const rareReach = 0.002
const rank = (a: Interest, b: Interest) => b.plays - a.plays || compareIds(a.key, b.key)
const playShare = (side: Side, item?: Interest) => item ? item.plays / side.plays : 0
const clamp = (x: number) => Math.min(1, Math.max(0, x))

const weights: Record<LinkKind, number> = {
  member: 1, alias: 1, renamed: 1, subgroup: .9, 'shared-member': .9, project: .8, support: .6, founder: .6,
  together: .75, produced: .75, wrote: .55, played: .55, remixed: .4,
  'shared-produced': .5, 'shared-wrote': .4, 'shared-played': .35,
}
/** One producer behind everything connects nothing in particular, so discount people by how widely they reach. */
export function linkStrength(link: Link) {
  const n = link.kind.startsWith('shared-') && link.kind !== 'shared-member' ? Math.min(...link.songs) : link.songs[1]
  const volume = n ? .5 + .5 * clamp(Math.log2(1 + n) / 3) : 1
  // A band member's guest spot says less than the anchor artist playing on the record.
  const direct = link.kind === 'played' && link.via ? .7 : 1
  return weights[link.kind] * direct * volume / Math.max(1, Math.log2(link.reach))
}

function songsToTry(a: Side, b: Side, artist: Interest, here?: Interest) {
  return [...artist.families].filter(key => !a.items.recording.has(key))
    .map(key => b.items.recording.get(key)!)
    .filter(row => row.plays >= 3 && row.artistKey === artist.key && !here?.titles?.has(fold(row.name)))
    // Lead with a studio version when the friend has one.
    .sort((x, y) => Number(alternate.test(x.name)) - Number(alternate.test(y.name)) || rank(x, y))
}
const alternate = /\b(live|remix|demo|dub|instrumental|karaoke|session|edit|mix|acoustic|commentary)\b/i

/** Studio albums holding the friend's own favorites. `observed` is set only for album names in the friend's export. */
function albumsToTry(b: Side, artist: Interest, overlay: Overlay): AlbumStart[] {
  const found = new Map<string, AlbumStart>()
  for (const key of artist.families) {
    const song = b.items.recording.get(key)!
    if (song.artistKey !== artist.key) continue
    for (const fact of overlay.context?.songAlbums.get(key) ?? []) {
      const album = found.get(fact.group) ?? { fact, songs: 0, plays: 0, observed: b.items.album.get(fact.group) ?? null }
      album.songs++
      album.plays += song.plays
      found.set(fact.group, album)
    }
  }
  return [...found.values()].sort((x, y) => y.plays - x.plays || y.songs - x.songs ||
    (x.fact.year ?? 9999) - (y.fact.year ?? 9999) || compareIds(x.fact.group, y.fact.group)).slice(0, 3)
}

/** Weighted overlap of tags. Needs two specific tags, or a rare one backed by more agreement. */
function styleMatch(x: readonly string[], y: readonly string[], reach: ReadonlyMap<string, number>) {
  const weight = (tag: string) => -Math.log(clamp(reach.get(tag) ?? 1) || 1e-6)
  const shared = x.filter(tag => y.includes(tag))
  const tags = shared.filter(tag => (reach.get(tag) ?? 1) <= specificReach)
    .sort((a, b) => reach.get(a)! - reach.get(b)! || compareIds(a, b))
  if (tags.length < 2 && !(tags.length && reach.get(tags[0])! <= rareReach && shared.length >= 3)) return null
  const size = (list: readonly string[]) => Math.sqrt(list.reduce((n, tag) => n + weight(tag) ** 2, 0))
  return { tags, strength: shared.reduce((n, tag) => n + weight(tag) ** 2, 0) / (size(x) * size(y)) }
}

const family: Record<Evidence['kind'], Category> =
  { link: 'connection', similarity: 'similar', style: 'similar', genre: 'genre', depth: 'deeper' }

/**
 * Every plausible candidate from the friend's library, strongest first.
 * Play-based throughout, so missing durations cannot create a discovery.
 */
export function candidates(a: Side, b: Side, overlay: Overlay, use: Signals = {}): Candidate[] {
  if (a.plays < 100 || b.plays < 100) return []
  const { links = true, similarity = true, tags = true } = use
  const { context } = overlay
  const reach = context?.tagReach ?? new Map<string, number>()
  const near = overlay.similarity?.near
  const anchors = [...a.items.artist.values()].filter(x => x.plays >= 5 && playShare(a, x) >= .0005).sort(rank)
  // Artists around 1% of a library count fully. Smaller interests still count for something.
  const interest = new Map(anchors.map(x => [x.key, .3 + .7 * clamp(Math.sqrt(playShare(a, x) / .01))]))
  const found: Candidate[] = []
  const ranked = [...b.items.artist.values()].sort(rank)
  ranked.forEach((artist, position) => {
    const here = a.items.artist.get(artist.key)
    const there = playShare(b, artist), mine = playShare(a, here)
    if (a.excludedArtists.has(artist.key) || a.unmatchedNames.has(fold(artist.name))) return
    if (artist.plays < 8 || there < .0005) return
    const evidence: Evidence[] = []
    const breadth = here?.localRecordings?.size ?? 0
    // In a very large library, dozens of plays are still a tiny share. Either measure makes an artist familiar.
    const familiar = !!here && (here.plays >= 20 || (here.plays > 2 && mine > .0005))
    const songs = songsToTry(a, b, artist, here)
    if (here && here.plays >= 5 && here.families.size && songs.length && there >= .001 &&
      artist.families.size >= Math.max(breadth + 2, 1.5 * breadth)) {
      evidence.push({ kind: 'depth', songs: [here.families.size, artist.families.size],
        strength: clamp(Math.log2(artist.families.size / breadth) / 3) * (interest.get(artist.key) ?? .3) })
    } else if (familiar) return
    else {
      if (there < 4 * mine) return
      if (links) for (const link of context?.links.get(artist.key) ?? []) {
        const other = link.from === artist.key ? link.to : link.from
        const weight = interest.get(other)
        if (weight) evidence.push({ kind: 'link', anchor: a.items.artist.get(other)!, link, strength: linkStrength(link) * weight })
      }
      if (similarity) for (const [key, neighbor] of near?.get(artist.key) ?? []) {
        const weight = interest.get(key)
        if (weight && neighbor.rank <= 50) evidence.push({ kind: 'similarity', anchor: a.items.artist.get(key)!, neighbor,
          strength: .95 * Math.sqrt(neighbor.strength) * weight })
      }
      if (tags) {
        for (const anchor of anchors) {
          const match = styleMatch(artist.labels, anchor.labels, reach)
          if (match && match.strength >= .35) evidence.push({ kind: 'style', anchor, tags: match.tags,
            strength: .6 * match.strength * interest.get(anchor.key)! })
        }
        for (const genre of artist.labels) {
          if ((reach.get(genre) ?? 1) > specificReach) continue
          // Independent support on both sides, leaving out the artist being suggested.
          const support = (s: Side, own?: Interest) =>
            ((s.items.genre.get(genre)?.plays ?? 0) - (own?.plays ?? 0) / artist.labels.length)
          const l = support(a, here), r = support(b, artist)
          if (Math.min(l, r) < 5 || Math.min(l / a.plays, r / b.plays) < .002) continue
          evidence.push({ kind: 'genre', genre, shares: [a.items.genre.get(genre)!.plays / a.plays, b.items.genre.get(genre)!.plays / b.plays],
            strength: .3 * clamp(Math.sqrt(l / a.plays / .05)) })
        }
      }
    }
    evidence.sort((x, y) => y.strength - x.strength || compareIds(evidenceId(x), evidenceId(y)))
    const strongest = evidence.filter(e => e.strength >= (e.kind === 'genre' ? .1 : .15))
    const essential = position < 15 && there >= .004 && !familiar
    // Quieter favorites need a reason beyond a shared genre.
    if (!strongest.length ? !essential : there < .001 && !strongest.some(e => e.kind === 'link' || e.kind === 'similarity')) return
    // Independent kinds of evidence reinforce each other. Repeats of one kind barely add.
    const byKind = new Map<string, number>()
    for (const e of strongest) byKind.set(e.kind, Math.max(byKind.get(e.kind) ?? 0, e.strength))
    const reason = 1 - [...byKind.values()].reduce((left, s) => left * (1 - Math.min(.95, s)), 1)
    const favorite = clamp(Math.sqrt(there / .02))
    found.push({
      key: artist.key, artist, here, rank: position + 1,
      category: strongest.length ? family[strongest[0].kind] : 'essential',
      novelty: familiar || evidence[0]?.kind === 'depth' ? 'familiar' : here ? 'light' : 'new',
      evidence: evidence.filter((e, i) => i < 8 || !evidence.slice(0, i).some(x => x.kind === e.kind)).slice(0, 10),
      score: strongest.length ? reason * (.4 + .6 * favorite) : .25 * favorite,
      songs: songs.slice(0, 3), albums: albumsToTry(b, artist, overlay),
    })
  })
  return found.sort((x, y) => y.score - x.score || compareIds(x.key, y.key))
}

export function evidenceId(e: Evidence) {
  if (e.kind === 'link') return ['link', e.link.kind, e.link.from, e.link.to, e.link.via ?? ''].join(':')
  if (e.kind === 'genre') return 'genre:' + e.genre
  return e.kind === 'depth' ? 'depth' : e.kind + ':' + e.anchor.key
}

const caps: [Category, number][] = [['connection', 3], ['similar', 3], ['deeper', 2], ['genre', 1], ['essential', 2]]
const anchorsOf = (c: Candidate) => c.evidence[0] && 'anchor' in c.evidence[0] ? c.evidence[0].anchor.key : ''
/** A short, varied shelf. Leave a category empty when nothing in it holds up. */
export function discover(a: Side, b: Side, overlay: Overlay, use?: Signals): Candidate[] {
  const pool = candidates(a, b, overlay, use)
  const shelf: Candidate[] = []
  const anchors = new Map<string, number>()
  for (const [category, cap] of caps) {
    let n = 0
    for (const item of pool) {
      if (item.category !== category || (category !== 'essential' && item.score < .12)) continue
      // Without a song or album to try, a suggestion has nowhere to go.
      if (!item.songs.length && !item.albums.length) continue
      const anchor = anchorsOf(item)
      if (anchor && (anchors.get(anchor) ?? 0) >= 1 && n + 1 < pool.length && category !== 'deeper') continue
      if (anchor) anchors.set(anchor, 1)
      shelf.push(item)
      if (++n === cap) break
    }
  }
  return shelf.sort((x, y) => y.score - x.score || compareIds(x.key, y.key))
}

/** A varied pool for the curator: more than can be chosen, including weaker entries that deserve rejection. */
export function shortlist(a: Side, b: Side, overlay: Overlay, limit = 32): Candidate[] {
  const pool = candidates(a, b, overlay).filter(c => c.songs.length || c.albums.length)
  const picked = new Set(discover(a, b, overlay).map(c => c.key))
  const quota: Record<Category, number> = { connection: 11, similar: 9, deeper: 5, genre: 4, essential: 3 }
  for (const [category] of caps) {
    let n = pool.filter(c => c.category === category && picked.has(c.key)).length
    for (const item of pool) if (item.category === category && !picked.has(item.key) && n++ < quota[category]) picked.add(item.key)
  }
  for (const item of pool) if (picked.size < limit) picked.add(item.key)
  return pool.filter(c => picked.has(c.key)).slice(0, limit)
}
