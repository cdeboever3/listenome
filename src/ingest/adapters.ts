import { createHash } from 'node:crypto'
import type { Duration, ImportBatch, Observation, Original } from '../domain/model.ts'
import type { ImportResult, InputDocument } from './contracts.ts'

type JsonObject = Record<string, unknown>
type SpotifyFormat = 'spotify-standard' | 'spotify-extended'
type ListeningDocument = { format: ImportBatch['format']; pages: unknown[][] }
type Provenance = Pick<Observation, 'id' | 'importId' | 'accountId' | 'locator'>
type Rejection = 'invalid-json' | 'invalid-row' | 'invalid-timestamp' | 'invalid-duration' | 'now-playing'

const decoder = new TextDecoder('utf-8', { fatal: true })
const parserVersion = '1'
const playbackReasons = new Set([
  'appload',
  'backbtn',
  'clickrow',
  'endplay',
  'fwdbtn',
  'logout',
  'playbtn',
  'popup',
  'remote',
  'trackdone',
  'trackerror',
  'unexpected-exit',
  'unexpected-exit-while-paused',
  'unknown',
  'uriopen',
])

function object(value: unknown): JsonObject | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as JsonObject
  }
}

function nonblank(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value
}

function spotifyFormat(row: JsonObject): SpotifyFormat | undefined {
  if (
    ('ts' in row && 'ms_played' in row) ||
    'master_metadata_track_name' in row ||
    'master_metadata_album_artist_name' in row ||
    'master_metadata_album_album_name' in row ||
    'spotify_track_uri' in row ||
    'spotify_episode_uri' in row ||
    'episode_name' in row ||
    'episode_show_name' in row
  ) {
    return 'spotify-extended'
  }
  if (
    ('endTime' in row && ('msPlayed' in row || 'artistName' in row || 'trackName' in row)) ||
    ('msPlayed' in row && ('artistName' in row || 'trackName' in row))
  ) {
    return 'spotify-standard'
  }
}

function spotifyDocument(value: unknown): ListeningDocument | undefined {
  if (!Array.isArray(value)) return
  let standard = 0
  let extended = 0
  for (const candidate of value) {
    const row = object(candidate)
    if (!row) continue
    const format = spotifyFormat(row)
    if (format === 'spotify-standard') standard++
    if (format === 'spotify-extended') extended++
  }
  if (standard === 0 && extended === 0) return
  return { format: standard > extended ? 'spotify-standard' : 'spotify-extended', pages: [value] }
}

function looksLikeScrobble(value: unknown): boolean {
  const row = object(value)
  if (!row) return false
  const date = object(row.date)
  const attributes = object(row['@attr'])
  const artist = object(row.artist)
  return Boolean(
    (date && 'uts' in date) ||
    (attributes && 'nowplaying' in attributes) ||
    ('name' in row && artist && ('#text' in artist || 'mbid' in artist)),
  )
}

function lastfmDocument(value: unknown): ListeningDocument | undefined {
  const pending = [{ value, recentTracks: false }]
  const pages: unknown[][] = []
  while (pending.length > 0) {
    const entry = pending.pop()!
    if (Array.isArray(entry.value)) {
      for (let index = entry.value.length - 1; index >= 0; index--) {
        pending.push({ value: entry.value[index], recentTracks: entry.recentTracks })
      }
      continue
    }
    const page = object(entry.value)
    if (!page) continue
    const track = page.track
    const trackPage = Array.isArray(track) && (entry.recentTracks || track.some(looksLikeScrobble))
    if (trackPage) pages.push(track)
    const fields = Object.entries(page)
    for (let index = fields.length - 1; index >= 0; index--) {
      const [key, child] = fields[index]
      if (key === '@attr' || (key === 'track' && trackPage)) continue
      if (typeof child === 'object' && child !== null) {
        pending.push({ value: child, recentTracks: key === 'recenttracks' })
      }
    }
  }
  if (pages.length > 0) return { format: 'lastfm-pages', pages }
}

function validUtcDate(iso: string): number | null {
  const milliseconds = Date.parse(iso)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== iso) return null
  return milliseconds
}

function spotifyTime(timestamp: string, format: SpotifyFormat): number | null {
  if (format === 'spotify-standard') {
    const matches = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(timestamp)
    return matches ? validUtcDate(`${matches[1]}T${matches[2]}:00.000Z`) : null
  }
  const matches = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(timestamp)
  return matches ? validUtcDate(`${matches[1]}.${(matches[2] ?? '').padEnd(3, '0')}Z`) : null
}

function spotifyDuration(value: unknown): Duration | null {
  if (value === undefined || value === null) return { kind: 'unknown' }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return { kind: 'observed', ms: value }
  }
  return null
}

function spotifyPlatform(value: unknown): string | undefined {
  const platform = nonblank(value)?.trim().toLowerCase()
  if (!platform) return
  if (/^(ios|iphone|ipad)\b/.test(platform)) return 'ios'
  if (/^(androidtv|android tv|apple tv|smart tv|tv)\b/.test(platform)) return 'tv'
  if (/^android\b/.test(platform)) return 'android'
  if (/^windows\b/.test(platform)) return 'windows'
  if (/^(macos|osx|os x|mac os)\b/.test(platform)) return 'macos'
  if (/^linux\b/.test(platform)) return 'linux'
  if (/^(web|webplayer|web_player|browser)\b/.test(platform)) return 'web'
  if (/^(playstation|xbox)\b/.test(platform)) return 'console'
  if (/^(sonos|alexa|chromecast)\b/.test(platform)) return 'connected-device'
  return 'other'
}

function playbackReason(value: unknown): string | undefined {
  if (typeof value === 'string' && playbackReasons.has(value)) return value
}

function spotifyContext(row: JsonObject): Observation['context'] {
  const platform = spotifyPlatform(row.platform)
  const startReason = playbackReason(row.reason_start)
  const endReason = playbackReason(row.reason_end)
  const shuffle = typeof row.shuffle === 'boolean' ? row.shuffle : undefined
  const skipped = typeof row.skipped === 'boolean' ? row.skipped : undefined
  if (platform || startReason || endReason || shuffle !== undefined || skipped !== undefined) {
    return { platform, startReason, endReason, shuffle, skipped }
  }
}

function spotifyOriginal(row: JsonObject, timestamp: string, format: SpotifyFormat): Original {
  if (format === 'spotify-standard') {
    const artist = nonblank(row.artistName)
    const title = nonblank(row.trackName)
    return { timestamp, artist, title, media: artist || title ? 'music' : 'unknown' }
  }

  const episode = nonblank(row.episode_name)
  const episodeShow = nonblank(row.episode_show_name)
  const episodeUri = nonblank(row.spotify_episode_uri)
  if (episode || episodeShow || episodeUri) {
    return { timestamp, title: episode, episodeShow, spotifyUri: episodeUri, media: 'episode' }
  }

  const artist = nonblank(row.master_metadata_album_artist_name)
  const album = nonblank(row.master_metadata_album_album_name)
  const title = nonblank(row.master_metadata_track_name)
  const spotifyUri = nonblank(row.spotify_track_uri)
  return { timestamp, artist, album, title, spotifyUri, media: title || spotifyUri ? 'music' : 'unknown' }
}

function spotifyObservation(
  row: JsonObject,
  format: SpotifyFormat,
  provenance: Provenance,
): Observation | Rejection {
  if (spotifyFormat(row) !== format) return 'invalid-row'
  const standard = format === 'spotify-standard'
  const timestamp = nonblank(standard ? row.endTime : row.ts)
  if (!timestamp) return 'invalid-timestamp'
  const atMs = spotifyTime(timestamp, format)
  if (atMs === null || atMs < 0 || atMs > 4_102_444_800_000) return 'invalid-timestamp'
  const duration = spotifyDuration(standard ? row.msPlayed : row.ms_played)
  if (!duration) return 'invalid-duration'

  return {
    ...provenance,
    atMs,
    kind: 'playback',
    timestamp: 'end',
    precision: standard ? 'minute' : 'second',
    trackId: null,
    duration,
    original: spotifyOriginal(row, timestamp, format),
    context: standard ? undefined : spotifyContext(row),
  }
}

function lastfmObservation(row: JsonObject, provenance: Provenance): Observation | Rejection {
  const nowPlaying = object(row['@attr'])?.nowplaying
  if (nowPlaying === 'true' || nowPlaying === '1' || nowPlaying === true || nowPlaying === 1) {
    return 'now-playing'
  }
  const date = object(row.date)
  const timestamp = date?.uts
  if (typeof timestamp !== 'string' || !/^-?\d+$/.test(timestamp)) return 'invalid-timestamp'
  const atMs = Number(timestamp) * 1_000
  if (!Number.isSafeInteger(atMs) || atMs < 0 || atMs > 4_102_444_800_000) return 'invalid-timestamp'

  const artist = object(row.artist)
  const album = object(row.album)
  const title = nonblank(row.name)
  const reportedDateText = nonblank(date?.['#text'])
  return {
    ...provenance,
    atMs,
    kind: 'scrobble',
    timestamp: 'reported',
    precision: 'second',
    trackId: null,
    duration: { kind: 'unknown' },
    original: {
      timestamp,
      artist: nonblank(artist?.['#text']),
      album: nonblank(album?.['#text']),
      title,
      artistMbid: nonblank(artist?.mbid),
      albumMbid: nonblank(album?.mbid),
      recordingMbid: nonblank(row.mbid),
      media: 'music',
    },
    context: reportedDateText ? { reportedDateText } : undefined,
  }
}

function reject(result: ImportResult, reason: Rejection): void {
  result.rejected[reason] = (result.rejected[reason] ?? 0) + 1
}

export async function importDocuments(
  documents: AsyncIterable<InputDocument> | Iterable<InputDocument>,
): Promise<ImportResult> {
  const result: ImportResult = {
    imports: [],
    observations: [],
    rejected: {},
    ignoredFiles: 0,
    duplicateFiles: 0,
    duplicateRows: 0,
  }
  const seen = new Map<string, { locations: string[]; rows: number }>()

  for await (const { location, account, bytes } of documents) {
    const fingerprint = createHash('sha256').update(bytes).digest('hex')
    const identity = createHash('sha256')
      .update(JSON.stringify([account.id, fingerprint]))
      .digest('hex')
    const importId = `import-${identity}`
    const prior = seen.get(importId)
    if (prior) {
      if (!prior.locations.includes(location)) prior.locations.push(location)
      result.duplicateFiles++
      result.duplicateRows += prior.rows
      continue
    }

    let value: unknown
    try {
      value = JSON.parse(decoder.decode(bytes))
    } catch {
      reject(result, 'invalid-json')
      continue
    }
    const document = account.provider === 'spotify' ? spotifyDocument(value) : lastfmDocument(value)
    if (!document) {
      result.ignoredFiles++
      continue
    }

    const { format, pages } = document
    const before = result.observations.length
    for (const [pageIndex, page] of pages.entries()) {
      for (const [rowIndex, candidate] of page.entries()) {
        const row = object(candidate)
        if (!row) {
          reject(result, 'invalid-row')
          continue
        }
        const locator = format === 'lastfm-pages' ? `page/${pageIndex}/track/${rowIndex}` : `/${rowIndex}`
        const provenance = {
          id: `observation-${identity}:${locator}`,
          importId,
          accountId: account.id,
          locator,
        }
        const observation =
          format === 'lastfm-pages'
            ? lastfmObservation(row, provenance)
            : spotifyObservation(row, format, provenance)
        if (typeof observation === 'string') reject(result, observation)
        else result.observations.push(observation)
      }
    }

    const locations = [location]
    seen.set(importId, { locations, rows: result.observations.length - before })
    result.imports.push({
      id: importId,
      accountId: account.id,
      format,
      version: parserVersion,
      synthetic: false,
      fingerprint,
      locations,
    })
  }
  return result
}
