import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, Search, X } from 'lucide-react'
import { explorationArtists } from '../analytics/highlights.ts'
import { civilKey, DAY_MS, parseCivilDate, periodRange } from '../analytics/calendar.ts'
import { day, periodName } from '../app/format.ts'
import type { RankedArtist } from '../domain/report.ts'
import type { ChartProps } from './Timeline.tsx'
import './explore.css'

export interface Lens {
  start: number
  span: number
  pin?: string
  added: boolean
  move: (start: number) => void
  close: () => void
}

function ArtistSearch({ artists, color, pin, choose }: Pick<ChartProps, 'color'> & {
  artists: RankedArtist[]
  pin?: RankedArtist
  choose: (artist?: RankedArtist) => void
}) {
  const [query, search] = useState('')
  const [open, show] = useState(false)
  const pinButton = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const term = query.trim().toLowerCase()
  const matches = open ? artists.filter(row => row.name.toLowerCase().includes(term)).slice(0, 8) : []
  function select(row?: RankedArtist) {
    choose(row)
    search('')
    show(false)
    requestAnimationFrame(() => {
      if (row) pinButton.current?.focus()
      else input.current?.focus()
    })
  }
  return <div className="lens-search" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) show(false)
  }}>
    {pin ? <button ref={pinButton} className="lens-pin" onClick={() => select()} aria-label={'Clear highlight for ' + pin.name}>
      <i style={{ background: color(pin.id) }} /><span>{pin.name}</span><X />
    </button> : <>
      <Search aria-hidden="true" />
      <input ref={input} type="search" autoComplete="off" placeholder="Find an artist" aria-label="Find an artist in this history"
        value={query} onFocus={() => show(true)} onClick={() => show(true)}
        onChange={e => { search(e.target.value); show(true) }}
        onKeyDown={e => {
          if (e.key === 'Enter' && matches[0]) select(matches[0])
          if (e.key === 'ArrowDown') e.currentTarget.parentElement?.querySelector('button')?.focus()
        }} />
      {open && <div className="lens-results">
        {!matches.length && <p role="status">No artists found</p>}
        {matches.map(row => <button key={row.id} onMouseDown={e => e.preventDefault()} onClick={() => select(row)}>
          <i style={{ background: color(row.id) }} />{row.name}
        </button>)}
      </div>}
    </>}
  </div>
}

function peakIndex(artist: RankedArtist, start: number, end: number) {
  let best = -1
  for (let i = start; i < end; i++) {
    if ((artist.series[i] ?? 0) > (artist.series[best] ?? 0)) best = i
  }
  return best
}

export function Explore({ chart, close, children }: {
  chart: ChartProps
  close: () => void
  children: (props: ChartProps, lens: Lens) => ReactNode
}) {
  const { report, color } = chart
  const { months } = report
  const count = months.length
  const dialog = useRef<HTMLDialogElement>(null)
  const [frame, resize] = useState({ width: innerWidth, height: innerHeight })
  const [other, setOther] = useState(chart.showOther)
  const [pin, choose] = useState<RankedArtist>()
  const [{ start, span }, setRange] = useState({ start: 0, span: count })
  useLayoutEffect(() => {
    const node = dialog.current!
    // Focus the title before the search field can open its results.
    node.querySelector('h2')!.setAttribute('autofocus', '')
    node.showModal()
    const observer = new ResizeObserver(() => resize({ width: node.clientWidth, height: node.clientHeight }))
    observer.observe(node)
    return () => { observer.disconnect(); node.close() }
  }, [])
  const base = useMemo(() => explorationArtists(report, chart.featured, frame.width, frame.height),
    [chart.featured, report, frame])
  const featured = useMemo(() => pin && !base.includes(pin) ? [...base, pin] : base, [base, pin])
  function move(position: number, length = span) {
    setRange({ start: Math.max(0, Math.min(count - length, Math.round(position))), span: length })
  }
  function zoom(length: number) {
    const peak = pin && length < span ? peakIndex(pin, start, start + span) : -1
    move(peak >= 0 ? peak - Math.floor(length / 2) : start + (span - length) / 2, length)
  }
  const [resetKey, resetSearch] = useState(0)
  function reset() {
    resetSearch(key => key + 1)
    choose(undefined)
    setOther(chart.showOther)
    move(0, count)
  }
  const step = Math.max(1, Math.floor(span / 3))
  const end = start + span
  function endpoint(index: number, last: boolean) {
    const key = months[index].key
    const { startDate, endDate } = periodRange({ scale: report.aggregation, key })
    const clipped = last ? endDate > chart.periodActions.endDate : startDate < chart.periodActions.startDate
    if (report.aggregation !== 'week' && !clipped) return periodName(key)
    if (!last) return day(clipped ? chart.periodActions.startDate : startDate)
    return day(civilKey(parseCivilDate(clipped ? chart.periodActions.endDate : endDate) - DAY_MS))
  }
  const from = endpoint(start, false)
  const until = endpoint(end - 1, true)
  const range = from === until ? from : from + ' – ' + until
  return <dialog ref={dialog} className="explore" aria-label="Explore Historical highlights" onCancel={close}
    onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); close() }
    }}>
    <div className="lens-heading">
      <h2 tabIndex={-1}>Historical <em>highlights</em></h2>
      <output>{range}</output>
      <ArtistSearch key={resetKey} artists={report.artists} pin={pin} choose={artist => {
        choose(artist)
        if (artist && !artist.series.slice(start, end).some(Boolean)) {
          const peak = peakIndex(artist, 0, count)
          if (peak >= 0) move(peak - Math.floor(span / 2))
        }
      }} color={color} />
      <button className="lens-exit" onClick={close} aria-label="Exit full screen"><X /></button>
    </div>
    {children({ ...chart, featured, showOther: other, setShowOther: setOther }, { start, span, pin: pin?.id, added: featured !== base, move, close })}
    <div className="lens-tools">
      <div className="lens-zoom">
        <button aria-label="Pan earlier" disabled={!start} onClick={() => move(start - step)}><ChevronLeft /></button>
        <button aria-label="Zoom out" disabled={span === count} onClick={() => zoom(Math.min(count, span * 2))}><Minus /></button>
        <button aria-label="Zoom in" disabled={span <= 1} onClick={() => zoom(Math.ceil(span / 2))}><Plus /></button>
        <button aria-label="Pan later" disabled={end === count} onClick={() => move(start + step)}><ChevronRight /></button>
      </div>
      <span className="lens-endpoint">{endpoint(0, false)}</span>
      <div className="lens-rail" data-full={span === count || undefined}
        onPointerDown={e => {
          if (span === count) return
          e.currentTarget.setPointerCapture(e.pointerId)
          const bounds = e.currentTarget.getBoundingClientRect()
          move((e.clientX - bounds.left) * count / bounds.width - span / 2)
        }}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const bounds = e.currentTarget.getBoundingClientRect()
          move((e.clientX - bounds.left) * count / bounds.width - span / 2)
        }}>
        <span style={{ left: start / count * 100 + '%', width: span / count * 100 + '%' }} />
        <input type="range" aria-label="Pan time window" aria-valuetext={range}
          min={0} max={count - span} value={start} disabled={span === count}
          onChange={e => move(Number(e.target.value))} />
      </div>
      <span className="lens-endpoint">{endpoint(count - 1, true)}</span>
      <button className="lens-reset" aria-label="Reset view" onClick={reset}><RotateCcw /> Reset</button>
    </div>
  </dialog>
}
