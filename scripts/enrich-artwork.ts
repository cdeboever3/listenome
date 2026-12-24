import { randomInt, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { restore } from '../src/data/snapshot.ts'
import {
  artworkFetcher, cachedRecord, enrichAlbum, hasAlbumIdentity, isArtworkPath, matchingCatalogHint,
  priorityAlbums, ProviderCooldown, representativeArtworkPolicy,
} from './artwork-enrichment.ts'
import type { ArtworkRecord, LocalCatalogHint } from './artwork-enrichment.ts'
import { output } from './files.ts'

const cacheDir = join(output, 'artwork')
const manifest = join(cacheDir, 'artwork.json')

async function atomicWrite(path: string, data: string | Buffer) {
  const temporary = join(dirname(path), '.' + randomUUID())
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

async function loadCache(): Promise<Record<string, ArtworkRecord>> {
  try {
    if (!(await lstat(manifest)).isFile() || await realpath(cacheDir) !== cacheDir) throw Error('Unsafe cache path')
    const data = JSON.parse(await readFile(manifest, 'utf8'))
    if (data.version !== 1 || !data.albums || typeof data.albums !== 'object' || Array.isArray(data.albums)) {
      throw Error('Invalid cache manifest')
    }
    return Object.assign(Object.create(null), data.albums)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return Object.create(null)
  }
}

async function loadHints(path: string): Promise<{ snapshotId?: string; albums: Record<string, LocalCatalogHint> }> {
  try {
    if (!(await lstat(path)).isFile()) return { albums: Object.create(null) }
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (data.version !== 2 || !data.albums || typeof data.albums !== 'object' || Array.isArray(data.albums)) {
      throw Error('Invalid local catalog hints manifest')
    }
    return {
      snapshotId: typeof data.snapshotId === 'string' ? data.snapshotId : undefined,
      albums: Object.assign(Object.create(null), data.albums),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { albums: Object.create(null) }
  }
}

async function ready(record?: ArtworkRecord, activeSnapshotId?: string) {
  if (!record || record.reason === 'provider-error') return false
  if (record.artworkStatus === 'missing' && record.artworkEvidence === 'local-caa-dump' &&
      activeSnapshotId && record.artworkCatalogSnapshotId &&
      record.artworkCatalogSnapshotId !== activeSnapshotId) {
    // Invalidate snapshot-specific negative evidence when a newer catalog snapshot is loaded.
    return false
  }
  if (record.artworkStatus !== 'available') return record.matchStatus !== 'matched' || record.artworkStatus === 'missing'
  if (!record.file || !isArtworkPath(record.file)) return false
  return lstat(join(cacheDir, record.file)).then(info => info.isFile() && info.size > 0 && info.size <= 2_000_000, () => false)
}

async function main() {
  const { values } = parseArgs({ options: {
    online: { type: 'boolean' }, limit: { type: 'string', default: '25' },
    preview: { type: 'boolean' }, refresh: { type: 'boolean' }, help: { type: 'boolean' },
    'refresh-artwork': { type: 'boolean' },
    listener: { type: 'string' }, 'release-ids-only': { type: 'boolean' },
    'catalog-hints': { type: 'string' }, 'no-catalog-hints': { type: 'boolean' },
  } })
  if (values.help) {
    console.log('npm run artwork -- [--preview | --online] [--limit 25] [--listener 1] [--release-ids-only] [--refresh-artwork] [--refresh] [--catalog-hints <path>]')
    return
  }
  const limit = Number(values.limit)
  const refreshArtwork = values['refresh-artwork']
  if (!/^\d+$/.test(values.limit) || limit < 1 || limit > 1000) throw Error('Choose a limit from 1 to 1000')
  if (values.online && values.preview) throw Error('Choose preview or online')
  if ((values.online || values.preview) && await realpath(output) !== output) throw Error('Use a physical private sibling directory')

  const history = restore(JSON.parse(gunzipSync(await readFile(join(output, 'history.listenome.gz'))).toString()))
  const listener = values.listener === undefined ? undefined : history.listeners[Number(values.listener) - 1]
  if (values.listener !== undefined && (!/^\d+$/.test(values.listener) || !listener)) {
    throw Error('Choose a listener by its position in the prepared history')
  }
  const albums = priorityAlbums(listener
    ? { ...history, events: history.events.filter(event => event.listenerId === listener.id) }
    : history)
  const lock = join(cacheDir, '.enrichment.lock')
  if (values.online) {
    await mkdir(cacheDir, { mode: 0o700, recursive: true })
    if (await realpath(cacheDir) !== cacheDir) throw Error('Unsafe cache path')
    await writeFile(lock, '', { flag: 'wx', mode: 0o600 })
  }
  try {
    const cache = await loadCache()
    // Local catalog hints remain opt-in only (not auto-loaded by default) while artwork
    // cache/refresh edge cases remain deferred past M4.9C.
    const hints = values['catalog-hints'] && !values['no-catalog-hints']
      ? await loadHints(values['catalog-hints'])
      : { albums: Object.create(null) as Record<string, LocalCatalogHint> }
    const canonicalReleases = albums.filter(album => album.identity.release).length
    const coverage = { albums: albums.length, canonicalReleases, matched: 0, ambiguous: 0, unresolved: 0, missingIdentity: 0, unattempted: 0 }
    const artwork = { available: 0, missing: 0, unchecked: 0 }
    const localCatalog = {
      snapshotId: hints.snapshotId ?? null,
      matchedInScope: 0,
      caaOfficialFrontAvailable: 0,
      caaConfirmedMissing: 0,
    }
    const candidates: typeof albums = []
    for (const album of albums) {
      const hint = matchingCatalogHint(album.identity, hints.albums[album.id])
      if (hint) {
        localCatalog.matchedInScope++
        if (hint.caa?.checkedAgainstLocalDump) {
          if (hint.caa.hasOfficialFront) localCatalog.caaOfficialFrontAvailable++
          else localCatalog.caaConfirmedMissing++
        }
      }
      if (candidates.length >= limit) continue
      if (!hasAlbumIdentity(album.identity)) continue
      if (values['release-ids-only'] && !album.identity.release) continue
      const record = cachedRecord(album.identity, cache[album.id])
      if (refreshArtwork && record?.matchStatus !== 'matched') continue
      if (refreshArtwork && record?.artworkPolicy !== representativeArtworkPolicy) {
        candidates.push(album)
        continue
      }
      if (values.refresh || !await ready(record, hints.snapshotId)) candidates.push(album)
    }

    if (values.preview) {
      // Let the owner review the exact proposed scope without logging names.
      const identities = candidates.map(({ identity }) => identity)
      const file = refreshArtwork ? 'artwork-refresh-preview.json' : 'artwork-preview.json'
      await atomicWrite(join(output, file), JSON.stringify(identities, null, 2) + '\n')
    }
    let errors = 0
    let deferred = false
    if (values.online) {
      // Select using local play counts, but avoid revealing rank in request order.
      for (let index = candidates.length - 1; index > 0; index--) {
        const other = randomInt(index + 1)
        const album = candidates[index]
        candidates[index] = candidates[other]
        candidates[other] = album
      }
      const request = artworkFetcher('Listenome/0.1.0 (https://github.com/cdeboever3/listenome)')
      for (const { id, identity } of candidates) {
        const previous = cachedRecord(identity, cache[id])
        const hint = matchingCatalogHint(identity, hints.albums[id])
        const record = await enrichAlbum(identity, request, async (file, bytes) => {
          const path = join(cacheDir, file)
          const directory = dirname(path)
          await mkdir(directory, { recursive: true, mode: 0o700 })
          if (await realpath(directory) !== directory) throw Error('Unsafe images directory')
          await atomicWrite(path, bytes)
        }, values.refresh && !refreshArtwork ? undefined : previous, hint).catch(error => {
          if (error instanceof ProviderCooldown) return undefined
          throw error
        })
        if (!record) {
          deferred = true
          break
        }
        if (record.reason === 'provider-error') {
          errors++
          if (previous && await ready(previous, hints.snapshotId)) {
            // Keep the current cover and remember metadata learned before the failure.
            cache[id] = {
              ...previous,
              releaseGroupMbid: record.releaseGroupMbid ?? previous.releaseGroupMbid,
              releaseStatus: record.releaseStatus ?? previous.releaseStatus,
            }
            await atomicWrite(manifest, JSON.stringify({ version: 1, albums: cache }) + '\n')
            continue
          }
        }
        cache[id] = record
        await atomicWrite(manifest, JSON.stringify({ version: 1, albums: cache }) + '\n')
      }
    }
    for (const { id, identity } of albums) {
      if (!hasAlbumIdentity(identity)) {
        coverage.missingIdentity++
        artwork.unchecked++
        continue
      }
      const record = cachedRecord(identity, cache[id])
      coverage[record?.matchStatus ?? 'unattempted']++
      if (record?.artworkStatus === 'available' && await ready(record, hints.snapshotId)) artwork.available++
      else if (record?.artworkStatus === 'missing') artwork.missing++
      else artwork.unchecked++
    }
    console.log(JSON.stringify({ mode: values.online ? 'online' : 'offline', planned: candidates.length, errors, deferred, coverage, artwork, localCatalog }, null, 2))
    if (errors || deferred) process.exitCode = 1
  } finally {
    if (values.online) await unlink(lock)
  }
}

await main().catch(error => {
  // Do not print provider URLs, private paths, record names or response bodies.
  const code = (error as NodeJS.ErrnoException).code
  const message = code === 'EEXIST' ? 'Another artwork enrichment run holds the cache lock' :
    code === 'ENOENT' ? 'Prepared private history snapshot is required' :
    'Artwork enrichment failed. Check arguments and local cache permissions.'
  console.error(message)
  process.exitCode = 1
})
