// Opens the prepared histories with their overlay. Local only. Never log what it returns.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { decodeOverlay } from '../src/data/harmonization.ts'
import { maxOverlayBytes } from '../src/data/local-history.ts'
import { restore } from '../src/data/snapshot.ts'
import { output } from './files.ts'

export function openPrivate() {
  if (realpathSync(output) !== output) throw Error('Unsafe private directory')
  const bytes = execFileSync(process.env.LISTENOME_PYTHON || 'python', ['-m', 'catalog.compare'],
    { maxBuffer: maxOverlayBytes, stdio: ['ignore', 'pipe', 'ignore'] })
  const source = readFileSync(join(output, 'history.listenome.gz')), digest = createHash('sha256').update(source).digest('hex')
  const history = restore(JSON.parse(gunzipSync(source).toString()))
  return { history, digest, overlay: decodeOverlay(history, JSON.parse(gunzipSync(bytes).toString()), digest), bytes: bytes.length }
}
