// Private cover cache shared by the artwork tools. One run may write at a time.
import { randomInt, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isArtworkPath } from './artwork-enrichment.ts'
import type { ArtworkRecord } from './artwork-enrichment.ts'
import { output } from './files.ts'

export const userAgent = 'Listenome/0.1.0 (https://github.com/cdeboever3/listenome)'
const cacheDir = join(output, 'artwork')
const manifest = join(cacheDir, 'artwork.json')

export async function atomicWrite(path: string, data: string | Buffer) {
  const temporary = join(dirname(path), '.' + randomUUID())
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

export async function loadCache(): Promise<Record<string, ArtworkRecord>> {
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

export async function hasValidCoverFile(record?: ArtworkRecord) {
  if (!record || record.artworkStatus !== 'available' || !record.file || !isArtworkPath(record.file)) return false
  return lstat(join(cacheDir, record.file)).then(info => info.isFile() && info.size > 0 && info.size <= 2_000_000, () => false)
}

export async function saveCache(albums: Record<string, ArtworkRecord>) {
  await atomicWrite(manifest, JSON.stringify({ version: 1, albums }) + '\n')
}

export async function storeCover(file: string, bytes: Buffer) {
  const path = join(cacheDir, file), directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (await realpath(directory) !== directory) throw Error('Unsafe images directory')
  await atomicWrite(path, bytes)
}

/** Hold the cache for one online run. Call the result when finished. */
export async function lockCache() {
  if (await realpath(output) !== output) throw Error('Use a physical private sibling directory')
  await mkdir(cacheDir, { mode: 0o700, recursive: true })
  if (await realpath(cacheDir) !== cacheDir) throw Error('Unsafe cache path')
  const lock = join(cacheDir, '.enrichment.lock')
  await writeFile(lock, '', { flag: 'wx', mode: 0o600 })
  return () => unlink(lock)
}

/** Randomize request order in place, so it doesn't reveal rank. */
export function shuffle(rows: unknown[]) {
  for (let i = rows.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]]
  }
}
