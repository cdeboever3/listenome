import { useDirectory } from '../components/Directory.tsx'
import { useMemo, useRef, useState, useLayoutEffect, useId } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { streamComposition, stack, matrixData } from '../analytics/chart.ts'
import { amount, month, percent, ribbonLabelColor } from '../app/format.ts'
import type { Query } from '../domain/model.ts'
import type { Month, Report } from '../domain/report.ts'

export interface ChartProps {
  report: Report
  metric: Query['metric']
  units: string
  color: (id: string) => string
  select: (id: string) => void
  expand: () => void
}

type Point = readonly [number, number]
type Bounds = (Point | null)[]
type Tip = { id: string; index: number; left: number; top: number }

function curve(points: Point[]) {
  return points
    .map(([x, y], i) => {
      if (!i) return `M${x},${y}`
      const [px, py] = points[i - 1]
      const before = points[i - 2]?.[1] ?? py
      const after = points[i + 1]?.[1] ?? y
      const dx = (x - px) / 3
      const slope = (a: number, b: number) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b))
      return `C${px + dx},${py + slope(py - before, y - py) / 3} ${x - dx},${y - slope(y - py, after - y) / 3} ${x},${y}`
    })
    .join('')
}

export function area(bounds: Bounds, width: number, height: number) {
  const dx = width / bounds.length
  let path = ''
  let top: Point[] = [],
    bottom: Point[] = []
  bounds.forEach((pair, i) => {
    if (!pair) return
    if (!top.length) {
      top.push([dx * i, pair[0] * height])
      bottom.push([dx * i, pair[1] * height])
    }
    top.push([dx * (i + 0.5), pair[0] * height])
    bottom.push([dx * (i + 0.5), pair[1] * height])
    if (!bounds[i + 1]) {
      top.push([dx * (i + 1), pair[0] * height])
      bottom.push([dx * (i + 1), pair[1] * height])
      path += curve(top) + curve(bottom.reverse()).replace('M', 'L') + 'Z'
      top = []
      bottom = []
    }
  })
  return path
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

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1000)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

function axis(months: { key: string }[], width: number, short = months.length <= 12) {
  const ticks = months.flatMap(({ key }, i) =>
    short || key.endsWith('01') || (i === 0 && months.length === 1)
      ? [{ text: short ? month(key).slice(0, 3) : key.slice(0, 4), i }]
      : [],
  )
  const skip = Math.max(1, Math.ceil((ticks.length * 48) / width))
  return ticks.filter((_, i) => i % skip === 0)
}

function TimeGrid({
  months,
  ticks,
  dx,
  height,
}: {
  months: Month[]
  ticks: ReturnType<typeof axis>
  dx: number
  height: number
}) {
  return (
    <g aria-hidden="true" pointerEvents="none">
      {months.map(({ coverage, value, key }, i) =>
        coverage !== 'observed' || value === null ? (
          <rect
            key={key}
            x={i * dx}
            width={dx}
            height={height}
            className={value === null ? 'time-gap' : 'time-partial'}
          />
        ) : null,
      )}
      {ticks.map(({ i }) => (
        <line key={i} x1={i * dx + 0.5} x2={i * dx + 0.5} y2={height} className="gridline" />
      ))}
      {months.map(({ key, coverage }, i) =>
        coverage === 'partial' ? (
          <rect key={key} x={i * dx} y={height + 1} width={dx} height={2} className="partial-mark" />
        ) : null,
      )}
    </g>
  )
}

type Inspection = {
  panel: 'totals' | 'artists'
  index: number
  artistId?: string
}

const tickLabel = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 3 })
const MS_PER_HOUR = 3_600_000

function totalAxis(months: Month[], metric: ChartProps['metric']) {
  const unitSize = metric === 'duration' ? MS_PER_HOUR : 1
  const peak = Math.max(0, ...months.map(({ value }) => (value ?? 0) / unitSize))
  if (!peak) return { max: unitSize, ticks: [{ value: 0, label: '0' }] }
  const targetStep = peak / 3
  const magnitude = 10 ** Math.floor(Math.log10(targetStep))
  const step = Math.max(
    metric === 'count' ? 1 : 0.001,
    ([1, 2, 5, 10].find((n) => n * magnitude >= targetStep) ?? 10) * magnitude,
  )
  const steps = Math.ceil(peak / step)
  return {
    max: steps * step * unitSize,
    ticks: Array.from({ length: steps + 1 }, (_, i) => ({
      value: i * step * unitSize,
      label: tickLabel.format(i * step),
    })),
  }
}

export function Timeline({ report, metric, units, color, select, expand }: ChartProps) {
  const { ref, width } = useWidth()
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const [showOther, setShowOther] = useState(false)
  const instructionsId = useId()
  const shareId = useId()
  const months = report.months
  const gutter = width < 520 ? 49 : 61
  const chartWidth = Math.max(1, width - gutter)
  const totalHeight = width < 520 ? 66 : 84
  const totalTop = 8
  const dx = chartWidth / months.length
  const ticks = axis(months, chartWidth)
  const radius = months.length > 60 ? 3 : months.length > 12 ? 1 : 0
  const scale = useMemo(() => totalAxis(months, metric), [months, metric])
  const composition = useMemo(() => streamComposition(report), [report])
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
  const shown = inspection ?? (pinned === null ? null : { index: pinned, panel: 'totals' as const })
  const active = layers.find((row) => row.id === (shown?.artistId ?? report.selected?.id))
  const focus = active?.id ?? report.selected?.id
  const activate = (id: string) => (id === 'other' ? expand() : select(id))

  function clearInspection() {
    setInspection(null)
    setPinned(null)
  }

  function inspect(e: MouseEvent<SVGSVGElement>, panel: Inspection['panel']): Inspection | null {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left - gutter
    if (left < 0 || left >= chartWidth) return null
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
      else {
        const index = shown?.index ?? Math.floor(months.length / 2)
        setPinned((current) => (current === index ? null : index))
      }
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      setInspection({ panel, index: e.key === 'Home' ? 0 : months.length - 1, artistId })
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const index = shown?.index ?? Math.floor(months.length / 2)
      const next = Math.max(0, Math.min(months.length - 1, index + (e.key === 'ArrowRight' ? 1 : -1)))
      setInspection({ panel, index: next, artistId })
    }
  }

  function cursor(panelHeight: number) {
    if (!shown) return null
    const x = dx * (shown.index + 0.5)
    return <line x1={x} x2={x} y2={panelHeight} className="cursor-line" aria-hidden="true" />
  }

  function tooltip(panel: Inspection['panel']) {
    if (shown?.panel !== panel) return null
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
        <strong>{month(interval.key)}</strong>
        <span>{interval.coverage === 'unknown' ? 'No known coverage' : interval.coverage + ' coverage'}</span>
        <span>Total listening · {value(interval.value)}</span>
        {active && (
          <span>
            {active.name} · {value(active.values[shown.index])}
          </span>
        )}
        {pinned === shown.index && <span>Month pinned</span>}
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
          <span>Monthly {units}</span>
        </div>
        <div className="plot">
          <svg
            className="listening-totals"
            width="100%"
            height={totalTop + totalHeight + 8}
            role="group"
            tabIndex={0}
            aria-label="Total listening by month"
            aria-describedby={instructionsId}
            onPointerMove={(e) => trackPointer(e, 'totals')}
            onClick={(e) => {
              const next = inspect(e, 'totals')
              if (!next) return
              setInspection(next)
              setPinned((current) => (current === next.index ? null : next.index))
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
        <div className="plot">
          <svg
            className="artist-stream"
            width="100%"
            height={height + 34}
            aria-label="Monthly artist streamgraph"
            aria-describedby={composition.share !== null && composition.named.length ? shareId : undefined}
            onPointerMove={(e) => trackPointer(e, 'artists')}
            onPointerDown={(e) => setInspection(inspect(e, 'artists'))}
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
                <text key={i} x={Math.min(i * dx, chartWidth - 28)} y={height + 25} className="axis">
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
                    aria-pressed={report.selected?.id === id}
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
          <button key={row.id} aria-pressed={report.selected?.id === row.id} onClick={() => activate(row.id)}>
            <i style={{ background: color(row.id) }} />
            {row.name}
          </button>
        ))}
      </div>
      <p id={instructionsId} className="caption">
        {radius > 0 && `Streamgraph uses ${radius * 2 + 1}-month smoothing · `}
        Use arrow keys to inspect · Click a bar or press Enter on the totals to pin a month
      </p>
    </section>
  )
}

export function Matrix({ report, metric, units, color, select }: ChartProps) {
  const { ref, width } = useWidth()
  const [hover, setHover] = useState<(Tip & { bins: number }) | null>(null)
  const compact = width < 360
  const { page, tools } = useDirectory(report.artists)
  const {
    bins: months,
    rows: artists,
    quarterly,
    maximum,
  } = useMemo(() => matrixData({ ...report, artists: page }, compact), [report, compact, page])
  const tip = hover?.bins === months.length ? hover : null
  const setTip = (next: Tip | null) => setHover(next && { ...next, bins: months.length })
  const dx = width / months.length
  const active = artists.find((row) => row.id === tip?.id)
  const inspect = (e: PointerEvent, id: string) => {
    const left = e.clientX - e.currentTarget.getBoundingClientRect().left
    setTip({ id, index: Math.min(months.length - 1, Math.max(0, Math.floor(left / dx))), left, top: 0 })
  }
  return (
    <section
      className="matrix"
      aria-label={quarterly ? 'Artist listening by quarter' : 'Artist listening by month'}
    >
      {tools}
      <div className="matrix-row matrix-heading">
        <span>Artist</span>
        <div ref={ref}>
          {axis(months, width, !quarterly && months.length <= 12).map((t) => (
            <span key={t.text} style={{ left: Math.min(width - 26, t.i * dx) }}>
              {t.text}
            </span>
          ))}
        </div>
        <span>{units}</span>
      </div>
      {artists.map((row, rank) => (
        <button
          key={row.id}
          aria-pressed={report.selected?.id === row.id}
          className="matrix-row"
          onClick={() => select(row.id)}
          onBlur={() => setTip(null)}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch') setTip(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setTip(null)
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault()
              const index = Math.max(
                0,
                Math.min(months.length - 1, (tip?.index ?? -1) + (e.key === 'ArrowRight' ? 1 : -1)),
              )
              setTip({ id: row.id, index, left: (index + 0.5) * dx, top: 0 })
            }
          }}
        >
          <span className="matrix-name" title={row.name}>
            <small>{report.artists.indexOf(page[rank]) + 1}</small>
            <i style={{ background: color(row.id) }} />
            <span className="clamp">{row.name}</span>
          </span>
          <div
            className="cells"
            onPointerMove={(e) => inspect(e, row.id)}
            onPointerDown={(e) => inspect(e, row.id)}
          >
            <svg width="100%" height="22" aria-hidden="true">
              {months.map(
                (m, i) =>
                  m.coverage === 'partial' && (
                    <rect
                      className="partial-mark"
                      key={m.key}
                      x={dx * i}
                      y={20}
                      width={dx}
                      height={2}
                      fill="currentColor"
                    />
                  ),
              )}
              {row.series.map((v, i) => (
                <rect
                  key={i}
                  x={dx * i}
                  width={Math.max(0.6, dx - 0.8)}
                  height={months[i].coverage === 'partial' ? 18 : 22}
                  rx={Math.min(2, dx / 5)}
                  fill={v === null ? 'transparent' : v ? color(row.id) : 'currentColor'}
                  opacity={v === null ? 0 : v ? 0.16 + 0.84 * Math.sqrt(v / maximum) : 0.065}
                />
              ))}
            </svg>
            {tip && active === row && (
              <span
                className="tooltip"
                role="tooltip"
                aria-live="polite"
                style={{ left: Math.min(tip.left, width - 168), top: rank < 2 ? 26 : undefined }}
              >
                <strong>{row.name}</strong>
                {month(months[tip.index].key)}
                {quarterly && ' – ' + month(months[tip.index].last)} · {months[tip.index].coverage}
                <span>
                  {row.series[tip.index] === null
                    ? 'Unavailable'
                    : amount(row.series[tip.index], metric) + ' ' + units}
                </span>
              </span>
            )}
          </div>
          <span>{amount(row.value, metric)}</span>
        </button>
      ))}
      <p className="caption">
        {quarterly ? 'Quarterly' : 'Monthly'} {units} · Color intensity is relative to this page. Tap a cell
        or use arrow keys for values.
      </p>
    </section>
  )
}
