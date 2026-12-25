// Public reference facts limited to artists in the prepared libraries. No listening evidence lives here.
export type LinkKind =
  | 'member' | 'alias' | 'subgroup' | 'founder' | 'renamed' | 'project' | 'support' | 'shared-member' | 'together'
  | 'produced' | 'wrote' | 'played' | 'remixed' | 'shared-produced' | 'shared-wrote' | 'shared-played'
export type Link = Readonly<{
  kind: LinkKind
  /** Direction matters. For example, `from` is the member and `to` the band. */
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
}>
export type AlbumFact = Readonly<{ group: string; title: string; credit: string; year: number | null; kind: string }>
export type ArtistFact = Readonly<{ type: string | null; area: string | null; begin: number | null; end: number | null; note: string | null }>
export type Neighbor = Readonly<{ strength: number; score: number; rank: number }>
export type Context = Readonly<{
  links: ReadonlyMap<string, readonly Link[]>
  songAlbums: ReadonlyMap<string, readonly AlbumFact[]>
  artists: ReadonlyMap<string, ArtistFact>
  /** Fraction of all tagged MusicBrainz artists carrying the tag. */
  tagReach: ReadonlyMap<string, number>
}>
export type Similarity = Readonly<{ version: string; algorithm: string; near: ReadonlyMap<string, ReadonlyMap<string, Neighbor>> }>

type LinkRow = [LinkKind, string, string, string | null, number, number, number, string | null, string | null, string | null, number | null, number | null]
export type ContextRows = {
  links: LinkRow[]
  songAlbums: [string, [string, string, string, string | null, string][]][]
  artists: [string, string | null, string | null, number | null, number | null, string | null][]
  tagReach: { total: number; artists: [string, number][] }
}
export type SimilarityRows = { version: string; algorithm: string; edges: [string, string, number, number, number][] }

export function decodeContext(rows: ContextRows): Context {
  const links = new Map<string, Link[]>()
  const attach = (key: string, link: Link) => {
    const list = links.get(key)
    if (list) list.push(link)
    else links.set(key, [link])
  }
  for (const [kind, from, to, via, reach, a, b, x, y, roles, begin, end] of rows.links) {
    const link: Link = { kind, from, to, via, reach, songs: [a, b], examples: [x, y], roles, begin, end }
    attach(from, link)
    attach(to, link)
  }
  return {
    links,
    songAlbums: new Map(rows.songAlbums.map(([family, albums]) => [family, albums.map(([group, title, credit, year, kind]) =>
      ({ group, title, credit, year: year ? Number(year) : null, kind }))])),
    artists: new Map(rows.artists.map(([key, type, area, begin, end, note]) => [key, { type, area, begin, end, note }])),
    tagReach: new Map(rows.tagReach.artists.map(([tag, n]) => [tag, n / rows.tagReach.total])),
  }
}

export function decodeSimilarity(rows: SimilarityRows): Similarity {
  const near = new Map<string, Map<string, Neighbor>>()
  for (const [a, b, score, rank, strength] of rows.edges) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const list = near.get(x) ?? new Map<string, Neighbor>()
      list.set(y, { score, rank, strength })
      near.set(x, list)
    }
  }
  return { version: rows.version, algorithm: rows.algorithm, near }
}

/** Fictional facts for the demo. Every person, band and connection here is invented. */
export function demoContext(tracks: readonly { recordingId: string; albumId: string }[],
  albums: readonly { id: string; name: string; artistId: string }[], artists: readonly { id: string; name: string }[]): Context {
  const names = new Map(artists.map(a => [a.id, a.name]))
  const years = [2011, 2014, 2017, 2019, 2012, 2016, 2020, 2009]
  const facts = new Map(albums.map((a, i) => [a.id, [a.id, a.name, names.get(a.artistId)!, String(years[i % years.length]), 'Album'] as
    [string, string, string, string, string]]))
  return decodeContext({
    links: [
      ['shared-member', 'hollow-pier', 'night-ferry', 'Tessa Maro', 2, 0, 0, null, null, null, 2013, null],
      ['member', 'ana-calloway', 'velvet-coast', null, 1, 0, 0, null, null, null, 2008, 2016],
      ['produced', 'field-index', 'twin-circuit', 'Jonah Pell', 1, 0, 4, null, 'Phantom Current', null, null, null],
      ['shared-played', 'lower-concourse', 'sable-cinema', 'Ida Fenn', 3, 3, 2, 'Balcony Ticket', 'Projection Dust', 'cello', null, null],
    ],
    songAlbums: tracks.map(t => [t.recordingId, [facts.get(t.albumId)!]]),
    artists: artists.map(a => [a.id, a.id === 'ana-calloway' ? 'Person' : 'Group', null, null, null, null]),
    tagReach: { total: 1000, artists: [['dream pop', 6], ['slowcore', 2], ['folk', 60], ['ambient', 50], ['electronic', 90],
      ['indie pop', 40], ['singer-songwriter', 45], ['synth-pop', 12], ['chamber pop', 5], ['folk pop', 8], ['soundtrack', 30],
      ['jazz', 90], ['jazz-funk', 6], ['indie folk', 9]] },
  })
}
export const demoSimilarity = () => decodeSimilarity({
  version: 'fictional-1', algorithm: 'fictional',
  edges: [['low-tide-assembly', 'soft-meridian', 412, 2, 0.71], ['glass-orchard', 'low-tide-assembly', 268, 4, 0.52],
    ['juniper-static', 'copper-alphabet', 350, 3, 0.6]],
})
