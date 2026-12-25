// Keeps saved recommendations in one private file beside the prepared history.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, rename, rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { dirname, resolve } from 'node:path'
import { maxSavedChangeBytes } from '../src/data/local-history.ts'
import { applyChange, isSavedPick } from '../src/data/saved.ts'
import type { SavedChange, SavedPick } from '../src/data/saved.ts'

const version = 1
const maxFileBytes = 8 * 1024 * 1024

export async function readSaved(path: string): Promise<SavedPick[]> {
  if (await realpath(dirname(path)) !== resolve(dirname(path))) throw Error('Unexpected location')
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > maxFileBytes) throw Error('Unexpected file')
    const saved = JSON.parse(await file.readFile('utf8')) as { version: number; picks: unknown[] }
    // A damaged or newer file is left alone rather than overwritten with what this version understands.
    if (saved.version !== version || !Array.isArray(saved.picks) || !saved.picks.every(isSavedPick)) throw Error('Unknown saved list')
    return saved.picks
  } finally {
    await file.close()
  }
}

let last: Promise<unknown> = Promise.resolve()
/** One change at a time, so two open tabs cannot erase each other’s picks. */
export function changeSaved(path: string, change: SavedChange): Promise<SavedPick[]> {
  const next = last.then(async () => {
    const picks = applyChange(await readSaved(path), change)
    const temporary = path + '.' + randomUUID()
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify({ version, picks }, null, 1))
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
    return picks
  })
  last = next.catch(() => {})
  return next
}

export async function readChange(request: IncomingMessage): Promise<SavedChange> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > maxSavedChangeBytes) throw Error('Too large')
    chunks.push(chunk)
  }
  const change = JSON.parse(Buffer.concat(chunks).toString()) as Partial<{ save: unknown; remove: unknown }>
  if (isSavedPick(change.save) && change.remove === undefined) return { save: change.save }
  if (typeof change.remove === 'string' && change.save === undefined) return { remove: change.remove }
  throw Error('Unknown change')
}
