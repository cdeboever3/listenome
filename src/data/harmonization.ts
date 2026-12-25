import type { History } from '../domain/model.ts'
import { preparedDigests } from './snapshot.ts'
import { decodeContext, decodeSimilarity, demoContext, demoSimilarity } from './context.ts'
import type { Context, ContextRows, Similarity, SimilarityRows } from './context.ts'
import demoEditorial from './demo-editorial.json' with { type: 'json' }
import { matchesSource } from '../editorial/contract.ts'
import type { Release } from '../editorial/contract.ts'
import { localCompareRoute, localEditorialRoute, maxEditorialBytes, maxOverlayBytes } from './local-history.ts'

export type Level = 'artist' | 'recording' | 'album'
export type Status = 'verified' | 'probable' | 'ambiguous' | 'conflicting' | 'unresolved' | 'credit' | 'missing_source_album'
type Match = { status: Status; key: string | null }
export type Provenance = {
  resolution_schema_version: number; snapshot_id: string; catalog_fingerprint: string
  generation_id: string; source_history_sha256: string; resolved_at_utc: string
}
export type Overlay = Record<Level, ReadonlyMap<string, Match>> & {
  genres: ReadonlyMap<string, readonly string[]>
  provenance?: Provenance
  /** Missing until the musical context is built for this exact generation. */
  context?: Context
  similarity?: Similarity
  /** A validated, precomputed collection for this exact history. */
  editorial?: Release
}
type Projection = Record<Level, [string, Status, string | null][]> & {
  genres: [string, string[]][]; provenance: Provenance; tagsLicense: string
  context?: ContextRows | null; similarity?: SimilarityRows | null
}

export function decodeOverlay(data: History, payload: Projection, digest: string): Overlay {
  const p = payload.provenance
  if (p.resolution_schema_version !== 3 || !p.snapshot_id || !p.generation_id || !p.catalog_fingerprint ||
    !digest || p.source_history_sha256 !== digest || payload.tagsLicense !== 'CC-BY-NC-SA-3.0') throw Error('Stale overlay')
  function index(level: Level, entities: readonly { id: string }[]) {
    const entries = new Map(payload[level].map(([id, status, key]) => [id, { status, key }]))
    if (entries.size !== payload[level].length || entries.size !== entities.length ||
      entities.some(({ id }) => !entries.has(id))) throw Error('Incomplete overlay')
    return entries
  }
  return {
    provenance: p, genres: new Map(payload.genres), artist: index('artist', data.artists),
    album: index('album', data.albums), recording: index('recording', data.recordings),
    ...(payload.context && { context: decodeContext(payload.context) }),
    ...(payload.similarity && { similarity: decodeSimilarity(payload.similarity) }),
  }
}

export async function developmentOverlay(data: History) {
  const digest = preparedDigests.get(data)
  if (!digest) return null
  try {
    const res = await fetch(localCompareRoute, { mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error' })
    const size = Number(res.headers.get('content-length'))
    if (res.status !== 200 || !res.body || !size || size > maxOverlayBytes) return null
    const json = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json()
    const overlay = decodeOverlay(data, json, digest)
    const editorial = await developmentEditorial(overlay)
    return editorial ? { ...overlay, editorial } : overlay
  } catch {
    return null
  }
}

/** Missing, damaged or outdated collections leave the automatic picks in place. */
async function developmentEditorial(overlay: Overlay): Promise<Release | null> {
  try {
    const res = await fetch(localEditorialRoute, { mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error' })
    const size = Number(res.headers.get('content-length'))
    if (res.status !== 200 || !size || size > maxEditorialBytes) return null
    const release = await res.json() as Release
    return bound(overlay, release) ? release : null
  } catch {
    return null
  }
}
function bound(overlay: Overlay, release: Release) {
  const p = overlay.provenance
  return matchesSource(release, { source_history_sha256: p?.source_history_sha256 ?? 'demo', generation_id: p?.generation_id ?? 'demo',
    snapshot_id: p?.snapshot_id ?? 'demo', catalog_fingerprint: p?.catalog_fingerprint ?? 'demo',
    similarity_version: overlay.similarity?.version ?? null })
}

export function demoOverlay(data: History): Overlay {
  const index = (items: readonly { id: string }[]) => new Map(items.map(({ id }) =>
    [id, { status: id === 'rainhouse' ? 'probable' as const : 'verified' as const, key: id }]))
  // Fictional tags in catalog order.
  const labels = [
    'dream pop|indie pop', 'indie pop|electronic', 'folk pop|indie pop', 'folk|ambient',
    'folk|singer-songwriter', 'ambient|electronic', 'folk|dream pop', 'ambient|synth-pop',
    'indie pop', 'dream pop|indie pop', 'folk|ambient', 'electronic|synth-pop',
    'ambient|electronic', 'soundtrack|ambient', 'indie pop|folk pop', 'folk|chamber pop',
    'ambient', 'synth-pop|electronic', 'folk|jazz', '',
    'jazz-funk|jazz', 'chamber pop|folk', 'folk pop|singer-songwriter', 'ambient|dream pop', 'slowcore|dream pop',
  ]
  const overlay: Overlay = {
    artist: index(data.artists), album: index(data.albums), recording: index(data.recordings),
    genres: new Map(data.artists.slice(0, labels.length).flatMap(({ id }, i) => labels[i] ? [[id, labels[i].split('|')]] : [])),
    context: demoContext(data.tracks, data.albums, data.artists), similarity: demoSimilarity(),
  }
  const editorial = demoEditorial as Release
  return bound(overlay, editorial) ? { ...overlay, editorial } : overlay
}
