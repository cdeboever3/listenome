// Public reference facts limited to artists in the prepared libraries. No listening evidence lives here.
export type LinkKind =
  | 'member' | 'alias' | 'subgroup' | 'founder' | 'renamed' | 'project' | 'support' | 'shared-member' | 'together' | 'featured' | 'guests'
  | 'produced' | 'wrote' | 'covered' | 'played' | 'remixed' | 'shared-produced' | 'shared-wrote' | 'shared-played'
export type Link = Readonly<{
  kind: LinkKind
  /** Direction matters. For example, `from` is the member and `to` the band, or `from` the main artist and `to` the guest. */
  from: string
  to: string
  /** The person in between, who may not appear in any library. */
  via: string | null
  /** How many artists in these libraries the person connects in the same way. */
  reach: number
  songs: readonly [number, number]
  examples: readonly [string | null, string | null]
  roles: string | null
  begin: number | null
  end: number | null
  /** False when the connecting member joined long after the band began or stayed a year at most. */
  early: boolean
  detail: LinkDetail | null
}>
/** What a reader needs to judge a link. Everything here is public. */
export type LinkDetail = Readonly<{
  /** The whole artist credit of the example song, and the part of it before any guests. */
  credit?: string; main?: string
  /** Where each example song first came out. */
  albums?: readonly [string | null, string | null]
  /** First and last documented year in the `from` band, then in the `to` band. */
  years?: readonly [number | null, number | null, number | null, number | null]
}>
export type AlbumFact = Readonly<{
  group: string; title: string; credit: string; year: number | null; kind: string
  /** Public MusicBrainz ratings and editions, a rough sign of how well known the record is. */
  votes: number; editions: number
  genres: readonly string[]; seasonal: boolean
}>
export type ArtistFact = Readonly<{ type: string | null; area: string | null; begin: number | null; end: number | null; note: string | null }>
/**
 * `rank` and `farther` are the better and worse places in the two popularity-adjusted lists. `farther` is null when
 * the public data shows the pair from one side only. `mutual` means each is close in the other's list.
 */
export type Neighbor = Readonly<{ strength: number; score: number; rank: number; farther: number | null; mutual: boolean }>
export type SongFlags = Readonly<{ seasonal: boolean; cover: boolean; spoken: boolean }>
export type Context = Readonly<{
  links: ReadonlyMap<string, readonly Link[]>
  songAlbums: ReadonlyMap<string, readonly AlbumFact[]>
  artistAlbums: ReadonlyMap<string, readonly AlbumFact[]>
  songFlags: ReadonlyMap<string, SongFlags>
  artists: ReadonlyMap<string, ArtistFact>
  /** Fraction of all tagged MusicBrainz artists carrying the tag. */
  tagReach: ReadonlyMap<string, number>
}>
export type Similarity = Readonly<{
  version: string; algorithm: string; near: ReadonlyMap<string, ReadonlyMap<string, Neighbor>>
  /** Place by total public co-listening. 1 has the widest audience. Missing means no public evidence. */
  audience: ReadonlyMap<string, number>
}>

type LinkRow = [LinkKind, string, string, string | null, number, number, number, string | null, string | null, string | null, number | null, number | null, boolean, LinkDetail | null]
export type ContextRows = {
  links: LinkRow[]
  songAlbums: [string, string[]][]
  artistAlbums: [string, string[]][]
  albums: [string, string, string, number | null, string, number, number, string[] | null, boolean][]
  songFlags: [string, string][]
  artists: [string, string | null, string | null, number | null, number | null, string | null][]
  tagReach: { total: number; artists: [string, number][] }
}
/** First artist, second artist, raw score, and each one's place in the other's list. */
export type SimilarityRows = { version: string; algorithm: string; edges: [string, string, number, number | null, number | null][]; audience: [string, number][] }

export function decodeContext(rows: ContextRows): Context {
  const links = new Map<string, Link[]>()
  const attach = (key: string, link: Link) => {
    const list = links.get(key)
    if (list) list.push(link)
    else links.set(key, [link])
  }
  for (const [kind, from, to, via, reach, a, b, x, y, roles, begin, end, early, detail] of rows.links) {
    const link: Link = { kind, from, to, via, reach, songs: [a, b], examples: [x, y], roles, begin, end, early, detail }
    attach(from, link)
    attach(to, link)
  }
  const albums = new Map(rows.albums.map(([group, title, credit, year, kind, votes, editions, genres, seasonal]) =>
    [group, { group, title, credit, year, kind, votes, editions, genres: genres ?? [], seasonal } satisfies AlbumFact]))
  const list = (rows: [string, string[]][]) => new Map(rows.map(([key, groups]) => [key, groups.flatMap(g => albums.get(g) ?? [])]))
  return {
    links, songAlbums: list(rows.songAlbums), artistAlbums: list(rows.artistAlbums),
    songFlags: new Map(rows.songFlags.map(([key, flags]) =>
      [key, { seasonal: flags.includes('s'), cover: flags.includes('c'), spoken: flags.includes('t') }])),
    artists: new Map(rows.artists.map(([key, type, area, begin, end, note]) => [key, { type, area, begin, end, note }])),
    tagReach: new Map(rows.tagReach.artists.map(([tag, n]) => [tag, n / rows.tagReach.total])),
  }
}

/**
 * Turn places into a strength from 0 to 1. A close place on both sides beats one side alone, because a famous
 * artist sits near everybody. The strength orders evidence. It is not a probability.
 */
export function closeness(here: number | null, there: number | null) {
  const near = (place: number) => 1 / (1 + (place - 1) / 20)
  if (here !== null && there !== null) return Math.sqrt(near(here) * near(there))
  return .7 * near(here ?? there ?? Infinity)
}

export function decodeSimilarity(rows: SimilarityRows): Similarity {
  const near = new Map<string, Map<string, Neighbor>>()
  for (const [a, b, score, placeA, placeB] of rows.edges) {
    const neighbor: Neighbor = { score, strength: closeness(placeA, placeB), rank: Math.min(placeA ?? Infinity, placeB ?? Infinity),
      farther: placeA !== null && placeB !== null ? Math.max(placeA, placeB) : null,
      mutual: placeA !== null && placeB !== null && Math.max(placeA, placeB) <= 100 }
    for (const [x, y] of [[a, b], [b, a]]) {
      const list = near.get(x) ?? new Map<string, Neighbor>()
      list.set(y, neighbor)
      near.set(x, list)
    }
  }
  return { version: rows.version, algorithm: rows.algorithm, near, audience: new Map(rows.audience) }
}

/** Fictional facts for the demo. Every person, band and connection here is invented. */
export function demoContext(tracks: readonly { recordingId: string; albumId: string }[],
  albums: readonly { id: string; name: string; artistId: string }[], artists: readonly { id: string; name: string }[]): Context {
  const names = new Map(artists.map(a => [a.id, a.name]))
  const years = [2011, 2014, 2017, 2019, 2012, 2016, 2020, 2009]
  const own = new Map<string, string[]>()
  for (const a of albums) own.set(a.artistId, [...own.get(a.artistId) ?? [], a.id])
  return decodeContext({
    links: [
      ['shared-member', 'hollow-pier', 'night-ferry', 'Tessa Maro', 2, 0, 0, null, null, null, 2013, null, true, { years: [2010, null, 2013, null] }],
      ['member', 'ana-calloway', 'velvet-coast', null, 1, 0, 0, null, null, null, 2008, 2016, true, null],
      ['produced', 'field-index', 'twin-circuit', 'Jonah Pell', 1, 0, 8, null, 'Phantom Current', null, null, null, true, null],
      ['shared-played', 'lower-concourse', 'sable-cinema', 'Ida Fenn', 3, 3, 2, 'Balcony Ticket', 'Projection Dust', 'cello', null, null, true, null],
    ],
    songAlbums: tracks.map(t => [t.recordingId, [t.albumId]]),
    artistAlbums: [...own],
    albums: albums.map((a, i) => [a.id, a.name, names.get(a.artistId)!, years[i % years.length], 'Album', 9 - i % 5, 2, null, false]),
    songFlags: [],
    artists: artists.map(a => [a.id, a.id === 'ana-calloway' ? 'Person' : 'Group', null, null, null, null]),
    tagReach: { total: 1000, artists: [['dream pop', 6], ['slowcore', 2], ['folk', 60], ['ambient', 50], ['electronic', 90],
      ['indie pop', 40], ['singer-songwriter', 45], ['synth-pop', 12], ['chamber pop', 5], ['folk pop', 8], ['soundtrack', 30],
      ['jazz', 90], ['jazz-funk', 6], ['indie folk', 9]] },
  })
}
export const demoSimilarity = () => decodeSimilarity({
  version: 'fictional-1', algorithm: 'fictional',
  edges: [['low-tide-assembly', 'soft-meridian', 412, 2, 5], ['glass-orchard', 'low-tide-assembly', 268, 14, 9],
    ['juniper-static', 'copper-alphabet', 350, 3, 11]],
  audience: [['low-tide-assembly', 5200], ['soft-meridian', 2100], ['juniper-static', 9400]],
})
