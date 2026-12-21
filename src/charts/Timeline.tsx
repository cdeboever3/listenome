import { useMemo, useState, useId } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { streamComposition, stack, matrixScales, rankSeries } from '../analytics/chart.ts'
import { amount, month, percent, ribbonLabelColor } from '../app/format.ts'
import type { Query } from '../domain/model.ts'
import type { Aggregation, RankedArtist, Report } from '../domain/report.ts'
import { area, quantityAxis, TimeGrid, useWidth } from './plot.tsx'
import type { Bounds, Point } from './plot.tsx'
import { ChartHelp } from '../components/ChartHelp.tsx'
import { OpenPeriod } from '../components/PeriodLinks.tsx'
import type { PeriodActions } from '../components/PeriodLinks.tsx'
import './history.css'

export interface ChartProps {
  report: Report
  selected: RankedArtist | null
  metric: Query['metric']
  units: string
  color: (id: string) => string
  select: (id: string) => void
  expand: () => void
  featured: RankedArtist[]
  period: string | null
  periodActions: PeriodActions
  setPeriod: (key: string | null) => void
  radius: number
  showOther: boolean
  setShowOther: (value: boolean) => void
  normalize: boolean
  openProfile: (id: string) => void
}

const periodNames = { week: 'Weekly', month: 'Monthly', year: 'Yearly' }
const weekDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const weekTick = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function periodLabel(key: string, aggregation: Aggregation) {
  if (aggregation === 'year') return key.slice(0, 4)
  if (aggregation === 'week') return 'Week of ' + weekDate.format(new Date(key + 'T00:00:00Z'))
  return month(key)
}

function labelPosition(bounds: Bounds, name: string, width: number, height: number) {
  const pad = Math.ceil(((name.length * 3.7 + 6) * bounds.length) / width)
  let result: Point | undefined
  let best = 22
  for (let i = pad; i < bounds.length - pad; i++) {
    const span = bounds.slice(i - pad, i + pad + 1)
    const top = Math.max(...span.map((b) => b?.[0] ?? 1)) * height
    const bottom = Math.min(...span.map((b) => b?.[1] ?? 0)) * height
    if (bottom - top > best) {
      best = bottom - top
      result = [((i + 0.5) * width) / bounds.length, (top + bottom) / 2]
    }
  }
  return result
}

function axis(bins: { key: string }[], width: number, aggregation: Aggregation) {
  if (aggregation === 'month' && bins.length <= 12) {
    const skip = Math.max(1, Math.ceil((bins.length * 42) / width))
    return bins.flatMap(({ key }, i) => (i % skip === 0 ? [{ text: month(key).slice(0, 3), i }] : []))
  }
  if (bins.length <= 16 && aggregation === 'week') {
    const skip = Math.max(1, Math.ceil((bins.length * 56) / width))
    return bins.flatMap(({ key }, i) =>
      i % skip === 0 ? [{ text: weekTick.format(new Date(key + 'T00:00:00Z')), i }] : [],
    )
  }
  const ticks = bins.flatMap(({ key }, i) =>
    i === 0 || key.slice(0, 4) !== bins[i - 1].key.slice(0, 4) ? [{ text: key.slice(0, 4), i }] : [],
  )
  let previous = -Infinity
  return ticks.filter(({ i }) => {
    const position = (i * width) / bins.length
    if (position - previous < 48) return false
    previous = position
    return true
  })
}

function pinnedIndex(report: Report, period: string | null) {
  return report.months.findIndex(({ key }) => key === period)
}

function togglePeriod(report: Report, index: number, period: string | null, setPeriod: ChartProps['setPeriod']) {
  const key = report.months[index]?.key
  if (key) setPeriod(period === key ? null : key)
}

function nextBin(key: string, index: number, length: number) {
  if (!length) return undefined
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  if (key === 'ArrowRight') return Math.min(length - 1, index + 1)
  if (key === 'ArrowLeft') return Math.max(0, index - 1)
}

type Inspection = {
  panel: 'totals' | 'artists'
  index: number
  artistId?: string
}

export function Timeline({
  report, selected, metric, units, color, select, expand, featured, period, periodActions, setPeriod, radius, showOther, setShowOther,
}: ChartProps) {
  const { ref, width } = useWidth()
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const pinned = pinnedIndex(report, period)
  const instructionsId = useId()
  const shareId = useId()
  const { months, aggregation } = report
  const gutter = width < 520 ? 49 : 61
  const chartWidth = Math.max(1, width - gutter)
  const totalHeight = width < 520 ? 66 : 84
  const totalTop = 8
  const dx = chartWidth / Math.max(months.length, 1)
  const ticks = axis(months, chartWidth, aggregation)
  const scale = useMemo(
    () =>
      quantityAxis(
        months.map(({ value }) => value),
        metric,
      ),
    [months, metric],
  )
  const composition = useMemo(() => streamComposition(report, featured), [report, featured])
  const layers = useMemo(
    () => stack(showOther ? composition.all : composition.named, radius),
    [composition, radius, showOther],
  )
  const height = !layers.length ? 54 : width < 520 ? 212 : width < 850 ? 274 : 318
  const shapes = useMemo(
    () =>
      layers.map((row) => ({
        ...row,
        label: labelPosition(row.bounds, row.name, chartWidth, height),
        path: area(row.bounds, chartWidth, height),
      })),
    [layers, chartWidth, height],
  )
  const shown = (inspection && months[inspection.index] ? inspection : null) ??
    (pinned < 0 ? null : { index: pinned, panel: 'totals' as const, artistId: undefined })
  const active = layers.find((row) => row.id === (shown?.artistId ?? selected?.id))
  const focus = active?.id ?? selected?.id
  const activate = (id: string) => (id === 'other' ? expand() : select(id))

  function clearInspection() {
    setInspection(null)
    setPeriod(null)
  }

  function inspect(e: MouseEvent<SVGSVGElement>, panel: Inspection['panel']): Inspection | null {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left - gutter
    if (!months.length || left < 0 || left >= chartWidth) return null
    return {
      panel,
      index: Math.min(months.length - 1, Math.floor(left / dx)),
      artistId: e.target instanceof SVGPathElement ? e.target.dataset.artist : undefined,
    }
  }

  function trackPointer(e: MouseEvent<SVGSVGElement>, panel: Inspection['panel']) {
    const next = inspect(e, panel)
    setInspection((current) =>
      next?.index === current?.index && next?.artistId === current?.artistId && next?.panel === current?.panel
        ? current
        : next,
    )
  }

  function keyboardInspect(e: KeyboardEvent, panel: Inspection['panel'], artistId?: string) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (artistId) activate(artistId)
      else togglePeriod(report, shown?.index ?? Math.floor(months.length / 2), period, setPeriod)
    }
    const index = nextBin(e.key, shown?.index ?? Math.floor(months.length / 2), months.length)
    if (index !== undefined) {
      e.preventDefault()
      setInspection({ panel, index, artistId })
    }
  }

  function cursor(panelHeight: number) {
    if (!shown) return null
    const x = dx * (shown.index + 0.5)
    return <line x1={x} x2={x} y2={panelHeight} className="cursor-line" aria-hidden="true" />
  }

  function tooltip(panel: Inspection['panel']) {
    if (shown?.panel !== panel || !months[shown.index]) return null
    const interval = months[shown.index]
    const x = gutter + dx * (shown.index + 0.5)
    const value = (n: number | null) => (n === null ? 'Unavailable' : amount(n, metric) + ' ' + units)
    return (
      <div
        role="tooltip"
        aria-live="polite"
        className="tooltip"
        style={{ left: Math.max(0, Math.min(width - 196, x + 12)), top: 3 }}
      >
        <strong>{periodLabel(interval.key, aggregation)}</strong>
        <span>{interval.coverage === 'unknown' ? 'No known coverage' : interval.coverage + ' coverage'}</span>
        <span>Total listening · {value(interval.value)}</span>
        {active && (
          <span>
            {active.name} · {value(active.values[shown.index])}
          </span>
        )}
        {pinned === shown.index && <span>{aggregation[0].toUpperCase() + aggregation.slice(1)} pinned</span>}
      </div>
    )
  }

  return (
    <section className="stream" aria-label="Total and artist listening over time">
      <div
        className="listening-panels"
        ref={ref}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setInspection(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') clearInspection()
        }}
      >
        <div className="timeline-heading">
          <h2>Total listening</h2>
          <span>{periodNames[aggregation]} {units}</span>
        </div>
        <ChartHelp title="Total listening" metric={metric}>
          <p>Bar heights show absolute {units} from all listening under the current filters. The bars and ribbons share the same calendar scale. Shading marks gaps and underline marks partial coverage.</p>
          <p>Move the pointer or use arrow keys to inspect. Click, tap or press Enter to pin a period. Use Open period below the chart to visit the summary.</p>
        </ChartHelp>
        <div className="plot">
          <svg
            className="listening-totals"
            width="100%"
            height={totalTop + totalHeight + 8}
            role="group"
            tabIndex={0}
            aria-label={`Total listening by ${aggregation}`}
            aria-describedby={instructionsId}
            onPointerMove={(e) => trackPointer(e, 'totals')}
            onClick={(e) => {
              const next = inspect(e, 'totals')
              if (!next) return
              setInspection(next)
              togglePeriod(report, next.index, period, setPeriod)
            }}
            onFocus={(e) => {
              if (e.target.matches(':focus-visible')) {
                setInspection({ panel: 'totals', index: shown?.index ?? Math.floor(months.length / 2) })
              }
            }}
            onBlur={() => setInspection(null)}
            onKeyDown={(e) => keyboardInspect(e, 'totals')}
          >
            <g transform={`translate(${gutter}, ${totalTop})`} aria-hidden="true">
              <TimeGrid months={months} ticks={ticks} dx={dx} height={totalHeight} />
              {scale.ticks.map(({ value, label }) => {
                const y = totalHeight * (1 - value / scale.max)
                return (
                  <g key={value}>
                    <line x2={chartWidth} y1={y} y2={y} className="total-guide" />
                    <text x={-8} y={y} textAnchor="end" dominantBaseline="middle" className="axis total-tick">
                      {label}
                    </text>
                  </g>
                )
              })}
              {months.map(({ value, key }, i) => {
                if (value === null) return null
                const barHeight = (value / scale.max) * totalHeight
                const gap = Math.min(4, dx * 0.24)
                return (
                  <rect
                    className="listening-bar"
                    key={key}
                    data-month={key}
                    x={i * dx + gap / 2}
                    y={totalHeight - barHeight}
                    width={dx - gap}
                    height={barHeight}
                  />
                )
              })}
              {cursor(totalHeight)}
            </g>
          </svg>
          {tooltip('totals')}
        </div>
        <div className="timeline-heading artist-panel-heading">
          <h2>Featured artists</h2>
          {!composition.named.length && <span>No identified artists</span>}
          {composition.all.length > composition.named.length && (
            <button
              className="other-toggle"
              aria-pressed={showOther}
              onClick={() => setShowOther(!showOther)}
            >
              {showOther ? 'Hide Other' : 'Include Other'}
            </button>
          )}
        </div>
        <ChartHelp title="Featured artists" metric={metric}>
          <p>Ribbon thickness represents {units} for each artist. The annotation is the named artists’ share of all {units} across the selected range. Other, when included, combines remaining and unidentified listening.</p>
          <p>{radius ? `Current smoothing blends ${radius * 2 + 1} periods using a centered triangular average. Inspected values are unsmoothed.` : 'Ribbons use unsmoothed values.'} Gaps indicate unavailable data.</p>
          <p>Use pointer or arrow keys to inspect. Click or tap to pin a period and use the legend to focus an artist.</p>
        </ChartHelp>
        <div className="plot">
          <svg
            className="artist-stream"
            width="100%"
            height={height + 34}
            aria-label={`${periodNames[aggregation]} artist streamgraph`}
            aria-describedby={composition.share !== null && composition.named.length ? shareId : undefined}
            onPointerMove={(e) => trackPointer(e, 'artists')}
            onClick={(e) => {
              const next = inspect(e, 'artists')
              if (!next) return
              setInspection(next)
              togglePeriod(report, next.index, period, setPeriod)
            }}
          >
            {composition.share !== null && composition.named.length > 0 && (
              <text
                id={shareId}
                className="featured-share"
                transform={`translate(${gutter / 2}, ${height / 2}) rotate(-90)`}
                textAnchor="middle"
                dominantBaseline="central"
              >
                Featured artists · {percent(composition.share)} of total {units}
              </text>
            )}
            <g transform={`translate(${gutter}, 0)`}>
              <TimeGrid months={months} ticks={ticks} dx={dx} height={height} />
              {ticks.map(({ text, i }) => (
                <text key={i} x={Math.max(0, Math.min(i * dx, chartWidth - (aggregation === 'week' ? 43 : 33)))} y={height + 25} className="axis">
                  {text}
                </text>
              ))}
              {shapes.map(({ id, name, path, label }) => (
                <g key={id} className="ribbon" opacity={focus && focus !== id ? 0.33 : 1}>
                  <path
                    role="button"
                    tabIndex={0}
                    data-artist={id}
                    aria-label={id === 'other' ? 'Show all artists' : 'Select ' + name}
                    aria-pressed={selected?.id === id}
                    d={path}
                    fill={color(id)}
                    stroke="var(--paper)"
                    strokeWidth="1.3"
                    onClick={() => activate(id)}
                    onFocus={(e) => {
                      if (e.target.matches(':focus-visible')) {
                        setInspection({
                          panel: 'artists',
                          artistId: id,
                          index: shown?.index ?? Math.floor(months.length / 2),
                        })
                      }
                    }}
                    onBlur={() => setInspection(null)}
                    onKeyDown={(e) => keyboardInspect(e, 'artists', id)}
                  />
                  {label && (
                    <text
                      x={label[0]}
                      y={label[1]}
                      className="direct"
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={ribbonLabelColor(color(id))}
                    >
                      {name}
                    </text>
                  )}
                </g>
              ))}
              {cursor(height)}
            </g>
          </svg>
          {tooltip('artists')}
        </div>
      </div>
      <div className="legend">
        {layers.map((row) => (
          <button key={row.id} aria-pressed={selected?.id === row.id} onClick={() => activate(row.id)}>
            <i style={{ background: color(row.id) }} />
            {row.name}
          </button>
        ))}
      </div>
      <p id={instructionsId} className="caption">
        {radius > 0 && `Streamgraph uses ${radius * 2 + 1}-${aggregation} smoothing · `}
        Use arrow keys to inspect · Click the chart or press Enter on the totals to pin a {aggregation}
      </p>
      <OpenPeriod actions={periodActions} period={period ? { scale: aggregation, key: period } : null} context="timeline-period" />
    </section>
  )
}

export function Matrix({ report, selected, metric, units, color, select, featured, period, periodActions, setPeriod, normalize, openProfile }: ChartProps) {
  const { ref, width } = useWidth()
  const [inspection, setInspection] = useState<{ id: string; key: string } | null>(null)
  const instructionsId = useId()
  const { months, aggregation } = report
  const maxima = useMemo(() => matrixScales(featured, normalize), [featured, normalize])
  const pinned = pinnedIndex(report, period)
  const dx = width / Math.max(months.length, 1)
  const inspected = months.findIndex(({ key }) => key === inspection?.key)
  const ticks = axis(months, width, aggregation)

  return (
    <section className="matrix" aria-label={`Artist listening by ${aggregation}`}>
      <div className="timeline-heading"><h2>Artist heatmap</h2></div>
      <ChartHelp title="Artist heatmap" metric={metric}>
        <p>Rows represent artists and columns represent calendar periods. {normalize
          ? 'Each row’s strongest color represents that artist’s own peak. Compare changes within a row.'
          : 'Color intensity uses one shared scale, so stronger color represents more listening across artists.'} The intensity scale uses a square root.</p>
        <p>Use arrow keys or hover to inspect. Enter, click or tap a cell to pin. Shading indicates gaps, and underlines indicate partial coverage.</p>
      </ChartHelp>
      <div className="matrix-entry matrix-header">
        <div className="matrix-row matrix-heading">
          <span>Artist</span>
          <div ref={ref}>
            {ticks.map(({ text, i }) => (
              <span key={i} style={{ left: Math.max(0, Math.min(width - (aggregation === 'week' ? 40 : 32), i * dx)) }}>{text}</span>
            ))}
          </div>
          <span>{units}</span>
        </div>
      </div>
      {featured.map((row, rowIndex) => {
        const inspecting = inspection?.id === row.id && inspected >= 0
        const index = inspecting ? inspected : selected?.id === row.id ? pinned : -1
        const bin = months[index]
        const value = row.series[index]
        return (
          <div key={row.id} className="matrix-entry">
            <button
              aria-pressed={selected?.id === row.id}
              aria-label={`Focus ${row.name}, ${amount(row.value, metric)} ${units}`}
              aria-describedby={instructionsId}
              className="matrix-row"
              onClick={() => select(row.id)}
              onBlur={() => setInspection(null)}
              onPointerLeave={(e) => {
                if (e.pointerType !== 'touch') setInspection(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setInspection(null)
                  setPeriod(null)
                }
                if (e.key === 'Enter' && inspecting) {
                  e.preventDefault()
                  togglePeriod(report, inspected, period, setPeriod)
                }
                const next = nextBin(e.key, index, months.length)
                if (next !== undefined) {
                  e.preventDefault()
                  setInspection({ id: row.id, key: months[next].key })
                }
              }}
            >
              <span className="matrix-name" title={row.name}>
                <i style={{ background: color(row.id) }} />
                <span className="clamp">{row.name}</span>
              </span>
              <span
                className="cells"
                onPointerMove={(e) => {
                  const key = months[Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / dx)]?.key
                  if (key && (!inspecting || inspection.key !== key)) setInspection({ id: row.id, key })
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  const index = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / dx)
                  if (!months[index]) return
                  setInspection(null)
                  if (selected?.id !== row.id) select(row.id)
                  togglePeriod(report, index, period, setPeriod)
                }}
              >
                <svg width="100%" height="24" aria-hidden="true">
                  <TimeGrid months={months} ticks={[]} dx={dx} height={21} shadePartial={false} />
                  {row.series.map((value, i) => value !== null && (
                    <rect
                      key={months[i].key}
                      x={dx * i}
                      width={Math.max(dx * 0.8, dx - 0.8)}
                      height={21}
                      rx={Math.min(2, dx / 5)}
                      fill={value ? color(row.id) : 'currentColor'}
                      opacity={value ? 0.16 + 0.84 * Math.sqrt(value / maxima[rowIndex]) : 0.065}
                    />
                  ))}
                  {pinned >= 0 && <line x1={(pinned + 0.5) * dx} x2={(pinned + 0.5) * dx} y2={24} className="cursor-line" />}
                </svg>
                {bin && (
                  <span
                    className="tooltip"
                    role="tooltip"
                    aria-live="polite"
                    style={{ left: Math.max(-68, Math.min((index + 0.5) * dx, width - 166)), top: rowIndex < 2 ? 26 : undefined }}
                  >
                    <strong>{row.name}</strong>
                    <span>{periodLabel(bin.key, aggregation)} · {bin.coverage} coverage</span>
                    <span>{value === null ? 'Unavailable' : amount(value, metric) + ' ' + units}</span>
                  </span>
                )}
              </span>
              <span>{amount(row.value, metric)}</span>
            </button>
            <button className="matrix-profile" type="button" onClick={() => openProfile(row.id)}
              aria-label={`View profile for ${row.name}`} title={`Open ${row.name} profile`}>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        )
      })}
      {!featured.length && <p className="caption">No featured artists in this range.</p>}
      {pinned >= 0 && <p className="caption">Pinned {periodLabel(months[pinned].key, aggregation)}</p>}
      <p className="caption" id={instructionsId}>
        {periodNames[aggregation]} {units} · {normalize ? 'Color intensity relative to each artist’s peak' : 'Color intensity uses one shared scale'}.
        Use arrow keys to inspect and Enter or tap a cell to pin.
      </p>
      <OpenPeriod actions={periodActions} period={period ? { scale: aggregation, key: period } : null} context="matrix-period" />
    </section>
  )
}

export function Bump({ report, selected, metric, units, color, select, featured, period, periodActions, setPeriod }: ChartProps) {
  const { ref, width } = useWidth()
  const [inspection, setInspection] = useState<{ key: string; id?: string } | null>(null)
  const instructionsId = useId()
  const { months, aggregation } = report
  const rows = useMemo(() => rankSeries(report, featured), [report, featured])
  const pinned = pinnedIndex(report, period)
  const inspected = months.findIndex(({ key }) => key === inspection?.key)
  const index = inspected >= 0 ? inspected : pinned
  const active = rows.find(({ id }) => id === (inspection?.id ?? selected?.id))
  const maxRank = rows.reduce((max, row) => row.ranks.reduce<number>((peak, rank) => Math.max(peak, rank ?? 0), max), 0)
  const gutter = width < 520 ? 49 : 61
  const chartWidth = Math.max(1, width - gutter)
  const height = width < 520 ? 232 : 308
  const dx = chartWidth / Math.max(months.length, 1)
  const x = (i: number) => (i + 0.5) * dx
  const logarithmic = maxRank >= 100
  const y = (rank: number) => {
    const position = logarithmic ? Math.log(rank) / Math.log(maxRank) : (rank - 1) / Math.max(1, maxRank - 1)
    return 12 + position * (height - 24)
  }
  const ticks = axis(months, chartWidth, aggregation)
  const guideRanks = logarithmic
    ? Array.from({ length: Math.floor(Math.log10(maxRank)) + 1 }, (_, i) => 10 ** i)
    : [1, ...Array.from({ length: 4 }, (_, i) => Math.ceil((maxRank * i) / 4)), maxRank]
  const guides = [...new Set(guideRanks)].filter((rank) => rank > 0 && rank <= maxRank).sort((a, b) => a - b)

  function pointer(e: MouseEvent<SVGSVGElement>) {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left - gutter
    const index = Math.floor(left / dx)
    const artist = e.target instanceof SVGElement ? e.target.dataset.artist : undefined
    return { index, key: months[index]?.key, id: artist }
  }

  return (
    <section className="bump" aria-label="Featured artist ranks over time">
      <div className="timeline-heading">
        <h2>Artist ranks</h2>
        <span>{maxRank ? periodNames[aggregation] + ' rank by ' + units : 'No ranked featured artists'}{logarithmic && ' · Log scale'}</span>
      </div>
      <ChartHelp title="Artist ranks" metric={metric}>
        <p>Lines follow featured artists’ ranks by {units} over time. Rank 1 is highest, using all eligible artists in each period. {logarithmic
          ? 'A logarithmic vertical axis gives more room to higher ranks.' : 'Equal steps on the vertical axis represent equal changes in rank.'}</p>
        <p>Lines break where a rank is unavailable. Hover or use arrow keys to inspect, then click, tap or press Enter to pin. Use Open period to visit the summary.</p>
      </ChartHelp>
      <div className="plot" ref={ref} onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') setInspection(null)
      }}>
        <svg
          width="100%" height={height + 34} className="rank-plot" role="group" tabIndex={0}
          aria-label={`Artist ranks by ${aggregation}`} aria-describedby={instructionsId}
          onPointerMove={(e) => {
            const { key, id } = pointer(e)
            if (key !== inspection?.key || id !== inspection?.id) setInspection(key ? { key, id } : null)
          }}
          onClick={(e) => {
            const { index, id } = pointer(e)
            if (id && selected?.id !== id) select(id)
            setInspection(null)
            togglePeriod(report, index, period, setPeriod)
          }}
          onBlur={() => setInspection(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setInspection(null)
              setPeriod(null)
            }
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              togglePeriod(report, index < 0 ? Math.floor(months.length / 2) : index, period, setPeriod)
            }
            const next = nextBin(e.key, index, months.length)
            if (next !== undefined) {
              e.preventDefault()
              setInspection({ key: months[next].key })
            }
          }}
        >
          <g transform={`translate(${gutter}, 0)`}>
            <TimeGrid months={months} ticks={ticks} dx={dx} height={height} />
            {guides.map((rank) => (
              <g key={rank} aria-hidden="true">
                <line x2={chartWidth} y1={y(rank)} y2={y(rank)} className="total-guide" />
                <text x={-8} y={y(rank)} textAnchor="end" dominantBaseline="middle" className="axis">#{rank}</text>
              </g>
            ))}
            {ticks.map(({ i, text }) => (
              <text key={i} x={Math.max(0, Math.min(i * dx, chartWidth - (aggregation === 'week' ? 43 : 36)))} y={height + 25} className="axis">{text}</text>
            ))}
            {rows.map((row) => {
              const line = row.ranks.map((rank, i) => rank === null ? '' :
                `${i > 0 && row.ranks[i - 1] !== null ? 'L' : 'M'}${x(i)},${y(rank)}`).join(' ')
              return (
                <g key={row.id} opacity={active ? active.id === row.id ? 1 : 0.24 : 0.8} aria-hidden="true">
                  <path d={line} data-artist={row.id} fill="none" stroke={color(row.id)} strokeWidth={active?.id === row.id ? 2.6 : 1.8} />
                  {row.ranks.map((rank, i) => rank !== null && (
                    dx >= 7 || index === i || (row.ranks[i - 1] == null && row.ranks[i + 1] == null)
                  ) && (
                    <circle key={months[i].key} data-artist={row.id} cx={x(i)} cy={y(rank)}
                      r={active?.id === row.id || index === i ? 3.5 : 2.5} fill={color(row.id)} />
                  ))}
                </g>
              )
            })}
            {index >= 0 && <line x1={x(index)} x2={x(index)} y2={height} className="cursor-line" />}
          </g>
        </svg>
        {index >= 0 && (
          <div className="tooltip" role="tooltip" aria-live="polite"
            style={{ left: Math.max(0, Math.min(width - 196, gutter + x(index) + 12)), top: 3 }}>
            <strong>{periodLabel(months[index].key, aggregation)}</strong>
            <span>{months[index].coverage === 'unknown' ? 'No known coverage' : months[index].coverage + ' coverage'}</span>
            {(active ? [active] : rows).map((row) => (
              <span key={row.id}>{row.name} · {row.ranks[index] == null ? 'Unranked' :
                `#${row.ranks[index]} · ${amount(row.series[index], metric)} ${units}`}</span>
            ))}
            {pinned === index && <span>Pinned</span>}
          </div>
        )}
      </div>
      <div className="legend">
        {rows.map((row) => (
          <button key={row.id} aria-pressed={selected?.id === row.id} onClick={() => select(row.id)}>
            <i style={{ background: color(row.id) }} />{row.name}
          </button>
        ))}
      </div>
      <p className="caption" id={instructionsId}>
        Ranks use all eligible artists for each period. Gaps indicate unavailable or inactive periods.
        Use arrow keys to inspect and Enter or tap the chart to pin.
      </p>
      <OpenPeriod actions={periodActions} period={period ? { scale: aggregation, key: period } : null} context="ranks-period" />
    </section>
  )
}
