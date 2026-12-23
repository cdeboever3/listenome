import { setTimeout as delay } from 'node:timers/promises'
import type { History } from '../src/domain/model.ts'

const mbidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const mbid = (value: unknown) => typeof value === 'string' && mbidPattern.test(value) ? value.toLowerCase() : undefined

export type AlbumIdentity = { title: string; artist: string; release?: string; artistMbid?: string }
export type ArtworkRecord = {
  identity: AlbumIdentity
  matchStatus: 'matched' | 'unresolved' | 'ambiguous'
  artworkStatus: 'available' | 'missing' | 'unchecked'
  confidence?: 'canonical-id' | 'exact-title-and-credit'
  reason?: 'missing-identity' | 'no-exact-match' | 'multiple-or-truncated' | 'provider-error'
  releaseGroupMbid?: string
  releaseMbid?: string
  attributionUrl?: string
  file?: string
  approvedFront?: boolean
  thumbnailUrl?: string
  checkedAt: string
}

type AlbumActivity = Pick<History, 'albums' | 'artists'> & {
  tracks: readonly Pick<History['tracks'][number], 'id' | 'albumId'>[]
  events: readonly Pick<History['events'][number], 'trackId' | 'qualifies'>[]
}

export function priorityAlbums(history: AlbumActivity) {
  const tracks = new Map(history.tracks.map(track => [track.id, track.albumId]))
  const artists = new Map(history.artists.map(artist => [artist.id, artist]))
  const counts = new Map<string, number>()
  for (const event of history.events) {
    if (!event.qualifies || !event.trackId) continue
    const id = tracks.get(event.trackId)
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return history.albums.filter(album => counts.has(album.id)).map(album => {
    const artist = artists.get(album.artistId)
    const identity: AlbumIdentity = {
      title: album.name,
      artist: artist?.name ?? '',
      release: mbid(album.identifiers?.musicbrainz),
      artistMbid: mbid(artist?.identifiers?.musicbrainz),
    }
    return { id: album.id, identity, count: counts.get(album.id)! }
  }).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}

function providerUrl(input: URL) {
  const url = new URL(input)
  // The archive sometimes returns HTTP locations for files that support HTTPS.
  if (url.protocol === 'http:') url.protocol = 'https:'
  const allowedHost = ['musicbrainz.org', 'coverartarchive.org', 'archive.org'].includes(url.hostname) ||
    url.hostname.endsWith('.archive.org')
  if (!allowedHost || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw Error('Invalid provider location')
  }
  return url
}

export class ProviderCooldown extends Error {}

export function artworkFetcher(userAgent: string, fetchImpl = fetch, sleep = delay) {
  let nextRequest = 0
  return async (input: URL, accept: string) => {
    let url = providerUrl(input)
    for (let redirects = 0; redirects <= 5; redirects++) {
      let response: Response | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        await sleep(Math.max(0, nextRequest - Date.now()))
        nextRequest = Date.now() + 1100
        response = await fetchImpl(url, {
          redirect: 'manual', signal: AbortSignal.timeout(20_000),
          headers: { 'User-Agent': userAgent, Accept: accept },
        }).catch(() => undefined)
        if (response && response.status !== 429 && response.status < 500) break
        const retry = response?.headers.get('Retry-After')
        const retryMs = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0
        await response?.body?.cancel()
        if (retryMs > 60_000) throw new ProviderCooldown('Provider asked to defer requests')
        const backoff = Math.max(1100 * (2 ** attempt), retryMs || 0)
        nextRequest = Math.max(nextRequest, Date.now() + backoff)
        if (attempt === 2) throw Error('Provider unavailable')
      }
      if (!response) throw Error('Provider unavailable')
      if (![301, 302, 303, 307, 308].includes(response.status)) return response
      const location = response.headers.get('Location')
      await response.body?.cancel()
      if (!location) throw Error('Invalid provider location')
      url = providerUrl(new URL(location, url))
    }
    throw Error('Too many provider redirects')
  }
}

async function boundedBody(response: Response, max: number) {
  if (!response.ok || !response.body || Number(response.headers.get('Content-Length')) > max) {
    await response.body?.cancel()
    throw Error('Invalid provider response')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.length
      if (total > max) throw Error('Oversize provider response')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
}

const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const phrase = (text: string) => '"' + text.replace(/[\\"]/g, '\\$&') + '"'
type Credit = { name?: string; artist?: { name?: string; id?: string } }
type Group = { id?: string; title?: string; score?: number | string; 'artist-credit'?: Credit[] }

type Request = ReturnType<typeof artworkFetcher>
export function hasAlbumIdentity(identity: AlbumIdentity) {
  return !!identity.release || (
    !!identity.title.trim() && normalize(identity.title) !== 'unknown album' &&
    !!identity.artist.trim() && identity.title.length <= 300 && identity.artist.length <= 300
  )
}

function sameRelease(identity: AlbumIdentity, candidate: Group) {
  const credits = candidate['artist-credit']
  if (!mbid(candidate.id) || !candidate.title || credits?.length !== 1) return false
  if (normalize(identity.title) !== 'unknown album' && normalize(candidate.title) !== normalize(identity.title)) return false
  const credit = credits[0]
  if (identity.artistMbid) return mbid(credit.artist?.id) === identity.artistMbid
  return [credit.name, credit.artist?.name].some(name => name && normalize(name) === normalize(identity.artist))
}

async function resolveAlbum(identity: AlbumIdentity, request: Request): Promise<Partial<ArtworkRecord>> {
  if (identity.release) {
    // A Last.fm tag can point to the wrong edition or a different artist.
    // Check the public ID without transmitting its local title or credit.
    const url = new URL('https://musicbrainz.org/ws/2/release/' + identity.release + '?inc=artist-credits&fmt=json')
    const response = await request(url, 'application/json')
    if (response.status === 404) {
      await response.body?.cancel()
      return { reason: 'no-exact-match' }
    }
    const release = JSON.parse((await boundedBody(response, 2_000_000)).toString()) as Group
    if (mbid(release.id) !== identity.release || !sameRelease(identity, release)) return { reason: 'no-exact-match' }
    return { matchStatus: 'matched', confidence: 'canonical-id', releaseMbid: identity.release }
  }
  if (!hasAlbumIdentity(identity)) {
    return { reason: 'missing-identity' }
  }
  const url = new URL('https://musicbrainz.org/ws/2/release-group')
  const artistQuery = identity.artistMbid ? 'arid:' + identity.artistMbid : 'artist:' + phrase(identity.artist)
  url.search = new URLSearchParams({
    query: 'releasegroup:' + phrase(identity.title) + ' AND ' + artistQuery,
    fmt: 'json', limit: '25',
  }).toString()
  const { count, 'release-groups': groups } = JSON.parse(
    (await boundedBody(await request(url, 'application/json'), 2_000_000)).toString(),
  ) as { count: number; 'release-groups': Group[] }
  if (!Array.isArray(groups) || !Number.isSafeInteger(count) || count < groups.length) throw Error('Invalid search results')
  const exact = groups.filter(group => sameRelease(identity, group))
  if (exact.length > 1 || count > groups.length) {
    return { matchStatus: 'ambiguous', reason: 'multiple-or-truncated' }
  }
  const score = Number(exact[0]?.score)
  if (!Number.isFinite(score) || score < 90 || score > 100) return { reason: 'no-exact-match' }
  return { matchStatus: 'matched', confidence: 'exact-title-and-credit', releaseGroupMbid: mbid(exact[0].id) }
}

export function cachedRecord(identity: AlbumIdentity, record?: ArtworkRecord) {
  if (!record?.identity) return undefined
  const previous = record.identity
  if (identity.title === previous.title && identity.artist === previous.artist &&
      identity.release === previous.release && identity.artistMbid === previous.artistMbid) return record
}

export const imagePath = /^images\/[a-f0-9-]{36}\.(?:jpg|png|webp)$/

export async function enrichAlbum(
  identity: AlbumIdentity,
  request: Request,
  store: (file: string, data: Buffer) => Promise<void>,
  previous?: ArtworkRecord,
): Promise<ArtworkRecord> {
  const checkedAt = new Date().toISOString()
  let record: ArtworkRecord = { identity, matchStatus: 'unresolved', artworkStatus: 'unchecked', checkedAt }
  let writing = false
  try {
    const match = previous?.matchStatus === 'matched' ? previous : await resolveAlbum(identity, request)
    record = { ...record, ...match, identity, artworkStatus: 'unchecked', reason: match.reason, checkedAt }
    if (record.matchStatus !== 'matched') return record
    const resource = record.releaseGroupMbid ? 'release-group/' + mbid(record.releaseGroupMbid) : 'release/' + mbid(record.releaseMbid)
    const response = await request(new URL('https://coverartarchive.org/' + resource), 'application/json')
    if (response.status === 404) {
      await response.body?.cancel()
      return { ...record, artworkStatus: 'missing', reason: undefined }
    }
    const data = JSON.parse((await boundedBody(response, 2_000_000)).toString()) as {
      release: string; images: { front: boolean; approved: boolean; thumbnails?: Record<string, string> }[]
    }
    if (!Array.isArray(data.images) || typeof data.release !== 'string') throw Error('Invalid archive listing')
    const release = new URL(data.release)
    const releaseMbid = release.hostname === 'musicbrainz.org' && release.pathname.startsWith('/release/')
      ? mbid(release.pathname.slice('/release/'.length)) : undefined
    const thumb = data.images.find(image => image.front === true && image.approved === true && image.thumbnails?.['250'])?.thumbnails?.['250']
    if (!thumb) return { ...record, artworkStatus: 'missing', reason: undefined }
    if (!releaseMbid || (!record.releaseGroupMbid && releaseMbid !== record.releaseMbid)) throw Error('Unexpected archive release')
    const image = await request(new URL(thumb), 'image/jpeg,image/png,image/webp')
    if (image.status === 404) {
      await image.body?.cancel()
      return { ...record, artworkStatus: 'missing', reason: undefined }
    }
    const bytes = await boundedBody(image, 2_000_000)
    const mime = image.headers.get('Content-Type')?.split(';')[0]
    const extension =
      mime === 'image/jpeg' && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'jpg' :
      mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png' :
      mime === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : undefined
    if (!extension) throw Error('Invalid artwork image')
    const file = 'images/' + releaseMbid + '.' + extension
    writing = true
    await store(file, bytes)
    return {
      ...record, artworkStatus: 'available', reason: undefined, releaseMbid, file, approvedFront: true, thumbnailUrl: thumb,
      attributionUrl: 'https://musicbrainz.org/release/' + releaseMbid + '/cover-art',
    }
  } catch (error) {
    if (writing || error instanceof ProviderCooldown) throw error
    return { ...record, reason: 'provider-error' }
  }
}
