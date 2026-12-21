import { useId, useState } from 'react'
import { DAY_MS, parseCivilDate } from '../analytics/calendar.ts'
import { amount, day, month, periodName, unit } from '../app/format.ts'
import { periodStart } from '../app/query.ts'
import { quantityAxis, TimeGrid, useWidth } from '../charts/plot.tsx'
import type { Query } from '../domain/model.ts'
import type { Month, Report } from '../domain/report.ts'

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const clock = (hour: number) => hour === 0 ? '12 am' : hour < 12 ? hour + ' am' : hour === 12 ? '12 pm' : (hour - 12) + ' pm'

function coverageText(coverage: Month['coverage']) {
  return coverage === 'unknown' ? 'No known coverage' : coverage + ' coverage'
}

function metricText(value: number | null, metric: Query['metric']) {
  return value === null ? 'Unavailable' : amount(value, metric) + ' ' + unit(metric)
}

function intensity(value: number | null, maximum: number) {
  return { '--intensity': value && maximum ? 18 + 82 * Math.sqrt(value / maximum) + '%' : '0%' } as React.CSSProperties
}

function Totals({
  report, metric, period, pin,
}: { report: Report; metric: Query['metric']; period: string | null; pin: (date: string) => void }) {
  const [yearly, setYearly] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const heading = useId()
  const { ref, width } = useWidth()
  const bins = yearly ? report.yearly : report.monthly
  const pinned = period ? periodStart(period).slice(0, yearly ? 4 : 7) : ''
  const active = hovered ?? bins.findIndex((bin) => bin.key === pinned)
  const gutter = 48
  const height = 94
  const chartWidth = Math.max(1, width - gutter - 5)
  const dx = chartWidth / Math.max(1, bins.length)
  const scale = quantityAxis(bins.map(({ value }) => value), metric)
  const candidates = bins.flatMap((bin, i) =>
    yearly || bins.length <= 12 || bin.key.endsWith('-01') ? [{ ...bin, i }] : [],
  )
  const stride = Math.max(1, Math.ceil(candidates.length * 54 / chartWidth))
  const ticks = candidates.filter((_, i) => i % stride === 0)
  const selected = bins[active]
  return (
    <section className="activity-totals">
      <div className="section-title">
        <h2 id={heading}>Listening totals</h2>
        <label className="field">
          Totals interval
          <select
            value={yearly ? 'year' : 'month'}
            onChange={(event) => {
              setYearly(event.target.value === 'year')
              setHovered(null)
            }}
          >
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
        </label>
      </div>
      <div ref={ref}>
        <svg
          className="activity-plot"
          width="100%"
          height={height + 34}
          role="group"
          tabIndex={0}
          aria-labelledby={heading}
          onPointerMove={(event) => {
            const x = event.clientX - event.currentTarget.getBoundingClientRect().left - gutter
            const i = Math.floor(x / dx)
            setHovered(i >= 0 && i < bins.length ? i : null)
          }}
          onPointerLeave={() => setHovered(null)}
          onClick={(event) => {
            const x = event.clientX - event.currentTarget.getBoundingClientRect().left - gutter
            const bin = bins[Math.floor(x / dx)]
            if (bin) pin(periodStart(bin.key))
          }}
          onFocus={() => setHovered(Math.max(0, active))}
          onBlur={() => setHovered(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && selected) pin(periodStart(selected.key))
            if (event.key === 'Escape') setHovered(null)
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              const next = active + (event.key === 'ArrowLeft' ? -1 : 1)
              setHovered(Math.max(0, Math.min(bins.length - 1, next)))
            }
          }}
        >
          <g transform={`translate(${gutter}, 9)`} aria-hidden="true">
            <TimeGrid months={bins} ticks={ticks} dx={dx} height={height} />
            {scale.ticks.map(({ label, value }) => {
              const y = height * (1 - value / scale.max)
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
                y={height * (1 - value / scale.max)}
                width={dx * 0.76}
                height={height * value / scale.max}
                className="listening-bar"
              />
            ))}
            {ticks.map(({ key, i }) => (
              <text key={key} x={Math.min(i * dx, chartWidth - 28)} y={height + 22} className="axis">
                {yearly || bins.length > 12 ? key.slice(0, 4) : month(key).slice(0, 3)}
              </text>
            ))}
            {selected && <line className="cursor-line" x1={(active + 0.5) * dx} x2={(active + 0.5) * dx} y2={height} />}
          </g>
        </svg>
      </div>
      <p className="caption" aria-live="polite">
        {selected
          ? periodName(selected.key) + ' · ' + metricText(selected.value, metric) + ' · ' + coverageText(selected.coverage)
          : (yearly ? 'Yearly ' : 'Monthly ') + unit(metric) + ' · Use arrow keys to inspect and Enter to pin'}
      </p>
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

function Calendar({
  report, metric, activeMonth, pin,
}: { report: Report; metric: Query['metric']; activeMonth: string; pin: (date: string) => void }) {
  const [inspected, setInspected] = useState<string | null>(null)
  const days = report.days.filter(({ key }) => key.startsWith(activeMonth))
  if (!days.length) return null
  const maximum = Math.max(0, ...days.map(({ value }) => value ?? 0))
  const start = parseCivilDate(activeMonth + '-01')
  const next = new Date(start)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const offset = (new Date(start).getUTCDay() + 6) % 7
  const byDay = new Map(days.map((entry) => [entry.key, entry]))
  const selected = inspected ? byDay.get(inspected) : undefined
  return (
    <section className="daily-listening">
      <div className="section-title">
        <h2>Daily listening</h2>
        <label className="field">
          Calendar month
          <select value={activeMonth} onChange={(event) => pin(event.target.value + '-01')}>
            {report.monthly.map(({ key }) => <option key={key} value={key}>{month(key)}</option>)}
          </select>
        </label>
      </div>
      <div className="local-calendar">
        {weekdays.map((weekday) => <span className="calendar-weekday" key={weekday}>{weekday}</span>)}
        {Array.from({ length: offset }, (_, i) => <span aria-hidden="true" key={'pad' + i} />)}
        {Array.from({ length: (next.getTime() - start) / DAY_MS }, (_, i) => {
          const key = new Date(start + i * DAY_MS).toISOString().slice(0, 10)
          const entry = byDay.get(key)
          if (!entry) return <span key={key} aria-hidden="true" className="calendar-outside">{i + 1}</span>
          const label = day(key) + ' · ' + metricText(entry.value, metric) + ' · ' + coverageText(entry.coverage)
          return (
            <button
              key={key}
              type="button"
              aria-label={label}
              data-gap={entry.value === null || undefined}
              data-partial={entry.coverage === 'partial' || undefined}
              style={intensity(entry.value, maximum)}
              onFocus={() => setInspected(key)}
              onPointerEnter={() => setInspected(key)}
              onClick={() => setInspected(key)}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <p className="caption" aria-live="polite">
        {selected
          ? day(selected.key) + ' · ' + metricText(selected.value, metric) + ' · ' + coverageText(selected.coverage)
          : 'Shading shows listening. Hatching marks unavailable days. Underlines mark partial coverage.'}
      </p>
    </section>
  )
}

export function Activity({
  report, query, period, pin,
}: { report: Report; query: Query; period: string | null; pin: (date: string) => void }) {
  const [calendarMonth, setCalendarMonth] = useState<string | null>(null)
  const periodMonth = period ? periodStart(period).slice(0, 7) : null
  const desired = calendarMonth ?? periodMonth
  const month = report.monthly.find((bin) => bin.key === desired)?.key ?? report.monthly.at(-1)?.key
  const select = (date: string) => {
    setCalendarMonth(date.slice(0, 7))
    pin(date)
  }
  return (
    <div className="activity">
      <Totals report={report} metric={query.metric} period={period} pin={select} />
      <div className="activity-detail">
        {month && <Calendar key={month} report={report} metric={query.metric} activeMonth={month} pin={select} />}
        <Rhythm report={report} query={query} />
      </div>
    </div>
  )
}
