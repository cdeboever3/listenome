import type { History, Query } from '../domain/model.ts'
import { calendarPeriod, localDay, periodRange, validMonthDay } from './calendar.ts'
import type { CalendarPeriod } from './calendar.ts'
import { evidenceDates, hasDuration } from './events.ts'
import { analyze } from './report.ts'
import type { DiaryDetails } from './report.ts'

export function summarizePeriod(data: History, query: Query, period: CalendarPeriod, withDiary = false) {
  const dates = periodRange(period)
  const diary: DiaryDetails | undefined = withDiary && period.scale === 'day' ? { entries: [], hours: [] } : undefined
  const report = analyze(data, { ...query, ...dates, artistId: null }, 'month', diary)
  const bin = period.scale === 'year' ? report.yearly[0] : period.scale === 'month' ? report.monthly[0] : report.days[0]
  return { dates, report, diary, coverage: bin.coverage, hasTimedListening: hasDuration(data, query.listenerId) }
}

export function memoriesOnDate(data: History, query: Query, monthDay: string, now = Date.now()) {
  if (!validMonthDay(monthDay)) return []
  const today = localDay(now, query.timeZone)
  const span = evidenceDates(data, query.listenerId, query.timeZone)
  const currentYear = Number(today.slice(0, 4))
  const firstYear = Math.min(currentYear, Number(span?.first.slice(0, 4) ?? currentYear))
  const lastYear = Math.max(currentYear, Number(span?.last.slice(0, 4) ?? currentYear))
  const years = []
  for (let year = lastYear; year >= firstYear; year--) {
    const date = String(year).padStart(4, '0') + '-' + monthDay
    const period = calendarPeriod('day', date)
    if (!period) continue
    const summary = date > today ? null : summarizePeriod(data, query, period)
    const playHighlights = query.metric === 'duration' && summary?.report.count && !summary.report.artists.length
      ? summarizePeriod(data, { ...query, metric: 'count' }, period).report
      : null
    years.push({ period, summary, playHighlights })
  }
  return years
}
