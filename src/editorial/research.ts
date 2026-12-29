import { blank, type Side, type Interest } from '../analytics/compare.ts'
import type { AlbumStart } from '../analytics/discovery.ts'
import type { Overlay } from '../data/harmonization.ts'
import type { Candidate, Category, Evidence } from '../analytics/discovery.ts'
import { linkStrength, slightLink } from '../analytics/discovery.ts'
import { songTitle } from '../app/discoveryText.ts'
import { fold } from '../domain/names.ts'
import type { CatalogRecord, ReleasedPick, ResearchSource } from './contract.ts'
import { supportFor } from './packet.ts'

/** Studio groups in the projection plus those identified through the artist's own songs.
 * Membership of a song on a record never establishes a play of that edition. */
export function records(side: Side, artist: Interest, overlay: Overlay): AlbumStart[] {
  const context = overlay.context
  if (!context) return []
  const groups = new Map<string, AlbumStart>()
  const add = (fact: AlbumStart['fact']) => {
    const row = groups.get(fact.group) ?? { fact, observed: side.items.album.get(fact.group) ?? null, songs: 0, plays: 0, known: 0 }
    groups.set(fact.group, row)
    return row
  }
  for (const fact of context.artistAlbums.get(artist.key) ?? []) add(fact)
  for (const key of artist.families) {
    const song = side.items.recording.get(key)
    if (song?.artistKey !== artist.key) continue
    for (const fact of context.songAlbums.get(key) ?? []) {
      const group = add(fact)
      group.songs++
      group.plays += song.plays
    }
  }
  return [...groups.values()]
}


export const researchVersion = 1
export const shortText = (s: unknown, length: number) => typeof s === 'string' && s.trim() && s.length <= length && !/[<>]|https?:|\]\(|\p{Cc}/iu.test(s)
export function validSource(x: ResearchSource) {
  if (!x || typeof x.accessed !== 'string' || !shortText(x.title, 140) || !shortText(x.summary, 420) || !['fact', 'criticism'].includes(x.basis) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(x.accessed) || !Number.isFinite(Date.parse(x.accessed)) ||
    new Date(x.accessed).toISOString().slice(0, 10) !== x.accessed ||
    typeof x.url !== 'string' || x.url.length > 600 || !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[^\s?#\\]+$/i.test(x.url)) return false
  return URL.canParse(x.url) && !/[.](local|localhost|internal)$/.test(new URL(x.url).hostname)
}

export function validSources(rows: ResearchSource[]) {
  return Array.isArray(rows) && rows.length > 0 && rows.length <= 4 && rows.every(validSource) &&
    new Set(rows.map(x => x.url)).size === rows.length && rows.some(x => x.basis === 'fact')
}

/** Resolve against one listener and an optional friend, independently of automatic ranking and shortlist limits. */
export function researchCandidate(a: Side, b: Side | null, overlay: Overlay, key: string, group: string, familiar: string[], category: Category, recipientSongs: string[] = [], record?: CatalogRecord): Candidate | null {
  const here = a.items.artist.get(key), library = b ?? a
  if (record && (b || record.artist !== key || record.group !== group || !shortText(record.name, 300) ||
    !shortText(record.title, 300) || !shortText(record.credit, 300) || !['Album', 'EP'].includes(record.kind) ||
    !(record.year === null || Number.isInteger(record.year)))) return null
  const artist = library.items.artist.get(key) ?? (record && blank(key, record.name))
  if (!artist || a.query.listenerId === b?.query.listenerId || a.excludedArtists.has(key) || a.unmatchedNames.has(fold(artist.name)) ||
    !Array.isArray(familiar) || !familiar.length || familiar.length > 4 || new Set(familiar).size !== familiar.length ||
    !['deeper', 'connection', 'outside', 'similar'].includes(category) || (category === 'deeper' && !here)) return null
  const projected = records(library, artist, overlay).find(x => x.fact.group === group)
  const album = projected ?? (record && {
    fact: { ...record, genres: [], seasonal: false, votes: 0, editions: 0 }, observed: a.items.album.get(group) ?? null,
    songs: 0, plays: 0, known: 0,
  })
  if (!album) return null
  const evidence: Evidence[] = []
  for (const id of familiar) {
    const anchor = a.items.artist.get(id)
    if (!anchor || (id === key && (b || category !== 'deeper'))) return null
    // A title match is a lead only. It cannot identify the exact performance or edition.
    // Keep the audit's slight rating even when an interview explains the performance.
    const links = overlay.context?.links.get(key)?.filter(l => (l.from === key ? l.to : l.from) === id && l.kind !== 'guests') ?? []
    const performance = links.find(l => l.kind === 'played' && !l.via && l.to === id && l.examples[1] && recipientSongs.some(k => {
      const song = a.items.recording.get(k)
      return song?.artistKey === id && fold(songTitle(song.name)) === fold(l.examples[1]!)
    }))
    const link = performance ?? links.filter(l => linkStrength(l) >= slightLink).sort((x, y) => linkStrength(y) - linkStrength(x))[0]
    if (link && category === 'connection') evidence.push({ kind: 'link', anchor, link, strength: linkStrength(link), slight: linkStrength(link) < slightLink })
    const neighbor = overlay.similarity?.near.get(key)?.get(id)
    if (neighbor && neighbor.rank <= 100) evidence.push({ kind: 'similarity', anchor, neighbor, strength: neighbor.strength })
  }
  if (category === 'similar' && !evidence.some(e => e.kind === 'similarity')) return null
  if (category === 'connection' && !evidence.some(e => e.kind === 'link')) return null
  return { key, artist, here, albums: [album], songs: [], evidence, category, rank: b ? 1 + [...b.items.artist.values()].filter(x => x.plays > artist.plays).length : 0,
    novelty: here ? 'familiar' : 'new', score: 0 }
}

export function listeningEvidence(a: Side, b: Side | null, artist: string, familiar: string[], friendSong: string | null, recipientSongs: string[]) {
  const song = friendSong && b ? b.items.recording.get(friendSong) : null
  if ((b ? song?.artistKey !== artist : friendSong !== null) || !Array.isArray(recipientSongs) || recipientSongs.length > 4 ||
    new Set(recipientSongs).size !== recipientSongs.length) return null
  const songs = recipientSongs.map(k => a.items.recording.get(k)).filter((x): x is Interest =>
    !!x?.artistKey && (x.artistKey === artist || familiar.includes(x.artistKey)))
  return songs.length === recipientSongs.length ? { song, songs } : null
}

export function restoreResearch(a: Side, b: Side | null, overlay: Overlay, note: ReleasedPick) {
  const r = note.research
  if ((!b && overlay.provenance && !r?.record) || r?.version !== researchVersion || !Array.isArray(r.recipientSongs) || !validSources(r.sources) || note.start?.kind !== 'album' ||
    a.query.view !== 'personal' || (b && b.query.view !== 'personal') || a.verifiedArtists || b?.verifiedArtists) return null
  const item = researchCandidate(a, b, overlay, note.artist, note.start.key, note.familiar, note.category, r.recipientSongs, r.record)
  return item && listeningEvidence(a, b, note.artist, note.familiar, r.friendSong, r.recipientSongs) &&
    item.albums[0].fact.title === note.start.title && (b ? supportFor(item.albums[0]) : 'our_suggestion') === note.start.support ? item : null
}
