import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bands,
  matrixScales,
  profileTimeTicks,
  rankSeries,
  smooth,
  stack,
  streamComposition,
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

test('lower-ranked artist focus preserves monthly totals including Other and missing tracks', () => {
  const original = analyze(library, initial)
  const artistId = original.artists[10].id
  const report = analyze(library, { ...initial, artistId })
  const rows = bands(report)
  assert.equal(report.total, original.total)
  assert.ok(rows.find((row) => row.id === artistId))
  assert.ok(rows.find((row) => row.id === 'other'))
  const featured = [...original.artists.slice(0, 7), original.artists[10]]
  const share = featured.reduce((sum, artist) => sum + artist.value, 0) / original.total!
  assert.equal(streamComposition(report).share, share)
  assert.notEqual(streamComposition(original).share, share)
  assert.deepEqual(
    report.months.map((_, i) => rows.reduce((sum, row) => sum + row.values[i]!, 0)),
    report.months.map((m) => m.value),
  )
  assert.equal(
    report.artists.reduce((sum, a) => sum + a.value, report.unknownTrackValue),
    report.total,
  )
})

test('smoothing, stream gaps and matrix scales respect unknown months', () => {
  const values = [0, 3, null, 10]
  assert.deepEqual(smooth(values, 1), [1, 2, null, 10])
  assert.equal(stack([{ id: 'id', name: 'test', values }], 1)[0].bounds[2], null)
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
  assert.equal(streamComposition({ ...report, months: [...months], total: 55 }, [curated]).share, 6 / 55)
})
