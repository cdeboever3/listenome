// Recommendations someone chose to keep. Each record stands alone, so it survives new releases, engines and catalogs.
import type { Category } from '../analytics/discovery.ts'
import type { Support } from '../editorial/contract.ts'
import { localSavedRoute, maxSavedPicks } from './local-history.ts'

export type SavedPick = {
  id: string; saved_at_utc: string
  recipient: string; friend: string | null; friend_name: string
  artist: { key: string; name: string }
  start: { kind: 'album' | 'song'; key: string; title: string; support: Support } | null
  category: Category; headline: string; note: string
  source: { kind: 'curated' | 'automatic'; release_id: string | null; model: string | null; prompt_version: string | null
    engine_version: string; generation_id: string | null; snapshot_id: string | null; similarity_version: string | null }
}
export const savedId = (recipient: string, friend: string | null, artist: string) => [recipient, friend, artist].join('|')

const text = (value: unknown, limit = 300): value is string => typeof value === 'string' && value.length <= limit
const maybe = (value: unknown) => value === null || text(value)
/** Both ends check the same shape, because a private file can be edited by hand. */
export function isSavedPick(value: unknown): value is SavedPick {
  const x = value as SavedPick
  return !!x && typeof x === 'object' && text(x.id, 600) && !!x.id && text(x.saved_at_utc) && !Number.isNaN(Date.parse(x.saved_at_utc)) &&
    text(x.recipient) && maybe(x.friend) && text(x.friend_name) && !!x.artist && text(x.artist.key) && text(x.artist.name) &&
    (x.start === null || (!!x.start && ['album', 'song'].includes(x.start.kind) && text(x.start.key) && text(x.start.title) && text(x.start.support))) &&
    text(x.category) && text(x.headline) && text(x.note, 2000) && !!x.source && ['curated', 'automatic'].includes(x.source.kind) &&
    text(x.source.engine_version) && [x.source.release_id, x.source.model, x.source.prompt_version, x.source.generation_id,
      x.source.snapshot_id, x.source.similarity_version].every(maybe)
}
export type SavedChange = { save: SavedPick } | { remove: string }
export function applyChange(picks: readonly SavedPick[], change: SavedChange) {
  const id = 'save' in change ? change.save.id : change.remove
  const others = picks.filter(x => x.id !== id)
  return 'save' in change ? [change.save, ...others].slice(0, maxSavedPicks) : others
}

/** Where the list lives. `file` is the private folder on this Mac, `browser` holds the fictional demo, `page` lasts until a reload. */
export type SavedPlace = 'file' | 'browser' | 'page'
type State = { picks: readonly SavedPick[]; place: SavedPlace; ready: boolean }
const demoKey = 'listenome.demo.saved'

export class SavedList {
  state: State = { picks: [], place: 'page', ready: false }
  readonly #listeners = new Set<() => void>()
  readonly #file: typeof savedFile | undefined
  /** `file` reaches the private folder. Production builds leave it out. */
  constructor(privateData: boolean, file?: typeof savedFile) {
    this.#file = file
    void this.#open(privateData)
  }
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  readonly get = () => this.state
  #set(changes: Partial<State>) {
    this.state = { ...this.state, ...changes }
    this.#listeners.forEach(f => f())
  }

  async #open(privateData: boolean) {
    if (!privateData) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(demoKey) ?? '[]')
        this.#set({ picks: Array.isArray(stored) ? stored.filter(isSavedPick) : [], place: 'browser', ready: true })
      } catch {
        this.#set({ ready: true })
      }
      return
    }
    // Real choices never enter browser storage. Without the private folder they last until the page reloads.
    const picks = await this.#file?.()
    this.#set(picks ? { picks, place: 'file', ready: true } : { ready: true })
  }

  /** Resolves to false when the change could not be kept, and leaves the list as it was. */
  async change(change: SavedChange) {
    const { place } = this.state
    if (place === 'file') {
      const picks = await this.#file!(change)
      if (picks) this.#set({ picks })
      return !!picks
    }
    const picks = applyChange(this.state.picks, change)
    if (place === 'browser') {
      try { localStorage.setItem(demoKey, JSON.stringify(picks)) } catch { return false }
    }
    this.#set({ picks })
    return true
  }
}

export async function savedFile(change?: SavedChange): Promise<SavedPick[] | null> {
  try {
    const res = await fetch(localSavedRoute, { mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
      ...(change && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }) })
    if (res.status !== 200) return null
    const picks: unknown = await res.json()
    return Array.isArray(picks) && picks.every(isSavedPick) ? picks : null
  } catch {
    return null
  }
}
