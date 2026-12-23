import type { RankedArtist, Report } from '../domain/report.ts'
import { compareIds } from './events.ts'

export type Membership = 'highlights' | 'peaks' | 'fixed' | 'period'
export type Smoothing = 'auto' | 'off' | '3' | '6'

type Evidence = Pick<Report, 'artists' | 'monthly' | 'monthlyArtists' | 'count' | 'aggregation'>
type Candidate = {
  id: string
  peak: number
  votes: { index: number; weight: number }[]
}

// Independent of chart resolution. One vote per window, with diminishing
// returns as more artists from that same window enter the selection.
function candidates({ monthly, monthlyArtists, count }: Evidence) {
  const pool = new Map<string, Candidate>()
  const support = Math.min(8, Math.max(2, Math.floor(Math.sqrt(count) / 10)))
  let index = 0
  function nominate(start: number, end: number, annual: boolean) {
    const values = new Map<string, { plays: number; value: number; active: number }>()
    let total = 0
    for (let i = start; i < end; i++) {
      total += monthly[i].value ?? 0
      for (const [id, evidence] of monthlyArtists[i]) {
        const v = values.get(id) ?? { plays: 0, value: 0, active: 0 }
        v.plays += evidence.plays
        v.value += evidence.value
        v.active++
        values.set(id, v)
      }
    }
    if (!total) return
    const leaders = [...values].filter(([, v]) => v.plays >= support && v.value > 0)
      .sort(([a, x], [b, y]) => y.value - x.value || compareIds(a, b)).slice(0, 12)
    leaders.forEach(([id, { value, plays, active }], rank) => {
      const row: Candidate = pool.get(id) ?? { id, peak: 0, votes: [] }
      const reliability = plays / (plays + support)
      const share = reliability * value / total
      if (!annual) row.peak = Math.max(row.peak, share)
      const persistence = 1 + 0.1 * Math.min(3, active - 1)
      const weight = (annual ? 4 : 1) * persistence * Math.sqrt(reliability) / (rank + 1)
      row.votes.push({ index, weight })
      pool.set(id, row)
    })
    index++
  }
  // Split at gaps. Anchor rolling starts to the calendar, retaining short edges.
  for (let i = 0; i < monthly.length;) {
    if (!monthly[i].value) { i++; continue }
    const start = i
    while (monthly[i]?.value) i++
    for (let j = start; j < i; j++) {
      const m = Number(monthly[j].key.slice(5)) - 1
      if (j === start || !m) nominate(j, Math.min(i, j + 12 - m), true)
      if (j === start || m % 3 === 0) {
        nominate(j, Math.min(i, j + 3), false)
        if (i - j > 3) nominate(j, Math.min(i, j + 6), false)
      }
    }
  }
  return pool
}

export function historicalArtists(report: Evidence, width: number, peaks = false, limit?: number) {
  const { artists, monthly, aggregation, count } = report
  const pool = candidates(report)
  if (!pool.size) return artists.slice(0, Math.min(4, count))
  const active = monthly.filter(m => m.value).length
  const concentration = artists.slice(0, 5).reduce((sum, r) => sum + (r.share ?? 0), 0)
  const density = width < 520 ? 0.65 : width < 850 ? 0.85 : 1
  const resolution = aggregation === 'year' ? 0.75 : 1
  const budget = limit ?? Math.round(Math.min(Math.sqrt(count), 4 + (6 + active / 4) *
    (1 - concentration) * density * resolution))
  const chosen = new Set<string>()
  const coverage: number[] = []
  // Retain the most important supported long-term artist, even without a big peak.
  const anchor = artists.find(a => pool.has(a.id))
  while (pool.size && chosen.size < budget) {
    let best: Candidate | undefined
    let high = -1
    for (const row of pool.values()) {
      let score = row.peak
      if (!peaks) {
        score = !chosen.size && anchor?.id === row.id ? Infinity : Math.sqrt(score)
        for (const { index, weight } of row.votes) score += weight / (1 + (coverage[index] ?? 0))
      }
      if (score > high || (score === high && best && compareIds(row.id, best.id) < 0)) {
        high = score
        best = row
      }
    }
    if (!best) break
    for (const { index } of best.votes) coverage[index] = (coverage[index] ?? 0) + 1
    chosen.add(best.id)
    pool.delete(best.id)
  }
  return artists.filter(a => chosen.has(a.id))
}

// Allocate extra room to the same greedy sequence. The overview is always
// retained, even in sparse histories that used the four-artist fallback.
export function explorationArtists(report: Evidence, overview: RankedArtist[], width: number, height: number) {
  const extra = Math.min(0.28, Math.max(0, height - 560) / 1700 * Math.min(1, width / 1100))
  const limit = Math.round(Math.min(Math.sqrt(report.count), overview.length * (1 + extra)))
  return limit > overview.length ? historicalArtists(report, width, false, limit) : overview
}

export function periodArtists(report: Report, n: number) {
  const ids = new Set<string>()
  for (const ranks of report.ranks) {
    for (const [id, rank] of ranks) {
      if (rank > n) break
      ids.add(id)
    }
  }
  return report.artists.filter(a => ids.has(a.id))
}

export function windowSize({ months, count, aggregation }: Report, setting: Smoothing) {
  if (months.length < 3 || setting === 'off' || aggregation === 'year') return 1
  if (setting !== 'auto') return Number(setting)
  const active = months.filter(m => m.value).length
  if (active < 10 || active * 2 < months.length || count < active * 3) return 1
  return active >= 48 ? 6 : 3
}

// Center a six-bin box on the current observation using half-weight endpoints.
// Clip to the contiguous run, including at observed silence.
export function rolling(values: readonly (number | null)[], size: number) {
  return values.map((v, i) => {
    if (v === null) return null
    let total = v, weight = 1
    for (const direction of [-1, 1]) {
      for (let d = 1; d <= size / 2; d++) {
        const next = values[i + direction * d]
        if (next == null) break
        const w = d === size / 2 ? 0.5 : 1
        total += next * w
        weight += w
      }
    }
    return total / weight
  })
}

// Alternate early and late peaks around the centre of a fixed stack.
export function stackOrder(rows: RankedArtist[]) {
  const peaks = rows.map(row => {
    let peak = 0
    row.series.forEach((v, i) => { if ((v ?? 0) > (row.series[peak] ?? 0)) peak = i })
    return { row, peak }
  }).sort((a, b) => a.peak - b.peak)
  const ordered: RankedArtist[] = []
  let upper = 0, lower = 0
  for (const { row } of peaks) {
    if (upper < lower) { ordered.push(row); upper += row.value }
    else { ordered.unshift(row); lower += row.value }
  }
  return ordered
}

// Rolling means of quantities, then divide. Each point has the same denominator
// for every artist. Never span an empty column or a break in total coverage.
export function trend(report: Report, rows: RankedArtist[], size: number, other: boolean, allShare: boolean) {
  const { months } = report
  const ordered = stackOrder(rows)
  const residual = months.map(({ value }, i) => (value ?? 0) -
    rows.reduce((sum, row) => sum + (row.series[i] ?? 0), 0))
  const mask = months.map(({ value }, i) => !!value && (other || value > residual[i]))
  const mean = (values: readonly (number | null)[]) =>
    rolling(values.map((v, i) => mask[i] ? v : null), size)
  const totals = mean(months.map(m => m.value))
  const outside = mean(residual)
  // Missing artist durations contribute no eligible milliseconds, but keep
  // the unavailable observation for inspection. All layers use the same weights.
  const layers = ordered.map(({ id, name, series }) => ({ id, name, values: mean(series.map(v => v ?? 0)), series }))
  if (other && residual.some(v => v > 0)) layers.push({ id: 'other', name: 'Other', values: outside, series: residual })
  const columns = months.map((_, i) => {
    let sum = 0
    const slices = layers.map(({ id, name, values, series }) => {
      const value = values[i] ?? 0
      const start = sum
      sum += value
      return { id, name, value, start, end: sum, observed: series[i] }
    })
    return { sum: allShare && !other ? totals[i] ?? 0 : sum, slices }
  })
  return { columns, hasOther: residual.some(v => v > 0), leaders: rows.slice(0, 6).map(r => r.id) }
}
