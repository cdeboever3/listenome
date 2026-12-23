import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explorationArtists, historicalArtists, rolling, trend, windowSize } from '../src/analytics/highlights.ts'
import type { RankedArtist, Report } from '../src/domain/report.ts'
import { analyze } from '../src/analytics/report.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { initialQuery } from '../src/app/query.ts'

const history = reconcile(generateLibrary()).history
const query = initialQuery(history)
const report = analyze(history, query)

function fixture(data: Record<string, number>[]): Report {
  const monthlyArtists = data.map(bin => new Map(Object.entries(bin).map(([id, value]) => [id, { plays: value, value }])))
  const monthly = data.map((bin, i) => ({
    key: new Date(Date.UTC(2019, i)).toISOString().slice(0, 7), coverage: 'partial' as const,
    value: Object.values(bin).reduce((a, b) => a + b, 0),
  }))
  const count = monthly.reduce((s, m) => s + m.value, 0)
  const artists = [...new Set(data.flatMap(bin => Object.keys(bin)))].sort().map(id => {
    const series = data.map(bin => bin[id] ?? 0)
    const value = series.reduce((a, b) => a + b, 0)
    return { ...report.artists[0], id, series, value, share: value / count }
  }).sort((a, b) => b.value - a.value)
  return { ...report, monthlyArtists, monthly, months: monthly, count, artists }
}

const ids = (rows: RankedArtist[]) => rows.map(r => r.id)

test('repeated local leaders survive global competition, a single isolated play does not', () => {
  const data = fixture(Array.from({ length: 120 }, (_, i) => {
    const bin: Record<string, number> = { steady: 10, ['year' + Math.floor(i / 12)]: 40 }
    if (i === 0) bin.trivial = 1
    if (i < 5 || i >= 114) bin.returning = 50
    return bin
  }))
  const selected = ids(historicalArtists(data, 1200))
  assert.ok(selected.includes('returning') && selected.includes('steady'))
  for (let i = 0; i < 10; i++) assert.ok(selected.includes('year' + i))
  assert.ok(!selected.includes('trivial'))
  assert.deepEqual(ids(historicalArtists(fixture([{ z: 5, a: 5 }]), 800, true, 1)), ['a'])
  assert.deepEqual(ids(historicalArtists(fixture([{ a: 1 }]), 320)), ['a'])
  assert.deepEqual(historicalArtists(fixture([]), 320), [])
})

test('membership responds to concentration, viewport and resolution with stable monthly evidence', () => {
  const diverse = fixture(Array.from({ length: 120 }, (_, i) => ({ ['artist' + i]: 15 })))
  const n = historicalArtists(diverse, 1200).length
  assert.ok(n > 20 && n > historicalArtists(diverse, 350).length)
  assert.ok(n > historicalArtists({ ...diverse, aggregation: 'year' }, 1200).length)
  assert.deepEqual(ids(historicalArtists(report, 1200)), ids(historicalArtists(analyze(history, query, 'quarter'), 1200)))
  const focused = fixture(Array.from({ length: 120 }, (_, i) => ({ lead: 1000, ['artist' + i]: 10 })))
  assert.ok(historicalArtists(focused, 1200).length <= 5)
  assert.equal(windowSize(report, 'auto'), 6)
  assert.equal(windowSize(fixture(Array(12).fill({ a: 5 })), 'auto'), 3)
  assert.equal(windowSize(fixture(Array(20).fill({ a: 1 })), 'auto'), 1)
  assert.equal(windowSize(fixture([{ a: 100 }]), '6'), 1)
})

test('rolling support is centered and truncates at gaps and silence', () => {
  assert.deepEqual(rolling([1, 3, null, 20, 10, 30], 3), [2, 2, null, 15, 20, 20])
  assert.equal(rolling([12, 0, 0, 0, 0, 0, 12], 6)[3], 2)
  const data = fixture([{ a: 2 }, {}, { b: 20 }, {}, { a: 10 }])
  data.months[3].value = null
  const { columns } = trend(data, data.artists, 6, true, false)
  assert.deepEqual(columns.map(c => c.sum), [2, 0, 20, 0, 10])
})

test('shares pool eligible quantities, preserve observations and account for the residual', () => {
  const data = fixture([{ a: 1, b: 9 }, { a: 10, b: 10, c: 30 }, { b: 20 }])
  const rows = data.artists.filter(r => r.id !== 'c')
  const displayed = trend(data, rows, 3, false, false).columns[1]
  const full = trend(data, rows, 3, true, false).columns[1]
  const peak = trend(data, rows, 3, false, true).columns[1]
  const a = displayed.slices.find(s => s.id === 'a')!
  assert.equal(a.observed, 10)
  assert.ok(Math.abs(a.value / displayed.sum - 11 / 50) < 1e-12)
  assert.equal(full.slices.at(-1)?.value, 10)
  assert.ok(Math.abs(full.sum - 80 / 3) < 1e-12)
  assert.ok(Math.abs(peak.sum - full.sum) < 1e-12)
  assert.deepEqual(peak.slices, displayed.slices)
  rows[0].series[0] = null
  const missing = trend(data, rows, 3, true, true).columns[0]
  assert.equal(missing.slices.find(s => s.id === rows[0].id)?.observed, null)
  assert.equal(missing.sum, 30)
})

test('more room extends the same historical selection without inventing support', () => {
  const data = fixture(Array.from({ length: 176 }, (_, i) => ({ ['artist' + i]: 40 })))
  const original = historicalArtists(data, 1200)
  const larger = explorationArtists(data, original, 1440, 900)
  assert.equal(larger.length, Math.round(original.length * 1.2))
  assert.ok(original.every(row => larger.includes(row)))
  assert.deepEqual(explorationArtists(data, original, 1440, 500), original)
  assert.ok(explorationArtists(data, original, 390, 900).length < larger.length)
  const sparse = fixture([{ solo: 1 }])
  assert.deepEqual(ids(explorationArtists(sparse, historicalArtists(sparse, 1200), 1920, 1200)), ['solo'])
})
