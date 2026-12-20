import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyze } from '../src/analytics/report.ts'
import type { Coverage, Duration, Library, Observation, Query } from '../src/domain/model.ts'

const listen = (ms: number): Duration => ({ kind: 'observed', ms })
const unknown: Duration = { kind: 'unknown' }
const estimated: Duration = { kind: 'estimated', ms: 90_000, method: 'catalog' }

function event(
  at: string,
  trackId: string | null,
  duration = listen(1000),
  accountId = 'spotify',
): Observation {
  const common = {
    id: `${accountId}-${at}-${trackId}`,
    atMs: Date.parse(at),
    trackId,
    duration,
    accountId,
    importId: accountId,
  }
  if (accountId === 'lastfm')
    return { ...common, kind: 'scrobble', precision: 'minute', timestamp: 'reported' }
  return { ...common, kind: 'playback', precision: 'second', timestamp: 'end' }
}

function coverage(
  start: string,
  end: string,
  status: Coverage['status'] = 'observed',
  accountId = 'spotify',
): Coverage {
  return { accountId, status, startMs: Date.parse(start), endMs: Date.parse(end) }
}

const query: Query = {
  listenerId: 'one',
  accountId: 'spotify',
  timeZone: 'UTC',
  startDate: '2024-01-01',
  endDate: '2024-05-01',
  metric: 'count',
  view: 'complete',
  artistId: null,
}

const fixture: Library = {
  listeners: [
    { id: 'one', name: 'One', timeZone: 'UTC' },
    { id: 'two', name: 'Two', timeZone: 'UTC' },
  ],
  accounts: [
    { id: 'spotify', listenerId: 'one', provider: 'spotify' },
    { id: 'lastfm', listenerId: 'one', provider: 'lastfm' },
    { id: 'other', listenerId: 'two', provider: 'spotify' },
  ],
  imports: [
    { id: 'spotify', accountId: 'spotify', format: 'spotify-extended', version: 'test', synthetic: true },
    { id: 'lastfm', accountId: 'lastfm', format: 'lastfm-pages', version: 'test', synthetic: true },
    { id: 'other', accountId: 'other', format: 'spotify-extended', version: 'test', synthetic: true },
  ],
  artists: [
    { id: 'b', name: 'Able' },
    { id: 'a', name: 'Baker' },
  ],
  albums: [
    { id: 'album-a', name: 'First Album', artistId: 'a' },
    { id: 'album-b', name: 'Second Album', artistId: 'b' },
  ],
  recordings: [
    { id: 'recording-a1', name: 'Zeta', artistId: 'a' },
    { id: 'recording-a2', name: 'Alpha', artistId: 'a' },
    { id: 'recording-b1', name: 'Song', artistId: 'b' },
  ],
  tracks: [
    { id: 'a1', artistId: 'a', albumId: 'album-a', recordingId: 'recording-a1', name: 'Zeta' },
    { id: 'a2', artistId: 'a', albumId: 'album-a', recordingId: 'recording-a2', name: 'Alpha' },
    { id: 'b1', artistId: 'b', albumId: 'album-b', recordingId: 'recording-b1', name: 'Song' },
  ],
  coverage: [
    coverage('2024-01-15', '2024-03-01'),
    coverage('2024-01-01', '2024-01-20'),
    coverage('2024-03-02', '2024-03-04'),
    coverage('2024-03-04', '2024-03-05'),
    coverage('2024-04-01', '2024-05-01', 'uncertain'),
    coverage('2024-01-01', '2024-05-01', 'observed', 'lastfm'),
    coverage('2024-01-01', '2024-05-01', 'observed', 'other'),
  ],
  observations: [
    event('2024-03-04T00:00:00Z', 'a2', listen(0)),
    event('2024-01-06T00:00:00Z', 'b1', unknown),
    event('2024-01-05T00:00:00Z', 'a1', estimated),
    event('2024-01-03T00:00:00Z', 'b1', listen(180_000)),
    event('2024-01-01T00:00:00Z', 'a1', listen(120_000)),
    event('2024-01-02T00:00:00Z', 'a2', listen(60_000)),
    event('2024-01-04T00:00:00Z', null, listen(30_000)),
    event('2024-03-02T00:00:00Z', 'missing', listen(15_000)),
    event('2024-02-05T00:00:00Z', 'b1', estimated, 'lastfm'),
    event('2024-02-06T00:00:00Z', 'b1', unknown, 'lastfm'),
    event('2024-04-01T00:00:00Z', 'a1', listen(60_000), 'other'),
  ],
  rules: [],
}

test('aggregates event count, separate unknown tracks, stable rankings, coverage and artist detail', () => {
  const report = analyze(fixture, { ...query, artistId: 'a' })
  assert.deepEqual(report.months, [
    { key: '2024-01', coverage: 'observed', value: 6 },
    { key: '2024-02', coverage: 'observed', value: 0 },
    { key: '2024-03', coverage: 'partial', value: 2 },
    { key: '2024-04', coverage: 'unknown', value: null },
  ])
  assert.equal(report.count, 8)
  assert.equal(report.total, 8)
  assert.equal(report.unknownDurationCount, 2)
  assert.equal(report.unknownTrackValue, 2)
  assert.deepEqual(report.byCategory, { personal: 8, shared: 0, child: 0, excluded: 0 })
  assert.deepEqual(
    report.artists.map((artist) => [artist.id, artist.value, artist.share]),
    [
      ['a', 4, 0.5],
      ['b', 2, 0.25],
    ],
  )
  assert.strictEqual(report.selected, report.artists[0])
  assert.deepEqual(report.selected, {
    id: 'a',
    name: 'Baker',
    value: 4,
    share: 0.5,
    series: [3, 0, 1, null],
    firstDate: '2024-01-01',
    peakMonth: { key: '2024-01', coverage: 'observed', value: 3 },
    tracks: [
      { id: 'a1', name: 'Zeta', album: 'First Album', value: 2 },
      { id: 'a2', name: 'Alpha', album: 'First Album', value: 2 },
    ],
  })
  assert.equal(analyze(fixture, query).selected, null)
  assert.equal(analyze(fixture, { ...query, artistId: 'missing' }).selected, null)
})

test('duration sums observed milliseconds, preserving count, unknown-duration count and tie order', () => {
  const report = analyze(fixture, { ...query, metric: 'duration' })
  assert.deepEqual(
    report.months.map((month) => month.value),
    [390_000, 0, 15_000, null],
  )
  assert.equal(report.total, 405_000)
  assert.equal(report.count, 8)
  assert.equal(report.unknownDurationCount, 2)
  assert.equal(report.unknownTrackValue, 45_000)
  assert.deepEqual(
    report.artists.map((artist) => [artist.id, artist.value]),
    [
      ['a', 180_000],
      ['b', 180_000],
    ],
  )
  assert.deepEqual(
    report.artists.map((artist) => artist.share),
    [180_000 / 405_000, 180_000 / 405_000],
  )
  assert.equal(
    report.artists.reduce((value, artist) => value + artist.value, report.unknownTrackValue),
    report.total,
  )
  assert.equal(
    report.artists[0].tracks.reduce((value, track) => value + track.value, 0),
    report.artists[0].value,
  )
})

test('does not combine providers or allow a query to select an account from another listener', () => {
  const accountQuery = { ...query, accountId: 'lastfm', artistId: 'b' }
  const count = analyze(fixture, accountQuery)
  assert.deepEqual(
    count.months.map((month) => month.value),
    [0, 2, 0, 0],
  )
  assert.deepEqual(
    count.artists.map((artist) => artist.id),
    ['b'],
  )
  const duration = analyze(fixture, { ...accountQuery, metric: 'duration' })
  assert.equal(duration.total, null)
  assert.equal(duration.count, 2)
  assert.equal(duration.unknownDurationCount, 2)
  assert.equal(duration.selected, null)
  assert.deepEqual(
    duration.months.map((month) => [month.coverage, month.value]),
    Array.from({ length: 4 }, () => ['observed', null]),
  )

  const other = analyze(fixture, { ...query, accountId: 'other' })
  assert.equal(other.total, null)
  assert.equal(other.count, 0)
  assert.ok(other.months.every((month) => month.coverage === 'unknown'))
  assert.equal(analyze(fixture, { ...query, listenerId: 'two', accountId: 'other' }).total, 1)
  assert.equal(analyze(fixture, { ...query, accountId: 'missing' }).total, null)
})

test('distinguishes no observations, unknown duration, zero duration, partial coverage and unsupported query dates', () => {
  const report = analyze(
    {
      ...fixture,
      observations: [
        event('2023-12-31T00:00:00Z', 'a1'),
        event('2024-01-01T00:00:00Z', 'a2', estimated),
        event('2024-03-03T00:00:00Z', 'b1', listen(0)),
      ],
    },
    { ...query, metric: 'duration' },
  )
  assert.deepEqual(
    report.months.map((month) => month.value),
    [null, 0, 0, null],
  )
  assert.equal(report.count, 2)
  assert.equal(report.total, 0)
  assert.deepEqual(
    report.artists.map(({ id, share, series }) => [id, share, series]),
    [['b', null, [null, 0, 0, null]]],
  )
  assert.deepEqual(report.artists[0].peakMonth, { key: '2024-03', coverage: 'partial', value: 0 })

  const withoutCoverage = analyze(
    { ...fixture, coverage: [], observations: [event('2024-04-01T00:00:00Z', 'a1')] },
    query,
  )
  assert.deepEqual(
    withoutCoverage.months.map((month) => month.coverage),
    ['unknown', 'unknown', 'unknown', 'partial'],
  )
  assert.equal(withoutCoverage.total, 1)
  const empty = analyze({ ...fixture, observations: [] }, query)
  assert.deepEqual(
    empty.months.map((month) => month.value),
    [0, 0, 0, null],
  )
  assert.equal(empty.total, 0)
  assert.equal(empty.count, 0)
  assert.deepEqual(empty.artists, [])

  assert.deepEqual(analyze(fixture, { ...query, startDate: '2024-02-30' }).months, [])
  assert.deepEqual(analyze(fixture, { ...query, startDate: query.endDate }).months, [])
})

test('uses priority, specificity, stable rule IDs, local times and all scopes without changing events', () => {
  const at = (localTimeZ: string, trackId = 'a1') => event(`2024-01-${localTimeZ}Z`, trackId)
  const observations = [
    at('07T07:59:00'), // Saturday near midnight, before the rule's local start date.
    at('07T08:00:00'), // Sunday midnight. Excluded by the higher-priority rule.
    at('07T09:00:00'), // Sunday 01:00. The higher-priority window has ended.
    at('07T09:59:59'), // Sunday 01:59.
    at('07T10:00:00'), // Sunday 02:00, exclusive end of the overnight window.
    at('07T09:00:00', 'a2'), // Same album and artist, different track.
    at('07T09:00:00', 'b1'), // Different album and artist.
    at('08T06:00:00'), // Sunday 22:00, inclusive start of the overnight window.
    at('08T08:30:00'), // Monday 00:30, exclusive end date.
    at('15T06:00:00'), // A later Sunday beyond the rule end date.
  ]
  const scoped = {
    priority: 2,
    listenerId: 'one',
    accountId: 'spotify',
    trackId: 'a1',
    artistId: 'a',
    albumId: 'album-a',
    startDate: '2024-01-07',
    endDate: '2024-01-08',
    weekdays: [0],
    minutes: [1320, 120] as const,
  }
  const library: Library = {
    ...fixture,
    observations,
    rules: [
      { ...scoped, id: 'z-tie', category: 'shared' },
      { id: '0-general', priority: 2, listenerId: 'one', trackId: 'a1', category: 'personal' },
      { ...scoped, id: 'a-specific', category: 'child' },
      {
        id: 'high-priority',
        priority: 3,
        listenerId: 'one',
        weekdays: [0],
        minutes: [0, 60],
        category: 'excluded',
      },
      { id: 'different-account', priority: 5, listenerId: 'one', accountId: 'lastfm', category: 'child' },
      { id: 'different-listener', priority: 5, listenerId: 'two', category: 'excluded' },
      { ...scoped, id: 'wrong-album', priority: 5, albumId: 'album-b', category: 'excluded' },
      { ...scoped, id: 'wrong-artist', priority: 5, artistId: 'b', category: 'excluded' },
      { id: 'shared-album', priority: 1, listenerId: 'one', albumId: 'album-b', category: 'shared' },
    ],
  }
  const before = structuredClone(library)
  const localQuery = { ...query, timeZone: 'America/Los_Angeles', endDate: '2024-02-01', artistId: 'a' }
  const complete = analyze(library, localQuery)
  const personal = analyze(library, { ...localQuery, view: 'personal' })
  assert.deepEqual(library, before)
  assert.deepEqual(complete.byCategory, { personal: 5, shared: 1, child: 3, excluded: 1 })
  assert.deepEqual(personal.byCategory, complete.byCategory)
  assert.equal(
    complete.count,
    Object.values(complete.byCategory).reduce((sum, count) => sum + count, 0),
  )
  assert.equal(complete.total, 10)
  assert.equal(personal.total, personal.byCategory.personal)
  assert.equal(personal.selected?.value, 5)
  assert.equal(personal.selected?.firstDate, '2024-01-06')
  assert.equal(analyze({ ...library, rules: [] }, { ...localQuery, view: 'personal' }).total, complete.total)
})

test('prefers narrower entity scope when priority and condition count are equal', () => {
  const library: Library = {
    ...fixture,
    observations: [event('2024-01-01T00:00:00Z', 'a1'), event('2024-01-02T00:00:00Z', 'a2')],
    rules: [
      { id: 'a-artist', priority: 1, listenerId: 'one', artistId: 'a', category: 'excluded' },
      { id: 'b-album', priority: 1, listenerId: 'one', albumId: 'album-a', category: 'shared' },
      { id: 'c-track', priority: 1, listenerId: 'one', trackId: 'a1', category: 'child' },
    ],
  }
  assert.deepEqual(analyze(library, query).byCategory, { personal: 0, shared: 1, child: 1, excluded: 0 })
})

test('uses local date/month boundaries rather than UTC date and measures clipped coverage', () => {
  const library = {
    ...fixture,
    coverage: [coverage('2024-02-01T07:00:00Z', '2024-02-02T08:00:00Z')],
    observations: [
      event('2024-02-01T07:59:59Z', 'a2'),
      event('2024-02-01T08:00:00Z', 'a1'),
      event('2024-02-02T07:59:59Z', 'a1'),
      event('2024-02-02T08:00:00Z', 'a2'),
    ],
  }
  const report = analyze(library, {
    ...query,
    timeZone: 'America/Los_Angeles',
    startDate: '2024-01-31',
    endDate: '2024-02-02',
    artistId: 'a',
  })
  assert.deepEqual(report.months, [
    { key: '2024-01', coverage: 'partial', value: 1 },
    { key: '2024-02', coverage: 'observed', value: 2 },
  ])
  assert.equal(report.selected?.firstDate, '2024-01-31')
  assert.deepEqual(report.selected?.peakMonth, { key: '2024-02', coverage: 'observed', value: 2 })
})

test('spring DST day covers 23 hours and rules use the actual local clock', () => {
  const library: Library = {
    ...fixture,
    coverage: [coverage('2024-03-10T08:00:00Z', '2024-03-11T07:00:00Z')],
    observations: [
      event('2024-03-10T07:59:59Z', 'a1'),
      event('2024-03-10T08:00:00Z', 'a1'),
      event('2024-03-10T09:59:59Z', 'a1'),
      event('2024-03-10T10:00:00Z', 'a1'),
      event('2024-03-10T10:30:00Z', 'a1'),
      event('2024-03-11T06:59:59Z', 'a1'),
      event('2024-03-11T07:00:00Z', 'a1'),
    ],
    rules: [{ id: 'night', listenerId: 'one', priority: 1, minutes: [90, 210], category: 'child' }],
  }
  const report = analyze(library, {
    ...query,
    timeZone: 'America/Los_Angeles',
    startDate: '2024-03-10',
    endDate: '2024-03-11',
  })
  assert.deepEqual(report.months, [{ key: '2024-03', coverage: 'observed', value: 5 }])
  assert.deepEqual(report.byCategory, { personal: 3, child: 2, shared: 0, excluded: 0 })
})

test('fall DST repeats the same local rule window across 25 hours of coverage', () => {
  const library: Library = {
    ...fixture,
    coverage: [coverage('2024-11-03T07:00:00Z', '2024-11-04T08:00:00Z')],
    observations: [
      event('2024-11-03T08:30:00Z', 'a1'),
      event('2024-11-03T09:30:00Z', 'a1'),
      event('2024-11-04T07:59:59Z', 'a1'),
      event('2024-11-04T08:00:00Z', 'a1'),
    ],
    rules: [
      { id: 'fold', listenerId: 'one', priority: 1, minutes: [90, 91], weekdays: [0], category: 'child' },
    ],
  }
  const report = analyze(library, {
    ...query,
    timeZone: 'America/Los_Angeles',
    startDate: '2024-11-03',
    endDate: '2024-11-04',
  })
  assert.deepEqual(report.months, [{ key: '2024-11', coverage: 'observed', value: 3 }])
  assert.deepEqual(report.byCategory, { personal: 1, child: 2, shared: 0, excluded: 0 })
})
