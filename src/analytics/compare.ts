import { fold } from '../domain/names.ts'
import type { Level, Overlay, Status } from '../data/harmonization.ts'
import type { History, Query } from '../domain/model.ts'
import type { AlbumFact } from '../data/context.ts'
import type { RankedTrack } from '../domain/report.ts'
import { compareIds } from './events.ts'
import { analyze } from './report.ts'

export type Lens = Level | 'genre'
export type Interest = {
  key: string
  name: string
  credit: string
  localId: string
  plays: number
  ms: number
  share: number | null
  first: string
  last: string
  sleeves: Map<string, { id: string; name: string; plays: number }>
  labels: readonly string[]
  families: Set<string>
  localRecordings?: Set<string>
  titles?: Set<string>
  artistKey?: string | null
}
export type Side = ReturnType<typeof collection>
export type PairRow = { key: string; a?: Interest; b?: Interest }
export type Order = 'shared' | 'left' | 'right' | 'only'
export const levels: Level[] = ['artist', 'recording', 'album']

export function resolveHarmonizedKey(overlay: Overlay, level: Level, id: string, strict = false) {
  const entry = overlay[level].get(id)
  return entry && (entry.status === 'verified' || (!strict && entry.status === 'probable')) ? entry.key : null
}

export function blank(key: string, name: string, credit = '', localId = ''): Interest {
  return { key, name, credit, localId, plays: 0, ms: 0, share: null, first: '', last: '',
    labels: [], families: new Set(), sleeves: new Map() }
}

type Coverage = Partial<Record<Status | 'unidentified' | 'excluded', number>>
const indexes = new WeakMap<History, Map<string, string>>()

/** One independent denominator per listener. A count report retains durationless rows in either mode. */
export function collection(history: History, overlay: Overlay, query: Query, verifiedArtists = false) {
  const report = analyze(history, { ...query, metric: 'count', artistId: null })
  const allMs = report.observedMs + report.estimatedMs
  const total = query.metric === 'count' ? report.count : allMs
  const items: Record<Lens, Map<string, Interest>> = {
    artist: new Map(), recording: new Map(), album: new Map(), genre: new Map(),
  }
  const coverage: Record<Level, Coverage> = { artist: {}, recording: {}, album: {} }
  let recordings = indexes.get(history)
  if (!recordings) {
    recordings = new Map(history.tracks.map(track => [track.id, track.recordingId]))
    indexes.set(history, recordings)
  }
  const resolved = { artist: 0, recording: 0, album: 0 }
  const named = (album: string) => !!album.trim() && album.trim().toLowerCase() !== 'unknown album'
  let namedPlays = 0
  const unmatchedNames = new Set<string>()
  const excludedArtists = new Set<string>()
  function add(level: Level, local: string, row: RankedTrack) {
    const entry = overlay[level].get(local)
    const missing = level === 'album' && (!named(row.album) || entry?.status === 'missing_source_album')
    const key = missing ? null : resolveHarmonizedKey(overlay, level, local, level === 'artist' && verifiedArtists)
    const status = missing ? 'missing_source_album' : !key && entry?.status === 'probable' ? 'excluded' : entry?.status ?? 'unresolved'
    const counts = coverage[level]
    counts[status] = (counts[status] ?? 0) + row.count
    if (!key) return
    resolved[level] += row.count
    let item = items[level].get(key)
    if (!item) {
      // Tracks arrive in descending play order with ID ties. Keep an actual local profile for drill-down.
      item = level === 'artist' ? blank(key, row.artistName, '', local)
        : level === 'album' ? blank(key, row.album, row.artistName, local)
        : blank(key, row.name, row.artistName, row.id)
      if (level === 'artist') item.labels = overlay.genres.get(key) ?? []
      items[level].set(key, item)
    } else if (query.metric === 'duration' && !item.ms && row.observedMs + row.estimatedMs > 0) {
      item.localId = level === 'recording' ? row.id : local
      item.name = level === 'artist' ? row.artistName : level === 'album' ? row.album : row.name
    }
    item.plays += row.count
    item.ms += row.estimatedMs + row.observedMs
    if (!item.first || row.firstDate < item.first) item.first = row.firstDate
    if (row.lastDate > item.last) item.last = row.lastDate
    if (named(row.album) && overlay.album.get(row.albumId)?.status !== 'missing_source_album') {
      const sleeve = item.sleeves.get(row.albumId) ?? { id: row.albumId, name: row.album, plays: 0 }
      sleeve.plays += row.count
      item.sleeves.set(row.albumId, sleeve)
    }
    return item
  }
  for (const row of report.tracks) {
    const artist = add('artist', row.artistId, row)
    const recording = add('recording', recordings.get(row.id)!, row)
    add('album', row.albumId, row)
    if (artist) {
      const locals = artist.localRecordings ??= new Set()
      locals.add(recordings.get(row.id)!)
      const titles = artist.titles ??= new Set()
      titles.add(fold(row.name))
    } else unmatchedNames.add(fold(row.artistName))
    if (!artist && verifiedArtists) {
      const key = resolveHarmonizedKey(overlay, 'artist', row.artistId)
      if (key) excludedArtists.add(key)
    }
    if (recording) {
      if (artist) artist.families.add(recording.key)
      if (recording.artistKey === undefined) recording.artistKey = artist?.key ?? null
      else if (recording.artistKey !== artist?.key) recording.artistKey = null
    }
    if (named(row.album) && overlay.album.get(row.albumId)?.status !== 'missing_source_album') namedPlays += row.count
  }
  for (const level of levels) coverage[level].unidentified = report.unknownTrackValue
  let tagged = 0, taggedMs = 0
  for (const artist of items.artist.values()) {
    if (!artist.labels.length) continue
    tagged += artist.plays
    taggedMs += artist.ms
    for (const label of artist.labels) {
      const genre = items.genre.get(label) ?? blank(label, label)
      genre.plays += artist.plays / artist.labels.length
      genre.ms += artist.ms / artist.labels.length
      items.genre.set(label, genre)
    }
  }
  for (const map of Object.values(items)) {
    for (const item of map.values()) {
      const value = query.metric === 'count' ? item.plays : item.ms
      item.share = total && value ? value / total : null
    }
  }
  const active = report.days.filter(day => day.value)
  const accounts = history.accounts.filter(a => a.listenerId === query.listenerId)
  return {
    query, items, verifiedArtists, excludedArtists, unmatchedNames, total, plays: report.count, namedPlays, coverage, resolved, tagged, taggedMs,
    providers: [...new Set(accounts.map(a => a.provider))],
    measured: report.observedMs, estimated: report.estimatedMs, missing: report.unknownDurationCount,
    first: active[0]?.key ?? '', last: active.at(-1)?.key ?? '', activeDays: active.length,
    unknownDays: report.days.filter(d => d.coverage === 'unknown').length,
    quietDays: report.days.filter(d => d.coverage === 'observed' && !d.value).length,
    partialDays: report.days.filter(d => d.coverage === 'partial').length,
  }
}

export function computePairwiseCoverageContext(a: Side, b: Side) {
  const first = a.first > b.first ? a.first : b.first
  const last = a.last < b.last ? a.last : b.last
  const overlap = a.first && b.first && first <= last ? { first, last } : null
  function shared(level: Lens) {
    let count = 0
    for (const key of a.items[level].keys()) if (b.items[level].has(key)) count++
    return count
  }
  return { overlap, artist: shared('artist'), recording: shared('recording'), album: shared('album'), genre: shared('genre') }
}

export function compareRows(a: Side, b: Side, level: Lens, order: Order): PairRow[] {
  if (!a.total || !b.total || (level === 'album' && (!a.namedPlays || !b.namedPlays))) return []
  const rows = []
  const left = a.items[level], right = b.items[level]
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const x = left.get(key), y = right.get(key)
    // Presence and usable duration are separate. Never display unknown duration as zero.
    const l = x?.share ?? 0, r = y?.share ?? 0
    const score = order === 'shared' ? Math.min(l, r) : order === 'only' ? (x && y ? 0 : l + r)
      : (x && !l) || (y && !r) ? 0 : order === 'left' ? l - r : r - l
    if (score > 0) rows.push({ key, a: x, b: y, score })
  }
  return rows.sort((x, y) => y.score - x.score || compareIds(x.key, y.key))
}

export type SharedSong = { key: string; a: Interest; b: Interest; others: number }
export type AlbumRow = { fact: AlbumFact; songs: SharedSong[]; score: number }

/**
 * Albums and EPs that contain songs both listeners played. The reference catalog supplies the album.
 * Nobody is said to have played it, so rows carry song evidence and never a play total for the album.
 */
export function albumsWithSharedSongs(a: Side, b: Side, overlay: Overlay): AlbumRow[] {
  const rows = new Map<string, AlbumRow>()
  for (const [key, x] of a.items.recording) {
    const y = b.items.recording.get(key)
    // Place each song on its earliest official album. `others` counts the remaining possibilities.
    const [fact, ...others] = overlay.context?.songAlbums.get(key) ?? []
    if (!y || !fact) continue
    const row = rows.get(fact.group) ?? { fact, songs: [], score: 0 }
    row.songs.push({ key, a: x, b: y, others: others.length })
    row.score += Math.min(x.share ?? 0, y.share ?? 0)
    rows.set(fact.group, row)
  }
  const strength = (s: SharedSong) => Math.min(s.a.share ?? 0, s.b.share ?? 0)
  for (const row of rows.values()) row.songs.sort((x, y) => strength(y) - strength(x) || compareIds(x.key, y.key))
  return [...rows.values()].sort((x, y) => y.score - x.score || y.songs.length - x.songs.length || compareIds(x.fact.group, y.fact.group))
}
