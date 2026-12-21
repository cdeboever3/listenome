import { useEffect, useRef, useState } from 'react'
import { calendarPeriod, chartPeriod, parseCivilDate, validMonthDay } from '../analytics/calendar.ts'
import type { CalendarPeriod, ChartPeriod } from '../analytics/calendar.ts'
import type { History, Query } from '../domain/model.ts'
import type { Aggregation } from '../domain/report.ts'
import { initialQuery, range } from './query.ts'

export type EntityKind = 'artist' | 'album' | 'track'
export type EntityRoute = { kind: EntityKind; id: string }
export type HistoryChart = 'heatmap' | 'streamgraph' | 'ranks' | 'activity'
export type Area = 'overview' | 'history' | 'memories'
export type Destination = CalendarPeriod | null

type Explorer = {
  area: Area
  entity: EntityRoute | null
  destination: Destination
  monthDay: string | null
  query: Query
  chart: HistoryChart
  aggregation: Aggregation
  period: ChartPeriod | null
  detailPin: string | null
  calendarMonth: string | null
  totalsScale: 'month' | 'year'
  smoothing: number | null
  normalize: boolean
  other: boolean
  featuredCount: number
  included: string[]
  excluded: string[]
  ranking: EntityKind
  rankingValues: 'value' | 'share'
}

const chartOptions: HistoryChart[] = ['heatmap', 'streamgraph', 'ranks', 'activity']
const aggregations: Aggregation[] = ['week', 'month', 'year']
const entityKinds: EntityKind[] = ['artist', 'album', 'track']
export const featuredCounts = [4, 8, 12, 16, 20]
export const featuredLimit = 24

function defaults(data: History, area: Area = 'overview'): Explorer {
  return {
    area,
    entity: null,
    destination: null,
    monthDay: null,
    query: initialQuery(data),
    chart: 'heatmap',
    aggregation: 'month',
    period: null,
    detailPin: null,
    calendarMonth: null,
    totalsScale: 'month',
    smoothing: null,
    normalize: false,
    other: false,
    featuredCount: 8,
    included: [],
    excluded: [],
    ranking: 'artist',
    rankingValues: 'value',
  }
}

function option<T extends string>(choices: T[], value: string | null, fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback
}

function read(data: History, privateData: boolean): Explorer {
  const [path, search] = location.hash.slice(1).split('?')
  const [, area, scale, key, profileKind, profileId] = path.split('/')
  const state = defaults(data, area === 'history' ? 'history' : area === 'memories' ? 'memories' : 'overview')
  if (privateData) return state

  const params = new URLSearchParams(search)
  const listener = data.listeners.find(({ id }) => id === params.get('listener')) ?? data.listeners[0]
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
  const aggregation = option(aggregations, params.get('interval'), 'month')
  const pin = params.get('period')
  const pinScale = option<ChartPeriod['scale']>(['week', 'month', 'year', 'day'], params.get('pinScale'), aggregation)
  const calendar = params.get('calendar')
  const requestedCount = Number(params.get('featured'))
  const smoothing = params.get('smoothing')
  const included = params.getAll('include').filter((value) => artists.has(value))
  const excluded = params.getAll('exclude').filter((value) => artists.has(value))
  return {
    ...state,
    query,
    chart: option(chartOptions, params.get('chart'), 'heatmap'),
    aggregation,
    period: pin ? chartPeriod(pinScale, pin) : null,
    detailPin: calendarPeriod('month', params.get('detailPin') ?? '')?.key ?? null,
    calendarMonth: calendarPeriod('month', calendar ?? '')?.key ?? null,
    totalsScale: params.get('totals') === 'year' ? 'year' : 'month',
    smoothing: smoothing !== null && ['0', '1', '2', '3'].includes(smoothing) ? Number(smoothing) : null,
    normalize: params.has('peak'),
    other: params.has('other'),
    featuredCount: featuredCounts.includes(requestedCount) ? requestedCount : state.featuredCount,
    included: [...new Set(included)].slice(0, featuredLimit),
    excluded: [...new Set(excluded)],
    ranking: option(entityKinds, params.get('ranking'), 'artist'),
    rankingValues: params.get('rankingValues') === 'share' ? 'share' : 'value',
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
  if (query.metric === 'duration') params.set('metric', query.metric)
  if (query.view === 'complete') params.set('view', query.view)
  if (query.artistId) params.set('focus', query.artistId)
  if (state.period) {
    params.set('period', state.period.key)
    if (state.period.scale !== state.aggregation) params.set('pinScale', state.period.scale)
  }
  if (destination && state.detailPin) params.set('detailPin', state.detailPin)
  if (state.calendarMonth) params.set('calendar', state.calendarMonth)
  if (state.totalsScale === 'year') params.set('totals', 'year')
  if (state.smoothing !== null) params.set('smoothing', String(state.smoothing))
  if (state.normalize) params.set('peak', '1')
  if (state.other) params.set('other', '1')
  if (state.featuredCount !== 8) params.set('featured', String(state.featuredCount))
  if (state.ranking !== 'artist') params.set('ranking', state.ranking)
  if (state.rankingValues !== 'value') params.set('rankingValues', state.rankingValues)
  for (const value of state.included) params.append('include', value)
  for (const value of state.excluded) params.append('exclude', value)
  return path + (entity ? '/' + encodeURIComponent(entity.id) : '') + '?' + params.toString()
}

type Entry = { token: string; parent: boolean; parentEntity?: boolean }
type Position = { x: number; y: number; key?: string; label?: string }
type Navigation = Pick<Explorer, 'area' | 'entity' | 'destination'>

export function useExplorer(data: History, privateData: boolean) {
  const [state, setState] = useState(() => read(data, privateData))
  const [arrival, setArrival] = useState<{ position?: Position; parentEntity?: boolean } | null>(null)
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
      setArrival({ position: saved?.position, parentEntity: entry?.parentEntity })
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
      parentEntity: push ? Boolean(current.current.entity) : previous?.parentEntity,
    }
    entries.current.set(entry.token, { state: next })
    currentToken.current = entry.token
    window.history[push ? 'pushState' : 'replaceState']({ listenome: entry }, '', hash(next, privateData))
    current.current = next
    setState(next)
  }

  function update(change: Partial<Explorer>) {
    write({ ...current.current, ...change }, false, Boolean(window.history.state?.listenome?.parent))
  }

  function destination(area: Area, entity: EntityRoute | null, period: Destination): Navigation {
    return { area, entity, destination: period }
  }

  function href(area: Area, entity: EntityRoute | null = null, period: Destination = null) {
    return hash({ ...current.current, ...destination(area, entity, period) }, privateData)
  }

  function navigate(area: Area, entity: EntityRoute | null = null, period: Destination = null, opener?: HTMLElement) {
    const previous = current.current
    if (previous.area === area && previous.entity?.kind === entity?.kind && previous.entity?.id === entity?.id &&
      previous.destination?.scale === period?.scale && previous.destination?.key === period?.key) return
    write(previous, false, Boolean(window.history.state?.listenome?.parent))
    remember(opener)
    write({
      ...previous, ...destination(area, entity, period),
      detailPin: previous.destination?.key === period?.key ? previous.detailPin : null,
    }, true, true)
    setArrival({ parentEntity: Boolean(previous.entity) })
  }

  function back() {
    const entry: Entry | undefined = window.history.state?.listenome
    if (entry?.parent && entries.current.has(entry.token)) window.history.back()
    else {
      const currentState = current.current
      const fallback = currentState.entity
        ? { ...currentState, entity: null }
        : { ...currentState, area: 'history' as const, destination: null }
      write(fallback, false, false)
      setArrival({})
    }
  }

  return { state, update, navigate, back, href, arrival }
}

export type ExplorerNavigation = Pick<ReturnType<typeof useExplorer>, 'navigate' | 'href'>
