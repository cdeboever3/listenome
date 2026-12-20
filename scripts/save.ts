import { createWriteStream, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip, gzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { output } from './files.ts'
import type { History, Observation } from '../src/domain/model.ts'
import type { Candidate } from '../src/analytics/reconcile.ts'
import { snapshot } from '../src/data/snapshot.ts'

export function save(name: string, data: string | Buffer) {
  const tmp = join(output, randomUUID())
  writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, join(output, name))
}

export async function ledger(
  index: number,
  history: History,
  observations: Observation[],
  candidates: Candidate[],
) {
  const tmp = join(output, randomUUID())
  const { events, ...tables } = history
  function* lines() {
    yield JSON.stringify({ version: 2, tables }) + '\n'
    for (const [type, rows] of Object.entries({
      observation: observations,
      event: events,
      candidate: candidates,
    })) {
      for (let i = 0; i < rows.length; i += 2000) {
        yield rows
          .slice(i, i + 2000)
          .map((row) => JSON.stringify({ type, row }) + '\n')
          .join('')
      }
    }
  }
  await pipeline(lines(), createGzip({ level: 2 }), createWriteStream(tmp, { flags: 'wx', mode: 0o600 }))
  renameSync(tmp, join(output, 'ledger-' + index + '.ndjson.gz'))
}

export function project(parts: History[]) {
  const history: History = {
    listeners: parts.flatMap((p) => p.listeners),
    accounts: parts.flatMap((p) => p.accounts),
    imports: parts.flatMap((p) => p.imports),
    artists: parts.flatMap((p) => p.artists),
    albums: parts.flatMap((p) => p.albums),
    recordings: parts.flatMap((p) => p.recordings),
    tracks: parts.flatMap((p) => p.tracks),
    coverage: parts.flatMap((p) => p.coverage),
    rules: parts.flatMap((p) => p.rules),
    events: parts.flatMap((p) => p.events),
    diagnostics: Object.fromEntries(parts.flatMap((p) => Object.entries(p.diagnostics!))),
  }
  const bytes = gzipSync(JSON.stringify(snapshot(history)), { level: 3 })
  save('history.listenome.gz', bytes)
  return bytes.length
}
