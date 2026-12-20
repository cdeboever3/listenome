import { useDirectory } from '../components/Directory.tsx'
import { useMemo, useRef, useState, useLayoutEffect } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { streamComposition, stack, matrixData } from '../analytics/chart.ts'
import { amount, month, percent } from '../app/format.ts'
import type { Query } from '../domain/model.ts'
import type { Report } from '../domain/report.ts'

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

export function Timeline({ report, metric, units, color, select, expand }: ChartProps) {
  const { ref, width } = useWidth()
  const [tip, setTip] = useState<Tip | null>(null)
  const months = report.months
  const height = width < 520 ? 218 : width < 850 ? 280 : 328
  const dx = width / months.length
  const ticks = axis(months, width)
  const radius = months.length > 60 ? 3 : months.length > 12 ? 1 : 0
  const composition = useMemo(() => streamComposition(report), [report])
  const [showAll, setShowAll] = useState((composition.share ?? 1) >= 0.5)
  const layers = useMemo(
    () => stack(showAll ? composition.all : composition.named, radius),
    [composition, radius, showAll],
  )
  const shapes = useMemo(
    () =>
      layers.map((row) => ({
        ...row,
        label: labelPosition(row.bounds, row.name, width, height),
        path: area(row.bounds, width, height),
      })),
    [layers, width, height],
  )
  const active = layers.find((row) => row.id === tip?.id)
  const focus = active?.id ?? report.selected?.id
  const activate = (id: string) => (id === 'other' ? expand() : select(id))
  const key = (e: KeyboardEvent, id: string, index: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      activate(id)
    }
    if (e.key === 'Escape') setTip(null)
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const i = Math.max(0, Math.min(months.length - 1, index + (e.key === 'ArrowRight' ? 1 : -1)))
      setTip({ id, index: i, left: dx * (i + 0.5), top: height / 2 })
    }
  }
  return (
    <section className="stream" aria-label="Listening by artist over time">
      {composition.all.length > composition.named.length && ((composition.share ?? 1) < 0.5 || !showAll) && (
        <div className="scope">
          <span>
            {composition.named.length} featured artists · {percent(composition.share)} of {units}
          </span>
          <button aria-pressed={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Hide Other' : 'Include Other'}
          </button>
        </div>
      )}
      <div
        className="plot"
        ref={ref}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setTip(null)
        }}
      >
        <svg
          width="100%"
          height={height + 34}
          aria-label="Monthly artist streamgraph"
          onPointerMove={(event) => {
            if (event.pointerType === 'mouse' && !(event.target instanceof SVGPathElement)) setTip(null)
          }}
        >
          {months.map(
            ({ coverage, key }, i) =>
              coverage !== 'observed' && (
                <rect
                  key={key}
                  x={i * dx}
                  width={dx}
                  height={height}
                  fill="currentColor"
                  opacity={coverage === 'unknown' ? 0.08 : 0.035}
                />
              ),
          )}
          {ticks.map(({ text, i }) => (
            <g key={text}>
              <line x1={i * dx + 0.5} x2={i * dx + 0.5} y1="0" y2={height + 5} className="gridline" />
              <text x={Math.min(i * dx, width - 28)} y={height + 25} className="axis">
                {text}
              </text>
            </g>
          ))}
          {shapes.map(({ id, name, path, label }) => {
            const show = (e: PointerEvent<SVGPathElement>) => {
              const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect()
              const left = e.clientX - rect.left
              setTip({
                id,
                left,
                top: e.clientY - rect.top,
                index: Math.max(0, Math.min(months.length - 1, Math.floor(left / dx))),
              })
            }
            return (
              <g key={id} className="ribbon" opacity={focus && focus !== id ? 0.33 : 1}>
                <path
                  role="button"
                  tabIndex={0}
                  aria-label={id === 'other' ? 'Show all artists' : 'Select ' + name}
                  aria-pressed={report.selected?.id === id}
                  d={path}
                  fill={color(id)}
                  stroke="var(--paper)"
                  strokeWidth="1.3"
                  onPointerMove={show}
                  onPointerDown={show}
                  onClick={() => activate(id)}
                  onFocus={(e) => {
                    if (e.target.matches(':focus-visible'))
                      setTip({ id, left: width / 2, top: height / 2, index: Math.floor(months.length / 2) })
                  }}
                  onBlur={() => setTip(null)}
                  onKeyDown={(e) => key(e, id, tip?.index ?? 0)}
                />
                {label && (
                  <text
                    x={label[0]}
                    y={label[1]}
                    className="direct"
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={['#387e76', '#7b66ac'].includes(color(id)) ? 'white' : '#15171b'}
                  >
                    {name}
                  </text>
                )}
              </g>
            )
          })}
          {months.map(
            (m, i) =>
              m.coverage === 'partial' && (
                <rect key={m.key} x={i * dx} y={height + 1} width={dx} height={3} fill="currentColor" />
              ),
          )}
          {tip && <line x1={tip.left} x2={tip.left} y1={0} y2={height} className="cursor-line" />}
        </svg>
        {active && tip && (
          <div
            role="tooltip"
            aria-live="polite"
            className="tooltip"
            style={{
              left: Math.max(0, Math.min(width - 196, tip.left + 12)),
              top: Math.max(0, tip.top - 90),
            }}
          >
            <strong>{active.name}</strong>
            <span>
              {month(months[tip.index].key)} · {months[tip.index].coverage}
            </span>
            {active.values[tip.index] === null
              ? 'Unavailable'
              : amount(active.values[tip.index], metric) + ' ' + units}
          </div>
        )}
      </div>
      <div className="legend">
        {layers.map((row) => (
          <button key={row.id} aria-pressed={report.selected?.id === row.id} onClick={() => activate(row.id)}>
            <i style={{ background: color(row.id) }} />
            {row.name}
          </button>
        ))}
      </div>
      <div className="caption">
        {radius
          ? `Monthly ${units} · ${radius * 2 + 1}-month smoothing · Tap or focus for monthly values`
          : `Monthly ${units}`}
      </div>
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
      aria-label={quarterly ? 'Artist rankings by quarter' : 'Artist rankings by month'}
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
                    <rect key={m.key} x={dx * i} y={20} width={dx} height={2} fill="currentColor" />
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
                style={{ left: Math.min(tip.left, width - 152), top: rank < 2 ? 26 : undefined }}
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
