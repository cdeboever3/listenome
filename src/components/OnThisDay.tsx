import { ArrowUpRight } from 'lucide-react'
import { useMemo } from 'react'
import { localDay, parseCivilDate } from '../analytics/calendar.ts'
import { memoriesOnDate } from '../analytics/temporal.ts'
import type { History, Query } from '../domain/model.ts'
import type { ExplorerNavigation } from '../app/explorer.ts'
import { day } from '../app/format.ts'
import { ArchiveLink } from './PeriodLinks.tsx'
import { ListeningTotals, PeriodHighlights } from './Temporal.tsx'

const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const monthDayName = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
export const memoryDateName = (key: string) => monthDayName.format(parseCivilDate('2000-' + key))

export function OnThisDay({ data, query, date, setDate, nav, now }: {
  data: History; query: Query; date: string; setDate: (date: string | null) => void
  nav: ExplorerNavigation; now: number
}) {
  const [month, dayNumber] = date.split('-')
  const maxDay = new Date(Date.UTC(2000, Number(month), 0)).getUTCDate()
  const memories = useMemo(() => memoriesOnDate(data, query, date, now), [data, query, date, now])
  const today = localDay(now, query.timeZone).slice(5)
  return (
    <section className="memories" aria-label="Historical listening memories">
      <div className="memory-picker">
        <h2>{memoryDateName(date)} <em>through the years</em></h2>
        <div className="memory-fields">
          <label className="field">Month
            <select value={month} onChange={(event) => {
              const next = event.target.value
              const days = new Date(Date.UTC(2000, Number(next), 0)).getUTCDate()
              setDate(next + '-' + String(Math.min(days, Number(dayNumber))).padStart(2, '0'))
            }}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={String(i + 1).padStart(2, '0')}>
                {monthName.format(Date.UTC(2000, i))}
              </option>)}
            </select>
          </label>
          <label className="field">Day
            <select value={dayNumber} onChange={(event) => setDate(month + '-' + event.target.value)}>
              {Array.from({ length: maxDay }, (_, i) => <option key={i} value={String(i + 1).padStart(2, '0')}>{i + 1}</option>)}
            </select>
          </label>
          <button className="plain memory-today" disabled={date === today} onClick={() => setDate(null)}>Today</button>
        </div>
      </div>
      {date === '02-29' && <p className="caption">February 29 comparisons include leap years only.</p>}
      {!memories.length && <p className="empty">There is no February 29 in this history’s year range.</p>}
      <div className="memory-years">
        {memories.map(({ period, summary, playHighlights }) => (
          <article className="memory-year" key={period.key}>
            <div className="memory-stamp">
              <h3>{period.key.slice(0, 4)}</h3>
              {summary && <ArchiveLink nav={nav} area="history" period={period} focusKey={'memory:' + period.key}
                label={'Open diary · ' + day(period.key)} className="period-link">Open diary <ArrowUpRight aria-hidden="true" /></ArchiveLink>}
            </div>
            {summary ? (
              <div>
                <ListeningTotals summary={summary} compact />
                {!!playHighlights?.artists.length && <p className="caption">
                  Highlights use plays when identified listening has no recorded duration.
                </p>}
                {!!summary.report.count && <PeriodHighlights report={playHighlights ?? summary.report}
                  period={period} metric={playHighlights ? 'count' : query.metric} nav={nav} compact />}
              </div>
            ) : <p className="period-coverage" data-coverage="future">Future date</p>}
          </article>
        ))}
      </div>
    </section>
  )
}
