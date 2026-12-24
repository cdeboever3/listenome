import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import type { History } from '../src/domain/model.ts'
import { artworkImageName } from '../src/data/local-history.ts'

const mbidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const mbid = (value: unknown) => typeof value === 'string' && mbidPattern.test(value) ? value.toLowerCase() : undefined

export type AlbumIdentity = { title: string; artist: string; release?: string; artistMbid?: string }
export type LocalCatalogHint = {
  identity: AlbumIdentity
  snapshotId?: string
  resolutionStatus: 'verified'
  confidence: 'canonical-id' | 'exact-title-and-credit'
  matchMethod: string
  matchScope: 'exact_release' | 'release_group'
  releaseGroupMbid: string
  releaseMbid?: string
  releaseStatus?: string | null
  caa?: {
    snapshotId?: string
    checkedAgainstLocalDump: boolean
    approvalVerifiedLocally?: boolean
    metadataLicenseSpdx?: string
    metadataLicenseUrl?: string
    hasOfficialFront: boolean
    exactReleaseHasOfficialFront?: boolean
    representativeOfficialReleaseMbid?: string
    officialFrontReleaseMbids: string[]
  }
}
export type ArtworkRecord = {
  identity: AlbumIdentity
  matchStatus: 'matched' | 'unresolved' | 'ambiguous'
  artworkStatus: 'available' | 'missing' | 'unchecked'
  confidence?: 'canonical-id' | 'exact-title-and-credit'
  resolutionSource?: 'musicbrainz-api' | 'local-catalog'
  artworkEvidence?: 'cover-art-archive-api' | 'local-caa-dump'
  artworkCatalogSnapshotId?: string
  artworkMetadataLicenseSpdx?: string
  reason?: 'missing-identity' | 'no-exact-match' | 'multiple-or-truncated' | 'provider-error'
  releaseGroupMbid?: string
  releaseMbid?: string
  releaseStatus?: string | null
  matchCheckedAt?: string
  artworkPolicy?: number
  artworkSelection?: 'release-group' | 'official-release'
  artworkReleaseMbid?: string
  attributionUrl?: string
  file?: string
  approvedFront?: boolean
  thumbnailUrl?: string
  checkedAt: string
}

export const representativeArtworkPolicy = 2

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
type Release = Group & {
  status?: string; date?: string; 'release-group'?: { id?: string }
  'cover-art-archive'?: { front?: boolean }
}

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
    const release = await releaseDetails(identity.release, request, true)
    if (!release || !sameRelease(identity, release)) return { reason: 'no-exact-match' }
    return {
      matchStatus: 'matched', confidence: 'canonical-id', releaseMbid: identity.release,
      releaseGroupMbid: mbid(release['release-group']?.id), releaseStatus: release.status ?? null,
    }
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

export function matchingCatalogHint(identity: AlbumIdentity, hint?: LocalCatalogHint) {
  if (!hint?.identity || !mbid(hint.releaseGroupMbid)) return undefined
  // Reject any hint that is not explicitly verified (excludes conflicting/ambiguous/probable records).
  if (hint.resolutionStatus !== 'verified') return undefined
  const prev = hint.identity
  if (identity.title !== prev.title || identity.artist !== prev.artist ||
      identity.release !== prev.release || identity.artistMbid !== prev.artistMbid) return undefined
  if (hint.confidence !== 'canonical-id' && hint.confidence !== 'exact-title-and-credit') return undefined
  return hint
}

export function isArtworkPath(file: string) {
  const filename = file.startsWith('images/') ? file.slice('images/'.length) : ''
  return artworkImageName.exec(filename)?.[0] === filename
}

async function optionalJson<T>(url: URL, request: Request): Promise<T | undefined> {
  const response = await request(url, 'application/json')
  if (response.status === 404) {
    await response.body?.cancel()
    return
  }
  return JSON.parse((await boundedBody(response, 2_000_000)).toString()) as T
}

async function releaseDetails(id: string, request: Request, checkCredit = false) {
  const includes = checkCredit ? 'artist-credits+release-groups' : 'release-groups'
  const row = await optionalJson<Release>(new URL(
    'https://musicbrainz.org/ws/2/release/' + id + '?inc=' + includes + '&fmt=json',
  ), request)
  if (row && mbid(row.id) !== id) throw Error('Unexpected MusicBrainz release')
  return row
}

type ArchiveImage = {
  front?: boolean; back?: boolean; approved?: boolean; types?: string[];
  comment?: string; thumbnails?: Record<string, string>
}

function frontCover(image: ArchiveImage) {
  if (image.approved !== true || image.back === true || !image.thumbnails?.['250']) return false
  const types = image.types?.map(type => type.toLowerCase()) ?? []
  if (types.some(type => type !== 'front') || (!image.front && !types.includes('front'))) return false
  // Type tags are the primary signal. Use explicit descriptions of other
  // objects as an extra guard for mislabeled photos and scans.
  return !/\b(?:promotional|promo|booklet|liner notes|back cover|disc face|disc label|uncropped|(?:photo|photograph|scan) of (?:the )?(?:cd|disc|vinyl|record|cassette)\b)\b/i
    .test(image.comment ?? '')
}

async function archiveListing(resource: 'release-group' | 'release', id: string, request: Request) {
  const data = await optionalJson<{ release: string; images: ArchiveImage[] }>(
    new URL('https://coverartarchive.org/' + resource + '/' + id), request,
  )
  if (!data) return
  if (!Array.isArray(data.images) || typeof data.release !== 'string') throw Error('Invalid archive listing')
  const release = new URL(data.release)
  const source = release.hostname === 'musicbrainz.org' && release.pathname.startsWith('/release/')
    ? mbid(release.pathname.slice('/release/'.length)) : undefined
  if (!source || (resource === 'release' && source !== id)) throw Error('Unexpected archive release')
  const covers = data.images.filter(frontCover).sort((a, b) => Number(b.front === true) - Number(a.front === true))
  return { source, covers }
}

async function officialReleases(group: string, request: Request) {
  const url = new URL('https://musicbrainz.org/ws/2/release')
  url.search = new URLSearchParams({ 'release-group': group, status: 'official', limit: '25', fmt: 'json' }).toString()
  const data = await optionalJson<{ releases: Release[] }>(url, request)
  if (!data) return []
  if (!Array.isArray(data.releases)) throw Error('Invalid release browse results')
  return data.releases.filter(row => mbid(row.id) && row.status === 'Official' && row['cover-art-archive']?.front !== false)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.id!.localeCompare(b.id!))
    .map(row => mbid(row.id)!)
}

async function downloadCover(
  listing: NonNullable<Awaited<ReturnType<typeof archiveListing>>>,
  selection: NonNullable<ArtworkRecord['artworkSelection']>,
  request: Request,
) {
  for (const cover of listing.covers.slice(0, 2)) {
    const thumb = cover.thumbnails!['250']
    const image = await request(new URL(thumb), 'image/jpeg,image/png,image/webp')
    if (image.status === 404) {
      await image.body?.cancel()
      continue
    }
    const bytes = await boundedBody(image, 2_000_000)
    const mime = image.headers.get('Content-Type')?.split(';')[0]
    const extension =
      mime === 'image/jpeg' && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'jpg' :
      mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png' :
      mime === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : undefined
    if (!extension) throw Error('Invalid artwork image')
    const contentId = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const file = 'images/' + listing.source + '-' + contentId + '.' + extension
    return { source: listing.source, selection, thumb, bytes, file }
  }
}

async function selectArtwork(record: ArtworkRecord, request: Request, hint?: LocalCatalogHint) {
  const { releaseGroupMbid: group, releaseMbid: release } = record

  async function fromRelease(id: string, selection: NonNullable<ArtworkRecord['artworkSelection']> = 'official-release') {
    const listing = await archiveListing('release', id, request)
    if (listing) return downloadCover(listing, selection, request)
  }

  // When verified local Cover Art Archive dump metadata is available:
  // 1) Representative official release -> 2) Exact verified official release -> 3) Up to 3 other official releases.
  // Online CAA listing approval verification is always retained.
  if (hint?.caa?.checkedAgainstLocalDump && group && hint.releaseGroupMbid === group) {
    if (!hint.caa.hasOfficialFront) return { localMiss: true as const }
    const rep = mbid(hint.caa.representativeOfficialReleaseMbid)
    if (rep) {
      const image = await fromRelease(rep, 'release-group')
      if (image) return image
    }
    if (release && record.releaseStatus === 'Official' && release !== rep &&
        (hint.caa.exactReleaseHasOfficialFront !== false)) {
      const image = await fromRelease(release, 'official-release')
      if (image) return image
    }
    const localOfficial = (hint.caa.officialFrontReleaseMbids ?? [])
      .map(mbid)
      .filter((id): id is string => !!id && id !== rep && id !== release)
    for (const id of [...new Set(localOfficial)].slice(0, 3)) {
      const image = await fromRelease(id, 'official-release')
      if (image) return image
    }
    return undefined
  }

  if (group) {
    const representative = await archiveListing('release-group', group, request)
    if (representative?.covers.length) {
      const source = representative.source === release
        ? { status: record.releaseStatus, 'release-group': { id: group } }
        : await releaseDetails(representative.source, request)
      if (source?.status === 'Official' && mbid(source['release-group']?.id) === group) {
        const image = await downloadCover(representative, 'release-group', request)
        if (image) return image
      }
    }
  }

  if (release && record.releaseStatus === 'Official') {
    const image = await fromRelease(release)
    if (image) return image
  }
  if (!group) return
  const releases = await officialReleases(group, request)
  for (const id of [...new Set(releases)].filter(id => id !== release).slice(0, 3)) {
    const image = await fromRelease(id)
    if (image) return image
  }
}

export async function enrichAlbum(
  identity: AlbumIdentity,
  request: Request,
  store: (file: string, data: Buffer) => Promise<void>,
  previous?: ArtworkRecord,
  catalogHint?: LocalCatalogHint,
): Promise<ArtworkRecord> {
  const checkedAt = new Date().toISOString()
  let record: ArtworkRecord = { identity, matchStatus: 'unresolved', artworkStatus: 'unchecked', checkedAt }
  let writing = false
  const hint = matchingCatalogHint(identity, catalogHint)
  try {
    if (previous?.matchStatus === 'matched') {
      const { confidence, releaseGroupMbid, releaseStatus, matchCheckedAt, resolutionSource } = previous
      // Legacy group-search records used releaseMbid for the image source.
      const releaseMbid = confidence === 'canonical-id' ? mbid(previous.releaseMbid ?? identity.release) : undefined
      record = {
        ...record,
        matchStatus: 'matched',
        confidence,
        resolutionSource: resolutionSource ?? (hint ? 'local-catalog' : 'musicbrainz-api'),
        releaseMbid,
        releaseGroupMbid: releaseGroupMbid ?? hint?.releaseGroupMbid,
        releaseStatus: releaseStatus !== undefined ? releaseStatus : hint?.releaseStatus,
        matchCheckedAt: matchCheckedAt ?? previous.checkedAt,
      }
      if (releaseMbid && (record.releaseStatus === undefined || !record.releaseGroupMbid)) {
        const details = await releaseDetails(releaseMbid, request)
        record.releaseGroupMbid ??= mbid(details?.['release-group']?.id)
        record.releaseStatus = details?.status ?? null
      }
    } else if (hint) {
      record = {
        ...record,
        matchStatus: 'matched',
        confidence: hint.confidence,
        resolutionSource: 'local-catalog',
        releaseMbid: hint.matchScope === 'exact_release' ? mbid(hint.releaseMbid ?? identity.release) : undefined,
        releaseGroupMbid: mbid(hint.releaseGroupMbid),
        releaseStatus: hint.releaseStatus ?? null,
        matchCheckedAt: checkedAt,
      }
    } else {
      record = { ...record, ...await resolveAlbum(identity, request) }
      if (record.matchStatus !== 'matched') return record
      record.resolutionSource = 'musicbrainz-api'
      record.matchCheckedAt = checkedAt
    }
    const result = await selectArtwork(record, request, hint)
    if (!result || 'localMiss' in result) {
      const isLocalMiss = !!(result && 'localMiss' in result)
      return {
        ...record,
        artworkStatus: 'missing',
        artworkPolicy: representativeArtworkPolicy,
        artworkEvidence: isLocalMiss ? 'local-caa-dump' : 'cover-art-archive-api',
        ...(isLocalMiss && (hint?.caa?.snapshotId ?? hint?.snapshotId)
          ? { artworkCatalogSnapshotId: hint?.caa?.snapshotId ?? hint?.snapshotId }
          : {}),
        ...(isLocalMiss && hint?.caa?.metadataLicenseSpdx
          ? { artworkMetadataLicenseSpdx: hint.caa.metadataLicenseSpdx }
          : {}),
      }
    }
    writing = true
    await store(result.file, result.bytes)
    return {
      ...record,
      artworkStatus: 'available',
      artworkPolicy: representativeArtworkPolicy,
      artworkEvidence: 'cover-art-archive-api',
      ...(hint?.caa?.metadataLicenseSpdx ? { artworkMetadataLicenseSpdx: hint.caa.metadataLicenseSpdx } : {}),
      artworkSelection: result.selection,
      artworkReleaseMbid: result.source,
      file: result.file,
      approvedFront: true,
      thumbnailUrl: result.thumb,
      attributionUrl: 'https://musicbrainz.org/release/' + result.source + '/cover-art',
    }
  } catch (error) {
    if (writing || error instanceof ProviderCooldown) throw error
    return { ...record, reason: 'provider-error' }
  }
}
