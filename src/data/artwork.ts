import { artworkImageName, localArtworkRoute, maxArtworkManifestBytes } from './local-history.ts'

// Eligible artwork is embedded demo art or comes from the private loopback cache.
export interface Artwork {
  image: string
  source: string
  releaseId: string
  confidence: 'verified-id' | 'reviewed' | 'exact-title-and-credit'
  rights: string
  attributionUrl?: string
}
export interface ArtworkProvider {
  lookup(albumId: string): Artwork | undefined
}

export const offline: ArtworkProvider = { lookup: () => undefined }

export function localArtwork(records: ReadonlyMap<string, Artwork>): ArtworkProvider {
  return {
    lookup(id) {
      const record = records.get(id)
      if (record?.rights && record.source && record.releaseId &&
        /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(record.image)) return record
    },
  }
}

const groupPrefix = 'release-group:'
export const groupArtworkId = (releaseGroupMbid: string) => groupPrefix + releaseGroupMbid

function cachedCover(entry: Record<string, unknown> | null): Artwork | undefined {
  if (entry?.matchStatus !== 'matched' || entry.artworkStatus !== 'available' || entry.approvedFront !== true ||
    (entry.confidence !== 'canonical-id' && entry.confidence !== 'exact-title-and-credit') ||
    typeof entry.file !== 'string' || !entry.file.startsWith('images/')) return
  const filename = entry.file.slice('images/'.length)
  const image = artworkImageName.exec(filename)
  const source = entry.artworkReleaseMbid ?? entry.releaseMbid
  if (!image || image[0] !== filename || source !== image[1]) return
  const attributionUrl = 'https://musicbrainz.org/release/' + image[1] + '/cover-art'
  if (entry.attributionUrl !== attributionUrl) return
  return {
    image: localArtworkRoute + '/' + filename,
    source: 'Cover Art Archive',
    releaseId: image[1],
    confidence: entry.confidence === 'canonical-id' ? 'verified-id' : 'exact-title-and-credit',
    rights: 'Rights remain with the copyright holder',
    attributionUrl,
  }
}

export function cachedArtwork(manifest: unknown, albums: readonly { id: string }[]): ArtworkProvider {
  if (!manifest || typeof manifest !== 'object' || !('version' in manifest) || manifest.version !== 1 ||
    !('albums' in manifest) || !manifest.albums || typeof manifest.albums !== 'object' ||
    Array.isArray(manifest.albums)) return offline
  const index = manifest.albums as Record<string, unknown>
  const cache = new Map<string, Artwork>()
  const own = (id: string) => Object.hasOwn(index, id) ? index[id] as Record<string, unknown> | null : null
  for (const { id } of albums) {
    const art = cachedCover(own(id))
    if (art) cache.set(id, art)
  }
  // Covers for suggested albums that nobody here has played. The key must agree with the record.
  for (const id of Object.keys(index)) if (id.startsWith(groupPrefix)) {
    const entry = own(id), art = cachedCover(entry)
    if (art && id === groupArtworkId(String(entry!.releaseGroupMbid))) cache.set(id, art)
  }
  return { lookup: (id) => cache.get(id) }
}

export async function readDevelopmentArtwork(albums: readonly { id: string }[]): Promise<ArtworkProvider> {
  try {
    const response = await fetch(localArtworkRoute, {
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    })
    const size = Number(response.headers.get('Content-Length'))
    if (response.status !== 200 || !size || size > maxArtworkManifestBytes) {
      await response.body?.cancel()
      return offline
    }
    return cachedArtwork(await response.json(), albums)
  } catch {
    return offline
  }
}

// Original demo sleeves for fictional releases only.
export function demoArtwork(albums: readonly { id: string }[]) {
  const cache = new Map<string, Artwork>()
  const hues = ['#246260', '#d7533c', '#405189', '#924330', '#5b4b73']
  albums.forEach(({ id }, i) => {
    if (i % 9 === 8) return
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <rect width="200" height="200" fill="${hues[i % hues.length]}"/>
      <g transform="rotate(${i * 35 - 15} 100 100)">
        <circle cx="125" cy="65" r="47" fill="#ffbc63"/>
        ${Array.from({length: 16}, (_, j) =>
          `<path d="M-60 ${55+j*8} Q65 ${j*11} 105 ${95+j*8} T260 ${60+j*9}" fill="none" stroke="#ffefce" stroke-width="4"/>`).join('')}
      </g></svg>`
    cache.set(id, { image: 'data:image/svg+xml;base64,' + btoa(svg),
      source: 'Listenome demo', releaseId: id, confidence: 'verified-id', rights: 'Original synthetic illustration' })
  })
  return localArtwork(cache)
}
