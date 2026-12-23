import { Maximize2 } from 'lucide-react'
import { Explore } from './Explore.tsx'
import type { Lens } from './Explore.tsx'
import { useMemo, useState, useId, useRef, useLayoutEffect } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { composition, matrixScales, rankSeries } from '../analytics/chart.ts'
import { trend } from '../analytics/highlights.ts'
import type { Membership } from '../analytics/highlights.ts'
import { flowShapes } from './flow.ts'
import { amount, month, periodName, percent, ribbonLabelColor } from '../app/format.ts'
import type { Query } from '../domain/model.ts'
import type { Aggregation, RankedArtist, Report } from '../domain/report.ts'
import { area, quantityAxis, TimeGrid, useWidth } from './plot.tsx'
import type { Slice } from '../analytics/chart.ts'
import { ChartHelp } from '../components/ChartHelp.tsx'
import { heat, HeatLegend } from './Heat.tsx'
import type { PeriodActions } from '../components/PeriodLinks.tsx'
import './history.css'

export interface ChartProps {
  report: Report
  selected: RankedArtist | null
  metric: Query['metric']
  units: string
  color: (id: string) => string
  select: (id: string) => void
  featured: RankedArtist[]
  periodActions: PeriodActions
  membership: Membership
  size: number
  centered: boolean
  top: number
  absolute: boolean
  showOther: boolean
  setShowOther: (value: boolean) => void
  normalize: boolean
  openProfile: (id: string) => void
}

const periodNames = { week: 'Weekly', quarter: 'Quarterly', month: 'Monthly', year: 'Yearly' }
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
  return periodName(key)
}

// Exact step boundaries avoid introducing artists during adjacent periods.
// A label must fit entirely within the intersection of contiguous slices.
function shapesFor(columns: ReturnType<typeof composition>['columns'], dx: number, height: number, max: number) {
  type Piece = { index: number; y: number; bottom: number }
  const layers = new Map<string, { name: string; pieces: Piece[] }>()
  columns.forEach(({ sum, slices }, index) => {
    for (const { id, name, start, end } of slices) {
      const layer = layers.get(id) ?? { name, pieces: [] as Piece[] }
      const scale = height / (max || sum)
      layer.pieces.push({ index, y: height - end * scale, bottom: height - start * scale })
      layers.set(id, layer)
    }
  })
  return Array.from(layers, ([id, { name, pieces }]) => {
    const length = Math.max(1, Math.ceil((name.length * 8 + 12) / dx))
    let label
    let best = 19
    let path = ''
    for (let i = 0; i < pieces.length; i++) {
      const { index, y, bottom } = pieces[i]
      path += 'M' + index * dx + ',' + y + 'h' + dx + 'V' + bottom + 'h-' + dx + 'Z'
      if (pieces[i + length - 1]?.index !== index + length - 1) continue
      const span = pieces.slice(i, i + length)
      const upper = Math.max(...span.map(p => p.y))
      const lower = Math.min(...span.map(p => p.bottom))
      if (lower - upper > best) {
        best = lower - upper
        label = { index, font: 13, badge: false, width: 0, x: (index + length / 2) * dx, y: (upper + lower) / 2 }
      }
    }
    return { id, name, path, label, marker: null }
  })
}

function axis(bins: { key: string }[], width: number, aggregation: Aggregation) {
  if (aggregation === 'quarter' && bins.length <= 8) {
    const skip = Math.max(1, Math.ceil(bins.length * 63 / width))
    return bins.flatMap(({ key }, i) => i % skip === 0 ? [{ text: key.slice(5) + ' ’' + key.slice(2, 4), i }] : [])
  }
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
    const position = Math.min(width - 42, (i * width) / bins.length)
    if (position - previous < 48) return false
    previous = position
    return true
  })
}

function nextBin(key: string, index: number, length: number) {
  if (!length) return undefined
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  if (key === 'ArrowRight') return Math.min(length - 1, index + 1)
  if (key === 'ArrowLeft') return Math.max(0, index - 1)
}

type Inspection = { panel: 'totals' | 'artists'; index: number; artistId?: string }

export function Timeline(props: ChartProps) {
  const [open, setOpen] = useState(false)
  return <>
    <Panels {...props} expand={() => setOpen(true)} />
    {open && <Explore chart={props} close={() => setOpen(false)}>
      {(chart, lens) => <Panels {...chart} lens={lens} />}
    </Explore>}
  </>
}

function Panels({
  lens, expand,
  report, metric, units, color, featured, periodActions, membership, size, centered, top, absolute, showOther, setShowOther, openProfile,
}: ChartProps & { lens?: Lens; expand?: () => void }) {
  const { ref, width } = useWidth()
  const [keyHover, setKeyHover] = useState<string | null>(null)
  const [shown, setInspection] = useState<Inspection | null>(null)
  const instructionsId = useId()
  const scaleId = useId()
  const { aggregation } = report
  const start = lens?.start ?? 0
  const end = start + (lens?.span ?? report.months.length)
  const months = useMemo(() => report.months.slice(start, end), [report, start, end])
  const plot = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null)
  const [available, setAvailable] = useState(324)
  const immersive = !!lens
  useLayoutEffect(() => {
    if (!immersive) return
    const observer = new ResizeObserver(([entry]) => setAvailable(Math.max(60, Math.floor(entry.contentRect.height) - 34)))
    observer.observe(plot.current!)
    return () => observer.disconnect()
  }, [immersive])
  const gutter = width < 520 ? 49 : 61
  const chartWidth = Math.max(1, width - gutter)
  const totalHeight = width < 520 ? 51 : 60
  const totalTop = 8
  const dx = chartWidth / Math.max(months.length, 1)
  const ticks = axis(months, chartWidth, aggregation)
  const scale = useMemo(
    () =>
      quantityAxis(
        report.months.map(({ value }) => value),
        metric,
      ),
    [report, metric],
  )
  const fixed = membership === 'fixed'
  const peaks = membership === 'peaks'
  const flow = centered || membership === 'highlights'
  const { columns: full, hasOther, leaders } = useMemo(() => flow
    ? trend(report, featured, size, showOther, peaks)
    : composition(report, fixed ? featured : top, showOther),
    [report, flow, fixed, featured, size, top, showOther, peaks])
  const columns = useMemo(() => full.slice(start, end), [full, start, end])
  const height = lens ? available : width < 520 ? 246 : width < 850 ? 284 : 324
  const quantity = absolute || (fixed && centered)
  const max = useMemo(() => {
    if (peaks) {
      const share = Math.max(0.01, ...columns.map(c => (c.slices.at(-1)?.end ?? 0) / (c.sum || 1)))
      return Math.ceil(share * 10) / 10
    }
    if (centered) return Math.max(1, ...columns.map(c => c.sum))
    return absolute ? scale.max : 0
  }, [columns, peaks, centered, absolute, scale.max])
  const ruler = peaks ? Math.round(max * 50) + '%' : new Intl.NumberFormat('en-US', {
    notation: 'compact', maximumSignificantDigits: 3,
  }).format(max / (metric === 'duration' ? 7_200_000 : 2))
  const shapes = useMemo(() => flow
    ? flowShapes(columns, dx, height, centered, max, peaks, size > 1 || fixed, immersive)
    : shapesFor(columns, dx, height, max), [columns, dx, height, max, centered, flow, fixed, peaks, size, immersive])
  const keyArtists = leaders.flatMap(id => shapes.filter(shape => shape.id === id && !shape.label))
  const title = fixed ? 'Featured artists' : peaks ? 'Peak share' : flow ? 'Historical highlights' : 'Top ' + top + ' artists per ' + aggregation
  const denominator = showOther || peaks ? 'all ' : 'displayed '
  const active: Slice | undefined = shown ? columns[shown.index]?.slices.find(row => row.id === shown.artistId) : undefined
  const selectedShare = report.total ? featured.reduce((sum, r) => sum + r.value, 0) / report.total : null
  const pinned = lens?.pin && shapes.find(shape => shape.id === lens.pin)
  const highlight = lens?.pin ?? active?.id ?? keyHover
  const smoothing = size > 1 ? size + '-' + aggregation + ' rolling average' : 'Unsmoothed'
  const inspect = (e: MouseEvent<SVGSVGElement>, panel: Inspection['panel']) => {
    if (e.target instanceof SVGElement && e.target.dataset.peak) {
      return { panel, index: Number(e.target.dataset.peak), artistId: e.target.dataset.id }
    }
    const index = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - gutter) / dx)
    if (panel === 'artists' && e.clientY - e.currentTarget.getBoundingClientRect().top > height) return null
    const artistId = panel === 'artists' && e.target instanceof SVGPathElement ? e.target.dataset.artist : undefined
    return months[index] ? { panel, index, artistId } : null
  }
  function activate(item: Inspection | null) {
    if (!item) return
    lens?.close()
    if (item.artistId && item.artistId !== 'other') openProfile(item.artistId)
    else periodActions.nav.drill({ scale: aggregation, key: months[item.index].key }, periodActions.startDate, periodActions.endDate)
  }
  function keyboardInspect(e: KeyboardEvent, panel: Inspection['panel']) {
    const index = shown?.index ?? 0
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      activate(shown)
      return
    }
    const next = nextBin(e.key, index, months.length)
    const delta = panel === 'artists' ? { ArrowUp: 1, ArrowDown: -1 }[e.key] : undefined
    if (next === undefined && !delta) return
    e.preventDefault()
    const rows = columns[next ?? index].slices.filter(row => row.value > 0)
    const current = rows.findIndex(row => row.id === shown?.artistId)
    const slice: Slice | undefined = rows[Math.min(rows.length - 1, Math.max(0, current + (delta ?? 0)))]
    setInspection({ panel, index: next ?? index, artistId: panel === 'artists' ? slice?.id : undefined })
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
    const leaders: string[] = []
    if (panel === 'totals') {
      for (const id of report.ranks[start + shown.index].keys()) {
        leaders.push(id)
        if (leaders.length === 3) break
      }
    }
    const value = (n: number | null) => (n === null ? 'Unavailable' : amount(n, metric) + ' ' + units)
    return (
      <div
        role="tooltip"
        aria-live="polite"
        className="tooltip"
        style={{ left: Math.max(0, Math.min(width - 196, x > width / 2 ? x - 208 : x + 12)), top: 3 }}
      >
        <strong>{periodLabel(interval.key, aggregation)}</strong>
        <span>Total listening · {value(interval.value)}</span>
        {leaders.map((id, rank) => <span className="clamp" key={id}>{rank + 1}. {report.getArtistProfile(id)?.name}</span>)}
        {active && <span>{active.name} · {value(active.observed === undefined ? active.value : active.observed)}</span>}
        {active && columns[shown.index].sum > 0 && <span>{size > 1 && 'Trend · '}{percent(active.value / columns[shown.index].sum)} of {denominator}{units}</span>}
      </div>
    )
  }

  return (
    <section className="stream" aria-label="Total and artist listening over time">
      <div
        className="listening-panels"
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setInspection(null)
        }}
      >
        <div className="timeline-heading artist-panel-heading">
          {!lens && <h2>{title}</h2>}
          {lens && <span className="lens-meta">{featured.length} {featured.length === 1 ? 'artist' : 'artists'} · {percent(selectedShare)} of all {units} in full range{lens.added && ' · Includes search pick'}</span>}
          {lens?.pin && !pinned && <span role="status">No band in this window</span>}
          <span id={scaleId}>{quantity ? 'Absolute ' + units : 'Share of ' + denominator + units}
            {flow && ' · ' + smoothing}</span>
          {hasOther && <button className="other-toggle" aria-pressed={showOther} onClick={() => setShowOther(!showOther)}>
            {showOther ? 'Hide Other' : 'Include Other'}
          </button>}
          {!lens && membership === 'highlights' && months.length > 0 &&
            <button className="expand-history" aria-label="Explore Historical highlights in full screen"
              title="Explore in full screen" data-nav-focus="expand-highlights" onClick={expand}><Maximize2 /></button>}
        </div>
        <ChartHelp title={title} metric={metric}>
          <p>{fixed ? 'Follow your chosen artists across the range.' : peaks
            ? 'Artists with the strongest local shares in three- and six-month windows appear across the range.'
            : flow ? 'One set follows local leaders, recurring favorites and sustained listening across years and overlapping windows. Short or concentrated histories need fewer artists.'
            : 'Membership changes with each period’s ranking.'}
            {' '}Band thickness shows {quantity ? 'absolute ' + units : 'a share of ' + denominator + units}.
            {centered && ' Read thickness against the ruler at left. Vertical position has no meaning.'}
            {' '}Other includes remaining and unidentified listening. Empty stacks have no displayed listening.</p>
          <p>{size > 1 ? 'Curves show trends. Bands use centered rolling quantities, shortened at gaps and edges. Inspection shows the recorded period amount and rolling share. A trend can persist through a zero for an individual artist.'
            : fixed && centered ? 'Curves connect period values. Inspect a period for exact amounts.' : 'Values are unsmoothed.'}
            {' '}Shading marks unavailable totals. Partial periods reflect recorded listening only.</p>
          {lens && <p>Use + and − to zoom. Drag the chart or use the chevrons to pan. Zoom keeps the full range’s smoothing, artist selection and total scale. A taller view can include more historical leaders. Search highlights an artist, temporarily adding them to displayed listening if needed. Zoom in centers on the highlighted artist’s strongest recorded period in view. Clear the highlight to restore the set. Escape exits.</p>}
          <p>Move left or right by period and up or down by band. Click, tap or press Enter to open an artist profile or the period for Other.</p>
        </ChartHelp>
        <div className="plot lens-plot" ref={plot}>
          <svg className="artist-stream" width="100%" height={height + 34} role="group" tabIndex={0}
            aria-label={title} aria-describedby={scaleId + ' ' + instructionsId} data-nav-focus="timeline-bands"
            onPointerDown={e => {
              drag.current = null
              if (lens && lens.span < report.months.length && e.isPrimary) {
                drag.current = { x: e.clientX, start, moved: false }
              }
              setInspection(inspect(e, 'artists'))
            }}
            onPointerMove={e => {
              const pan = drag.current
              if (lens && pan && e.buttons && (pan.moved || Math.abs(e.clientX - pan.x) > 6)) {
                e.currentTarget.setPointerCapture(e.pointerId)
                pan.moved = true
                setInspection(null)
                lens.move(pan.start + (pan.x - e.clientX) / dx)
              } else setInspection(inspect(e, 'artists'))
            }}
            onPointerCancel={() => { drag.current = null; setInspection(null) }}
            onPointerLeave={() => setInspection(null)}
            onClick={e => { if (!drag.current?.moved) activate(inspect(e, 'artists')) }}
            onFocus={e => {
              if (e.target.matches(':focus-visible')) setInspection({ panel: 'artists', index: 0, artistId: columns[0].slices.find(s => s.value > 0)?.id })
            }}
            onBlur={() => setInspection(null)}
            onKeyDown={e => keyboardInspect(e, 'artists')}>
            <g transform={`translate(${gutter}, 0)`} aria-hidden="true">
              <TimeGrid months={months} ticks={ticks} dx={dx} height={height} />
              {centered ? <g className="axis" textAnchor="end">
                <path d={`M-5,${height / 4}h-6v${height / 2}h6`} fill="none" stroke="currentColor" />
                <text x={-15} y={height / 2} dominantBaseline="middle">{ruler}</text>
              </g> : (absolute ? scale.ticks : [0, 50, 100].map(value => ({ value, label: value + '%' }))).map(({ value, label }) => (
                <text key={value} x={-8} y={8 + (height - 16) * (1 - value / (max || 100))} textAnchor="end" className="axis" dominantBaseline="middle">{label}</text>
              ))}
              {ticks.map(({ text, i }) => (
                <text key={i} x={Math.max(0, Math.min(i * dx, chartWidth - 40))} y={height + 25} className="axis">{text}</text>
              ))}
              {shapes.map(({ id, path }) => (
                <g key={id} className="ribbon" opacity={highlight && highlight !== id ? 0.2 : 1}>
                  <path data-artist={id} d={path} fill={color(id)} shapeRendering={flow ? 'auto' : 'crispEdges'} />
                </g>
              ))}
              {shapes.map(({ id, name, label }) => label && (!highlight || highlight === id) && (
                <g key={id} pointerEvents="none">
                  {label.badge && <rect data-peak={label.index} data-id={id} pointerEvents="all" cursor="pointer" x={label.x - label.width / 2} y={label.y - 11}
                    width={label.width} height={22} rx={lens ? 11 : 4} fill={color(id)} stroke="var(--paper)" strokeWidth={lens ? 0.8 : 1.5} />}
                  <text x={label.x} y={label.y} className="direct" style={{ fontSize: label.font }} textAnchor="middle" dominantBaseline="central"
                    fill={ribbonLabelColor(color(id))}>{name}</text>
                </g>
              ))}
              {pinned && !pinned.label && pinned.marker &&
                <circle className="pin-marker" data-peak={pinned.marker.index} data-id={pinned.id}
                  cx={pinned.marker.x} cy={pinned.marker.y} r={5} cursor="pointer"
                  fill={color(pinned.id)} stroke="var(--ink)" strokeWidth={2} />}
              {cursor(height)}
            </g>
          </svg>
          {tooltip('artists')}
        </div>
        <div className="timeline-heading total-heading">
          <h2>Total listening</h2>
          <span>{periodNames[aggregation]} {units}</span>
        </div>
        <ChartHelp title="Total listening" metric={metric}>
          <p>Height above zero shows absolute {units} for all listening under the current filters. The line connects unsmoothed period centers on the same calendar scale as the ribbons. Inspect a period for the top three artists across all eligible listening in that period. Shading marks unavailable periods.</p>
          <p>Move the pointer or use arrow keys to inspect. Click, tap or press Enter to open the calendar summary. Weeks and quarters open activity for the included days.</p>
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
            data-nav-focus="timeline-totals"
            onPointerDown={e => setInspection(inspect(e, 'totals'))}
            onPointerMove={(e) => setInspection(inspect(e, 'totals'))}
            onPointerLeave={() => setInspection(null)}
            onClick={(e) => activate(inspect(e, 'totals'))}
            onFocus={(e) => {
              if (e.target.matches(':focus-visible')) setInspection({ panel: 'totals', index: 0 })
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
              <path className="total-area" d={area(months.map(({ value }) =>
                value === null ? null : [1 - value / scale.max, 1]), chartWidth, totalHeight)} />
              {months.map(({ value, key }, i) => value !== null &&
                <circle className="total-point" key={key} data-month={key} cx={(i + 0.5) * dx}
                  cy={totalHeight * (1 - value / scale.max)} r={shown?.index === i ? 4 : dx > 12 ? 2 : 1} />
              )}
              <line className="total-baseline" x2={chartWidth} y1={totalHeight} y2={totalHeight} />
              {cursor(totalHeight)}
            </g>
          </svg>
          {tooltip('totals')}
        </div>
      </div>
      {!lens && !!keyArtists.length && <div className="legend" aria-label="Leading artists without direct labels" role="group">
        {keyArtists.map(({ id, name }) => (
          <button key={id} data-nav-focus={'key:' + id} onClick={() => openProfile(id)}
            onPointerEnter={() => setKeyHover(id)} onPointerLeave={() => setKeyHover(null)}
            onFocus={() => setKeyHover(id)} onBlur={() => setKeyHover(null)} onKeyDown={e => { if (e.key === 'Escape') setKeyHover(null) }}>
            <i style={{ background: color(id) }} />{name} ↗
          </button>
        ))}
      </div>}
      {!lens && flow && selectedShare !== null && <p className="caption selection-share">
        {featured.length} {featured.length === 1 ? 'artist' : 'artists'} · {percent(selectedShare)} of all {units} across this range
      </p>}
      <p id={instructionsId} className="caption">{months.some(m => m.value === null) && 'Shading marks unavailable periods · '}{lens && 'Zoom with + or − · Drag when zoomed · '}Arrows inspect · Open a total for its period or a band for its artist{showOther && ' · Other opens the period'}</p>
    </section>
  )
}

export function Matrix({ report, metric, units, color, featured, normalize, openProfile }: ChartProps) {
  const { ref, width } = useWidth()
  const [inspection, setInspection] = useState<{ id: string; key: string } | null>(null)
  const instructionsId = useId()
  const { months, aggregation } = report
  const maxima = useMemo(() => matrixScales(featured, normalize), [featured, normalize])
  const hatch = useId()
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
        <p>Use arrow keys or hover to inspect. Press Enter, click or tap to open the artist profile. Hatching marks unavailable values.</p>
      </ChartHelp>
      <HeatLegend metric={metric} maximum={Math.max(...maxima)} peak={normalize} />
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        <pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" stroke="var(--line)" /></pattern>
      </svg>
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
        const index = inspecting ? inspected : -1
        const bin = months[index]
        const value = row.series[index]
        return (
          <div key={row.id} className="matrix-entry">
            <button
              data-nav-focus={'matrix:' + row.id}
              aria-label={`Open ${row.name} profile, ${amount(row.value, metric)} ${units}`}
              aria-describedby={instructionsId}
              className="matrix-row"
              onClick={() => openProfile(row.id)}
              onBlur={() => setInspection(null)}
              onPointerLeave={() => setInspection(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setInspection(null)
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
                onPointerDown={e => {
                  const key = months[Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / dx)]?.key
                  if (key) setInspection({ id: row.id, key })
                }}
                onPointerMove={(e) => {
                  const key = months[Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / dx)]?.key
                  if (key && (!inspecting || inspection.key !== key)) setInspection({ id: row.id, key })
                }}
                onPointerLeave={() => setInspection(null)}
              >
                <svg width="100%" height="24" aria-hidden="true">
                  {row.series.map((value, i) => (
                    <rect
                      key={months[i].key}
                      x={dx * i}
                      width={Math.max(dx * 0.8, dx - 0.8)}
                      height={21}
                      rx={Math.min(2, dx / 5)}
                      fill={heat(value, maxima[rowIndex]).backgroundColor ?? 'url(#' + hatch + ')'}
                      />
                  ))}
                  {inspected >= 0 && <line x1={(inspected + 0.5) * dx} x2={(inspected + 0.5) * dx} y2={24} className="cursor-line" />}
                </svg>
                {bin && (
                  <span
                    className="tooltip"
                    role="tooltip"
                    aria-live="polite"
                    style={{ left: Math.max(-68, Math.min((index + 0.5) * dx, width - 166)), top: rowIndex < 2 ? 26 : undefined }}
                  >
                    <strong>{row.name}</strong>
                    <span>{periodLabel(bin.key, aggregation)}</span>
                    <span>{value === null ? 'Unavailable' : amount(value, metric) + ' ' + units}</span>
                  </span>
                )}
              </span>
              <span>{amount(row.value, metric)}</span>
            </button>
          </div>
        )
      })}
      {!featured.length && <p className="caption">No featured artists in this range.</p>}
      <p className="caption" id={instructionsId}>
        {periodNames[aggregation]} {units} · {normalize ? 'Color intensity relative to each artist’s peak' : 'Color intensity uses one shared scale'}.
        Use arrow keys to inspect and Enter or tap to open a profile.
      </p>
    </section>
  )
}

export function Ranks({ report, metric, units, color, featured, openProfile }: ChartProps) {
  const rows = useMemo(() => rankSeries(report, featured), [report, featured])
  const max = Math.max(1, ...rows.map(row => Math.max(...row.ranks.map(n => n ?? 0))))
  return (
    <section aria-label="Featured artist ranks over time">
      <div className="timeline-heading">
        <h2>Artist ranks</h2>
        <span>{periodNames[report.aggregation]} rank by {units} · All eligible artists{max >= 100 && ' · Log scale'}</span>
      </div>
      <ChartHelp title="Artist ranks" metric={metric}>
        <p>Each panel follows one artist. Rank 1 is highest. All panels share time and rank scales.
          {max >= 100 && ' The logarithmic axis expands the highest ranks.'} Gaps indicate inactivity or unavailable values. Dots mark isolated ranks.</p>
        <p>Hover or use arrow keys to inspect. Click, tap or press Enter to open the artist profile.</p>
      </ChartHelp>
      <div className="rank-panels">
        {rows.map(row => <RankPanel key={row.id} row={row} max={max} report={report} metric={metric} units={units}
          hue={color(row.id)} openProfile={openProfile} />)}
      </div>
    </section>
  )
}

function RankPanel({ row, max, hue, report, metric, units, openProfile }: Pick<ChartProps, 'report' | 'metric' | 'units' | 'openProfile'> & {
  row: ReturnType<typeof rankSeries>[number]; max: number; hue: string
}) {
  const { ref, width } = useWidth()
  const [index, inspect] = useState(-1)
  const { months, aggregation } = report
  const w = Math.max(width - 54, 1)
  const dx = w / months.length
  const x = (i: number) => (i + 0.5) * dx
  const y = (rank: number) => 10 + 88 * (max >= 100 ? Math.log(rank) / Math.log(max) : (rank - 1) / Math.max(1, max - 1))
  const guides = max >= 100 ? Array.from({ length: Math.floor(Math.log10(max)) + 1 }, (_, i) => 10 ** i)
    : [...new Set([1, Math.ceil(max / 2), max])]
  const ticks = axis(months, w, aggregation)
  const line = row.ranks.map((rank, i) => rank === null ? '' :
    (row.ranks[i - 1] == null ? 'M' : 'L') + x(i) + ',' + y(rank)).join('')
  return <div className="plot" ref={ref}>
    <button className="rank-panel" data-nav-focus={'ranks:' + row.id} aria-label={'View ranks and open ' + row.name + ' profile'}
      onClick={() => openProfile(row.id)} onBlur={() => inspect(-1)}
      onPointerLeave={() => inspect(-1)}
      onKeyDown={e => {
        if (e.key === 'Escape') inspect(-1)
        const next = nextBin(e.key, index, months.length)
        if (next !== undefined) {
          e.preventDefault()
          inspect(next)
        }
      }}>
      <strong><i style={{ background: hue }} /> {row.name} ↗</strong>
      <svg width="100%" height="130" className="rank-plot" aria-hidden="true"
        onPointerDown={e => inspect(Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - 50) / dx))}
        onPointerMove={e => {
          const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - 50) / dx)
          inspect(months[i] ? i : -1)
        }} onPointerLeave={() => inspect(-1)}>
        <g transform="translate(50,0)">
          <TimeGrid months={months} ticks={ticks} dx={dx} height={108} />
          {guides.map(rank => <g key={rank}>
            <line x2={w} y1={y(rank)} y2={y(rank)} className="total-guide" />
            <text x={-7} y={y(rank)} textAnchor="end" dominantBaseline="middle" className="axis">#{rank}</text>
          </g>)}
          {ticks.map(({ i, text }) => <text key={i} x={Math.max(0, Math.min(i * dx, w - 42))} y={125} className="axis">{text}</text>)}
          <path d={line} stroke={hue} strokeWidth={2} fill="none" />
          {row.ranks.map((rank, i) => rank !== null && (index === i || (row.ranks[i-1] == null && row.ranks[i+1] == null)) &&
            <circle key={i} cx={x(i)} cy={y(rank)} r={3} fill={hue} />)}
          {index >= 0 && <line x1={x(index)} x2={x(index)} y2={108} className="cursor-line" />}
        </g>
      </svg>
    </button>
    {months[index] && <div className="tooltip" role="tooltip" aria-live="polite" style={{ top: 25, left: x(index) > w / 2 ? 0 : undefined, right: x(index) <= w / 2 ? 0 : undefined }}>
      <strong>{periodLabel(months[index].key, aggregation)}</strong>
      {row.series[index] === null ? 'Unavailable' : row.ranks[index] === null ? 'Unranked' :
        '#' + row.ranks[index] + ' · ' + amount(row.series[index], metric) + ' ' + units}
    </div>}
  </div>
}
