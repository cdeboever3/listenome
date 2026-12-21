import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'
import type { Account, Listener, Provider } from '../src/domain/model.ts'
import type { InputDocument } from '../src/ingest/contracts.ts'

export type Mapping = {
  listeners: Listener[]
  accounts: (Account & { directory: string })[]
}

const directories = (root: string) =>
  readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort()

// The directory is a proposed account boundary. Linking accounts always requires a mapping edit.
export function discover(root: string): Mapping {
  const listeners: Listener[] = []
  const accounts: Mapping['accounts'] = []
  for (const provider of ['spotify', 'lastfm'] as Provider[]) {
    const folder = join(root, provider)
    if (!existsSync(folder)) continue
    if (realpathSync(folder) !== join(realpathSync(root), provider)) throw Error('Invalid account')
    for (const name of directories(folder)) {
      const directory = provider + '/' + name
      const id = createHash('sha256').update(directory).digest('hex').slice(0, 16)
      listeners.push({ id, name: 'Listener ' + (listeners.length + 1), timeZone: 'America/Los_Angeles' })
      accounts.push({ id: provider + '-' + id, listenerId: id, provider, directory })
    }
  }
  return { listeners, accounts }
}

export function validateMapping(root: string, mapping: Mapping) {
  const listeners = new Set<string>(),
    accounts = new Set<string>()
  const available = new Set(discover(root).accounts.map((a) => a.directory))
  for (const l of mapping.listeners) {
    if (!l.id || listeners.has(l.id) || !l.name?.trim() || !l.timeZone) throw Error('Invalid listener')
    new Intl.DateTimeFormat('en', { timeZone: l.timeZone })
    listeners.add(l.id)
  }
  for (const a of mapping.accounts) {
    if (
      !a.id ||
      accounts.has(a.id) ||
      !listeners.has(a.listenerId) ||
      !a.directory.startsWith(a.provider + '/') ||
      !available.delete(a.directory)
    )
      throw Error('Invalid account')
    accounts.add(a.id)
  }
  if (!accounts.size || mapping.listeners.some((l) => !mapping.accounts.some((a) => a.listenerId === l.id)))
    throw Error('Missing account')
  return available.size
}

export const raw = resolve('../listenome-data')
export const output = resolve('../listenome-private')
export const mappingPath = join(output, 'accounts.json')
export function prepare() {
  mkdirSync(output, { recursive: true, mode: 0o700 })
  if (realpathSync(output) !== output || realpathSync(raw) !== raw)
    throw Error('Use physical sibling directories')
  if (!existsSync(mappingPath)) {
    writeFileSync(mappingPath, JSON.stringify(discover(raw), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
}
function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && !entry.name.startsWith('.')) yield* walk(path)
    else if (entry.isFile()) yield path
  }
}

const MB = 1024 * 1024
export function* documents(root: string, mapping: Mapping): Generator<InputDocument> {
  validateMapping(root, mapping)
  for (const { directory, ...account } of mapping.accounts) {
    const wanted = (file: string) =>
      /\.json$/i.test(file) &&
      (account.provider === 'lastfm' || /^(endsong|StreamingHistory|Streaming_History)/i.test(basename(file)))
    for (const path of walk(join(root, directory))) {
      const location = relative(root, path).split(sep).join('/')
      if (!wanted(path) && !/\.zip$/i.test(path)) continue
      if (statSync(path).size > 512 * MB) throw Error('Oversize file')
      const bytes = readFileSync(path)
      if (wanted(path)) {
        yield { account, location, bytes }
        continue
      }
      // Never extract paths to disk. Limit expansion to recognized listening documents.
      let total = 0
      const names = new Set<string>()
      const archive = unzipSync(bytes, {
        filter(entry) {
          if (!wanted(entry.name) || entry.name.includes('__MACOSX/')) return false
          total += entry.originalSize
          if (
            total > 512 * MB ||
            entry.originalSize > 256 * MB ||
            names.has(entry.name) ||
            names.size >= 4096
          )
            throw Error('Unsafe or duplicate ZIP entry')
          names.add(entry.name)
          return true
        },
      })
      for (const [name, member] of Object.entries(archive))
        yield { account, location: location + '!' + name, bytes: member }
    }
  }
}
