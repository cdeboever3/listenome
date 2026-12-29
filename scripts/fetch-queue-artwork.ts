// Fetches covers for suggested albums listed by artwork-queue.ts. Offline unless --online, which needs approval.
// Contacts only the Cover Art Archive. The local catalog picks the release. Never log names or IDs.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { groupArtworkId } from '../src/data/artwork.ts'
import { hasValidCoverFile, loadCache, lockCache, saveCache, shuffle, storeCover, userAgent } from './artwork-cache.ts'
import { artworkFetcher, enrichAlbum, ProviderCooldown } from './artwork-enrichment.ts'
import type { AlbumIdentity, FetcherTelemetry, LocalCatalogHint } from './artwork-enrichment.ts'
import { current } from './editorial.ts'
import { output } from './files.ts'

type Queue = { release_id?: string; source_history_sha256: string; albums: { release_group_mbid: string; title: string; credit: string; lead: number; shelf: number }[] }

async function main() {
  const { values } = parseArgs({ options: { online: { type: 'boolean' }, reserve: { type: 'boolean' }, published: { type: 'string' }, research: { type: 'string' }, approve: { type: 'string' } } })
  if (values.research !== undefined && !/^[a-z0-9-]{1,48}$/.test(values.research)) throw Error('Invalid research session')
  if (values.published !== undefined && (!/^[0-9a-f]{64}$/.test(values.published) || values.research || values.reserve))
    throw Error('Use only the published queue digest')
  const file = values.published ? join('recommendations', 'queues', values.published + '.json') : values.research ? join('recommendations', 'research', values.research, 'covers.json') : 'discovery-artwork-queue.json'
  const bytes = readFileSync(join(output, file))
  if ((values.research || values.published) && values.online && createHash('sha256').update(bytes).digest('hex') !== values.approve)
    throw Error('The cover list needs approval of this exact file')
  const queue = JSON.parse(bytes.toString()) as Queue
  if (values.published && (createHash('sha256').update(bytes).digest('hex') !== values.published ||
    !queue.release_id || queue.release_id !== current(join(output, 'recommendations'))?.release_id))
    throw Error('The cover list does not match the current release')
  if (values.research && queue.albums.length > 5) throw Error('Expected a small research queue')
  const history = createHash('sha256').update(readFileSync(join(output, 'history.listenome.gz'))).digest('hex')
  if (queue.source_history_sha256 !== history) throw Error('The cover list is out of date. Run artwork-queue.ts again')
  // Reserve albums are only candidates a curator might choose, so they need their own flag.
  const rows = queue.albums.filter(x => values.reserve || x.lead || x.shelf)
  const evidence = JSON.parse(execFileSync(process.env.LISTENOME_PYTHON || 'python', ['-m', 'catalog.covers'], {
    input: JSON.stringify(rows.map(x => x.release_group_mbid)), maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'],
  }).toString()) as Record<string, NonNullable<LocalCatalogHint['caa']>>

  const unlock = values.online ? await lockCache() : undefined
  try {
    const cache = await loadCache(), wanted: typeof rows = []
    let ready = 0, without = 0
    for (const row of rows) {
      if (await hasValidCoverFile(cache[groupArtworkId(row.release_group_mbid)])) ready++
      else if (!evidence[row.release_group_mbid]?.hasOfficialFront) without++
      else wanted.push(row)
    }
    const telemetry: FetcherTelemetry = { totalRequests: 0, requestsByHost: {}, retries: 0 }
    const result = { listed: rows.length, ready, withoutOfficialFront: without, planned: wanted.length, fetched: 0, missing: 0, errors: 0, deferred: false }
    if (values.online) {
      shuffle(wanted)
      const request = artworkFetcher(userAgent, fetch, undefined, telemetry)
      for (const row of wanted) {
        const group = row.release_group_mbid, caa = evidence[group]
        const identity: AlbumIdentity = { title: row.title, artist: row.credit }
        const record = await enrichAlbum(identity, request, storeCover, undefined, {
          identity, snapshotId: caa.snapshotId, resolutionStatus: 'verified', confidence: 'canonical-id',
          matchMethod: 'discovery-release-group', matchScope: 'release_group', releaseGroupMbid: group, caa,
        }).catch(error => {
          if (error instanceof ProviderCooldown) return undefined
          throw error
        })
        if (!record) {
          result.deferred = true
          break
        }
        if (record.reason === 'provider-error') {
          result.errors++
          continue
        }
        result[record.artworkStatus === 'available' ? 'fetched' : 'missing']++
        cache[groupArtworkId(group)] = record
        await saveCache(cache)
      }
    }
    console.log(JSON.stringify({ mode: values.online ? 'online' : 'offline', ...result, ...telemetry }, null, 2))
    if (result.errors || result.deferred) process.exitCode = 1
  } finally {
    await unlock?.()
  }
}

await main().catch(error => {
  const message = error instanceof Error ? error.message : ''
  console.error((error as NodeJS.ErrnoException).code === 'EEXIST' ? 'Another artwork run holds the cache lock' :
    message.startsWith('The cover list') ? message : 'Fetching covers failed. Check the cover list, local catalog and cache permissions.')
  process.exitCode = 1
})
