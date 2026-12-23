// Aggregate-only local research. No artist, date or account fields leave the report.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { output } from './files.ts'
import { restore } from '../src/data/snapshot.ts'
import { analyze } from '../src/analytics/report.ts'
import { initialQuery } from '../src/app/query.ts'
import { composition } from '../src/analytics/chart.ts'
import type { Slice } from '../src/analytics/chart.ts'
import { historicalArtists, trend } from '../src/analytics/highlights.ts'

// Total variation between consecutive, nonempty share distributions.
function movement(columns: { sum: number; slices: Slice[] }[]) {
  let previous = new Map<string, number>()
  let changes = 0, pairs = 0, prominent = 0, periods = 0
  for (const { sum, slices } of columns) {
    if (!sum) { previous.clear(); continue }
    const shares = new Map(slices.map(s => [s.id, s.value / sum]))
    periods++
    for (const value of shares.values()) if (value >= 0.05) prominent++
    if (previous.size) {
      pairs++
      for (const [id, value] of shares) changes += Math.max(0, value - (previous.get(id) ?? 0))
    }
    previous = shares
  }
  return [Math.round(100 * changes / pairs), +(prominent / periods).toFixed(1)]
}

const history = restore(JSON.parse(gunzipSync(readFileSync(join(output, 'history.listenome.gz'))).toString()))
for (const listener of history.listeners) {
  const query = initialQuery(history, listener)
  const report = analyze(history, query)
  const annual = analyze(history, query, 'year')
  const years = annual.ranks.filter(r => r.size >= 5)
  const recall = (ids: string[]) => Math.round(100 * years.reduce((sum, ranks) =>
    sum + ids.filter(id => (ranks.get(id) ?? Infinity) <= 5).length, 0) / (5 * years.length))
  const counts = [8, 20, 40, 60]
  const auto = historicalArtists(report, 1200)
  const score = (rows: typeof auto) => recall(rows.map(r => r.id))
  const cropped = analyze(history, { ...query, startDate: report.months[1].key + '-01' })
  const ids = new Set(auto.map(row => row.id))
  const retention = (rows: typeof auto) => Math.round(100 * rows.filter(row => ids.has(row.id)).length / ids.size)
  console.log({ movement: [movement(composition(report, 8, false).columns),
      ...[1, 3, 6].map(n => movement(trend(report, auto, n, false, false).columns))],
    crop: retention(historicalArtists(cropped, 1200)),
    annual: retention(historicalArtists(annual, 1200)),
    balanced: counts.map(n => score(historicalArtists(report, 1200, false, n))),
    peaks: counts.map(n => score(historicalArtists(report, 1200, true, n))),
    auto: [auto.length, score(auto)], mobile: score(historicalArtists(report, 360)),
    bins: report.months.length, active: report.months.filter(m => m.value).length,
    artists: report.artists.length, plays: report.count, top8: Math.round(report.artists.slice(0,8).reduce((s,r) => s + r.share!,0)*100),
    lifetime: counts.map(n => recall(report.artists.slice(0,n).map(r => r.id))) })
}
