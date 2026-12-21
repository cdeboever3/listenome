import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react'
import { adjacentPeriod, civilKey, DAY_MS, parseCivilDate, periodRange } from '../analytics/calendar.ts'
import type { CalendarPeriod } from '../analytics/calendar.ts'
import type { DiaryDetails, DiaryEntry } from '../analytics/report.ts'
import type { summarizePeriod } from '../analytics/temporal.ts'
import type { CoverageStatus, Report } from '../domain/report.ts'
import type { History, Query } from '../domain/model.ts'
import type { EntityKind, ExplorerNavigation } from '../app/explorer.ts'
import { amount, count, day, periodName, unit } from '../app/format.ts'
import { CalendarGrid, CalendarHelp, calendarLegend, VolumeChart } from './Activity.tsx'
import { ArchiveLink } from './PeriodLinks.tsx'

export type PeriodSummary = ReturnType<typeof summarizePeriod>

export function coverageLabel(coverage: CoverageStatus, plays: number) {
  if (coverage === 'unknown') return 'Missing coverage'
  if (coverage === 'partial') return 'Partial coverage'
  return plays ? 'Observed coverage' : 'Confirmed inactivity'
}

export function ListeningTotals({ summary, compact }: { summary: PeriodSummary; compact?: boolean }) {
  const { report, coverage, hasTimedListening } = summary
  const knownTime = report.count > report.unknownDurationCount
  const showZero = coverage === 'observed' && report.count === 0
  return (
    <div className={'period-totals' + (compact ? ' compact' : '')}>
      <p className="period-coverage" data-coverage={coverage}>{coverageLabel(coverage, report.count)}</p>
      <p className="period-figures">
        {report.count > 0 || showZero
          ? <strong>{count(report.count)} <span>{report.count === 1 ? 'play' : 'plays'}</span></strong>
          : <span>No plays recorded</span>}
        {knownTime || (showZero && hasTimedListening)
          ? <strong>{amount(report.observedMs + report.estimatedMs, 'duration')} <span>hours</span></strong>
          : <span>Listening time unavailable</span>}
      </p>
      {knownTime && <p className="caption">
        {amount(report.observedMs, 'duration')} h measured · {amount(report.estimatedMs, 'duration')} h estimated
        {!!report.unknownDurationCount && ' · ' + count(report.unknownDurationCount) + ' plays without duration'}
      </p>}
      {!knownTime && !!report.unknownDurationCount && <p className="caption">{count(report.unknownDurationCount)} plays without duration</p>}
    </div>
  )
}

export function periodDateLabel(period: CalendarPeriod) {
  const { startDate, endDate } = periodRange(period)
  const through = civilKey(parseCivilDate(endDate) - DAY_MS)
  return startDate === through ? day(startDate) : day(startDate) + ' – ' + day(through)
}

export function TemporalNav({ period, nav }: { period: CalendarPeriod; nav: ExplorerNavigation }) {
  const previous = adjacentPeriod(period, -1)
  const next = adjacentPeriod(period, 1)
  const year = { scale: 'year', key: period.key.slice(0, 4) } as const
  const month = { scale: 'month', key: period.key.slice(0, 7) } as const
  return (
    <div className="temporal-nav">
      <nav className="breadcrumbs" aria-label="Breadcrumbs">
        <ArchiveLink nav={nav} area="history" focusKey="crumb-history">History</ArchiveLink>
        {period.scale !== 'year' && <>
          <span aria-hidden="true">/</span>
          <ArchiveLink nav={nav} area="history" period={year} focusKey="crumb-year">{periodName(year.key)}</ArchiveLink>
        </>}
        {period.scale === 'day' && <>
          <span aria-hidden="true">/</span>
          <ArchiveLink nav={nav} area="history" period={month} focusKey="crumb-month">{periodName(month.key)}</ArchiveLink>
        </>}
        <span aria-hidden="true">/</span><span aria-current="page">{periodName(period.key)}</span>
      </nav>
      <nav className="period-steps" aria-label={'Adjacent ' + period.scale + 's'}>
        {previous && <ArchiveLink nav={nav} area="history" period={previous} focusKey="previous-period"
          label={'Previous ' + period.scale + ' · ' + periodName(previous.key)}><ArrowLeft aria-hidden="true" /> {periodName(previous.key)}</ArchiveLink>}
        {next && <ArchiveLink nav={nav} area="history" period={next} focusKey="next-period"
          label={'Next ' + period.scale + ' · ' + periodName(next.key)}>{periodName(next.key)} <ArrowRight aria-hidden="true" /></ArchiveLink>}
      </nav>
    </div>
  )
}

const rankingGroups = [['artist', 'artists'], ['album', 'albums'], ['track', 'tracks']] as const
type HighlightsRow = { id: string; name: string; value: number; artistName?: string }

export function PeriodHighlights({ report, period, metric, nav, compact = false }: {
  report: Report; period: CalendarPeriod; metric: Query['metric']; nav: ExplorerNavigation; compact?: boolean
}) {
  return (
    <div className={'period-highlights' + (compact ? ' compact' : '')}>
      {rankingGroups.map(([kind, plural]) => {
        const rows: HighlightsRow[] = report[plural].slice(0, compact ? 1 : 5)
        if (compact && !rows.length) return null
        return (
          <section key={kind}>
            {compact ? <h4>Top {kind}</h4> : <h2>Top {plural}</h2>}
            {rows.length ? <ol>{rows.map((row) => (
              <li key={row.id}>
                <ArchiveLink nav={nav} area="history" period={period} entity={{ kind, id: row.id }}
                  className="period-ranked" focusKey={period.key + ':top-' + kind + ':' + row.id}>
                  <span><strong>{row.name}</strong>{row.artistName && <small>{row.artistName}</small>}</span>
                  <span className="ranking-value">{amount(row.value, metric)} {unit(metric)}</span>
                </ArchiveLink>
              </li>
            ))}</ol> : <p className="caption">No identified {plural} with available {unit(metric)}.</p>}
          </section>
        )
      })}
    </div>
  )
}

type Discoveries = { artists: Map<string, string>; tracks: Map<string, string> }

function FirstObserved({ data, period, discoveries, nav }: {
  data: History; period: CalendarPeriod; discoveries: Discoveries; nav: ExplorerNavigation
}) {
  const lists: [EntityKind, string, { id: string; name: string; date: string }[]][] = [
    ['artist', 'artists', data.artists.flatMap(({ id, name }) => {
      const date = discoveries.artists.get(id)
      return date?.startsWith(period.key) ? [{ id, name, date }] : []
    })],
  ]
  if (period.scale === 'month') lists.push(['track', 'tracks', data.tracks.flatMap(({ id, name }) => {
    const date = discoveries.tracks.get(id)
    return date?.startsWith(period.key) ? [{ id, name, date }] : []
  })])
  return (
    <section className="first-observed">
      <h2>First observed</h2>
      <p className="caption">First qualifying plays in the available history under this attribution filter. Earlier listening may be missing.</p>
      <div className="first-observed-lists">
        {lists.map(([kind, label, items]) => {
          const sorted = items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          const renderItem = ({ id, name, date }: typeof sorted[number]) => (
            <li key={id}>
              <ArchiveLink nav={nav} area="history" period={period} entity={{ kind, id }} focusKey={'first:' + kind + ':' + id} className="period-ranked">
                <strong>{name}</strong><time className="ranking-value" dateTime={date}>{day(date)}</time>
              </ArchiveLink>
            </li>
          )
          return (
            <section key={kind}>
              <h3>{count(sorted.length)} {label}</h3>
              <ul>{sorted.slice(0, 5).map(renderItem)}</ul>
              {sorted.length > 5 && <details><summary>Show all {count(sorted.length)} {label}</summary>
                <ul>{sorted.slice(5).map(renderItem)}</ul>
              </details>}
            </section>
          )
        })}
      </div>
    </section>
  )
}

function Diary({ diary, report, period, timeZone, nav }: {
  diary: DiaryDetails; report: Report; period: CalendarPeriod; timeZone: string; nav: ExplorerNavigation
}) {
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  function row({ event, track }: DiaryEntry) {
    const profile = track && report.getTrackProfile(track.id)
    const dateTime = new Date(event.atMs).toISOString()
    return (
      <li key={event.id} className="diary-row">
        <time dateTime={dateTime}>{clock.format(event.atMs)}</time>
        <div>
          {track ? <ArchiveLink nav={nav} area="history" period={period} entity={{ kind: 'track', id: track.id }}
            focusKey={event.id + ':track'} className="diary-track">{track.name}</ArchiveLink> : <strong>Unidentified track</strong>}
          <div className="diary-credits">
            {track && profile && <ArchiveLink nav={nav} area="history" period={period} entity={{ kind: 'artist', id: track.artistId }}
              focusKey={event.id + ':artist'}>{profile.artistName}</ArchiveLink>}
            {track && profile && <ArchiveLink nav={nav} area="history" period={period} entity={{ kind: 'album', id: track.albumId }}
              focusKey={event.id + ':album'}>{profile.album}</ArchiveLink>}
          </div>
        </div>
        <span className="diary-duration">{event.duration.kind === 'unknown' ? 'Duration unavailable' :
          Math.floor(event.duration.ms / 60_000) + ':' + String(Math.floor(event.duration.ms / 1000) % 60).padStart(2, '0') +
          ' ' + (event.duration.kind === 'observed' ? 'measured' : 'estimated')}</span>
      </li>
    )
  }
  return (
    <section className="diary">
      <h2>Listening diary</h2>
      <p className="caption">Local timestamps follow the recorded event time. Playback exports may record the end of a play.</p>
      {diary.entries.length ? <ol>{diary.entries.map(row)}</ol> : <p className="empty">No qualifying plays were recorded for this day.</p>}
    </section>
  )
}

export function Temporal({ summary, period, data, query, nav, discoveries, pin, setPin }: {
  summary: PeriodSummary; period: CalendarPeriod; data: History; query: Query; nav: ExplorerNavigation
  discoveries: Discoveries | null; pin: string | null; setPin: (key: string | null) => void
}) {
  const { report, dates, diary } = summary
  const maximum = Math.max(0, ...report.days.map(({ value }) => value ?? 0))
  const calendarTitle = period.scale === 'year' ? 'A year of listening' : 'Daily listening'
  return (
    <div className="temporal">
      <ListeningTotals summary={summary} />
      {period.scale === 'year' && <VolumeChart bins={report.monthly} metric={query.metric} scale="month"
        period={pin} pin={(key) => setPin(pin === key ? null : key)} rangeLabel={period.key} actions={{ nav, ...dates }} />}
      {period.scale !== 'day' && (
        <section className="period-calendar">
          <h2>{calendarTitle}</h2>
          <CalendarHelp title={calendarTitle} metric={query.metric} annual={period.scale === 'year'} />
          <p className="caption">{unit(query.metric)} per day · {calendarLegend}</p>
          <div className={period.scale === 'year' ? 'annual-calendar' : 'month-calendar'}>
            {report.monthly.map(({ key }) => (
              <section key={key} className="calendar-month">
                {period.scale === 'year' && <h3>
                  <ArchiveLink nav={nav} area="history" period={{ scale: 'month', key }} focusKey={'month:' + key}>
                    {periodName(key)} <ArrowUpRight aria-hidden="true" />
                  </ArchiveLink>
                </h3>}
                <CalendarGrid days={report.days.filter((date) => date.key.startsWith(key))} activeMonth={key}
                  metric={query.metric} nav={nav} maximum={maximum} compact={period.scale === 'year'} legend={false} />
              </section>
            ))}
          </div>
        </section>
      )}
      {diary ? (
        <>
          <VolumeChart bins={diary.hours} metric={query.metric} scale="hour" rangeLabel={day(period.key)} />
          <div className="day-reading">
            <Diary diary={diary} report={report} period={period} timeZone={query.timeZone} nav={nav} />
            <PeriodHighlights report={report} period={period} metric={query.metric} nav={nav} />
          </div>
        </>
      ) : <PeriodHighlights report={report} period={period} metric={query.metric} nav={nav} />}
      {discoveries && <FirstObserved data={data} period={period} discoveries={discoveries} nav={nav} />}
    </div>
  )
}
