import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  composition,
  matrixScales,
  profileTimeTicks,
  rankSeries,
  smooth,
} from '../src/analytics/chart.ts'
import { analyze } from '../src/analytics/report.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import { initialQuery, updateQuery } from '../src/app/query.ts'

import { reconcile } from '../src/analytics/reconcile.ts'
const library = reconcile(generateLibrary()).history
const initial = initialQuery(library)

test('listener change clears selection and preserves metric, custom range and attribution', () => {
  const state = {
    ...initial,
    metric: 'duration',
    artistId: 'velvet-coast',
    view: 'complete',
    startDate: '2021-01-01',
  } as const
  const switched = updateQuery(library, state, { listenerId: 'inez-marsh' })
  assert.equal(switched.metric, 'duration')
  assert.equal(switched.artistId, null)
  assert.equal(switched.timeZone, 'America/Los_Angeles')
  assert.equal(switched.startDate, state.startDate)
  assert.equal(switched.view, state.view)
  assert.ok(!('accountId' in switched))
})

test('dynamic stacks use period ranks, conserve totals and normalize by the displayed set', () => {
  for (const metric of ['duration', 'count'] as const) {
    for (const interval of ['week', 'month', 'quarter', 'year'] as const) {
      const report = analyze(library, { ...initial, metric }, interval)
      const { columns } = composition(report, 4, false)
      const all = composition(report, 4, true)
      const fixed = composition(report, [report.artists[10]], false)
      assert.ok(new Set(columns.flatMap(c => c.slices.map(s => s.id))).size > 4)
      columns.forEach(({ sum, slices }, i) => {
        const ranks = report.ranks[i]
        assert.equal(slices.length, Math.min(4, ranks.size))
        assert.equal(all.columns[i].sum, report.months[i].value ?? 0)
        assert.equal(fixed.columns[i].sum, report.artists[10].series[i] ?? 0)
        assert.equal(slices.at(-1)?.end ?? 0, sum)
        if (sum) assert.ok(Math.abs(slices.reduce((n, s) => n + (s.end - s.start) / sum, 0) - 1) < 1e-12)
        for (const slice of slices) {
          assert.ok(ranks.get(slice.id)! <= 4)
          assert.equal(slice.end - slice.start, report.getArtistProfile(slice.id)!.series[i])
        }
      })
    }
  }
})

test('smoothing, stream gaps and matrix scales respect unknown months', () => {
  const values = [0, 3, null, 10]
  assert.deepEqual(smooth(values, 1), [1, 2, null, 10])
  const report = analyze(library, { ...initial, listenerId: 'noa-bennett', timeZone: 'Asia/Tokyo' })
  const rows = report.artists.slice(0, 3)
  const maxima = rows.map((row) => Math.max(...row.series.map((v) => v ?? 0)))
  assert.equal(report.months[0].coverage, 'unknown')
  assert.equal(rows[0].series[0], null)
  assert.deepEqual(matrixScales(rows, true), maxima)
  assert.deepEqual(matrixScales(rows, false), rows.map(() => Math.max(...maxima)))
})

test('Paper Moons remains in personal history after removing precisely the child-attributed plays', () => {
  const complete = analyze(library, { ...initial, view: 'complete' })
  const personal = analyze(library, initial)
  const findSong = (report: typeof complete) =>
    report.artists.find((a) => a.id === 'sunroom-radio')!.tracks.find((t) => t.id === 'sunroom-radio-2-3')!
      .value
  assert.ok(findSong(personal) > 0)
  assert.equal(findSong(complete) - findSong(personal), complete.byCategory.child)
  assert.equal(complete.count - personal.count, complete.byCategory.child + complete.byCategory.shared)
})

test('profile calendar ticks adapt to the date range and width', () => {
  const months = Array.from({ length: 132 }, (_, i) => ({
    key: new Date(Date.UTC(2015, i, 1)).toISOString().slice(0, 7),
  }))
  const keys = (width: number) => profileTimeTicks(months, width).map(({ key }) => key)
  assert.deepEqual(keys(1050), ['2015-01', '2017-01', '2019-01', '2021-01', '2023-01', '2025-01'])
  assert.deepEqual(keys(310), ['2015-01', '2018-01', '2021-01', '2024-01'])
  const short = profileTimeTicks(months.slice(8, 17), 310)
  assert.deepEqual(
    short.map(({ key }) => key),
    ['2015-09', '2015-11', '2016-01', '2016-03', '2016-05'],
  )
  assert.ok(short.every(({ format }) => format === 'month'))
})

test('curated artists keep full-population ranks and unavailable periods', () => {
  const report = analyze(library, initial)
  const artist = report.artists[8]
  const months = [
    { key: '2025-01', coverage: 'observed', value: 20 },
    { key: '2025-02', coverage: 'observed', value: 10 },
    { key: '2025-03', coverage: 'unknown', value: null },
    { key: '2025-04', coverage: 'partial', value: 25 },
  ] as const
  const ranks = [new Map([[artist.id, 9]]), new Map<string, number>(), new Map(), new Map([[artist.id, 15]])]
  const curated = { ...artist, series: [4, 0, null, 2] }
  assert.deepEqual(rankSeries({ ...report, months: [...months], ranks }, [curated])[0].ranks, [9, null, null, 15])
})
