import { createHash } from 'node:crypto'
import type { Artist, Album, Recording, Track, Observation, Original } from '../domain/model.ts'
import type { Resolution } from './contracts.ts'

import { fold } from '../domain/names.ts'
const id = (kind: string, ...fields: string[]) =>
  kind + createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 24)
function mbid(value?: string) {
  return value && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : undefined
}
type Names = Omit<Original, 'timestamp'>
interface Entry {
  names: Names
  artistKey: string
  title: string
  album: string
  trackId?: string
  identity?: Observation['identity']
}
class Index {
  ids = new Map<string, Set<string>>()
  add(key: string, value?: string) {
    if (!value) return
    if (!this.ids.has(key)) this.ids.set(key, new Set())
    this.ids.get(key)!.add(value)
  }
  unique(key: string) {
    const set = this.ids.get(key)
    return set?.size === 1 ? set.values().next().value : undefined
  }
  conflict(key: string) {
    return (this.ids.get(key)?.size ?? 0) > 1
  }
}

// Resolve one listener at a time so that adding someone else's history cannot change their catalog.
export function resolveCatalog(rows: readonly Observation[], scope: string): Resolution {
  const entries = new Map<string, Entry>()
  const artistIds = new Index(),
    albumsByTitle = new Index(),
    releaseIds = new Index()
  const spotifyIds = new Index(),
    recordingIds = new Index()
  const keys = rows.map(({ original: n }) => {
    if (!n || !n.artist?.trim() || !n.title?.trim() || n.media === 'episode') return null
    const key = JSON.stringify([
      n.artist,
      n.title,
      n.album,
      n.spotifyUri,
      n.artistMbid,
      n.albumMbid,
      n.recordingMbid,
    ])
    let entry = entries.get(key)
    if (!entry) {
      const names = {
        ...n,
        artistMbid: mbid(n.artistMbid),
        albumMbid: mbid(n.albumMbid),
        recordingMbid: mbid(n.recordingMbid),
        spotifyUri:
          n.spotifyUri && /^spotify:track:[a-zA-Z0-9]+$/.test(n.spotifyUri) ? n.spotifyUri : undefined,
      }
      entry = { names, artistKey: fold(n.artist), title: fold(n.title), album: fold(n.album) }
      entries.set(key, entry)
      artistIds.add(entry.artistKey, names.artistMbid)
    }
    return entry
  })
  const artists = new Map<string, Artist>(),
    albums = new Map<string, Album>()
  const recordings = new Map<string, Recording>(),
    tracks = new Map<string, Track>()
  const counts: Record<string, number> = { identifier: 0, text: 0, ambiguous: 0, unmatched: 0 }
  for (const entry of entries.values()) {
    const n = entry.names
    const mb = n.artistMbid ?? artistIds.unique(entry.artistKey)
    if (!mb && artistIds.conflict(entry.artistKey)) entry.identity = 'ambiguous'
    const artistId = id('a', scope, mb ? 'mb:' + mb : 'name:' + entry.artistKey)
    if (!artists.has(artistId))
      artists.set(artistId, { id: artistId, name: n.artist!, identifiers: { musicbrainz: mb } })
    entry.artistKey = artistId
    const group = JSON.stringify([artistId, entry.title])
    albumsByTitle.add(group, entry.album)
    releaseIds.add(JSON.stringify([artistId, entry.album]), n.albumMbid)
    spotifyIds.add(group, n.spotifyUri)
    recordingIds.add(group, n.recordingMbid)
  }
  for (const entry of entries.values()) {
    const { names: n, artistKey: artistId, title } = entry
    const group = JSON.stringify([artistId, title])
    const album = entry.album || albumsByTitle.unique(group) || ''
    const albumGroup = JSON.stringify([artistId, album])
    const release = n.albumMbid ?? releaseIds.unique(albumGroup)
    const albumId = id('l', artistId, release ? 'mb:' + release : 'name:' + album)
    if (!albums.has(albumId) || n.album)
      albums.set(albumId, {
        id: albumId,
        artistId,
        name: n.album || albums.get(albumId)?.name || album || 'Unknown album',
        identifiers: { musicbrainz: release },
      })
    const conflict =
      spotifyIds.conflict(group) || recordingIds.conflict(group) || releaseIds.conflict(albumGroup)
    const uncertain = conflict || albumsByTitle.conflict(group) || entry.identity === 'ambiguous'
    const spotify = n.spotifyUri ?? (uncertain ? undefined : spotifyIds.unique(group))
    const mb = n.recordingMbid ?? (uncertain ? undefined : recordingIds.unique(group))
    // A provider ID can bridge title variants. Never arbitrarily choose among multiple IDs by name.
    const recordingId = id(
      'r',
      artistId,
      spotify ? 'uri:' + spotify : mb ? 'mb:' + mb : 'text:' + JSON.stringify([title, albumId]),
    )
    const trackId = id('t', albumId, recordingId)
    const identifiers = { spotify, musicbrainz: mb }
    if (!recordings.has(recordingId))
      recordings.set(recordingId, { id: recordingId, artistId, name: n.title!, identifiers })
    if (!tracks.has(trackId))
      tracks.set(trackId, { id: trackId, artistId, recordingId, albumId, name: n.title!, identifiers })
    entry.trackId = trackId
    entry.identity = uncertain ? 'ambiguous' : n.spotifyUri || n.recordingMbid ? 'identifier' : 'text'
  }
  const observations = rows.map((row, i) => {
    const entry = keys[i]
    const identity = entry?.identity ?? 'unmatched'
    counts[identity]++
    return { ...row, trackId: entry?.trackId ?? null, identity }
  })
  return {
    artists: [...artists.values()],
    albums: [...albums.values()],
    recordings: [...recordings.values()],
    tracks: [...tracks.values()],
    observations,
    counts,
  }
}
