import { createHash, randomInt, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { restore } from '../src/data/snapshot.ts'
import {
  artworkFetcher, cachedRecord, enrichAlbum, hasAlbumIdentity, isArtworkPath, matchingCatalogHint,
  prioritizeEditorialAlbums, priorityAlbums, ProviderCooldown, representativeArtworkPolicy,
  reuseReleaseGroupCover,
} from './artwork-enrichment.ts'
import type { ArtworkRecord, FetcherTelemetry, LocalCatalogHint, PriorityReason } from './artwork-enrichment.ts'
import { output } from './files.ts'

const cacheDir = join(output, 'artwork')
const manifest = join(cacheDir, 'artwork.json')
const estimatedThumbKiB = 24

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

type LoadedHints = {
  snapshotId?: string
  catalogFingerprint?: string
  generationId?: string
  sourceHistorySha256?: string
  albums: Record<string, LocalCatalogHint>
}

async function loadHints(path: string, expectedHistorySha256?: string): Promise<LoadedHints> {
  try {
    if (!(await lstat(path)).isFile()) return { albums: Object.create(null) }
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (data.version !== 2 || !data.albums || typeof data.albums !== 'object' || Array.isArray(data.albums)) {
      throw Error('Invalid local catalog hints manifest')
    }
    const hintHistorySha = typeof data.sourceHistorySha256 === 'string' ? data.sourceHistorySha256 : undefined
    if (expectedHistorySha256 && hintHistorySha && hintHistorySha !== expectedHistorySha256) {
      throw Error('Local catalog hints do not match active history.listenome.gz')
    }
    return {
      snapshotId: typeof data.snapshotId === 'string' ? data.snapshotId : undefined,
      catalogFingerprint: typeof data.catalogFingerprint === 'string' ? data.catalogFingerprint : undefined,
      generationId: typeof data.generationId === 'string' ? data.generationId : undefined,
      sourceHistorySha256: hintHistorySha,
      albums: Object.assign(Object.create(null), data.albums),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { albums: Object.create(null) }
  }
}

async function hasValidCoverFile(record?: ArtworkRecord) {
  if (!record || record.artworkStatus !== 'available' || !record.file || !isArtworkPath(record.file)) return false
  return lstat(join(cacheDir, record.file)).then(info => info.isFile() && info.size > 0 && info.size <= 2_000_000, () => false)
}

async function ready(record?: ArtworkRecord, activeSnapshotId?: string, hint?: LocalCatalogHint) {
  if (!record || record.reason === 'provider-error') return false
  if (hint) {
    // Upgrade stale unresolved/ambiguous entries or mismatched release groups using the newer verified hint.
    if (record.matchStatus !== 'matched') return false
    if (record.releaseGroupMbid && record.releaseGroupMbid !== hint.releaseGroupMbid) return false
  }
  if (record.artworkStatus === 'missing') {
    if (record.artworkEvidence === 'local-caa-dump' &&
        activeSnapshotId && record.artworkCatalogSnapshotId &&
        record.artworkCatalogSnapshotId !== activeSnapshotId) {
      // Invalidate snapshot-specific negative evidence when a newer catalog snapshot is loaded.
      return false
    }
    if (hint) {
      // Re-evaluate legacy policy-1 misses or pre-catalog API misses when local CAA confirms an official front exists.
      if (record.artworkPolicy !== representativeArtworkPolicy) return false
      if (record.artworkEvidence !== 'local-caa-dump' &&
          record.resolutionSource !== 'local-catalog' &&
          hint.caa?.checkedAgainstLocalDump && hint.caa.hasOfficialFront) {
        return false
      }
    }
    return true
  }
  if (record.artworkStatus !== 'available') return record.matchStatus !== 'matched'
  return hasValidCoverFile(record)
}

async function main() {
  const startedAt = performance.now()
  const { values } = parseArgs({ options: {
    online: { type: 'boolean' }, limit: { type: 'string', default: '25' },
    preview: { type: 'boolean' }, refresh: { type: 'boolean' }, help: { type: 'boolean' },
    'refresh-artwork': { type: 'boolean' },
    listener: { type: 'string' }, 'release-ids-only': { type: 'boolean' },
    'catalog-hints': { type: 'string' }, 'no-catalog-hints': { type: 'boolean' },
    'hints-only': { type: 'boolean' },
    priority: { type: 'string', default: 'volume' },
  } })
  if (values.help) {
    console.log('npm run artwork -- [--preview | --online] [--limit 25] [--listener 1] [--release-ids-only] [--hints-only] [--priority volume|editorial] [--refresh-artwork] [--refresh] [--catalog-hints <path>]')
    return
  }
  const limit = Number(values.limit)
  const refreshArtwork = values['refresh-artwork']
  const hintsOnly = Boolean(values['hints-only'])
  if (!/^\d+$/.test(values.limit) || limit < 1 || limit > 10000) throw Error('Choose a limit from 1 to 10000')
  if (values.online && values.preview) throw Error('Choose preview or online')
  if (values.priority !== 'volume' && values.priority !== 'editorial') throw Error('Choose priority volume or editorial')
  if ((values.online || values.preview) && await realpath(output) !== output) throw Error('Use a physical private sibling directory')

  const historyCompressed = await readFile(join(output, 'history.listenome.gz'))
  const historySha256 = createHash('sha256').update(historyCompressed).digest('hex')
  const history = restore(JSON.parse(gunzipSync(historyCompressed).toString()))
  const listener = values.listener === undefined ? undefined : history.listeners[Number(values.listener) - 1]
  if (values.listener !== undefined && (!/^\d+$/.test(values.listener) || !listener)) {
    throw Error('Choose a listener by its position in the prepared history')
  }
  const albums = values.priority === 'editorial'
    ? prioritizeEditorialAlbums(history, listener?.id)
    : priorityAlbums(listener
      ? { ...history, events: history.events.filter(event => event.listenerId === listener.id) }
      : history).map(a => ({ ...a, score: a.count, reasons: ['volume'] as PriorityReason[] }))

  const scopedEvents = listener
    ? history.events.filter(event => event.listenerId === listener.id)
    : history.events
  const totalQualifyingPlays = scopedEvents.reduce((sum, event) => sum + (event.qualifies ? 1 : 0), 0)
  const totalNamedPlays = albums.reduce((sum, album) => sum + (hasAlbumIdentity(album.identity) ? album.count : 0), 0)

  const lock = join(cacheDir, '.enrichment.lock')
  if (values.online) {
    await mkdir(cacheDir, { mode: 0o700, recursive: true })
    if (await realpath(cacheDir) !== cacheDir) throw Error('Unsafe cache path')
    await writeFile(lock, '', { flag: 'wx', mode: 0o600 })
  }
  try {
    const cache = await loadCache()
    const hints = values['catalog-hints'] && !values['no-catalog-hints']
      ? await loadHints(values['catalog-hints'], historySha256)
      : { albums: Object.create(null) as Record<string, LocalCatalogHint> }
    const hasHints = Object.keys(hints.albums).length > 0

    // Index already-cached valid policy-2 covers by releaseGroupMbid for 0-request local reuse.
    const cachedByReleaseGroup = new Map<string, ArtworkRecord>()
    for (const entry of Object.values(cache)) {
      if (entry?.matchStatus === 'matched' && entry.artworkStatus === 'available' &&
          entry.approvedFront === true && entry.artworkPolicy === representativeArtworkPolicy &&
          entry.releaseGroupMbid && await hasValidCoverFile(entry)) {
        cachedByReleaseGroup.set(entry.releaseGroupMbid, entry)
      }
    }

    // Measure baseline listening-weighted coverage before any online/cache-reuse updates.
    let availablePlaysBefore = 0
    let availableAlbumsBefore = 0
    for (const album of albums) {
      if (!hasAlbumIdentity(album.identity)) continue
      const record = cachedRecord(album.identity, cache[album.id])
      if (record?.matchStatus === 'matched' && record.artworkStatus === 'available' &&
          record.approvedFront === true && await hasValidCoverFile(record)) {
        availableAlbumsBefore++
        availablePlaysBefore += album.count
      }
    }

    const canonicalReleases = albums.filter(album => album.identity.release).length
    const coverage = { albums: albums.length, canonicalReleases, matched: 0, ambiguous: 0, unresolved: 0, missingIdentity: 0, unattempted: 0 }
    const artwork = { available: 0, missing: 0, unchecked: 0 }
    const localCatalog = {
      snapshotId: hints.snapshotId ?? null,
      generationId: hints.generationId ?? null,
      historyMatched: hints.sourceHistorySha256 ? hints.sourceHistorySha256 === historySha256 : null,
      matchedInScope: 0,
      caaOfficialFrontAvailable: 0,
      caaConfirmedMissing: 0,
    }

    type QueueEntry = {
      primary: typeof albums[number]
      siblings: typeof albums[number][]
      releaseGroupMbid?: string
      localMissOnly: boolean
    }
    const candidates: QueueEntry[] = []
    const queuedByRg = new Map<string, QueueEntry>()
    const rgCacheReuseQueue: { album: typeof albums[number]; hint: LocalCatalogHint; donor: ArtworkRecord }[] = []
    const localMissQueue: { album: typeof albums[number]; hint: LocalCatalogHint }[] = []

    for (const album of albums) {
      const hint = matchingCatalogHint(album.identity, hints.albums[album.id])
      if (hint) {
        localCatalog.matchedInScope++
        if (hint.caa?.checkedAgainstLocalDump) {
          if (hint.caa.hasOfficialFront) localCatalog.caaOfficialFrontAvailable++
          else localCatalog.caaConfirmedMissing++
        }
      }
      if (!hasAlbumIdentity(album.identity)) continue
      if (values['release-ids-only'] && !album.identity.release) continue
      if (hintsOnly && !hint) continue

      const record = cachedRecord(album.identity, cache[album.id])
      if (refreshArtwork && record?.matchStatus !== 'matched') continue

      const needsWork = (refreshArtwork && record?.artworkPolicy !== representativeArtworkPolicy) ||
        values.refresh || !await ready(record, hints.snapshotId, hint)
      if (!needsWork) continue

      // Deduplicate via already-cached release-group cover (0 network requests!) when not explicitly forcing --refresh.
      if (hint && !values.refresh && !refreshArtwork) {
        const donor = cachedByReleaseGroup.get(hint.releaseGroupMbid)
        if (donor) {
          rgCacheReuseQueue.push({ album, hint, donor })
          continue
        }
      }

      // If this album shares a release group already queued in this batch, attach as a 0-request sibling.
      if (hint && !values.refresh && !refreshArtwork && queuedByRg.has(hint.releaseGroupMbid)) {
        queuedByRg.get(hint.releaseGroupMbid)!.siblings.push(album)
        continue
      }

      // Local-CAA-confirmed misses take 0 network requests; in --hints-only mode record them separately without consuming cover budget.
      const isLocalMiss = Boolean(hint?.caa?.checkedAgainstLocalDump && !hint.caa.hasOfficialFront)
      if (isLocalMiss && hintsOnly) {
        localMissQueue.push({ album, hint: hint! })
        continue
      }

      if (candidates.length >= limit) continue
      const entry: QueueEntry = {
        primary: album,
        siblings: [],
        releaseGroupMbid: hint?.releaseGroupMbid,
        localMissOnly: isLocalMiss,
      }
      candidates.push(entry)
      if (hint) queuedByRg.set(hint.releaseGroupMbid, entry)
    }

    const plannedAlbumsFlat = candidates.flatMap(entry => [entry.primary, ...entry.siblings])
    const priorityReasons: Record<PriorityReason, number> = {
      volume: 0, 'spotlight-profile': 0, 'on-this-day': 0, 'historical-period': 0,
    }
    for (const entry of candidates) {
      for (const reason of entry.primary.reasons) priorityReasons[reason]++
    }
    const networkCandidates = candidates.filter(entry => !entry.localMissOnly)
    const mbFallbackCandidates = networkCandidates.filter(entry => !matchingCatalogHint(entry.primary.identity, hints.albums[entry.primary.id]))
    const expectedRequestsEstimate =
      (networkCandidates.length - mbFallbackCandidates.length) * 2 +
      mbFallbackCandidates.length * 4
    const providerDestinations = networkCandidates.length === 0 ? [] : [
      ...(mbFallbackCandidates.length > 0 ? ['musicbrainz.org'] : []),
      'coverartarchive.org',
      '*.archive.org',
    ]
    const dryRun = {
      uniqueCoversPlanned: networkCandidates.length,
      localAlbumsCoveredByPlan: plannedAlbumsFlat.length + rgCacheReuseQueue.length,
      existingValidCoversInScope: availableAlbumsBefore,
      rgCacheHitsAvailable: rgCacheReuseQueue.length,
      localCaaConfirmedMissingInQueue: localMissQueue.length + candidates.filter(e => e.localMissOnly).length,
      expectedRequestsEstimate,
      estimatedStorageKiB: networkCandidates.length * estimatedThumbKiB,
      providerDestinations,
      priorityBreakdown: priorityReasons,
      projectedAdditionalPlays: [...plannedAlbumsFlat, ...rgCacheReuseQueue.map(x => x.album)]
        .reduce((sum, a) => sum + a.count, 0),
    }

    if (values.preview) {
      // Let the owner review the exact proposed scope without logging names.
      const identities = candidates.map(({ primary }) => primary.identity)
      const file = refreshArtwork ? 'artwork-refresh-preview.json' : 'artwork-preview.json'
      await atomicWrite(join(output, file), JSON.stringify(identities, null, 2) + '\n')
    }

    let errors = 0
    let deferred = false
    let coversRetrieved = 0
    let rgCacheHitsApplied = 0
    let localCaaConfirmedMissing = 0
    let apiMissingOrIneligible = 0
    let totalImageBytes = 0
    const telemetry: FetcherTelemetry = { totalRequests: 0, requestsByHost: {}, retries: 0 }

    if (values.online) {
      // 1) Apply 0-request local release-group cache reuses first.
      for (const { album, hint, donor } of rgCacheReuseQueue) {
        const reused = reuseReleaseGroupCover(album.identity, hint, donor)
        if (reused) {
          cache[album.id] = reused
          rgCacheHitsApplied++
        }
      }
      // 2) Record 0-request local-CAA-confirmed misses when running --hints-only.
      const noopRequest = artworkFetcher('Listenome/0.1.0 (https://github.com/cdeboever3/listenome)')
      for (const { album, hint } of localMissQueue) {
        const previous = cachedRecord(album.identity, cache[album.id])
        const rec = await enrichAlbum(album.identity, noopRequest, async () => {
          throw Error('Unexpected write for local CAA miss')
        }, previous, hint)
        cache[album.id] = rec
        if (rec.artworkStatus === 'missing' && rec.artworkEvidence === 'local-caa-dump') {
          localCaaConfirmedMissing++
        }
      }
      if (rgCacheHitsApplied > 0 || localCaaConfirmedMissing > 0) {
        await atomicWrite(manifest, JSON.stringify({ version: 1, albums: cache }) + '\n')
      }

      // 3) Select using local priority score, but randomize order to avoid revealing listening rank.
      for (let index = candidates.length - 1; index > 0; index--) {
        const other = randomInt(index + 1)
        const entry = candidates[index]
        candidates[index] = candidates[other]
        candidates[other] = entry
      }

      const request = artworkFetcher(
        'Listenome/0.1.0 (https://github.com/cdeboever3/listenome)',
        fetch,
        undefined,
        telemetry,
      )
      for (const entry of candidates) {
        const { id, identity } = entry.primary
        const previous = cachedRecord(identity, cache[id])
        const hint = matchingCatalogHint(identity, hints.albums[id])
        let writtenBytes = 0
        const record = await enrichAlbum(identity, request, async (file, bytes) => {
          const path = join(cacheDir, file)
          const directory = dirname(path)
          await mkdir(directory, { recursive: true, mode: 0o700 })
          if (await realpath(directory) !== directory) throw Error('Unsafe images directory')
          await atomicWrite(path, bytes)
          writtenBytes = bytes.length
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
            // Keep the current valid cover and remember metadata learned before the failure.
            cache[id] = {
              ...previous,
              releaseGroupMbid: record.releaseGroupMbid ?? previous.releaseGroupMbid,
              releaseStatus: record.releaseStatus ?? previous.releaseStatus,
            }
            await atomicWrite(manifest, JSON.stringify({ version: 1, albums: cache }) + '\n')
            continue
          }
        } else if (record.artworkStatus === 'available') {
          coversRetrieved++
          totalImageBytes += writtenBytes
          if (record.releaseGroupMbid) cachedByReleaseGroup.set(record.releaseGroupMbid, record)
          // Propagate freshly fetched representative cover to any duplicate-RG siblings in this batch.
          for (const sibling of entry.siblings) {
            const sibHint = matchingCatalogHint(sibling.identity, hints.albums[sibling.id])
            const reused = sibHint && reuseReleaseGroupCover(sibling.identity, sibHint, record)
            if (reused) {
              cache[sibling.id] = reused
              rgCacheHitsApplied++
            }
          }
        } else if (record.artworkStatus === 'missing') {
          if (record.artworkEvidence === 'local-caa-dump') localCaaConfirmedMissing++
          else apiMissingOrIneligible++
        }
        cache[id] = record
        await atomicWrite(manifest, JSON.stringify({ version: 1, albums: cache }) + '\n')
      }
    }

    let availablePlaysAfter = 0
    for (const { id, identity, count } of albums) {
      if (!hasAlbumIdentity(identity)) {
        coverage.missingIdentity++
        artwork.unchecked++
        continue
      }
      const record = cachedRecord(identity, cache[id])
      coverage[record?.matchStatus ?? 'unattempted']++
      if (record?.artworkStatus === 'available' && await hasValidCoverFile(record)) {
        artwork.available++
        availablePlaysAfter += count
      } else if (record?.artworkStatus === 'missing') {
        artwork.missing++
      } else {
        artwork.unchecked++
      }
    }

    const elapsedMs = Math.round(performance.now() - startedAt)
    const pct = (n: number, d: number) => d ? Number(((100 * n) / d).toFixed(2)) : 0
    const benchmark = {
      elapsedMs,
      totalRequests: telemetry.totalRequests,
      requestsByHost: telemetry.requestsByHost,
      retries: telemetry.retries,
      coversRetrieved,
      rgCacheHitsApplied,
      localCaaConfirmedMissing,
      apiMissingOrIneligible,
      providerErrors: errors,
      requestsPerSuccessfulCover: coversRetrieved ? Number((telemetry.totalRequests / coversRetrieved).toFixed(2)) : null,
      totalImageBytes,
      avgImageBytes: coversRetrieved ? Math.round(totalImageBytes / coversRetrieved) : null,
      listeningWeightedCoverage: {
        totalQualifyingPlays,
        totalNamedAlbumPlays: totalNamedPlays,
        beforeAlbums: availableAlbumsBefore,
        beforePlays: availablePlaysBefore,
        beforeAllPlaysPct: pct(availablePlaysBefore, totalQualifyingPlays),
        beforeNamedPlaysPct: pct(availablePlaysBefore, totalNamedPlays),
        afterAlbums: artwork.available,
        afterPlays: availablePlaysAfter,
        afterAllPlaysPct: pct(availablePlaysAfter, totalQualifyingPlays),
        afterNamedPlaysPct: pct(availablePlaysAfter, totalNamedPlays),
      },
    }

    console.log(JSON.stringify({
      mode: values.online ? 'online' : 'offline',
      priority: values.priority,
      hintsOnly,
      hasHints,
      planned: candidates.length,
      errors,
      deferred,
      coverage,
      artwork,
      localCatalog,
      dryRun,
      ...(values.online ? { benchmark } : {}),
    }, null, 2))
    if (errors || deferred) process.exitCode = 1
  } finally {
    if (values.online) await unlink(lock)
  }
}

await main().catch(error => {
  // Do not print provider URLs, private paths, record names or response bodies.
  const code = (error as NodeJS.ErrnoException).code
  const msg = error instanceof Error ? error.message : ''
  const message = code === 'EEXIST' ? 'Another artwork enrichment run holds the cache lock' :
    code === 'ENOENT' ? 'Prepared private history snapshot is required' :
    msg.includes('do not match active history') ? msg :
    'Artwork enrichment failed. Check arguments and local cache permissions.'
  console.error(message)
  process.exitCode = 1
})
