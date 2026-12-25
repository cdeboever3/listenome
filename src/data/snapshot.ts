import { localHistoryRoute, maxCompressedSnapshotBytes } from './local-history.ts'
import type { CanonicalEvent, Duration, History } from '../domain/model.ts'

type Row = [
  number,
  number,
  number | null,
  string,
  boolean,
  CanonicalEvent['completion'],
  string[],
  CanonicalEvent['evidence'],
  (readonly string[])?,
]
type Snapshot = Omit<History, 'events'> & { version: 2; rows: Row[] }

// The analysis projection avoids sending the complete source metadata through the browser.
// Supporting references are import table index + row locator. The private ledger holds full IDs.
export function snapshot(history: History): Snapshot {
  const { events, imports, ...rest } = history
  const tracks = new Map(history.tracks.map((t, i) => [t.id, i]))
  const indexes = new Map(imports.map((batch, i) => [batch.id.replace(/^import-/, 'observation-'), i]))
  function reference(id: string) {
    const colon = id.indexOf(':')
    const index = indexes.get(id.slice(0, colon))
    if (index === undefined) throw Error('Unknown source reference')
    return index + id.slice(colon)
  }
  const rows: Row[] = events.map((e) => [
    e.atMs,
    e.trackId === null ? -1 : tracks.get(e.trackId)!,
    e.duration.kind === 'unknown' ? null : e.duration.ms,
    e.duration.kind === 'estimated' ? e.duration.method : '',
    e.qualifies,
    e.completion,
    e.observationIds.map(reference),
    e.evidence,
    e.alternateTrackIds ?? [],
  ])
  return {
    ...rest,
    version: 2,
    imports: imports.map(({ id, accountId, version, format, synthetic }) => ({
      id,
      accountId,
      version,
      format,
      synthetic,
    })),
    rows,
  }
}

export function restore(value: unknown): History {
  const { version, rows, ...data } = value as Snapshot
  if (version !== 2 || !Array.isArray(rows) || !data.listeners?.length || !data.tracks || !rows.length)
    throw Error('Unknown snapshot')
  const owners = new Map(data.accounts.map((a) => [a.id, a.listenerId]))
  for (const l of data.listeners) new Intl.DateTimeFormat('en', { timeZone: l.timeZone })
  const supports = data.imports.map((batch) => batch.accountId)
  const prefixes = data.imports.map((batch) => batch.id.replace(/^import-/, 'observation-'))
  const events: CanonicalEvent[] = rows.map(
    ([atMs, index, ms, method, qualifies, completion, refs, evidence, alternateTrackIds]) => {
      const accountIds = [...new Set(refs.map((ref) => supports[Number(ref.split(':', 1)[0])]))]
      const listenerId = owners.get(accountIds[0])
      if (
        !listenerId ||
        accountIds.some((a) => owners.get(a) !== listenerId) ||
        !Number.isSafeInteger(atMs) ||
        atMs < 0 ||
        atMs > 4_102_444_800_000 ||
        (index !== -1 && !data.tracks[index]) ||
        (ms !== null && (!Number.isSafeInteger(ms) || ms < 0))
      )
        throw Error('Invalid event')
      const duration: Duration =
        ms === null
          ? { kind: 'unknown' }
          : method
            ? { kind: 'estimated', ms, method }
            : { kind: 'observed', ms }
      const observationIds = refs.map((ref) => {
        const colon = ref.indexOf(':')
        if (colon <= 0) throw Error('Invalid reference')
        return prefixes[Number(ref.slice(0, colon))] + ref.slice(colon)
      })
      return {
        id: observationIds[0],
        listenerId,
        accountIds,
        observationIds,
        atMs,
        trackId: data.tracks[index]?.id ?? null,
        duration,
        qualifies,
        completion,
        evidence,
        confidence: refs.length > 1 ? 'high' : 'single',
        alternateTrackIds,
      }
    },
  )
  return { ...data, events }
}

async function readCompressedHistory(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<History> {
  let size = 0
  const limit = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.length
      if (size > 384 * 1024 * 1024) throw Error('Oversize snapshot')
      controller.enqueue(chunk)
    },
  })
  const data = await new Response(
    stream.pipeThrough(new DecompressionStream('gzip')).pipeThrough(limit),
  ).json()
  return restore(data)
}

export function openLocal(file: File): Promise<History> {
  if (file.size > maxCompressedSnapshotBytes) return Promise.reject(Error('Oversize snapshot'))
  return readCompressedHistory(file.stream())
}

export const preparedDigests = new WeakMap<History, string>()

export async function readDevelopmentHistory(): Promise<History | undefined> {
  const response = await fetch(localHistoryRoute, {
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  })
  if (response.status === 204) return undefined
  const size = Number(response.headers.get('Content-Length'))
  if (!response.ok || !response.body || !size || size > maxCompressedSnapshotBytes) {
    await response.body?.cancel()
    throw Error('Local history unavailable')
  }
  const bytes = await response.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const history = await readCompressedHistory(new Blob([bytes]).stream())
  preparedDigests.set(history, Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''))
  return history
}
