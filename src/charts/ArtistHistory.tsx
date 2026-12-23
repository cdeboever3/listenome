import { useId, useMemo, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { profileTimeTicks } from '../analytics/chart.ts'
import { amount, periodName, unit } from '../app/format.ts'
import type { Query } from '../domain/model.ts'
import type { Aggregation, Month, RankedArtist } from '../domain/report.ts'
import { area, quantityAxis, TimeGrid, useWidth } from './plot.tsx'
import type { Bounds } from './plot.tsx'
import { ChartHelp } from '../components/ChartHelp.tsx'
import type { PeriodActions } from '../components/PeriodLinks.tsx'

interface Props {
  artist: RankedArtist
  months: Month[]
  aggregation: Aggregation
  metric: Query['metric']
  color: string
  actions: PeriodActions
}

export function ArtistHistory({ artist, months, aggregation, metric, color, actions }: Props) {
  const { ref, width } = useWidth()
  const [inspected, setInspected] = useState<number | null>(null)
  const headingId = useId()
  const contextId = useId()
  const instructionsId = useId()
  const units = unit(metric)
  const top = 10
  const height = width < 520 ? 142 : 184
  const gutter = width < 520 ? 39 : 53
  const chartWidth = Math.max(1, width - gutter - 4)
  const dx = chartWidth / months.length
  const ticks = aggregation === 'month'
    ? profileTimeTicks(months, chartWidth)
    : months.flatMap(({ key }, i) => {
        const step = Math.max(1, Math.ceil(months.length * 98 / chartWidth))
        return i % step === 0 ? [{ key, i, format: 'month' as const }] : []
      })

  const intervals = useMemo(
    () =>
      months.map((interval, i) => ({
        ...interval,
        value: artist.durationDetails?.get(i)?.recordedDuration === false ? null : artist.series[i],
      })),
    [months, artist.series, artist.durationDetails],
  )
  const scale = useMemo(
    () =>
      quantityAxis(
        intervals.map(({ value }) => value),
        metric,
      ),
    [intervals, metric],
  )
  const bounds: Bounds = intervals.map(({ value }) => (value === null ? null : [1 - value / scale.max, 1]))
  const path = area(bounds, chartWidth, height)
  const active = inspected ?? -1
  const interval = intervals[active]
  const hasGaps = intervals.some(({ value }) => value === null)
  const dateRange = periodName(months[0].key) + (months.length === 1 ? '' : ' – ' + periodName(months.at(-1)!.key))

  function inspect(event: MouseEvent<SVGSVGElement>, open = false) {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left - gutter
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top - top
    const index = Math.floor(x / dx)
    const valid = index >= 0 && index < intervals.length && y >= 0 && y <= height
    setInspected(valid ? index : null)
    if (open && valid) actions.nav.drill({ scale: aggregation, key: intervals[index].key }, actions.startDate, actions.endDate)
  }

  function handleKey(event: KeyboardEvent<SVGSVGElement>) {
    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (interval) actions.nav.drill({ scale: aggregation, key: interval.key }, actions.startDate, actions.endDate)
        return
      case 'Escape':
        setInspected(null)
        return
      case 'Home':
      case 'End':
        event.preventDefault()
        setInspected(event.key === 'Home' ? 0 : intervals.length - 1)
        return
      case 'ArrowLeft':
      case 'ArrowRight': {
        event.preventDefault()
        const right = event.key === 'ArrowRight'
        const next = inspected === null ? (right ? 0 : intervals.length - 1) : inspected + (right ? 1 : -1)
        setInspected(Math.max(0, Math.min(intervals.length - 1, next)))
      }
    }
  }

  const cursor = active < 0 ? null : (active + 0.5) * dx
  return (
    <figure className="artist-history">
      <figcaption className="artist-history-heading">
        <h2 id={headingId}>Listening history</h2>
        <span id={contextId}>
          {{ week: 'Weekly', quarter: 'Quarterly', month: 'Monthly', year: 'Yearly' }[aggregation]} {units} · {dateRange}
        </span>
      </figcaption>
      <ChartHelp title="Listening history" metric={metric}>
        <p>The area rises from zero to the artist’s absolute {units} for each interval on the time axis. Values are unsmoothed. Shading marks unavailable values.</p>
        <p>Use pointer or arrow keys to inspect. Tap or press Enter to see all listening in that period.</p>
      </ChartHelp>
      <div className="plot" ref={ref}>
        <svg
          className="artist-history-plot"
          width="100%"
          height={top + height + 27}
          role="group"
          tabIndex={0}
          data-nav-focus="profile-plot"
          aria-labelledby={headingId}
          aria-describedby={`${contextId} ${instructionsId}`}
          onPointerDown={event => inspect(event)}
          onPointerMove={(event) => inspect(event)}
          onClick={(event) => inspect(event, true)}
          onPointerLeave={() => setInspected(null)}
          onFocus={event => { if (event.target.matches(':focus-visible')) setInspected(0) }}
          onBlur={() => setInspected(null)}
          onKeyDown={handleKey}
        >
          <g transform={`translate(${gutter}, ${top})`}>
            <TimeGrid months={intervals} ticks={ticks} dx={dx} height={height} />
            {scale.ticks.map(({ value, label }) => {
              const y = height * (1 - value / scale.max)
              return (
                <g key={value}>
                  <line x2={chartWidth} y1={y} y2={y} className="total-guide" />
                  <text x={-7} y={y} textAnchor="end" dominantBaseline="middle" className="axis total-tick">
                    {label}
                  </text>
                </g>
              )
            })}
            <path d={path} fill={color} className="artist-history-area" />
            {intervals.map(
              ({ key, value }, i) =>
                value === 0 && (
                  <line
                    key={key}
                    className="artist-history-zero"
                    stroke={color}
                    x1={i * dx}
                    x2={(i + 1) * dx}
                    y1={height}
                    y2={height}
                  />
                ),
            )}
            {ticks.map(({ key, i, format }) => {
              const x = i * dx
              return (
                <text
                  key={key}
                  x={x}
                  y={height + 21}
                  className="axis artist-history-tick"
                  textAnchor={x < 32 ? 'start' : x > chartWidth - 32 ? 'end' : 'middle'}
                >
                  {format === 'year' ? key.slice(0, 4) : periodName(key)}
                </text>
              )
            })}
            {cursor !== null && interval && (
              <g aria-hidden="true" pointerEvents="none">
                <line x1={cursor} x2={cursor} y2={height} className="cursor-line" />
                {interval.value !== null && (
                  <circle
                    cx={cursor}
                    cy={height * (1 - interval.value / scale.max)}
                    r={3.5}
                    fill={color}
                    stroke="var(--paper)"
                  />
                )}
              </g>
            )}
          </g>
        </svg>
        {interval && cursor !== null && (
          <div
            className="tooltip"
            role="tooltip"
            aria-live="polite"
            style={{ left: Math.max(0, Math.min(width - 196, gutter + cursor + 12)), top: 3 }}
          >
            <strong>{periodName(interval.key)}</strong>
            <span>
              {interval.value === null ? 'Unavailable' : amount(interval.value, metric) + ' ' + units}
            </span>
          </div>
        )}
      </div>
      <div className="artist-history-notes">
        {hasGaps && <span>Shading marks unavailable periods</span>}
        <span id={instructionsId}>Hover or use arrow keys to inspect · Tap or press Enter to open the period</span>
      </div>
    </figure>
  )
}
