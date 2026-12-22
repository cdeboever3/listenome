import { heat, HeatLegend } from '../charts/Heat.tsx'
import { useId, useState } from 'react'
import { civilDays, mondayIndex, parseCivilDate, periodRange } from '../analytics/calendar.ts'
import { amount, day, month, periodName, unit } from '../app/format.ts'
import { quantityAxis, TimeGrid, useWidth } from '../charts/plot.tsx'
import type { Query } from '../domain/model.ts'
import type { Month, Report } from '../domain/report.ts'
import type { ExplorerNavigation } from '../app/explorer.ts'
import { ChartHelp } from './ChartHelp.tsx'
import { ArchiveLink } from './PeriodLinks.tsx'
import type { PeriodActions } from './PeriodLinks.tsx'

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const clock = (hour: number) => hour === 0 ? '12 am' : hour < 12 ? hour + ' am' : hour === 12 ? '12 pm' : (hour - 12) + ' pm'

function metricText(value: number | null, metric: Query['metric']) {
  return value === null ? 'Unavailable' : amount(value, metric) + ' ' + (metric === 'count' && value === 1 ? 'play' : unit(metric))
}

type VolumeBin = Month & { skipped?: boolean; repeated?: boolean }

export function VolumeChart({
  bins, metric, scale, actions, controls, rangeLabel,
}: {
  bins: VolumeBin[]
  metric: Query['metric']
  scale: 'month' | 'year' | 'hour'
  actions?: PeriodActions
  controls?: React.ReactNode
  rangeLabel?: string
}) {
  const [inspected, setInspected] = useState<number | null>(null)
  const heading = useId()
  const { ref, width } = useWidth()
  const hourly = scale === 'hour'
  const title = hourly ? 'Listening by hour' : actions && !controls ? 'Monthly listening' : 'Listening totals'
  const active = inspected ?? -1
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
  function activate(i: number) {
    if (!bins[i]) return
    if (scale === 'hour') setInspected(i)
    else actions?.nav.navigate('history', null, { scale, key: bins[i].key })
  }
  return (
    <section className="activity-totals">
      <div className="section-title">
        <h2 id={heading}>{title}</h2>
        {controls}
      </div>
      <ChartHelp title={title} metric={metric}>
        <p>Bar height shows absolute {unit(metric)} on the vertical axis. The horizontal axis shows {hourly ? 'local clock hours' : 'calendar periods'}. Shading marks unavailable values.</p>
        <p>Hover or use arrow keys to inspect.
          {hourly ? ' A skipped spring hour has no value. Both occurrences of a repeated fall hour share one bar.' : ' Click, tap or press Enter to visit the full calendar summary.'}</p>
      </ChartHelp>
      <p className="caption chart-units">{hourly ? 'Hourly' : scale === 'year' ? 'Yearly' : 'Monthly'} {unit(metric)}{rangeLabel && ' · ' + rangeLabel}</p>
      <div ref={ref}>
        <svg
          className="activity-plot"
          width="100%"
          height={height + 34}
          role="group"
          tabIndex={0}
          data-nav-focus="volume-plot"
          aria-labelledby={heading}
          onPointerDown={event => setInspected(indexAt(event.currentTarget, event.clientX))}
          onPointerMove={(event) => {
            const i = indexAt(event.currentTarget, event.clientX)
            setInspected(bins[i] ? i : null)
          }}
          onPointerLeave={() => setInspected(null)}
          onClick={(event) => activate(indexAt(event.currentTarget, event.clientX))}
          onFocus={event => { if (event.target.matches(':focus-visible')) setInspected(0) }}
          onBlur={() => setInspected(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              activate(active)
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
          metricText(selected.value, metric) + (selected.repeated ? ' · Repeated hour' : ''))
          : hourly ? 'Hover, tap or use arrow keys to inspect' : 'Use arrow keys to inspect · Enter opens the summary'}
      </p>
      {hourly && bins.some(({ skipped, repeated }) => skipped || repeated) && (
        <p className="caption">{bins.some(({ skipped }) => skipped) ? 'Daylight saving skips 2 am.' : 'The 1 am bar combines both occurrences at the fall clock change.'}</p>
      )}
    </section>
  )
}

function Rhythm({ report, query }: { report: Report; query: Query }) {
  const [active, setActive] = useState(-1)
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
      <HeatLegend maximum={maximum} metric={query.metric} />
      <div className="rhythm-axis" aria-hidden="true">
        {[0, 6, 12, 18].map((hour) => <span key={hour}>{clock(hour)}</span>)}
      </div>
      <div
        className="rhythm-grid"
        tabIndex={0}
        role="group"
        aria-label="Local hour of week"
        aria-describedby={desc}
        onPointerLeave={() => setActive(-1)}
        onBlur={() => setActive(-1)}
        onFocus={e => { if (e.target.matches(':focus-visible')) setActive(0) }}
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
                style={heat(value, maximum)}
                onPointerEnter={() => setActive(i * 24 + h)}
                onClick={() => setActive(i * 24 + h)}
                aria-hidden="true"
              />
            ))}
          </div>
        ))}
      </div>
      <p id={desc} className="caption" aria-live="polite">
        {active < 0 ? 'Hover, tap or use arrow keys to inspect' :
          weekdays[row] + ' ' + clock(hour) + ' · ' + metricText(report.rhythm[row]?.[hour] ?? null, query.metric) + ' · ' + query.timeZone}
      </p>
    </section>
  )
}

export function CalendarHelp({ title, metric, annual = false }: { title: string; metric: Query['metric']; annual?: boolean }) {
  return (
    <ChartHelp title={title} metric={metric}>
      <p>Each square is a local calendar day. Weeks begin on Monday. Color intensity uses a shared square-root scale across {annual ? 'the year' : 'the displayed month'}.</p>
      <p>Use Tab to enter a month and arrow keys to move by day or week. Select a day to open its diary. Hatching marks unavailable values.</p>
    </ChartHelp>
  )
}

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
  const label = (entry: Month) => day(entry.key) + ' · ' + metricText(entry.value, metric)
  return (
    <>
      {legend && <HeatLegend maximum={maximum} metric={metric} />}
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
              onPointerLeave={() => setInspected(null)}
              onBlur={() => setInspected(null)}
              style={heat(entry.value, maximum)}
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
      <p className="caption calendar-reading" aria-live="polite">{selected ? label(selected) : ''}</p>
    </>
  )
}

export function Activity({
  report, query, calendarMonth, selectMonth, totalsScale, setTotalsScale, actions,
}: {
  report: Report
  query: Query
  calendarMonth: string | null
  selectMonth: (month: string) => void
  totalsScale: 'month' | 'year'
  setTotalsScale: (scale: 'month' | 'year') => void
  actions: PeriodActions
}) {
  const desired = calendarMonth
  const activeMonth = report.monthly.find((bin) => bin.key === desired)?.key ?? report.monthly.at(-1)?.key
  const bins = totalsScale === 'month' ? report.monthly : report.yearly
  return (
    <div className="activity">
      <VolumeChart key={totalsScale} bins={bins} metric={query.metric} scale={totalsScale} actions={actions}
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
