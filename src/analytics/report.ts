import type { Artist, CanonicalEvent, Category, History, Query, Rule, Track } from '../domain/model.ts'
import type {
  CoverageStatus,
  Month,
  MonthDurationDetail,
  RankedArtist,
  RankedTrack,
  Report,
} from '../domain/report.ts'
import { civilTime, DAY_MS, offsetIntervals, parseCivilDate, utcIntervals } from './calendar.ts'
import type { Interval } from './calendar.ts'

interface MonthlyTotals {
  month: Month
  count: number
  knownDurationCount: number
  value: number
}

interface ArtistTotals {
  artist: Artist
  firstMs: number
  value: number
  monthlyValues: Map<number, number>
  durationDetails?: Map<number, MonthDurationDetail>
  tracks: Map<string, RankedTrack>
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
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

function rankArtist(totals: ArtistTotals, months: Month[], total: number | null): RankedArtist {
  let peakMonth: Month | null = null
  const series = months.map((month, index) => {
    if (month.value === null) return null
    const value = totals.monthlyValues.get(index)
    if (value === undefined) return 0
    if (!peakMonth || value > (peakMonth.value ?? 0)) peakMonth = { ...month, value }
    return value
  })

  for (const [index, detail] of totals.durationDetails ?? []) {
    detail.recordedDuration = totals.monthlyValues.has(index)
  }

  return {
    id: totals.artist.id,
    name: totals.artist.name,
    value: totals.value,
    share: total ? totals.value / total : null,
    series,
    ...(totals.durationDetails && { durationDetails: totals.durationDetails }),
    tracks: Array.from(totals.tracks.values()).sort(byRank),
    firstDate: new Date(totals.firstMs).toISOString().slice(0, 10),
    peakMonth,
  }
}

export function analyze(history: History, query: Query): Report {
  const result: Report = {
    months: [],
    artists: [],
    selected: null,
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
  const buckets: MonthlyTotals[] = []
  const cursor = new Date(startMs)
  cursor.setUTCDate(1)
  while (cursor.getTime() < endMs) {
    const key = cursor.toISOString().slice(0, 7)
    const monthStart = Math.max(cursor.getTime(), startMs)
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    const monthEnd = Math.min(cursor.getTime(), endMs)
    const coverage = coverageStatus(utcIntervals(monthStart, monthEnd, offsets), observed)
    const month = { key, coverage, value: null }
    buckets.push({ month, count: 0, knownDurationCount: 0, value: 0 })
    result.months.push(month)
  }
  if (!hasListener) return result

  const tracks = new Map(history.tracks.map((track) => [track.id, track]))
  const artists = new Map(history.artists.map((artist) => [artist.id, artist]))
  const albumNames = new Map(history.albums.map((album) => [album.id, album.name]))
  const artistTotals = new Map<string, ArtistTotals>()
  const rules = compileRules(history, query.listenerId)
  let listenerHasDuration = false

  for (const event of history.events) {
    if (event.listenerId !== query.listenerId) continue
    const duration = event.duration.kind === 'unknown' ? null : event.duration.ms
    if (event.qualifies && duration !== null) listenerHasDuration = true
    if (event.atMs < sourceStart || event.atMs >= sourceEnd) continue
    const localMs = civilTime(event.atMs, offsets)
    if (localMs < startMs || localMs >= endMs) continue

    const local = new Date(localMs)
    const monthIndex =
      (local.getUTCFullYear() - start.getUTCFullYear()) * 12 + local.getUTCMonth() - start.getUTCMonth()
    const bucket = buckets[monthIndex]
    if (bucket.month.coverage === 'unknown') bucket.month.coverage = 'partial'
    result.rawCount += event.observationIds.length
    if (!event.qualifies) {
      result.nonQualifyingCount++
      continue
    }
    const track = event.trackId === null ? undefined : tracks.get(event.trackId)
    const category = attribution(rules, event, tracks, local)
    result.byCategory[category]++
    if (query.view === 'personal' && category !== 'personal') continue

    result.count++
    bucket.count++
    if (event.duration.kind === 'unknown') result.unknownDurationCount++
    else {
      bucket.knownDurationCount++
      if (event.duration.kind === 'observed') {
        result.observedCount++
        result.observedMs += event.duration.ms
      } else {
        result.estimatedCount++
        result.estimatedMs += event.duration.ms
      }
    }
    const value = query.metric === 'count' ? 1 : duration
    if (value !== null) bucket.value += value

    const artist = track ? artists.get(track.artistId) : undefined
    if (!track || !artist) {
      if (value !== null) result.unknownTrackValue += value
      continue
    }

    let totals = artistTotals.get(artist.id)
    if (!totals) {
      totals = { artist, firstMs: localMs, value: 0, monthlyValues: new Map(), tracks: new Map() }
      artistTotals.set(artist.id, totals)
    }
    totals.firstMs = Math.min(totals.firstMs, localMs)
    if (query.metric === 'duration' && event.duration.kind !== 'observed') {
      const details = (totals.durationDetails ??= new Map())
      const month = details.get(monthIndex) ?? { estimatedMs: 0, unknownCount: 0, recordedDuration: false }
      if (event.duration.kind === 'estimated') month.estimatedMs += event.duration.ms
      else month.unknownCount++
      details.set(monthIndex, month)
    }
    if (value === null) continue

    totals.value += value
    totals.monthlyValues.set(monthIndex, (totals.monthlyValues.get(monthIndex) ?? 0) + value)
    let rankedTrack = totals.tracks.get(track.id)
    if (!rankedTrack) {
      rankedTrack = {
        id: track.id,
        name: track.name,
        album: albumNames.get(track.albumId) ?? 'Unknown album',
        value: 0,
      }
      totals.tracks.set(track.id, rankedTrack)
    }
    rankedTrack.value += value
  }

  for (const bucket of buckets) {
    if (bucket.month.coverage === 'unknown') continue
    if (
      query.metric === 'duration' &&
      (!listenerHasDuration || (bucket.count > 0 && bucket.knownDurationCount === 0))
    )
      continue
    bucket.month.value = bucket.value
    result.total = (result.total ?? 0) + bucket.value
  }
  result.artists = Array.from(artistTotals.values())
    .filter((totals) => totals.tracks.size > 0)
    .map((totals) => rankArtist(totals, result.months, result.total))
    .sort(byRank)
  result.selected = result.artists.find((artist) => artist.id === query.artistId) ?? null
  return result
}
