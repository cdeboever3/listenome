import type { History, Query } from '../domain/model.ts'
import { archiveTimeZone } from '../analytics/calendar.ts'
import { evidenceDates } from '../analytics/events.ts'

export function range(data: History, listenerId: string) {
  const span = evidenceDates(data, listenerId, archiveTimeZone)
  const from = span?.first.slice(0, 7) ?? '2015-01'
  const through = span?.last.slice(0, 7) ?? '2025-12'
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
    timeZone: archiveTimeZone,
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
    next.timeZone = archiveTimeZone
    next.artistId = null
  }
  return next
}
