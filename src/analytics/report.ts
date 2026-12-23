import type { Artist, CanonicalEvent, Category, History, Query, Rule, Track } from '../domain/model.ts'
import type {
  Aggregation,
  CoverageStatus,
  ListeningProfile,
  Month,
  MonthDurationDetail,
  RankedAlbum,
  RankedArtist,
  RankedTrack,
  Report,
} from '../domain/report.ts'
import { civilKey, civilTime, DAY_MS, HOUR_MS, mondayIndex, offsetIntervals, parseCivilDate, periodOn, utcIntervals } from './calendar.ts'
import { compareIds, eventsIn, hasDuration } from './events.ts'
import type { Interval, OffsetInterval } from './calendar.ts'

interface PeriodTotals {
  month: Month
  count: number
  knownDurationCount: number
  value: number
}

interface ArtistTotals {
  artist: Artist
  firstMs: number
  lastMs: number
  count: number
  observedMs: number
  estimatedMs: number
  unknownDurationCount: number
  value: number
  monthlyValues: Map<number, number>
  durationDetails?: Map<number, MonthDurationDetail>
  tracks: Map<string, RankedTrack>
  albums: Map<string, RankedAlbum>
}

function byRank(left: { id: string; value: number }, right: { id: string; value: number }): number {
  return right.value - left.value || compareIds(left.id, right.id)
}

function mergeCoverage(history: History, accountIds: ReadonlySet<string>): Interval[] {
  const sorted = history.coverage
    .filter(
      (interval) =>
        accountIds.has(interval.accountId) &&
        interval.status === 'observed' &&
        interval.startMs < interval.endMs,
    )
    .sort((a, b) => a.startMs - b.startMs)
  const merged: Interval[] = []
  for (const { startMs, endMs } of sorted) {
    const previous = merged.at(-1)
    if (previous && startMs <= previous.endMs) previous.endMs = Math.max(previous.endMs, endMs)
    else merged.push({ startMs, endMs })
  }
  return merged
}

function coverageStatus(windows: Interval[], observed: Interval[]): CoverageStatus {
  if (
    windows.length &&
    windows.every((window) =>
      observed.some((interval) => interval.startMs <= window.startMs && interval.endMs >= window.endMs),
    )
  )
    return 'observed'
  if (
    windows.some((window) =>
      observed.some((interval) => interval.startMs < window.endMs && interval.endMs > window.startMs),
    )
  )
    return 'partial'
  return 'unknown'
}

function buildPeriods(
  aggregation: Aggregation | 'day',
  startMs: number,
  endMs: number,
  offsets: OffsetInterval[],
  observed: Interval[],
): PeriodTotals[] {
  const cursor = new Date(startMs)
  if (aggregation === 'week') cursor.setUTCDate(cursor.getUTCDate() - mondayIndex(cursor))
  if (aggregation === 'month') cursor.setUTCDate(1)
  if (aggregation === 'quarter') cursor.setUTCMonth(Math.floor(cursor.getUTCMonth() / 3) * 3, 1)
  if (aggregation === 'year') cursor.setUTCMonth(0, 1)
  const buckets: PeriodTotals[] = []
  while (cursor.getTime() < endMs) {
    const key = periodOn(civilKey(cursor.getTime()), aggregation).key
    const periodStart = Math.max(cursor.getTime(), startMs)
    if (aggregation === 'year') cursor.setUTCFullYear(cursor.getUTCFullYear() + 1)
    else if (aggregation === 'quarter') cursor.setUTCMonth(cursor.getUTCMonth() + 3)
    else if (aggregation === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    else cursor.setUTCDate(cursor.getUTCDate() + (aggregation === 'week' ? 7 : 1))
    const coverage = coverageStatus(utcIntervals(periodStart, Math.min(cursor.getTime(), endMs), offsets), observed)
    buckets.push({ month: { key, coverage, value: null }, count: 0, knownDurationCount: 0, value: 0 })
  }
  return buckets
}

function record(bucket: PeriodTotals, value: number | null, duration: number | null) {
  bucket.count++
  if (duration !== null) bucket.knownDurationCount++
  if (value !== null) bucket.value += value
}

function finishBucket(bucket: PeriodTotals, metric: Query['metric'], listenerHasDuration: boolean) {
  if (bucket.month.coverage === 'unknown' || (bucket.month.coverage === 'partial' && !bucket.count)) return
  if (metric === 'duration' && (!listenerHasDuration || (bucket.count > 0 && bucket.knownDurationCount === 0))) return
  bucket.month.value = bucket.value
}

function recordProfile<T extends ListeningProfile & { id: string; value: number }>(
  entries: Map<string, T>,
  id: string,
  value: number | null,
  localDate: string,
  duration: CanonicalEvent['duration'],
  create: () => Omit<T, keyof ListeningProfile | 'value'>,
): T {
  const existing = entries.get(id)
  const profile = existing ?? {
    ...create(), value: 0, firstDate: localDate, lastDate: localDate,
    count: 0, observedMs: 0, estimatedMs: 0, unknownDurationCount: 0,
  } as T
  if (!existing) entries.set(id, profile)
  profile.count++
  if (duration.kind === 'observed') profile.observedMs += duration.ms
  else if (duration.kind === 'estimated') profile.estimatedMs += duration.ms
  else profile.unknownDurationCount++
  if (value !== null) profile.value += value
  if (localDate < profile.firstDate) profile.firstDate = localDate
  if (localDate > profile.lastDate) profile.lastDate = localDate
  return profile
}

function eligibleProfile(profile: ListeningProfile, metric: Query['metric']): boolean {
  return metric === 'count' || profile.count > profile.unknownDurationCount
}

function compileRules(history: History, listenerId: string) {
  return history.rules
    .filter((rule) => rule.listenerId === listenerId)
    .map((rule) => ({
      rule,
      startMs: rule.startDate === undefined ? -Infinity : parseCivilDate(rule.startDate),
      endMs: rule.endDate === undefined ? Infinity : parseCivilDate(rule.endDate),
      specificity: [
        rule.accountId,
        rule.artistId,
        rule.albumId,
        rule.trackId,
        rule.startDate,
        rule.endDate,
        rule.weekdays,
        rule.minutes,
      ].filter((scope) => scope !== undefined).length,
      entityDepth: [rule.artistId, rule.albumId, rule.trackId].findLastIndex((scope) => scope !== undefined),
    }))
    .sort(
      (a, b) =>
        b.rule.priority - a.rule.priority ||
        b.specificity - a.specificity ||
        b.entityDepth - a.entityDepth ||
        compareIds(a.rule.id, b.rule.id),
    )
}

function matchesRule(rule: Rule, event: CanonicalEvent, tracks: Map<string, Track>, date: Date): boolean {
  if (rule.accountId !== undefined && !event.accountIds.includes(rule.accountId)) return false
  if (rule.trackId || rule.albumId || rule.artistId) {
    // A corroborating source may point at a different edition. Match one complete
    // entity scope at a time, then assign the event exactly once.
    const applies = (id: string | null) => {
      const track = id ? tracks.get(id) : undefined
      return (
        (!rule.trackId || rule.trackId === id) &&
        (!rule.albumId || rule.albumId === track?.albumId) &&
        (!rule.artistId || rule.artistId === track?.artistId)
      )
    }
    if (!applies(event.trackId) && !event.alternateTrackIds?.some(applies)) return false
  }
  if (rule.weekdays !== undefined && !rule.weekdays.includes(date.getUTCDay())) return false
  if (rule.minutes === undefined) return true

  const minute = date.getUTCHours() * 60 + date.getUTCMinutes()
  const [start, end] = rule.minutes
  if (start <= end) return minute >= start && minute < end
  return minute >= start || minute < end
}

function attribution(
  rules: ReturnType<typeof compileRules>,
  event: CanonicalEvent,
  tracks: Map<string, Track>,
  date: Date,
): Category {
  const ms = date.getTime()
  for (const { rule, startMs, endMs } of rules) {
    if (ms >= startMs && ms < endMs && matchesRule(rule, event, tracks, date)) return rule.category
  }
  return 'personal'
}

const catalogs = new WeakMap<History, {
  tracks: Map<string, Track>
  artists: Map<string, Artist>
  albumNames: Map<string, string>
}>()

function catalogFor(history: History) {
  const existing = catalogs.get(history)
  if (existing) return existing
  const catalog = {
    tracks: new Map(history.tracks.map((track) => [track.id, track])),
    artists: new Map(history.artists.map((artist) => [artist.id, artist])),
    albumNames: new Map(history.albums.map((album) => [album.id, album.name])),
  }
  catalogs.set(history, catalog)
  return catalog
}

type SelectedEvent = {
  event: CanonicalEvent
  local: Date
  localMs: number
  track: Track | undefined
  category: Category | null
  included: boolean
}

function* selection(history: History, query: Query, startMs: number, endMs: number, offsets: OffsetInterval[]) {
  const { tracks } = catalogFor(history)
  const rules = compileRules(history, query.listenerId)
  for (const event of eventsIn(history, query.listenerId, startMs - DAY_MS, endMs + DAY_MS)) {
    const localMs = civilTime(event.atMs, offsets)
    if (localMs < startMs || localMs >= endMs) continue
    const local = new Date(localMs)
    const track = event.trackId === null ? undefined : tracks.get(event.trackId)
    const category = event.qualifies ? attribution(rules, event, tracks, local) : null
    const included = category !== null && (query.view === 'complete' || category === 'personal')
    yield { event, local, localMs, track, category, included } satisfies SelectedEvent
  }
}

const firstObservedCache = new WeakMap<History, Map<string, ReturnType<typeof collectFirstObserved>>>()

function collectFirstObserved(history: History, query: Query) {
  const start = parseCivilDate(query.startDate)
  const end = parseCivilDate(query.endDate)
  const artists = new Map<string, string>()
  const tracks = new Map<string, string>()
  if (!(start < end)) return { artists, tracks }
  const offsets = offsetIntervals(start - DAY_MS, end + DAY_MS, query.timeZone)
  for (const { included, track, localMs } of selection(history, query, start, end, offsets)) {
    if (!included || !track) continue
    if (tracks.has(track.id) && artists.has(track.artistId)) continue
    const key = civilKey(localMs)
    if (!artists.has(track.artistId)) artists.set(track.artistId, key)
    if (!tracks.has(track.id)) tracks.set(track.id, key)
  }
  return { artists, tracks }
}

// The caller supplies the complete evidence range. Preserve first-observed dates across metrics.
export function firstObserved(history: History, query: Query) {
  let cache = firstObservedCache.get(history)
  if (!cache) firstObservedCache.set(history, cache = new Map())
  const key = JSON.stringify([query.listenerId, query.timeZone, query.view, query.startDate, query.endDate])
  const existing = cache.get(key)
  if (existing) return existing
  const result = collectFirstObserved(history, query)
  cache.set(key, result)
  return result
}

export interface DiaryEntry {
  event: CanonicalEvent
  track: Track | undefined
}

export interface DiaryDetails {
  entries: DiaryEntry[]
  hours: (Month & { skipped: boolean; repeated: boolean })[]
}

function rankArtist(
  totals: ArtistTotals,
  months: Month[],
  emptySeries: (number | null)[],
  total: number | null,
  metric: Query['metric'],
): RankedArtist {
  for (const [index, detail] of totals.durationDetails ?? []) {
    detail.recordedDuration = totals.monthlyValues.has(index)
  }

  function buildSeries() {
    let peakIndex: number | undefined
    let peakValue = -Infinity
    const values = emptySeries.slice()
    for (const [index, value] of totals.monthlyValues) {
      if (values[index] === null) continue
      values[index] = value
      if (peakIndex === undefined || value > peakValue || (value === peakValue && index < peakIndex)) {
        peakIndex = index
        peakValue = value
      }
    }
    for (const [index, detail] of totals.durationDetails ?? []) {
      if (!detail.recordedDuration) values[index] = null
    }
    const peak = peakIndex === undefined ? null : { ...months[peakIndex], value: peakValue }
    return { values, peak }
  }

  // Materialize dense series and sorted favorites for consumers that display them.
  let series: ReturnType<typeof buildSeries> | undefined
  let tracks: RankedTrack[] | undefined
  let albums: RankedAlbum[] | undefined

  return {
    id: totals.artist.id,
    name: totals.artist.name,
    value: totals.value,
    share: total && totals.monthlyValues.size ? totals.value / total : null,
    get series() { return (series ??= buildSeries()).values },
    ...(totals.durationDetails && { durationDetails: totals.durationDetails }),
    get tracks() {
      return tracks ??= [...totals.tracks.values()].filter((profile) => eligibleProfile(profile, metric)).sort(byRank)
    },
    get albums() {
      return albums ??= [...totals.albums.values()].filter((profile) => eligibleProfile(profile, metric)).sort(byRank)
    },
    count: totals.count,
    observedMs: totals.observedMs,
    estimatedMs: totals.estimatedMs,
    unknownDurationCount: totals.unknownDurationCount,
    lastDate: new Date(totals.lastMs).toISOString().slice(0, 10),
    firstDate: new Date(totals.firstMs).toISOString().slice(0, 10),
    get peakMonth() { return (series ??= buildSeries()).peak },
  }
}

export function analyze(history: History, query: Query, aggregation: Aggregation = 'month', diary?: DiaryDetails): Report {
  const allTracks = new Map<string, RankedTrack>()
  const allAlbums = new Map<string, RankedAlbum>()
  let albums: RankedAlbum[] | undefined
  let tracksByRank: RankedTrack[] | undefined
  const result: Report = {
    aggregation,
    ranks: [],
    get albums() {
      return albums ??= [...allAlbums.values()].filter((profile) => eligibleProfile(profile, query.metric)).sort(byRank)
    },
    get tracks() {
      return tracksByRank ??= [...allTracks.values()].filter((profile) => eligibleProfile(profile, query.metric)).sort(byRank)
    },
    days: [],
    monthly: [], monthlyArtists: [],
    yearly: [],
    rhythm: Array.from({ length: 7 }, () => Array<number | null>(24).fill(null)),
    months: [],
    artists: [],
    selected: null,
    getArtistProfile: () => null,
    getAlbumProfile: (id) => allAlbums.get(id) ?? null,
    getTrackProfile: (id) => allTracks.get(id) ?? null,
    total: null,
    count: 0,
    observedMs: 0,
    estimatedMs: 0,
    observedCount: 0,
    estimatedCount: 0,
    unknownDurationCount: 0,
    unknownTrackValue: 0,
    nonQualifyingCount: 0,
    rawCount: 0,
    byCategory: { personal: 0, shared: 0, child: 0, excluded: 0 },
  }
  const startMs = parseCivilDate(query.startDate)
  const endMs = parseCivilDate(query.endDate)
  if (!(startMs < endMs)) return result

  const start = new Date(startMs)
  const hasListener = history.listeners.some((listener) => listener.id === query.listenerId)
  const accountIds = new Set(
    history.accounts
      .filter((account) => account.listenerId === query.listenerId)
      .map((account) => account.id),
  )
  const observed = hasListener ? mergeCoverage(history, accountIds) : []
  const sourceStart = startMs - DAY_MS
  const sourceEnd = endMs + DAY_MS
  const offsets = offsetIntervals(sourceStart, sourceEnd, query.timeZone)
  const monthly = buildPeriods('month', startMs, endMs, offsets, observed)
  const yearly = buildPeriods('year', startMs, endMs, offsets, observed)
  const daily = buildPeriods('day', startMs, endMs, offsets, observed)
  const extra = aggregation === 'week' || aggregation === 'quarter'
    ? buildPeriods(aggregation, startMs, endMs, offsets, observed) : []
  const buckets = aggregation === 'year' ? yearly : aggregation === 'month' ? monthly : extra
  result.months = buckets.map((bucket) => bucket.month)
  result.monthlyArtists = monthly.map(() => new Map())
  result.monthly = monthly.map((bucket) => bucket.month)
  result.yearly = yearly.map((bucket) => bucket.month)
  result.days = daily.map((bucket) => bucket.month)
  const activeRanks = buckets.map(() => new Map<string, number>())
  result.ranks = activeRanks
  const weekStartMs = startMs - mondayIndex(start) * DAY_MS
  if (!hasListener) return result

  const { artists, albumNames } = catalogFor(history)
  const rhythm = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, (): PeriodTotals => ({
      month: { key: '', coverage: 'unknown', value: null },
      count: 0,
      knownDurationCount: 0,
      value: 0,
    })),
  )
  let unconfirmedHours = 7 * 24
  for (let index = 0; observed.length && index < daily.length && unconfirmedHours > 0; index++) {
    const { coverage } = daily[index].month
    if (coverage === 'unknown') continue
    const dayStart = startMs + index * DAY_MS
    const hours = rhythm[(mondayIndex(start) + index) % 7]
    for (const [hour, bucket] of hours.entries()) {
      if (bucket.month.coverage === 'observed') continue
      const hourStart = dayStart + hour * HOUR_MS
      const hourCoverage = coverageStatus(utcIntervals(hourStart, hourStart + HOUR_MS, offsets), observed)
      if (hourCoverage === 'unknown') continue
      bucket.month.coverage = hourCoverage
      if (hourCoverage === 'observed') unconfirmedHours--
    }
  }
  const artistTotals = new Map<string, ArtistTotals>()
  const listenerHasDuration = hasDuration(history, query.listenerId)

  for (const { event, local, localMs, track, category, included } of selection(history, query, startMs, endMs, offsets)) {
    const duration = event.duration.kind === 'unknown' ? null : event.duration.ms
    const yearIndex = local.getUTCFullYear() - start.getUTCFullYear()
    const monthIndex = yearIndex * 12 + local.getUTCMonth() - start.getUTCMonth()
    const weekIndex = Math.floor((localMs - weekStartMs) / (7 * DAY_MS))
    const dayIndex = Math.floor((localMs - startMs) / DAY_MS)
    const periodIndex = aggregation === 'quarter' ? Math.floor((monthIndex + start.getUTCMonth() % 3) / 3)
      : aggregation === 'year' ? yearIndex : aggregation === 'week' ? weekIndex : monthIndex
    const hour = rhythm[mondayIndex(local)][local.getUTCHours()]
    const day = daily[dayIndex]
    const eventBuckets = [monthly[monthIndex], yearly[yearIndex], day, hour]
    if (extra.length) eventBuckets.push(extra[periodIndex])
    for (const bucket of eventBuckets) {
      if (bucket.month.coverage === 'unknown') bucket.month.coverage = 'partial'
    }
    result.rawCount += event.observationIds.length
    if (category === null) {
      result.nonQualifyingCount++
      continue
    }
    result.byCategory[category]++
    if (!included) continue
    diary?.entries.push({ event, track })

    result.count++
    if (event.duration.kind === 'unknown') result.unknownDurationCount++
    else {
      if (event.duration.kind === 'observed') {
        result.observedCount++
        result.observedMs += event.duration.ms
      } else {
        result.estimatedCount++
        result.estimatedMs += event.duration.ms
      }
    }
    const value = query.metric === 'count' ? 1 : duration
    for (const bucket of eventBuckets) record(bucket, value, duration)

    const artist = track ? artists.get(track.artistId) : undefined
    if (!track || !artist) {
      if (value !== null) result.unknownTrackValue += value
      continue
    }

    let totals = artistTotals.get(artist.id)
    if (!totals) {
      totals = {
        artist, firstMs: localMs, lastMs: localMs, value: 0,
        count: 0, observedMs: 0, estimatedMs: 0, unknownDurationCount: 0,
        monthlyValues: new Map(), tracks: new Map(), albums: new Map(),
      }
      artistTotals.set(artist.id, totals)
    }
    totals.firstMs = Math.min(totals.firstMs, localMs)
    totals.lastMs = Math.max(totals.lastMs, localMs)
    totals.count++
    if (event.duration.kind === 'unknown') totals.unknownDurationCount++
    else if (event.duration.kind === 'observed') totals.observedMs += event.duration.ms
    else totals.estimatedMs += event.duration.ms
    if (query.metric === 'duration' && event.duration.kind !== 'observed') {
      const details = (totals.durationDetails ??= new Map())
      const month = details.get(periodIndex) ?? { estimatedMs: 0, unknownCount: 0, recordedDuration: false }
      if (event.duration.kind === 'estimated') month.estimatedMs += event.duration.ms
      else month.unknownCount++
      details.set(periodIndex, month)
    }
    const localDate = day.month.key
    const albumName = albumNames.get(track.albumId) ?? 'Unknown album'
    const rankedTrack = recordProfile(allTracks, track.id, value, localDate, event.duration, () => ({
      id: track.id, name: track.name, albumId: track.albumId, album: albumName,
      artistId: artist.id, artistName: artist.name,
    }))
    const rankedAlbum = recordProfile(allAlbums, track.albumId, value, localDate, event.duration, () => ({
      id: track.albumId, name: albumName, artistId: artist.id, artistName: artist.name,
    }))
    if (rankedTrack.count === 1) totals.tracks.set(track.id, rankedTrack)
    totals.albums.set(track.albumId, rankedAlbum)
    if (value === null) continue

    const evidence = result.monthlyArtists[monthIndex]
    const localArtist = evidence.get(artist.id)
    if (localArtist) {
      localArtist.value += value
      localArtist.plays++
    } else evidence.set(artist.id, { value, plays: 1 })
    totals.value += value
    totals.monthlyValues.set(periodIndex, (totals.monthlyValues.get(periodIndex) ?? 0) + value)
    const periodRanks = activeRanks[periodIndex]
    periodRanks.set(artist.id, (periodRanks.get(artist.id) ?? 0) + value)
  }

  for (const group of [daily, ...rhythm]) {
    for (const bucket of group) {
      if (bucket.count > 0 || bucket.month.coverage === 'observed') {
        finishBucket(bucket, query.metric, listenerHasDuration)
      }
    }
  }
  for (const group of [monthly, yearly, extra]) {
    for (const bucket of group) finishBucket(bucket, query.metric, listenerHasDuration)
  }
  for (const { month } of buckets) {
    if (month.value !== null) result.total = (result.total ?? 0) + month.value
  }
  if (diary) {
    diary.entries.sort((a, b) => a.event.atMs - b.event.atMs || compareIds(a.event.id, b.event.id))
    diary.hours = rhythm[mondayIndex(start)].map(({ month }, hour) => {
      const wallTime = startMs + hour * HOUR_MS
      const windows = utcIntervals(wallTime, wallTime + HOUR_MS, offsets)
      const elapsed = windows.reduce((sum, window) => sum + window.endMs - window.startMs, 0)
      return { ...month, key: String(hour), skipped: elapsed === 0, repeated: elapsed > HOUR_MS }
    })
  }
  result.rhythm = rhythm.map((hours) => hours.map(({ month }) => month.value))
  result.ranks = activeRanks.map((values) => new Map(
    [...values].sort(([leftId, left], [rightId, right]) => right - left || compareIds(leftId, rightId))
      .map(([id], index) => [id, index + 1]),
  ))
  const emptySeries = result.months.map(({ value }) => value === null ? null : 0)
  result.artists = Array.from(artistTotals.values())
    .filter((totals) => totals.monthlyValues.size > 0)
    .map((totals) => rankArtist(totals, result.months, emptySeries, result.total, query.metric))
    .sort(byRank)
  const rankedArtists = new Map(result.artists.map((artist) => [artist.id, artist]))
  result.getArtistProfile = (id) => {
    const ranked = rankedArtists.get(id)
    if (ranked) return ranked
    const totals = artistTotals.get(id)
    return totals ? rankArtist(totals, result.months, emptySeries, result.total, query.metric) : null
  }
  result.selected = query.artistId ? rankedArtists.get(query.artistId) ?? null : null
  return result
}

// Share the canonical event filter, local calendar and coverage union with
// longitudinal queries that need more than the report's marginal rankings.
export function listeningDays(history: History, query: Query) {
  const start = parseCivilDate(query.startDate)
  const end = parseCivilDate(query.endDate)
  const offsets = offsetIntervals(start - DAY_MS, end + DAY_MS, query.timeZone)
  const accounts = history.accounts.filter(a => a.listenerId === query.listenerId)
  const observed = mergeCoverage(history, new Set(accounts.map(a => a.id)))
  const days = buildPeriods('day', start, end, offsets, observed).map(({ month }) => ({
    ...month, plays: 0, tracks: new Map<Track, number>(), artists: new Map<string, number>(),
  }))
  const catalog = catalogFor(history)
  for (const { included, localMs, track } of selection(history, query, start, end, offsets)) {
    const day = days[Math.floor((localMs - start) / DAY_MS)]
    if (day.coverage === 'unknown') day.coverage = 'partial'
    if (!included) continue
    day.plays++
    if (!track || !catalog.artists.has(track.artistId)) continue
    day.tracks.set(track, (day.tracks.get(track) ?? 0) + 1)
    day.artists.set(track.artistId, (day.artists.get(track.artistId) ?? 0) + 1)
  }
  return { days, catalog }
}
