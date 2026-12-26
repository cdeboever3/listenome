import { fold } from '../domain/names.ts'
import type { Overlay } from '../data/harmonization.ts'
import type { AlbumFact, Link, LinkKind, Neighbor } from '../data/context.ts'
import { compareIds } from './events.ts'
import type { Interest, Side } from './compare.ts'

/** Bump whenever a rule below can change a candidate, its evidence or its order. */
export const engineVersion = 'hybrid-5'

/** Each category answers a different question. See docs/compare.md. */
export type Category = 'connection' | 'similar' | 'deeper' | 'outside' | 'essential'
export type Evidence =
  | { kind: 'link'; anchor: Interest; link: Link; strength: number; slight: boolean }
  | { kind: 'similarity'; anchor: Interest; neighbor: Neighbor; strength: number }
  | { kind: 'style'; anchor: Interest; tags: string[]; strength: number }
  | { kind: 'depth'; songs: [number, number]; strength: number }
/**
 * `observed` is set only for album names in the friend's export. `songs` counts the friend's songs found on the
 * album. With neither, the album is our suggestion alone.
 */
export type AlbumStart = { fact: AlbumFact; songs: number; plays: number; known: number; observed: Interest | null }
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
const days = (item: Interest) => (Date.parse(item.last) - Date.parse(item.first)) / 86_400_000 || 0

const weights: Record<LinkKind, number> = {
  member: 1, alias: 1, renamed: 1, subgroup: .9, 'shared-member': .9, project: .8, support: .6, founder: .6,
  // Two guests on somebody else's song may never have met.
  together: .55, featured: .45, guests: .2, produced: .75, wrote: .5, played: .45, covered: .3, remixed: .3,
  'shared-produced': .5, 'shared-wrote': .35, 'shared-played': .3,
}
/** One producer behind everything connects nothing in particular, so discount people by how widely they reach. */
export function linkStrength(link: Link) {
  const shared = link.kind.startsWith('shared-') && link.kind !== 'shared-member'
  const n = shared ? Math.min(...link.songs) : link.songs[1]
  const volume = n ? .4 + .6 * clamp(Math.log2(1 + n) / 3.5) : 1
  // A band member's outside work says less about the band than the artist's own work does.
  const direct = link.via && !link.kind.startsWith('shared-') ? .65 : 1
  return weights[link.kind] * direct * volume * (link.early ? 1 : .5) / Math.max(1, Math.log2(link.reach))
}
/** A single credit, one or two joint songs, a cover or a late arrival is a curiosity until something else agrees. */
export const slightLink = .4

const alternate = /\b(live|remix(es|ed)?|demo|dub|instrumental|karaoke|sessions?|edit|mix|acoustic|commentary|interview|skit|intro|outro|interlude|reprise|medley|version|take \d+|alternate|outtake|soundtrack)\b/i
const seasonal = /\b(christmas|xmas|x-mas|santa|jingle bells?|mele kalikimaka|no[eë]l|navidad|sleigh|reindeer|rudolph|frosty the|silent night|o holy night|holy night|winter wonderland|let it snow|auld lang syne|little drummer|hanukk?ah|deck the hall|mistletoe|yule(tide)?|what child is this|holly and the ivy|herald angels|midnight clear|first no[eë]l|o come all ye|joy to the world|good king wenceslas|god rest ye|we three kings|carol of the bells|away in a manger|chestnuts roasting|season[’']?s greetings|happy holidays?|(home|songs?|music) for the holidays)\b/i
export const isSeasonal = (title: string) => seasonal.test(title)
const plainEdition = /\s+-\s+[^-]*\b(remaster(ed)?|single version|album version|mono|stereo)\b[^-]*$/i

/** The friend's songs that make a fair introduction, leaving out holiday music, talking and versions of other songs. */
function introductions(b: Side, artist: Interest, overlay: Overlay) {
  const flags = overlay.context?.songFlags
  let festive = 0
  const songs: Interest[] = []
  for (const key of artist.families) {
    const song = b.items.recording.get(key)!
    const flag = flags?.get(key)
    if (flag?.seasonal || seasonal.test(song.name)) festive += song.plays
    // A song credited to somebody else as well is an incidental collaboration, so it is no introduction either.
    else if (!flag?.spoken && song.artistKey === artist.key) songs.push(song)
  }
  return { songs, festive }
}

function songsToTry(a: Side, songs: Interest[], overlay: Overlay, here?: Interest, album?: AlbumFact) {
  const flags = overlay.context?.songFlags
  const unusual = (row: Interest) => Number(alternate.test(row.name.replace(plainEdition, ''))) * 2 + Number(flags?.get(row.key)?.cover ?? false)
  const onAlbum = (row: Interest) => Number(!!album && !!overlay.context?.songAlbums.get(row.key)?.some(x => x.group === album.group))
  const fresh = songs.filter(row => row.plays >= 3 && !a.items.recording.has(row.key) && !here?.titles?.has(fold(row.name)))
  const best = Math.max(1, ...fresh.map(x => x.plays))
  // Favor a song on the suggested album, unless the friend clearly prefers another.
  const value = (row: Interest) => row.plays / best + .5 * onAlbum(row)
  return fresh.sort((x, y) => unusual(x) - unusual(y) || value(y) - value(x) || rank(x, y))
}

/**
 * Where to begin. Weighs the friend's own favorites, public prominence, the record behind a connection and the
 * genres of the artist it is recommended beside. Albums the recipient already knows step back.
 */
function albumsToTry(a: Side, b: Side, artist: Interest, songs: Interest[], overlay: Overlay, evidence: Evidence[]): AlbumStart[] {
  const context = overlay.context
  if (!context) return []
  const found = new Map<string, AlbumStart>()
  const add = (fact: AlbumFact) => {
    const start = found.get(fact.group) ?? { fact, songs: 0, plays: 0, known: 0, observed: b.items.album.get(fact.group) ?? null }
    found.set(fact.group, start)
    return start
  }
  for (const fact of context.artistAlbums.get(artist.key) ?? []) add(fact)
  for (const song of songs) for (const fact of context.songAlbums.get(song.key) ?? []) {
    const start = add(fact)
    start.songs++
    start.plays += song.plays
  }
  for (const key of a.items.artist.get(artist.key)?.families ?? []) for (const fact of context.songAlbums.get(key) ?? [])
    if (found.has(fact.group)) found.get(fact.group)!.known++
  const list = [...found.values()].filter(x => !x.fact.seasonal && !seasonal.test(x.fact.title))
  const fame = (x: AlbumStart) => Math.log1p(2 * x.fact.votes + x.fact.editions)
  const most = Math.max(1, ...list.map(x => x.plays)), known = Math.max(1, ...list.map(fame))
  const lead = evidence.find(e => 'anchor' in e)
  // Songs with a joint credit keep their one example first.
  const credit = lead?.kind === 'link' ? lead.link.examples[lead.link.to === artist.key ? 1 : 0] ?? (lead.link.via ? null : lead.link.examples[0]) : null
  const linked = new Set(credit ? songs.filter(s => fold(s.name.replace(plainEdition, '')) === fold(credit))
    .flatMap(s => context.songAlbums.get(s.key) ?? []).map(x => x.group) : [])
  const nearby = lead && 'anchor' in lead ? lead.anchor.labels : []
  const value = (x: AlbumStart) => .5 * x.plays / most + .35 * fame(x) / known + (linked.has(x.fact.group) ? .3 : 0) +
    (x.fact.genres.some(g => nearby.includes(g)) ? .1 : 0) + (x.observed ? .1 : 0) - (x.fact.kind === 'EP' ? .15 : 0) - .8 * x.known / (x.known + x.songs + 1)
  return list.map(x => ({ x, v: value(x) })).sort((p, q) => q.v - p.v || (p.x.fact.year ?? 9999) - (q.x.fact.year ?? 9999) ||
    compareIds(p.x.fact.group, q.x.fact.group)).slice(0, 3).map(p => p.x)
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

/** Several familiar artists pointing the same way help, each less than the one before. */
function together(evidence: Evidence[], kind: Evidence['kind']) {
  const seen = new Set<string>()
  let left = 1, weight = 1
  for (const e of evidence) {
    if (e.kind !== kind) continue
    // Six productions for one familiar artist are one reason, not six.
    const source = 'anchor' in e ? e.anchor.key : ''
    if (seen.has(source)) continue
    seen.add(source)
    left *= 1 - Math.min(.95, e.strength) * weight
    if ((weight *= .45) < .05) break
  }
  return 1 - left
}

const threshold = .15
/**
 * Every plausible candidate from the friend's library, strongest first.
 * Play-based throughout, so missing durations cannot create a discovery.
 */
export function candidates(a: Side, b: Side, overlay: Overlay, use: Signals = {}): Candidate[] {
  if (a.plays < 100 || b.plays < 100) return []
  const { links = true, similarity = true, tags = true } = use
  const { context } = overlay
  const reach = context?.tagReach ?? new Map<string, number>()
  const near = similarity ? overlay.similarity?.near : undefined
  // Music the recipient hears only in December says little about what they would like in March.
  const anchors = [...a.items.artist.values()].filter(x => x.plays >= 5 && playShare(a, x) >= .0005 && introductions(a, x, overlay).festive <= x.plays / 2).sort(rank)
  // Artists around 1% of a library count fully. Smaller interests still count for something.
  const interest = new Map(anchors.map(x => [x.key, .3 + .7 * clamp(Math.sqrt(playShare(a, x) / .01))]))
  const found: Candidate[] = []
  const ranked = [...b.items.artist.values()].sort(rank)
  ranked.forEach((artist, position) => {
    const here = a.items.artist.get(artist.key)
    if (a.excludedArtists.has(artist.key) || a.unmatchedNames.has(fold(artist.name))) return
    const { songs: open, festive } = introductions(b, artist, overlay)
    // Somebody heard mostly in December is a seasonal habit rather than a favorite.
    if (festive > artist.plays / 2) return
    const plays = artist.plays - festive, there = plays / b.plays, mine = playShare(a, here)
    if (plays < 8 || there < .0005) return
    const evidence: Evidence[] = []
    const breadth = here?.localRecordings?.size ?? 0
    // In a very large library, dozens of plays are still a tiny share. Either measure makes an artist familiar.
    const familiar = !!here && (here.plays >= 20 || (here.plays > 2 && mine > .0005))
    if (here && here.plays >= 5 && here.families.size && there >= .001 && artist.families.size >= Math.max(breadth + 3, 2 * breadth)) {
      evidence.push({ kind: 'depth', songs: [here.families.size, artist.families.size],
        strength: clamp(Math.log2(artist.families.size / breadth) / 3.5) * (interest.get(artist.key) ?? .3) })
    } else if (familiar) return
    else {
      if (there < 4 * mine) return
      if (links) for (const link of context?.links.get(artist.key) ?? []) {
        const other = link.from === artist.key ? link.to : link.from
        const weight = interest.get(other), base = linkStrength(link)
        if (weight) evidence.push({ kind: 'link', anchor: a.items.artist.get(other)!, link, strength: base * weight, slight: base < slightLink })
      }
      for (const [key, neighbor] of near?.get(artist.key) ?? []) {
        const weight = interest.get(key)
        if (weight) evidence.push({ kind: 'similarity', anchor: a.items.artist.get(key)!, neighbor, strength: .9 * neighbor.strength * weight })
      }
      if (tags) for (const anchor of anchors) {
        const match = styleMatch(artist.labels, anchor.labels, reach)
        if (match && match.strength >= .35) evidence.push({ kind: 'style', anchor, tags: match.tags,
          strength: .5 * match.strength * interest.get(anchor.key)! })
      }
    }
    evidence.sort((x, y) => y.strength - x.strength || compareIds(evidenceId(x), evidenceId(y)))
    const linked = together(evidence, 'link'), alike = together(evidence, 'similarity'), styled = together(evidence, 'style')
    const deep = together(evidence, 'depth')
    const agrees = alike >= threshold || styled >= .2
    // A slight credit needs another kind of evidence. Tags alone never carry a pick far, however many agree.
    const solid = evidence.some(e => e.kind === 'link' && !e.slight && e.strength >= threshold)
    const connection = solid ? linked : agrees ? linked * .7 : 0
    const style = linked >= threshold || alike >= threshold ? styled * .5 : Math.min(.3, styled)
    const reason = 1 - (1 - connection) * (1 - alike) * (1 - style) * (1 - deep)
    // Weight what the friend returns to over years and across songs above one enthusiastic week.
    const sustained = .6 + .25 * clamp(days(artist) / 365) + .15 * clamp(artist.families.size / 8)
    const affinity = clamp(Math.sqrt(there / .02)) * sustained
    const essential = position < 15 && there >= .004 && !familiar
    const supported = reason >= threshold
    // Quieter favorites need a stated connection or close neighbors.
    if (!supported ? !essential : there < .001 && !(connection || alike >= .3)) return
    // Everybody has met the most famous names, so silence there says more about taste than about discovery.
    const place = similarity ? overlay.similarity?.audience.get(artist.key) : undefined
    const famous = place && !deep ? clamp(1 - Math.log10(Math.max(1, place / 50)) / 1.6) : 0
    const profile = artist.labels.reduce((n, tag) => n + (a.items.genre.get(tag)?.plays ?? 0), 0) / a.plays
    const main: Category = deep ? 'deeper' : connection >= .2 && connection >= .5 * alike ? 'connection' : 'similar'
    const lead = main === 'connection' ? 'link' : alike >= threshold ? 'similarity' : 'style'
    if (main !== 'deeper') evidence.sort((x, y) => Number(y.kind === lead) - Number(x.kind === lead))
    const kept = evidence.filter((e, i) => i < 8 || !evidence.slice(0, i).some(x => x.kind === e.kind)).slice(0, 10)
    const albums = albumsToTry(a, b, artist, open, overlay, kept)
    const unexplored = albums.some(x => x.songs >= 2 && !x.known)
    found.push({
      key: artist.key, artist, here, rank: position + 1,
      // An unfamiliar style counts as a detour only when something specific leads there.
      category: !supported ? 'essential' : main !== 'deeper' && artist.labels.length > 1 && profile < .015 && (connection || alike >= .25) ? 'outside' : main,
      novelty: familiar || deep ? 'familiar' : here ? 'light' : 'new',
      evidence: kept,
      score: supported ? reason * (.35 + .65 * affinity) * (1 - .55 * famous) * (deep && !unexplored ? .5 : 1) : .25 * affinity * (1 - .55 * famous),
      songs: songsToTry(a, open, overlay, here, albums[0]?.fact).slice(0, 3), albums,
    })
  })
  return found.sort((x, y) => y.score - x.score || compareIds(x.key, y.key))
}

export function evidenceId(e: Evidence) {
  if (e.kind === 'link') return ['link', e.link.kind, e.link.from, e.link.to, e.link.via ?? ''].join(':')
  return e.kind === 'depth' ? 'depth' : e.kind + ':' + e.anchor.key
}

const caps: Record<Category, number> = { connection: 4, similar: 4, deeper: 2, outside: 2, essential: 1 }
/**
 * About four in ten picks below this held up in a blinded private reading, against seven in ten above it.
 * A quiet pair of libraries gets a short shelf instead of filler. See docs/compare.md.
 */
export const shelfFloor = .28
export const shelfSize = 9
const anchorOf = (c: Candidate) => c.evidence[0] && 'anchor' in c.evidence[0] ? c.evidence[0].anchor.key : ''
/** Support that rests on tags alone, which is the least convincing kind. */
export const tagsOnly = (c: Candidate) => c.category !== 'essential' && c.evidence.every(e => e.kind === 'style' || e.strength < threshold || (e.kind === 'link' && e.slight))

/** A short, varied shelf. Stop early when nothing else holds up. */
export function discover(a: Side, b: Side, overlay: Overlay, use?: Signals): Candidate[] {
  const shelf: Candidate[] = []
  const used = new Map<string, number>()
  const count = (key: string) => used.get(key) ?? 0
  const pool = candidates(a, b, overlay, use).filter(item => item.songs.length || item.albums.length)
  // A record the recipient has missed by somebody they know is the surest suggestion, so the best two go first.
  const deeper = pool.filter(c => c.category === 'deeper' && c.score >= shelfFloor && c.albums.some(x => x.songs >= 2 && !x.known)).slice(0, caps.deeper)
  const first = new Set(deeper)
  // Essentials wait until every reasoned pick has had its turn.
  for (const item of [...deeper, ...pool.filter(c => c.category !== 'essential' && !first.has(c)), ...pool.filter(c => c.category === 'essential')]) {
    if (shelf.length === shelfSize) break
    const keys = ['category:' + item.category, 'anchor:' + anchorOf(item), 'style:' + (item.artist.labels[0] ?? item.key), 'tags']
    if ((item.category !== 'essential' && item.score < shelfFloor) || count(keys[0]) >= caps[item.category] || (tagsOnly(item) && count('tags'))) continue
    // One familiar artist or one style should not lead the whole shelf.
    if ((item.category !== 'deeper' && anchorOf(item) && count(keys[1]) >= 1) || count(keys[2]) >= 3) continue
    for (const key of keys) if (key !== 'tags' || tagsOnly(item)) used.set(key, count(key) + 1)
    shelf.push(item)
  }
  return shelf.sort((x, y) => Number(x.category === 'essential') - Number(y.category === 'essential') || y.score - x.score || compareIds(x.key, y.key))
}

/** A varied pool for the curator: more than can be chosen, including weaker entries that deserve rejection. */
export function shortlist(a: Side, b: Side, overlay: Overlay, limit = 36): Candidate[] {
  const pool = candidates(a, b, overlay).filter(c => c.songs.length || c.albums.length)
  const picked = new Set(discover(a, b, overlay).map(c => c.key))
  const quota: Record<Category, number> = { connection: 13, similar: 13, deeper: 5, outside: 5, essential: 4 }
  for (const category of Object.keys(quota) as Category[]) {
    let n = pool.filter(c => c.category === category && picked.has(c.key)).length
    for (const item of pool) if (item.category === category && !picked.has(item.key) && n++ < quota[category]) picked.add(item.key)
  }
  for (const item of pool) if (picked.size < limit) picked.add(item.key)
  return pool.filter(c => picked.has(c.key)).slice(0, limit)
}
