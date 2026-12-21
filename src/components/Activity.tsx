import { useId, useState } from 'react'
import { civilDays, mondayIndex, parseCivilDate, periodRange } from '../analytics/calendar.ts'
import type { ChartPeriod } from '../analytics/calendar.ts'
import { amount, day, month, periodName, unit } from '../app/format.ts'
import { quantityAxis, TimeGrid, useWidth } from '../charts/plot.tsx'
import type { Query } from '../domain/model.ts'
import type { Month, Report } from '../domain/report.ts'
import type { ExplorerNavigation } from '../app/explorer.ts'
import { ChartHelp } from './ChartHelp.tsx'
import { ArchiveLink, OpenPeriod } from './PeriodLinks.tsx'
import type { PeriodActions } from './PeriodLinks.tsx'

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const clock = (hour: number) => hour === 0 ? '12 am' : hour < 12 ? hour + ' am' : hour === 12 ? '12 pm' : (hour - 12) + ' pm'

function coverageText(coverage: Month['coverage']) {
  return coverage === 'unknown' ? 'No known coverage' : coverage + ' coverage'
}

function metricText(value: number | null, metric: Query['metric']) {
  return value === null ? 'Unavailable' : amount(value, metric) + ' ' + (metric === 'count' && value === 1 ? 'play' : unit(metric))
}

function intensity(value: number | null, maximum: number) {
  return { '--intensity': value && maximum ? 18 + 82 * Math.sqrt(value / maximum) + '%' : '0%' } as React.CSSProperties
}

type VolumeBin = Month & { skipped?: boolean; repeated?: boolean }

export function VolumeChart({
  bins, metric, scale, period, pin, actions, controls, rangeLabel,
}: {
  bins: VolumeBin[]
  metric: Query['metric']
  scale: 'month' | 'year' | 'hour'
  period?: string | null
  pin?: (date: string) => void
  actions?: PeriodActions
  controls?: React.ReactNode
  rangeLabel?: string
}) {
  const [inspected, setInspected] = useState<number | null>(null)
  const [hourPin, setHourPin] = useState<number | null>(null)
  const heading = useId()
  const { ref, width } = useWidth()
  const hourly = scale === 'hour'
  const title = hourly ? 'Listening by hour' : actions && !controls ? 'Monthly listening' : 'Listening totals'
  const pinned = hourly ? hourPin ?? -1 : bins.findIndex((bin) => bin.key === period)
  const active = inspected ?? pinned
  const gutter = 48
  const height = 102
  const chartWidth = Math.max(1, width - gutter - 8)
  const dx = chartWidth / Math.max(1, bins.length)
  const quantity = quantityAxis(bins.map(({ value }) => value), metric)
  const candidates = bins.flatMap((bin, i) =>
    (hourly ? i % 6 === 0 : scale === 'year' || bins.length <= 12 || bin.key.endsWith('-01')) ? [{ ...bin, i }] : [],
  )
  const stride = Math.max(1, Math.ceil(candidates.length * 43 / chartWidth))
  const ticks = candidates.filter((_, i) => i % stride === 0)
  const selected = bins[active]
  const label = (key: string) => hourly ? clock(Number(key)) : periodName(key)
  const indexAt = (svg: SVGSVGElement, x: number) => Math.floor((x - svg.getBoundingClientRect().left - gutter) / dx)
  function toggle(i: number) {
    if (!bins[i]) return
    if (scale === 'hour') setHourPin(i === pinned ? null : i)
    else if (pin) pin(bins[i].key)
  }
  return (
    <section className="activity-totals">
      <div className="section-title">
        <h2 id={heading}>{title}</h2>
        {controls}
      </div>
      <ChartHelp title={title} metric={metric}>
        <p>Bar height shows absolute {unit(metric)} on the vertical axis. The horizontal axis shows {hourly ? 'local clock hours' : 'calendar periods'}. Hatching marks unavailable values and underlines indicate partial coverage.</p>
        <p>Hover or use arrow keys to inspect. Click, tap or press Enter to pin a value.
          {hourly ? ' A skipped spring hour has no value. Both occurrences of a repeated fall hour share one bar.' : ' Use Open period below the chart to visit the pinned summary.'}</p>
      </ChartHelp>
      <p className="caption chart-units">{hourly ? 'Hourly' : scale === 'year' ? 'Yearly' : 'Monthly'} {unit(metric)}{rangeLabel && ' · ' + rangeLabel}</p>
      <div ref={ref}>
        <svg
          className="activity-plot"
          width="100%"
          height={height + 34}
          role="group"
          tabIndex={0}
          aria-labelledby={heading}
          onPointerMove={(event) => {
            const i = indexAt(event.currentTarget, event.clientX)
            setInspected(bins[i] ? i : null)
          }}
          onPointerLeave={() => setInspected(null)}
          onClick={(event) => toggle(indexAt(event.currentTarget, event.clientX))}
          onFocus={() => setInspected(Math.max(0, pinned))}
          onBlur={() => setInspected(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggle(active)
            }
            if (event.key === 'Escape') setInspected(null)
            const next = {
              Home: 0, End: bins.length - 1, ArrowLeft: active - 1, ArrowRight: active + 1,
            }[event.key]
            if (next === undefined) return
            event.preventDefault()
            setInspected(Math.max(0, Math.min(bins.length - 1, next)))
          }}
        >
          <g transform={`translate(${gutter}, 9)`} aria-hidden="true">
            <TimeGrid months={bins} ticks={ticks} dx={dx} height={height} />
            {quantity.ticks.map(({ label, value }) => {
              const y = height * (1 - value / quantity.max)
              return (
                <g key={value}>
                  <line x2={chartWidth} y1={y} y2={y} className="total-guide" />
                  <text x={-8} y={y} textAnchor="end" dominantBaseline="middle" className="axis total-tick">{label}</text>
                </g>
              )
            })}
            {bins.map(({ key, value }, i) => value === null ? null : (
              <rect
                key={key}
                x={(i + 0.12) * dx}
                y={height - Math.max(1, height * value / quantity.max)}
                width={dx * 0.76}
                height={Math.max(1, height * value / quantity.max)}
                className="listening-bar"
              />
            ))}
            {ticks.map(({ key, i }) => (
              <text key={key} x={Math.min(i * dx, chartWidth - 30)} y={height + 22} className="axis">
                {hourly ? clock(Number(key)) : scale === 'year' || bins.length > 12 ? key.slice(0, 4) : month(key).slice(0, 3)}
              </text>
            ))}
            {selected && <line className="cursor-line" x1={(active + 0.5) * dx} x2={(active + 0.5) * dx} y2={height} />}
          </g>
        </svg>
      </div>
      <p className="caption" aria-live="polite">
        {selected ? label(selected.key) + ' · ' + (selected.skipped ? 'Skipped by daylight saving' :
          metricText(selected.value, metric) + ' · ' + coverageText(selected.coverage) + (selected.repeated ? ' · Repeated hour' : ''))
          : 'Use arrow keys to inspect and Enter to pin'}
      </p>
      {hourly && bins.some(({ skipped, repeated }) => skipped || repeated) && (
        <p className="caption">{bins.some(({ skipped }) => skipped) ? 'Daylight saving skips 2 am.' : 'The 1 am bar combines both occurrences at the fall clock change.'}</p>
      )}
      {actions && scale !== 'hour' && <OpenPeriod actions={actions} period={pinned < 0 ? null : { scale, key: bins[pinned].key }} context="volume-period" />}
    </section>
  )
}

function Rhythm({ report, query }: { report: Report; query: Query }) {
  const [active, setActive] = useState(0)
  const maximum = Math.max(0, ...report.rhythm.flat().map((value) => value ?? 0))
  const row = Math.floor(active / 24)
  const hour = active % 24
  const desc = useId()
  return (
    <section className="rhythm">
      <h2>Listening by hour and weekday</h2>
      <ChartHelp title="Listening by hour and weekday" metric={query.metric}>
        <p>Rows are weekdays and columns are local clock hours. Each cell sums {unit(query.metric)} at that weekday and hour across the selected range. Stronger color shows more activity on a shared square-root intensity scale.</p>
        <p>Use arrow keys, hover or tap to inspect. Hatching marks hours without coverage or usable values.</p>
      </ChartHelp>
      <div className="rhythm-axis" aria-hidden="true">
        {[0, 6, 12, 18].map((hour) => <span key={hour}>{clock(hour)}</span>)}
      </div>
      <div
        className="rhythm-grid"
        tabIndex={0}
        role="group"
        aria-label="Local hour of week"
        aria-describedby={desc}
        onKeyDown={(event) => {
          const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -24, ArrowDown: 24 }[event.key]
          if (delta === undefined) return
          event.preventDefault()
          setActive(Math.max(0, Math.min(167, active + delta)))
        }}
      >
        {report.rhythm.map((values, i) => (
          <div className="rhythm-row" key={weekdays[i]}>
            <span>{weekdays[i]}</span>
            {values.map((value, h) => (
              <span
                key={h}
                className="rhythm-cell"
                data-gap={value === null || undefined}
                data-active={i * 24 + h === active || undefined}
                style={intensity(value, maximum)}
                onPointerEnter={() => setActive(i * 24 + h)}
                onPointerDown={() => setActive(i * 24 + h)}
                aria-hidden="true"
              />
            ))}
          </div>
        ))}
      </div>
      <p id={desc} className="caption" aria-live="polite">
        {weekdays[row]} {clock(hour)} · {metricText(report.rhythm[row]?.[hour] ?? null, query.metric)}
        {' · '}{query.timeZone}
      </p>
    </section>
  )
}

export function CalendarHelp({ title, metric, annual = false }: { title: string; metric: Query['metric']; annual?: boolean }) {
  return (
    <ChartHelp title={title} metric={metric}>
      <p>Each square is a local calendar day. Weeks begin on Monday. Color intensity uses a shared square-root scale across {annual ? 'the year' : 'the displayed month'}.</p>
      <p>Use Tab to enter a month and arrow keys to move by day or week. Select a day to open its diary. Hatching marks unavailable values and underlines mark partial coverage.</p>
    </ChartHelp>
  )
}

export const calendarLegend = 'Stronger color shows more listening. Hatching marks unavailable values. Underlines mark partial coverage.'

export function CalendarGrid({
  days, metric, activeMonth, nav, maximum = Math.max(0, ...days.map(({ value }) => value ?? 0)), compact = false, legend = true,
}: {
  days: Month[]
  metric: Query['metric']
  activeMonth: string
  nav: ExplorerNavigation
  maximum?: number
  compact?: boolean
  legend?: boolean
}) {
  const [inspected, setInspected] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const { startDate, endDate } = periodRange({ scale: 'month', key: activeMonth })
  const offset = mondayIndex(new Date(parseCivilDate(startDate)))
  const byDay = new Map(days.map((entry) => [entry.key, entry]))
  const dates = civilDays(startDate, endDate)
  const focusDay = focused && byDay.has(focused) ? focused : days[0]?.key
  const selected = inspected ? byDay.get(inspected) : undefined
  const label = (entry: Month) => day(entry.key) + ' · ' + metricText(entry.value, metric) + ' · ' + coverageText(entry.coverage)
  return (
    <>
      <div className="local-calendar" role="group" aria-label={month(activeMonth) + ' calendar'}
        onKeyDown={(event) => {
          const key = (event.target as HTMLElement).dataset.navFocus
          const i = key ? dates.indexOf(key.slice(9)) : -1
          if (i < 0) return
          const next = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - 7, ArrowDown: i + 7,
            Home: dates.indexOf(days[0]?.key), End: dates.indexOf(days.at(-1)?.key ?? '') }[event.key]
          if (next === undefined) return
          event.preventDefault()
          const date = dates[next]
          if (date) event.currentTarget.querySelector<HTMLElement>('[data-nav-focus="calendar:' + date + '"]')?.focus()
        }}>
        {weekdays.map((weekday) => <span className="calendar-weekday" key={weekday}>{compact ? weekday[0] : weekday}</span>)}
        {Array.from({ length: offset }, (_, i) => <span aria-hidden="true" key={'pad' + i} />)}
        {dates.map((key, i) => {
          const entry = byDay.get(key)
          if (!entry) return <span key={key} aria-hidden="true" className="calendar-outside">{i + 1}</span>
          return (
            <span className="calendar-tile" key={key}
              data-gap={entry.value === null || undefined}
              data-partial={entry.coverage === 'partial' || undefined}
              style={intensity(entry.value, maximum)}
              onFocus={() => {
                setFocused(key)
                setInspected(key)
              }}
              onPointerEnter={() => setInspected(key)}
            >
              <ArchiveLink nav={nav} area="history" period={{ scale: 'day', key }} focusKey={'calendar:' + key}
                label={label(entry)} tabIndex={key === focusDay ? 0 : -1}>{i + 1}</ArchiveLink>
            </span>
          )
        })}
      </div>
      {!compact && <p className="caption" aria-live="polite">{selected ? label(selected) : legend ? calendarLegend : ''}</p>}
    </>
  )
}

export function Activity({
  report, query, period, pin, calendarMonth, selectMonth, totalsScale, setTotalsScale, actions,
}: {
  report: Report
  query: Query
  period: ChartPeriod | null
  pin: (period: ChartPeriod | null) => void
  calendarMonth: string | null
  selectMonth: (month: string) => void
  totalsScale: 'month' | 'year'
  setTotalsScale: (scale: 'month' | 'year') => void
  actions: PeriodActions
}) {
  const pinnedDate = period ? periodRange(period).startDate : null
  const desired = calendarMonth ?? pinnedDate?.slice(0, 7)
  const activeMonth = report.monthly.find((bin) => bin.key === desired)?.key ?? report.monthly.at(-1)?.key
  const pinned = pinnedDate?.slice(0, totalsScale === 'month' ? 7 : 4)
  const bins = totalsScale === 'month' ? report.monthly : report.yearly
  const choose = (key: string) => {
    const date = periodRange({ scale: totalsScale, key }).startDate
    const inside = date < query.startDate ? query.startDate : date
    pin(key === pinned ? null : { scale: totalsScale, key })
    selectMonth(inside.slice(0, 7))
  }
  return (
    <div className="activity">
      <VolumeChart key={totalsScale} bins={bins} metric={query.metric} scale={totalsScale} period={pinned} pin={choose} actions={actions}
        controls={<label className="field">
          Totals interval
          <select value={totalsScale} onChange={(event) => setTotalsScale(event.target.value === 'year' ? 'year' : 'month')}>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
        </label>}
      />
      <div className="activity-detail">
        {activeMonth && <section className="daily-listening">
          <div className="section-title">
            <h2>Daily listening</h2>
            <label className="field">
              Calendar month
              <select value={activeMonth} onChange={(event) => selectMonth(event.target.value)}>
                {report.monthly.map(({ key }) => <option key={key} value={key}>{month(key)}</option>)}
              </select>
            </label>
          </div>
          <CalendarHelp title="Daily listening" metric={query.metric} />
          <ArchiveLink nav={actions.nav} area="history" period={{ scale: 'month', key: activeMonth }}
            className="period-link" focusKey="activity-calendar-month">Open month · {month(activeMonth)}</ArchiveLink>
          <CalendarGrid key={activeMonth} days={report.days.filter(({ key }) => key.startsWith(activeMonth))}
            activeMonth={activeMonth} metric={query.metric} nav={actions.nav} />
        </section>}
        <Rhythm report={report} query={query} />
      </div>
    </div>
  )
}
