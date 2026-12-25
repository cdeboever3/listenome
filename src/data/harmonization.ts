import type { History } from '../domain/model.ts'
import { preparedDigests } from './snapshot.ts'
import { localCompareRoute, maxOverlayBytes } from './local-history.ts'

export type Level = 'artist' | 'recording' | 'album'
export type Status = 'verified' | 'probable' | 'ambiguous' | 'conflicting' | 'unresolved' | 'credit' | 'missing_source_album'
type Match = { status: Status; key: string | null }
type Provenance = {
  resolution_schema_version: number; snapshot_id: string; catalog_fingerprint: string
  generation_id: string; source_history_sha256: string; resolved_at_utc: string
}
export type Overlay = Record<Level, ReadonlyMap<string, Match>> & {
  genres: ReadonlyMap<string, readonly string[]>
  provenance?: Provenance
}
type Projection = Record<Level, [string, Status, string | null][]> & {
  genres: [string, string[]][]; provenance: Provenance; tagsLicense: string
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
    return decodeOverlay(data, json, digest)
  } catch {
    return null
  }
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
    'ambient', 'synth-pop|electronic', 'folk|jazz',
  ]
  return {
    artist: index(data.artists), album: index(data.albums), recording: index(data.recordings),
    genres: new Map(data.artists.slice(0, labels.length).map(({ id }, i) => [id, labels[i].split('|')])),
  }
}
