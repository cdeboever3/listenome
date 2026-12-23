import type { EvidenceWindow, Insight, InsightType } from '../domain/insight.ts'
import { compareIds } from './events.ts'
import type { ListeningIndex } from './listeningIndex.ts'

const share = (w: EvidenceWindow) => w.plays / (w.total || 1)
const rank = (a: Insight, b: Insight) => b.score - a.score ||
  compareIds(a.type, b.type) || compareIds(a.subject.id, b.subject.id)

function candidate(index: ListeningIndex, id: string, anchor: string, type: InsightType,
  score: number, windows: EvidenceWindow[], targetDate = anchor): Insight {
  const artist = index.catalog.artists.get(id)!
  return {
    type, anchor, listenerIds: [index.listenerId], timeZone: index.timeZone, view: index.view,
    artist: { id, name: artist.name }, subject: { kind: 'artist', id, name: artist.name },
    score, windows, targetDate,
  }
}

function onDay(index: ListeningIndex, anchor: string, i: number) {
  const day = index.days[i]
  const results: Insight[] = []
  if (!day?.plays) return results
  for (const [id, plays] of day.artists) {
    const evidence = index.window(id, i, i + 1)
    const make = (type: InsightType, base: number) =>
      candidate(index, id, anchor, type, base + 12 * share(evidence), [evidence])
    results.push(make('artist', 10))
    const previous = index.previous(id, i)
    if (previous === undefined) {
      const later = index.window(id, i + 1, i + 31)
      const sustained = later.plays >= 5 && later.activeDays >= 3
      const first = make('first', sustained ? 80 + Math.min(15, later.activeDays) : plays >= 3 ? 45 : 11)
      if (later.days) first.followUp = later
      results.push(first)
    } else if (i - previous >= 180 && (plays >= 2 || share(evidence) >= 0.25)) {
      const back = make('return', 54 + Math.min(24, (i - previous) / 45))
      back.elapsedDays = i - previous
      back.baseline = index.window(id, previous, i)
      results.push(back)
    }
  }

  const albums = new Map<string, { id: string; plays: number; tracks: number }>()
  for (const [track, plays] of day.tracks) {
    const { albumId, artistId } = track
    const row = albums.get(albumId) ?? { id: artistId, plays: 0, tracks: 0 }
    row.plays += plays
    row.tracks++
    albums.set(albumId, row)
    if (plays < 5 || plays / day.plays < 0.15) continue
    const evidence = { ...index.window(artistId, i, i + 1), plays }
    const repeat = candidate(index, artistId, anchor, 'repeat', 49 + Math.min(20, plays) + 8 * share(evidence), [evidence])
    repeat.subject = { kind: 'track', id: track.id, name: track.name }
    results.push(repeat)
  }
  for (const [albumId, { id, plays, tracks }] of albums) {
    const name = index.catalog.albumNames.get(albumId)
    const breadth = tracks >= 6 || (tracks >= 4 && plays >= day.plays * 0.18)
    const concentrated = tracks >= 2 && plays >= 5 && plays * 2 >= day.plays
    if (!name || name === 'Unknown album' || !(breadth || concentrated)) continue
    const evidence = { ...index.window(id, i, i + 1), plays }
    const album = candidate(index, id, anchor, 'album', 58 + Math.min(18, tracks) + 12 * share(evidence), [evidence])
    album.subject = { kind: 'album', id: albumId, name }
    album.distinctTracks = tracks
    results.push(album)
  }
  return results.sort(rank)
}

function neighborhood(index: ListeningIndex, i: number) {
  const nearby = new Map<string, number>()
  // Nearest recorded day per artist, earlier wins ties.
  for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
    for (const id of index.days[i + delta]?.artists.keys() ?? []) {
      if (!nearby.has(id)) nearby.set(id, i + delta)
    }
  }
  return nearby
}

function surrounding(index: ListeningIndex, anchor: string, i: number, nearby: Map<string, number>) {
  const results: Insight[] = []
  for (const [id, target] of nearby) {
    const week = index.window(id, i - 3, i + 4)
    const fortnight = index.window(id, i - 6, i + 8)
    const local = week.listeningDays >= 4 ? week : fortnight.listeningDays >= 5 ? fortnight :
      index.window(id, i - 14, i + 15)
    if (local.activeDays < 3 && fortnight.activeDays < 4) continue
    const history = index.window(id, 0, index.end)
    const make = (type: InsightType, score: number, w: EvidenceWindow, baseline: EvidenceWindow) => ({
      ...candidate(index, id, anchor, type, score - 3 * Math.abs(target - i), [w], index.date(target)), baseline,
    })
    const peak = index.days[i]?.artists.get(id) ?? 0
    const strongDay = !peak || (peak > (index.days[i - 1]?.artists.get(id) ?? 0) &&
      peak >= (index.days[i + 1]?.artists.get(id) ?? 0))
    if (strongDay && local.activeDays >= 3 && local.plays >= 6 && share(local) >= 0.12) {
      results.push(make('rotation', 30 + local.activeDays + 15 * share(local), local, history))
    }
    // Reserve longer observations for a local high point. Break ties by earlier date.
    if (!peak || index.days.slice(Math.max(0, i - 3), i + 4).some(day =>
      (day.artists.get(id) ?? 0) + Number(day.key < anchor) > peak)) continue
    if (fortnight.activeDays >= 6 && fortnight.plays >= 12 && share(fortnight) >= 0.12 &&
      history.total - fortnight.total >= 60 && share(fortnight) >= 2 * share(history)) {
      results.push(make('phase', 76 + fortnight.activeDays, fortnight, history))
    }
    const prior = index.window(id, i - 66, i - 6)
    if (prior.total >= 60 && prior.listeningDays >= 10 && prior.plays >= 2 &&
      fortnight.plays >= 10 && fortnight.activeDays >= 4 && share(fortnight) >= 3 * share(prior)
      && share(fortnight) - share(prior) >= 0.1) {
      results.push(make('rise', 60 + 20 * share(fortnight), fortnight, prior))
    }
  }
  return results.sort(rank)
}

type Anchor = { anchor: string; i: number; nearby: Map<string, number> }

function recurring(index: ListeningIndex, anchors: Anchor[]) {
  const results: Insight[] = []
  const ids = new Map<string, Anchor[]>()
  for (const entry of anchors) {
    for (const id of entry.nearby.keys()) {
      const hits = ids.get(id) ?? []
      hits.push(entry)
      ids.set(id, hits)
    }
  }
  for (const [id, hits] of ids) {
    if (hits.length < 2) continue
    const history = index.window(id, 0, index.end)
    const exact = hits.filter(({ i, nearby }) => nearby.get(id) === i)
    for (const seasonal of [false, true]) {
      const matches = seasonal ? hits : exact
      if (matches.length < (seasonal ? 3 : 2)) continue
      const radius = seasonal ? 3 : 0
      const intervals = anchors.map(({ i }) => index.window(id, i - radius, i + radius + 1))
        .filter(w => w.days > 0)
      const total = intervals.reduce((sum, w) => sum + w.total, 0)
      const plays = intervals.reduce((sum, w) => sum + w.plays, 0)
      const lift = plays / total / share(history)
      if (seasonal) {
        // Center on the median hit so a cluster doesn't follow the picker all week.
        const offsets = hits.map(({ i, nearby }) => nearby.get(id)! - i).sort((a, b) => a - b)
        if (offsets[Math.floor(offsets.length / 2)] !== 0 || lift < 3 || plays < 10 ||
          intervals.filter(w => w.plays >= 2).length < 3) continue
      } else if ((matches.length === 2 && (intervals.filter(w => w.total).length > 5 || intervals.filter(w => w.plays >= 2).length < 2)) ||
        (lift < 1.5 && matches.length < 4)) continue
      const latest = matches[0]
      const score = 10 * matches.length + Math.min(10, lift) + (seasonal ? 0 : 6)
      const insight = candidate(index, id, latest.anchor, seasonal ? 'seasonal' : 'anniversary',
        score, intervals, index.date(latest.nearby.get(id)!))
      insight.baseline = history
      results.push(insight)
    }
  }
  return results.sort(rank)
}

export interface Decision {
  insight: Insight
  reason: 'selected' | 'same artist' | 'already featured' | 'lower score'
}

function select(candidates: Insight[], featured: Set<string>, avoid?: string): Decision[] {
  let chosen = false
  return candidates.map(insight => {
    const id = insight.artist.id
    if (avoid === id && insight.type === 'rotation') return { insight, reason: 'same artist' }
    if (featured.has(id)) return { insight, reason: 'already featured' }
    if (chosen) return { insight, reason: 'lower score' }
    chosen = true
    return { insight, reason: 'selected' }
  })
}

export const selectedInsight = (choices: Decision[]) => choices.find(c => c.reason === 'selected')?.insight

// One date per historical year, latest first. Retain decisions for local inspection.
export function listeningInsights(index: ListeningIndex, dates: string[]) {
  const anchors = [...new Set(dates)].sort().reverse().map(anchor => {
    const i = index.offset(anchor)
    return { anchor, i, nearby: neighborhood(index, i) }
  })
  const across = select(recurring(index, anchors), new Set())
  const featured = new Set<string>()
  const recurringArtist = selectedInsight(across)?.artist.id
  if (recurringArtist) featured.add(recurringArtist)
  const years = anchors.map(({ anchor, i, nearby }) => {
    const exact = select(onDay(index, anchor, i), new Set())
    const lead = selectedInsight(exact)
    const context = select(surrounding(index, anchor, i, nearby), featured,
      lead?.type === 'artist' ? undefined : lead?.artist.id)
    const extra = selectedInsight(context)
    if (extra) featured.add(extra.artist.id)
    return { anchor, exact, context }
  })
  return { across, years }
}
