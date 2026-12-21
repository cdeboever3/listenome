import { useEffect, useRef, useState } from 'react'
import { parseCivilDate } from '../analytics/calendar.ts'
import type { History, Query } from '../domain/model.ts'
import type { Aggregation } from '../domain/report.ts'
import { initialQuery, range } from './query.ts'

export type EntityKind = 'artist' | 'album' | 'track'
export type EntityRoute = { kind: EntityKind; id: string }
export type HistoryChart = 'heatmap' | 'streamgraph' | 'ranks' | 'activity'
export type Area = 'overview' | 'history'

type Explorer = {
  area: Area
  entity: EntityRoute | null
  query: Query
  chart: HistoryChart
  aggregation: Aggregation
  period: string | null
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
    query: initialQuery(data),
    chart: 'heatmap',
    aggregation: 'month',
    period: null,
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
  const [, area, kind, id] = path.split('/')
  const state = defaults(data, area === 'history' ? 'history' : 'overview')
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
  const type = entityKinds.find((value) => value === kind)
  if (type && id) {
    try {
      const decoded = decodeURIComponent(id)
      const catalog = type === 'artist' ? data.artists : type === 'album' ? data.albums : data.tracks
      if (catalog.some((entity) => entity.id === decoded)) state.entity = { kind: type, id: decoded }
    } catch {
      // A malformed hash falls back to its parent page.
    }
  }
  const requestedCount = Number(params.get('featured'))
  const smoothing = params.get('smoothing')
  const included = params.getAll('include').filter((value) => artists.has(value))
  const excluded = params.getAll('exclude').filter((value) => artists.has(value))
  return {
    ...state,
    query,
    chart: option(chartOptions, params.get('chart'), 'heatmap'),
    aggregation: option(aggregations, params.get('interval'), 'month'),
    period: params.get('period'),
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
  const { query, entity } = state
  const path = '#/' + state.area + (entity ? '/' + entity.kind : '')
  // Keep private identifiers, dates and filters in memory. The hash identifies only the area.
  if (privateData) return '#/' + state.area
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
  if (state.period) params.set('period', state.period)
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

type Entry = { token: string; parent: boolean }

export function useExplorer(data: History, privateData: boolean) {
  const [state, setState] = useState(() => read(data, privateData))
  const current = useRef(state)
  const entries = useRef(new Map<string, Explorer>())
  const session = useRef(crypto.randomUUID())
  const serial = useRef(0)

  useEffect(() => {
    const onPop = () => {
      const entry: Entry | undefined = window.history.state?.listenome
      const next = (entry && entries.current.get(entry.token)) ?? read(data, privateData)
      current.current = next
      setState(next)
    }
    // Remove any synthetic link parameters before showing a prepared local history.
    if (privateData) window.history.replaceState(null, '', hash(current.current, true))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [data, privateData])

  function write(next: Explorer, push: boolean, parent: boolean) {
    const previous: Entry | undefined = window.history.state?.listenome
    const entry = {
      token: (!push && previous && entries.current.has(previous.token) && previous.token)
        || session.current + '/' + serial.current++,
      parent,
    }
    entries.current.set(entry.token, next)
    window.history[push ? 'pushState' : 'replaceState']({ listenome: entry }, '', hash(next, privateData))
    current.current = next
    setState(next)
  }

  function update(change: Partial<Explorer>) {
    write({ ...current.current, ...change }, false, Boolean(window.history.state?.listenome?.parent))
  }

  function navigate(area: Area, entity: EntityRoute | null = null) {
    const previous = current.current
    if (previous.area === area && previous.entity?.kind === entity?.kind && previous.entity?.id === entity?.id)
      return
    write(previous, false, Boolean(window.history.state?.listenome?.parent))
    write({ ...previous, area, entity }, true, Boolean(entity))
  }

  function back() {
    const entry: Entry | undefined = window.history.state?.listenome
    if (entry?.parent && entries.current.has(entry.token)) window.history.back()
    else write({ ...current.current, entity: null }, false, false)
  }

  return { state, update, navigate, back }
}
