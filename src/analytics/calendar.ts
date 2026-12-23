export interface Interval {
  startMs: number
  endMs: number
}

export interface OffsetInterval extends Interval {
  offsetMs: number
}

export const DAY_MS = 86_400_000

export function parseCivilDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const ms = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN
}

// Within each UTC interval the local civil clock is UTC plus a constant offset.
// Reuse those offsets for all events and for the coverage of each civil month.
export function offsetIntervals(startMs: number, endMs: number, timeZone: string): OffsetInterval[] {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
  if (formatter.resolvedOptions().timeZone === 'UTC') return [{ startMs, endMs, offsetMs: 0 }]

  function offsetAt(ms: number): number {
    const zone = formatter.formatToParts(ms).find((part) => part.type === 'timeZoneName')?.value
    if (!zone || zone === 'GMT') return 0
    const [hours, minutes, seconds = 0] = zone.slice(4).split(':').map(Number)
    const sign = zone[3] === '-' ? -1 : 1
    return sign * (hours * 3600 + minutes * 60 + seconds) * 1000
  }

  const intervals: OffsetInterval[] = []
  let intervalStart = startMs
  let offsetMs = offsetAt(startMs)
  // IANA offset changes are spaced farther apart than the sampling interval.
  // Binary search finds the exact transition when consecutive samples differ.
  const step = DAY_MS / 2
  for (let at = startMs; at < endMs;) {
    const next = Math.min(at + step, endMs)
    const nextOffset = offsetAt(next)
    if (nextOffset !== offsetMs) {
      let left = at
      let right = next
      while (right - left > 1) {
        const middle = Math.floor((left + right) / 2)
        if (offsetAt(middle) === offsetMs) left = middle
        else right = middle
      }
      intervals.push({ startMs: intervalStart, endMs: right, offsetMs })
      intervalStart = right
      offsetMs = nextOffset
    }
    at = next
  }
  if (intervalStart < endMs) intervals.push({ startMs: intervalStart, endMs, offsetMs })
  return intervals
}

export function civilTime(atMs: number, offsets: readonly OffsetInterval[]): number {
  let left = 0
  let right = offsets.length - 1
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (atMs < offsets[middle].endMs) right = middle
    else left = middle + 1
  }
  return atMs + offsets[left].offsetMs
}

export function utcIntervals(startMs: number, endMs: number, offsets: readonly OffsetInterval[]): Interval[] {
  const intervals: Interval[] = []
  for (const offset of offsets) {
    const start = Math.max(offset.startMs, startMs - offset.offsetMs)
    const end = Math.min(offset.endMs, endMs - offset.offsetMs)
    if (start < end) intervals.push({ startMs: start, endMs: end })
  }
  return intervals
}

export const archiveTimeZone = 'America/Los_Angeles'
export const HOUR_MS = DAY_MS / 24

export type CalendarScale = 'year' | 'month' | 'day'
export type CalendarPeriod = { scale: CalendarScale; key: string }
export type ChartPeriod = { scale: CalendarScale | 'week' | 'quarter'; key: string }

export function civilKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function localDay(atMs: number, timeZone = archiveTimeZone): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(atMs)
}

export function mondayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7
}

export function calendarPeriod(scale: CalendarScale, key: string): CalendarPeriod | null {
  const length = { year: 4, month: 7, day: 10 }[scale]
  if (key.length !== length || key.slice(0, 4) < '0001' || key.slice(0, 4) > '9998') return null
  return Number.isFinite(parseCivilDate(key + '-01-01'.slice(0, 10 - length))) ? { scale, key } : null
}

export function chartPeriod(scale: ChartPeriod['scale'], key: string): ChartPeriod | null {
  if (scale === 'quarter') return /^[0-9]{4}-Q[1-4]$/.test(key) && calendarPeriod('year', key.slice(0, 4)) ? { scale, key } : null
  if (scale !== 'week') return calendarPeriod(scale, key)
  return calendarPeriod('day', key) && mondayIndex(new Date(parseCivilDate(key))) === 0 ? { scale, key } : null
}

export function periodRange({ scale, key }: ChartPeriod) {
  const startDate = scale === 'quarter' ? key.slice(0, 4) + '-' + ['01', '04', '07', '10'][Number(key[6]) - 1] + '-01'
    : key + (scale === 'year' ? '-01-01' : scale === 'month' ? '-01' : '')
  const next = new Date(parseCivilDate(startDate))
  if (scale === 'year') next.setUTCFullYear(next.getUTCFullYear() + 1)
  else if (scale === 'quarter') next.setUTCMonth(next.getUTCMonth() + 3)
  else if (scale === 'month') next.setUTCMonth(next.getUTCMonth() + 1)
  else next.setUTCDate(next.getUTCDate() + (scale === 'week' ? 7 : 1))
  return { startDate, endDate: civilKey(next.getTime()) }
}

export function periodOn(date: string, scale: ChartPeriod['scale']): ChartPeriod {
  if (scale === 'year') return { scale, key: date.slice(0, 4) }
  if (scale === 'month') return { scale, key: date.slice(0, 7) }
  if (scale === 'quarter') return { scale, key: date.slice(0, 4) + '-Q' + Math.ceil(Number(date.slice(5, 7)) / 3) }
  if (scale === 'day') return { scale, key: date }
  const ms = parseCivilDate(date)
  return { scale, key: civilKey(ms - mondayIndex(new Date(ms)) * DAY_MS) }
}

export function adjacentPeriod(period: CalendarPeriod, direction: -1 | 1): CalendarPeriod | null {
  const { startDate, endDate } = periodRange(period)
  const date = direction === 1 ? endDate : civilKey(parseCivilDate(startDate) - DAY_MS)
  return calendarPeriod(period.scale, periodOn(date, period.scale).key)
}

export function civilDays(startDate: string, endDate: string): string[] {
  const start = parseCivilDate(startDate)
  const end = parseCivilDate(endDate)
  return Array.from({ length: Math.max(0, (end - start) / DAY_MS) }, (_, i) => civilKey(start + i * DAY_MS))
}

export function validMonthDay(key: string): boolean {
  return key.length === 5 && Number.isFinite(parseCivilDate('2000-' + key))
}
