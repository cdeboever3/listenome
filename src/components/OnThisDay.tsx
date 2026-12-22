import { Cover } from './Cover.tsx'
import { ArrowUpRight, ArrowLeft, ArrowRight, Shuffle } from 'lucide-react'
import { useMemo } from 'react'
import { civilKey, DAY_MS, localDay, parseCivilDate } from '../analytics/calendar.ts'
import { anniversaryOptions, highlights, memoriesOnDate } from '../analytics/temporal.ts'
import type { History, Query } from '../domain/model.ts'
import type { ExplorerNavigation } from '../app/explorer.ts'
import { amount, count, day } from '../app/format.ts'
import { ArchiveLink } from './PeriodLinks.tsx'
import { coverageLabel } from './Temporal.tsx'

const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const monthDayName = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
export const memoryDateName = (key: string) => monthDayName.format(parseCivilDate('2000-' + key))

export function OnThisDay({ data, query, date, setDate, nav, now, first, showQuiet, setQuiet }: {
  data: History; query: Query; date: string; setDate: (date: string | null) => void
  first: ReadonlyMap<string, string>
  showQuiet: boolean
  setQuiet: (value: boolean) => void
  nav: ExplorerNavigation; now: number
}) {
  const [month, dayNumber] = date.split('-')
  const maxDay = new Date(Date.UTC(2000, Number(month), 0)).getUTCDate()
  const memories = useMemo(() => memoriesOnDate(data, query, date, now), [data, query, date, now])
  const localDate = localDay(now, query.timeZone)
  const today = localDate.slice(5)
  const notes = highlights(memories, first)
  const surprises = anniversaryOptions(first, localDate, date)
  const shift = (delta: number) => setDate(civilKey(parseCivilDate('2000-' + date) + delta * DAY_MS).slice(5))
  const active = memories.filter(year => year.summary?.report.count)
  return (
    <section className="memories" aria-label="Historical listening memories">
      <div className="memory-picker">
        <h2 aria-live="polite">{memoryDateName(date)} <em>through the years</em></h2>
        <div className="memory-fields">
          <button className="plain" aria-label="Previous date" onClick={() => shift(-1)}><ArrowLeft /></button>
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
          <button className="plain" aria-label="Next date" onClick={() => shift(1)}><ArrowRight /></button>
          {!!surprises.length && <button className="plain" onClick={() => setDate(surprises[Math.floor(Math.random() * surprises.length)])}>
            <Shuffle /> Surprise me
          </button>}
          <button className="plain memory-today" disabled={date === today} onClick={() => setDate(null)}>Today</button>
        </div>
      </div>
      {date === '02-29' && <p className="caption">February 29 comparisons include leap years only.</p>}
      {memories.length > active.length && <label className="quiet-toggle">
        <input type="checkbox" checked={showQuiet} onChange={e => setQuiet(e.target.checked)} />
        Show years without recorded plays
      </label>}
      {!active.length && (!showQuiet || !memories.length) && <p className="empty">No recorded listening on this date. Try another day.</p>}
      <div className="memory-years">
        {memories.map(({ period, summary, playHighlights }, i) => {
          if (!showQuiet && !summary?.report.count) return null
          const report = playHighlights ?? summary?.report
          const album = report?.albums[0]
          const artist = report?.artists[0]
          const track = report?.tracks[0]
          const link = (kind: 'artist' | 'album' | 'track', row: { id: string; name: string; artistName?: string }) =>
            <ArchiveLink nav={nav} area="library" period={period} entity={{ kind, id: row.id }}
              focusKey={period.key + ':' + kind}>{row.name}{row.artistName && row.artistName !== artist?.name && ' · ' + row.artistName}</ArchiveLink>
          return (
            <article className="memory-year" key={period.key}>
              <div className="memory-stamp">
                <h3>{period.key.slice(0, 4)}</h3>
                {summary && <ArchiveLink nav={nav} area="history" period={period} focusKey={'memory:' + period.key}
                  label={'Open diary · ' + day(period.key)} className="period-link">Open diary <ArrowUpRight aria-hidden="true" /></ArchiveLink>}
              </div>
              {report?.count ? <div className="memory-music">
                <Cover album={album} />
                <div>
                  <h4>{artist ? link('artist', artist) : 'Unidentified listening'}</h4>
                  {album && <p>Album · {link('album', album)}</p>}
                  {track && <p>Track · {link('track', track)}</p>}
                  {notes[i] && <p className="memory-note">{notes[i]}</p>}
                  <p className="caption">{count(report.count)} {report.count === 1 ? 'play' : 'plays'}
                    {report.count > report.unknownDurationCount && ' · ' + amount(report.observedMs + report.estimatedMs, 'duration') + ' hours'}
                    {!!report.unknownDurationCount && (report.count === report.unknownDurationCount ? ' · Time unavailable' : ' · Some time unavailable')}
                    {playHighlights && ' · Ranked by plays'}
                  </p>
                  <details><summary>Data details</summary>
                    {coverageLabel(summary!.coverage, report.count)} · {amount(report.observedMs, 'duration')} h measured · {amount(report.estimatedMs, 'duration')} h estimated · {report.unknownDurationCount} plays without duration
                  </details>
                </div>
              </div> : <p>{summary ? coverageLabel(summary.coverage, 0) : 'Future date'}</p>}
            </article>
          )
        })}
      </div>
    </section>
  )
}
