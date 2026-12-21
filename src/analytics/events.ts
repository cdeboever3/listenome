import type { CanonicalEvent, History } from '../domain/model.ts'
import { localDay } from './calendar.ts'

interface Evidence {
  first: number
  last: number
  hasDuration: boolean
}

interface Window {
  first: number
  end: number
  count: number
  lastInstant: number
  sorted: boolean
}

interface EventIndex {
  globallySorted: boolean
  windows: Map<string, Window>
  sortedFallbacks: Map<string, readonly CanonicalEvent[]>
  evidence: Map<string, Evidence>
}

const indexes = new WeakMap<History, EventIndex>()

export function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function index(history: History): EventIndex {
  const existing = indexes.get(history)
  if (existing) return existing
  const evidence = new Map<string, Evidence>()
  function include(listenerId: string, start: number, end: number) {
    let span = evidence.get(listenerId)
    if (!span) {
      span = { first: start, last: end, hasDuration: false }
      evidence.set(listenerId, span)
    }
    span.first = Math.min(span.first, start)
    span.last = Math.max(span.last, end)
    return span
  }

  const owner = new Map(history.accounts.map(({ id, listenerId }) => [id, listenerId]))
  for (const interval of history.coverage) {
    const listenerId = owner.get(interval.accountId)
    if (listenerId && interval.startMs < interval.endMs) include(listenerId, interval.startMs, interval.endMs - 1)
  }
  let globallySorted = true
  let previous = -Infinity
  const windows = new Map<string, Window>()
  for (const [i, event] of history.events.entries()) {
    if (event.atMs < previous) globallySorted = false
    previous = event.atMs
    const span = include(event.listenerId, event.atMs, event.atMs)
    if (event.qualifies && event.duration.kind !== 'unknown') span.hasDuration = true
    let window = windows.get(event.listenerId)
    if (!window) {
      window = { first: i, end: i, count: 0, lastInstant: -Infinity, sorted: true }
      windows.set(event.listenerId, window)
    }
    window.sorted &&= event.atMs >= window.lastInstant
    window.lastInstant = event.atMs
    window.end = i + 1
    window.count++
  }
  const result = { globallySorted, windows, sortedFallbacks: new Map(), evidence }
  indexes.set(history, result)
  return result
}

export function evidenceDates(history: History, listenerId: string, timeZone: string) {
  const span = index(history).evidence.get(listenerId)
  return span ? { first: localDay(span.first, timeZone), last: localDay(span.last, timeZone) } : null
}

export function hasDuration(history: History, listenerId: string) {
  return index(history).evidence.get(listenerId)?.hasDuration ?? false
}

function lowerBound(events: readonly CanonicalEvent[], instant: number, left: number, right: number) {
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (events[middle].atMs < instant) left = middle + 1
    else right = middle
  }
  return left
}

export function* eventsIn(history: History, listenerId: string, start: number, end: number) {
  const { windows, globallySorted, sortedFallbacks } = index(history)
  const window = windows.get(listenerId)
  if (!window) return
  let events = history.events
  let { first, end: limit } = window
  // Prepared snapshots are typically contiguous by listener. Borrow those
  // windows directly, even when different listeners' UTC ranges overlap.
  if (!globallySorted && !(window.sorted && window.count === limit - first)) {
    let sorted = sortedFallbacks.get(listenerId)
    if (!sorted) {
      sorted = events.filter((event) => event.listenerId === listenerId).sort((a, b) => a.atMs - b.atMs)
      sortedFallbacks.set(listenerId, sorted)
    }
    events = sorted
    first = 0
    limit = sorted.length
  }
  for (let i = lowerBound(events, start, first, limit); i < limit && events[i].atMs < end; i++) {
    if (events[i].listenerId === listenerId) yield events[i]
  }
}
