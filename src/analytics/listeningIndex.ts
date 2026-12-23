import type { History, Query } from '../domain/model.ts'
import type { EvidenceWindow } from '../domain/insight.ts'
import { civilKey, DAY_MS, parseCivilDate } from './calendar.ts'
import { evidenceDates } from './events.ts'
import { listeningDays } from './report.ts'

type Series = { offsets: number[]; cumulative: number[] }

function lowerBound(values: number[], key: number) {
  let lo = 0, hi = values.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (values[mid] < key) lo = mid + 1
    else hi = mid
  }
  return lo
}

function build(data: History, query: Query, today: string) {
  const { listenerId, timeZone, view } = query
  const span = evidenceDates(data, listenerId, timeZone)
  const startDate = span && span.first < today ? span.first : today
  const origin = parseCivilDate(startDate)
  const date = (i: number) => civilKey(origin + i * DAY_MS)
  const offset = (key: string) => (parseCivilDate(key) - origin) / DAY_MS
  const end = offset(span && span.last < today ? span.last : today) + 1
  const { days, catalog } = listeningDays(data, { ...query, startDate, endDate: date(end) })
  const series = new Map<string, Series>()
  const first = new Map<string, string>()
  const totals = [0], active = [0], observed = [0], partial = [0]
  days.forEach((day, i) => {
    totals.push(totals[i] + day.plays)
    active.push(active[i] + Number(day.plays > 0))
    observed.push(observed[i] + Number(day.coverage === 'observed'))
    partial.push(partial[i] + Number(day.coverage === 'partial'))
    for (const [id, count] of day.artists) {
      let row = series.get(id)
      if (!row) {
        first.set(id, day.key)
        row = { offsets: [], cumulative: [0] }
        series.set(id, row)
      }
      row.offsets.push(i)
      row.cumulative.push(row.cumulative.at(-1)! + count)
    }
  })

  function window(id: string, from: number, until: number): EvidenceWindow {
    const a = Math.max(0, Math.min(end, from))
    const b = Math.max(a, Math.min(end, until))
    const { offsets, cumulative } = series.get(id)!
    const left = lowerBound(offsets, a), right = lowerBound(offsets, b)
    return {
      listenerId, startDate: date(a), endDate: date(b), days: b - a,
      exampleDate: right > left ? days[offsets[left]].key : undefined,
      plays: cumulative[right] - cumulative[left], total: totals[b] - totals[a],
      activeDays: right - left, listeningDays: active[b] - active[a],
      observedDays: observed[b] - observed[a], partialDays: partial[b] - partial[a],
    }
  }
  function previous(id: string, i: number) {
    const { offsets } = series.get(id)!
    return offsets[lowerBound(offsets, i) - 1] as number | undefined
  }

  return { days, catalog, listenerId, timeZone, view, first, window, previous, date, offset, end }
}

export type ListeningIndex = ReturnType<typeof build>
// Keep only the last scope. A view change must never borrow another view's first plays.
const cache = new WeakMap<History, { key: string; index: ListeningIndex }>()
export function listeningIndex(data: History, query: Query, today: string) {
  const key = JSON.stringify([query.listenerId, query.timeZone, query.view, today])
  const old = cache.get(data)
  if (old?.key === key) return old.index
  const index = build(data, query, today)
  cache.set(data, { key, index })
  return index
}
