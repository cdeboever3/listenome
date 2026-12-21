import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bands,
  matrixData,
  profileTimeTicks,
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
  assert.equal(switched.timeZone, 'America/New_York')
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

test('smoothing, stream gaps and narrow matrix bins respect unknown months', () => {
  const values = [0, 3, null, 10]
  assert.deepEqual(smooth(values, 1), [1, 2, null, 10])
  assert.equal(stack([{ id: 'id', name: 'test', values }], 1)[0].bounds[2], null)
  const report = analyze(library, { ...initial, listenerId: 'noa-bennett', timeZone: 'Asia/Tokyo' })
  const { bins, rows } = matrixData(report, true)
  assert.equal(bins.length, 44)
  assert.equal(bins[0].coverage, 'unknown')
  assert.equal(rows[0].series[0], null)
  for (const row of rows)
    assert.equal(
      row.series.reduce<number>((sum, n) => sum + (n ?? 0), 0),
      row.value,
    )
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
