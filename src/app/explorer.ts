import { useEffect, useRef, useState } from 'react'
import { calendarPeriod, periodRange, parseCivilDate, validMonthDay } from '../analytics/calendar.ts'
import type { CalendarPeriod, ChartPeriod } from '../analytics/calendar.ts'
import type { History, Query } from '../domain/model.ts'
import type { Membership, Smoothing } from '../analytics/highlights.ts'
import type { Aggregation } from '../domain/report.ts'
import type { Lens, Order } from '../analytics/compare.ts'
import { initialQuery, range } from './query.ts'

export type EntityKind = 'artist' | 'album' | 'track'
export type EntityRoute = { kind: EntityKind; id: string }
export type HistoryChart = 'heatmap' | 'streamgraph' | 'ranks' | 'activity'
export type Area = 'library' | 'history' | 'memories' | 'compare' | 'discovery'
export type Destination = CalendarPeriod | null

export type CompareState = {
  peer: string
  lens: Lens
  order: Order
  strict: boolean
  find: string
  page: number
  expanded: string
  /** Albums named in both histories, or albums that contain songs both played. */
  basis: 'played' | 'songs'
  /** Show the ranking instead of a precomputed collection. */
  automatic: boolean
}
type Explorer = {
  comparison: CompareState
  area: Area
  entity: EntityRoute | null
  destination: Destination
  monthDay: string | null
  query: Query
  chart: HistoryChart
  aggregation: Aggregation | 'auto'
  membership: Membership
  smoothing: Smoothing
  scale: 'normalized' | 'absolute' | 'stream'
  tableSearch: string
  tableOffset: number
  top: number
  pickerSearch: string
  pickerOffset: number
  search: string
  offset: number
  showQuiet: boolean
  calendarMonth: string | null
  totalsScale: 'month' | 'year'
  normalize: boolean
  other: boolean
  featuredCount: number
  included: string[]
  excluded: string[]
  ranking: EntityKind
}

const chartOptions: HistoryChart[] = ['heatmap', 'streamgraph', 'ranks', 'activity']
const aggregations: Aggregation[] = ['week', 'month', 'quarter', 'year']
const entityKinds: EntityKind[] = ['artist', 'album', 'track']
export const featuredCounts = [4, 8, 12, 16, 20]
export const featuredLimit = 24

function defaults(data: History, area: Area = 'history'): Explorer {
  return {
    comparison: { peer: '', lens: 'artist', order: 'shared', strict: false, find: '', page: 0, expanded: '', basis: 'played', automatic: false },
    area,
    entity: null,
    destination: null,
    monthDay: null,
    query: initialQuery(data),
    chart: 'streamgraph',
    aggregation: 'auto',
    membership: 'highlights',
    smoothing: 'auto',
    scale: 'normalized',
    tableSearch: '',
    tableOffset: 0,
    top: 8,
    pickerSearch: '',
    pickerOffset: 0,
    search: '',
    offset: 0,
    showQuiet: false,
    calendarMonth: null,
    totalsScale: 'month',
    normalize: false,
    other: false,
    featuredCount: 8,
    included: [],
    excluded: [],
    ranking: 'artist',
  }
}

function option<T extends string>(choices: T[], value: string | null, fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback
}

function read(data: History, privateData: boolean): Explorer {
  const [path, search] = location.hash.slice(1).split('?')
  const [, area, scale, key, profileKind, profileId] = path.split('/')
  const state = defaults(data, area === 'library' || area === 'memories' || area === 'compare' || area === 'discovery' ? area : 'history')
  if (privateData) return state

  const params = new URLSearchParams(search)
  const listener = data.listeners.find(({ id }) => id === params.get('listener')) ?? data.listeners[0]
  state.comparison = {
    ...state.comparison,
    peer: data.listeners.find(l => l.id === params.get('peer'))?.id ?? '',
    lens: option<Lens>(['artist','album','recording','genre'], params.get('lens'), 'artist'),
    order: option<Order>(['shared','left','right','only'], params.get('order'), 'shared'),
    strict: params.has('verified'),
  }
  const query = initialQuery(data, listener)
  const limits = range(data, listener.id)
  const startDate = params.get('from') ?? query.startDate
  const endDate = params.get('until') ?? query.endDate
  if (
    parseCivilDate(startDate) < parseCivilDate(endDate) &&
    startDate >= limits.from + '-01' &&
    endDate <= limits.endDate
  ) Object.assign(query, { startDate, endDate })
  query.metric = params.get('metric') === 'duration' ? 'duration' : 'count'
  query.view = params.get('view') === 'complete' ? 'complete' : 'personal'
  const artists = new Set(data.artists.map((artist) => artist.id))
  const focus = params.get('focus')
  query.artistId = focus && artists.has(focus) ? focus : null
  state.destination = state.area !== 'memories' && (scale === 'year' || scale === 'month' || scale === 'day') && key
    ? calendarPeriod(scale, key) : null
  state.monthDay = state.area === 'memories' && scale && validMonthDay(scale) ? scale : null
  const [kind, id] = state.destination ? [profileKind, profileId] : [scale, key]
  const type = state.area !== 'memories' && entityKinds.find((value) => value === kind)
  if (type && id) {
    try {
      const decoded = decodeURIComponent(id)
      const catalog = type === 'artist' ? data.artists : type === 'album' ? data.albums : data.tracks
      if (catalog.some((entity) => entity.id === decoded)) state.entity = { kind: type, id: decoded }
    } catch {
      // A malformed hash falls back to its parent page.
    }
  }
  const aggregation = option([...aggregations, 'auto'], params.get('interval'), 'auto')
  if (state.entity) state.area = 'library'
  else if (state.destination) state.area = 'history'
  const calendar = params.get('calendar')
  const requestedCount = Number(params.get('featured'))
  const top = Number(params.get('top'))
  const included = params.getAll('include').filter((value) => artists.has(value))
  const excluded = params.getAll('exclude').filter((value) => artists.has(value))
  return {
    ...state,
    query,
    chart: option(chartOptions, params.get('chart'), 'streamgraph'),
    aggregation,
    membership: params.has('fixed') ? 'fixed' : option(['period', 'fixed', 'highlights', 'peaks'], params.get('artists'),
      params.has('top') || params.has('absolute') ? 'period' : 'highlights'),
    smoothing: option(['auto', 'off', '3', '6'], params.get('smooth'), 'auto'),
    scale: params.has('absolute') ? 'absolute' : option(['normalized', 'stream'], params.get('scale'), 'normalized'),
    top: featuredCounts.includes(top) ? top : state.top,
    search: params.get('search') ?? '',
    offset: Math.max(0, parseInt(params.get('offset') ?? '') || 0),
    showQuiet: params.has('quiet'),
    calendarMonth: calendarPeriod('month', calendar ?? '')?.key ?? null,
    totalsScale: params.get('totals') === 'year' ? 'year' : 'month',
    normalize: params.has('peak'),
    other: params.has('other'),
    featuredCount: featuredCounts.includes(requestedCount) ? requestedCount : state.featuredCount,
    included: [...new Set(included)].slice(0, featuredLimit),
    excluded: [...new Set(excluded)],
    ranking: option(entityKinds, params.get('ranking'), 'artist'),
  }
}

function hash(state: Explorer, privateData: boolean): string {
  const { query, entity, destination, monthDay } = state
  // Keep private identifiers, dates and filters in memory. The hash identifies only the area.
  if (privateData) return '#/' + state.area
  const path = '#/' + state.area +
    (destination ? '/' + destination.scale + '/' + destination.key : '') +
    (entity ? '/' + entity.kind : '') + (state.area === 'memories' && monthDay ? '/' + monthDay : '')
  const params = new URLSearchParams({
    listener: query.listenerId,
    from: query.startDate,
    until: query.endDate,
    chart: state.chart,
    interval: state.aggregation,
  })
  if (state.area === 'compare') {
    const { peer, lens, order, strict } = state.comparison
    if (peer) params.set('peer', peer)
    params.set('lens', lens)
    params.set('order', order)
    if (strict) params.set('verified', '1')
  }
  if (query.metric === 'duration') params.set('metric', query.metric)
  if (query.view === 'complete') params.set('view', query.view)
  if (query.artistId) params.set('focus', query.artistId)
  params.set('artists', state.membership)
  if (state.smoothing !== 'auto') params.set('smooth', state.smoothing)
  if (state.scale === 'absolute') params.set('absolute', '1')
  if (state.scale === 'stream') params.set('scale', 'stream')
  if (state.top !== 8) params.set('top', String(state.top))
  if (state.search) params.set('search', state.search)
  if (state.offset) params.set('offset', String(state.offset))
  if (state.showQuiet) params.set('quiet', '1')
  if (state.calendarMonth) params.set('calendar', state.calendarMonth)
  if (state.totalsScale === 'year') params.set('totals', 'year')
  if (state.normalize) params.set('peak', '1')
  if (state.other) params.set('other', '1')
  if (state.featuredCount !== 8) params.set('featured', String(state.featuredCount))
  if (state.ranking !== 'artist') params.set('ranking', state.ranking)
  for (const value of state.included) params.append('include', value)
  for (const value of state.excluded) params.append('exclude', value)
  return path + (entity ? '/' + encodeURIComponent(entity.id) : '') + '?' + params.toString()
}

type Entry = { token: string; parent: boolean }
type Position = { x: number; y: number; key?: string; label?: string }
type Scope = Pick<Query, 'startDate' | 'endDate'>
type Navigation = Pick<Explorer, 'area' | 'entity' | 'destination'> & { query?: Query }

export function useExplorer(data: History, privateData: boolean) {
  const [state, setState] = useState(() => read(data, privateData))
  const [arrival, setArrival] = useState<{ position?: Position } | null>(null)
  const current = useRef(state)
  const entries = useRef(new Map<string, { state: Explorer; position?: Position }>())
  const currentToken = useRef<string | undefined>(undefined)
  const session = useRef(crypto.randomUUID())
  const serial = useRef(0)

  function remember(opener?: HTMLElement) {
    const saved = entries.current.get(currentToken.current ?? '')
    if (!saved) return
    const active = opener ?? document.activeElement
    saved.position = {
      x: scrollX, y: scrollY,
      key: active?.getAttribute('data-nav-focus') ?? undefined,
      label: active?.getAttribute('aria-label') ?? undefined,
    }
  }

  useEffect(() => {
    const oldRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    const onPop = () => {
      remember()
      const entry: Entry | undefined = window.history.state?.listenome
      const saved = entry && entries.current.get(entry.token)
      const next = saved?.state ?? read(data, privateData)
      currentToken.current = entry?.token
      current.current = next
      setState(next)
      setArrival({ position: saved?.position })
    }
    if (privateData) window.history.replaceState(null, '', hash(current.current, true))
    window.addEventListener('popstate', onPop)
    return () => {
      window.history.scrollRestoration = oldRestoration
      window.removeEventListener('popstate', onPop)
    }
  }, [data, privateData])

  function write(next: Explorer, push: boolean, parent: boolean) {
    const previous: Entry | undefined = window.history.state?.listenome
    const entry = {
      token: (!push && previous && entries.current.has(previous.token) && previous.token)
        || session.current + '/' + serial.current++,
      parent,
    }
    entries.current.set(entry.token, { state: next })
    currentToken.current = entry.token
    window.history[push ? 'pushState' : 'replaceState']({ listenome: entry }, '', hash(next, privateData))
    current.current = next
    setState(next)
  }

  function update(change: Partial<Explorer>) {
    const previous = current.current.query
    const q = change.query
    if (change.membership || change.top || change.aggregation || (q && (q.listenerId !== previous.listenerId ||
        q.startDate !== previous.startDate || q.endDate !== previous.endDate || q.metric !== previous.metric || q.view !== previous.view))) {
      change = { ...change, tableOffset: 0, tableSearch: '' }
    }
    write({ ...current.current, ...change }, false, Boolean(window.history.state?.listenome?.parent))
  }

  function destination(area: Area, entity: EntityRoute | null, period: Destination, scope?: Scope): Navigation {
    const target: Navigation = { area: entity ? 'library' : area, entity, destination: period }
    if (scope && !period) {
      target.query = { ...current.current.query, startDate: scope.startDate, endDate: scope.endDate, artistId: null }
    }
    return target
  }

  function href(area: Area, entity: EntityRoute | null = null, period: Destination = null, scope?: Scope) {
    return hash({ ...current.current, ...destination(area, entity, period, scope) }, privateData)
  }

  function navigate(area: Area, entity: EntityRoute | null = null, period: Destination = null, opener?: HTMLElement, scope?: Scope) {
    const previous = current.current
    if (!scope && previous.area === area && previous.entity?.kind === entity?.kind && previous.entity?.id === entity?.id &&
      previous.destination?.scale === period?.scale && previous.destination?.key === period?.key) return
    visit(destination(area, entity, period, scope), opener)
  }

  function visit(changes: Partial<Explorer>, opener?: HTMLElement) {
    const previous = current.current
    write(previous, false, Boolean(window.history.state?.listenome?.parent))
    remember(opener)
    write({ ...previous, ...changes }, true, true)
    setArrival({})
  }

  function drill(period: ChartPeriod, startDate: string, endDate: string) {
    if (period.scale !== 'week' && period.scale !== 'quarter') {
      navigate('history', null, { scale: period.scale, key: period.key })
      return
    }
    const range = periodRange(period)
    const start = range.startDate < startDate ? startDate : range.startDate
    visit({ area: 'history', entity: null, destination: null, chart: 'activity',
      calendarMonth: start.slice(0, 7), totalsScale: 'month',
      query: { ...current.current.query, startDate: start, endDate: range.endDate > endDate ? endDate : range.endDate } })
  }

  function back() {
    const entry: Entry | undefined = window.history.state?.listenome
    if (entry?.parent && entries.current.has(entry.token)) window.history.back()
    else {
      const currentState = current.current
      const fallback = currentState.entity
        ? { ...currentState, ...destination(currentState.destination ? 'history' : 'library', null, currentState.destination) }
        : { ...currentState, area: 'history' as const, destination: null }
      write(fallback, false, false)
      setArrival({})
    }
  }

  return { state, update, navigate, visit, drill, back, href, arrival }
}

export type ExplorerNavigation = Pick<ReturnType<typeof useExplorer>, 'navigate' | 'href' | 'drill'>
