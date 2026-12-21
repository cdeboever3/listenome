import type { History, Query } from '../domain/model.ts'
import type { Aggregation } from '../domain/report.ts'

export function range(data: History, listenerId: string) {
  const person = data.listeners.find((l) => l.id === listenerId)!
  const accounts = new Set(data.accounts.filter((a) => a.listenerId === listenerId).map((a) => a.id))
  let first = Infinity,
    last = -Infinity
  for (const e of data.events)
    if (e.listenerId === listenerId) {
      first = Math.min(first, e.atMs)
      last = Math.max(last, e.atMs)
    }
  for (const c of data.coverage)
    if (accounts.has(c.accountId)) {
      first = Math.min(first, c.startMs)
      last = Math.max(last, c.endMs - 1)
    }
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: person.timeZone,
    year: 'numeric',
    month: '2-digit',
  })
  const from = Number.isFinite(first) ? formatter.format(first) : '2015-01'
  const through = Number.isFinite(last) ? formatter.format(last) : '2025-12'
  const end = new Date(through + '-01T00:00:00Z')
  end.setUTCMonth(end.getUTCMonth() + 1)
  const endDate = end.toISOString().slice(0, 10)
  const periods: [string, string][] = [[from + '-01', 'All years']]
  for (const years of [5, 3, 1]) {
    const start = new Date(end)
    start.setUTCFullYear(start.getUTCFullYear() - years)
    const key = start.toISOString().slice(0, 10)
    if (key > periods[0][0]) periods.push([key, years === 1 ? 'Last year' : 'Last ' + years + ' years'])
  }
  return { from, through, periods, endDate }
}

export function initialQuery(data: History, listener = data.listeners[0]): Query {
  const limits = range(data, listener.id)
  return {
    listenerId: listener.id,
    timeZone: listener.timeZone,
    startDate: limits.from + '-01',
    endDate: limits.endDate,
    metric: 'count',
    view: 'personal',
    artistId: null,
  }
}

export function updateQuery(data: History, query: Query, changes: Partial<Query>): Query {
  const next = { ...query, ...changes }
  if (next.listenerId !== query.listenerId) {
    const listener = data.listeners.find((p) => p.id === next.listenerId)!
    const previous = range(data, query.listenerId)
    if (query.startDate === previous.from + '-01' && query.endDate === previous.endDate) {
      const { startDate, endDate } = initialQuery(data, listener)
      next.startDate = startDate
      next.endDate = endDate
    }
    next.timeZone = listener.timeZone
    next.artistId = null
  }
  return next
}

export function periodKey(date: string, aggregation: Aggregation) {
  if (aggregation === 'year') return date.slice(0, 4)
  if (aggregation === 'month') return date.slice(0, 7)
  const week = new Date(date + 'T00:00:00Z')
  week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7))
  return week.toISOString().slice(0, 10)
}

export function periodStart(key: string) {
  return key.length === 4 ? key + '-01-01' : key.length === 7 ? key + '-01' : key
}
