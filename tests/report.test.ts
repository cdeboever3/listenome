import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyze, firstObserved } from '../src/analytics/report.ts'
import { adjacentPeriod, calendarPeriod, chartPeriod, civilDays, localDay, periodRange, validMonthDay } from '../src/analytics/calendar.ts'
import { composition } from '../src/analytics/chart.ts'
import { highlights, anniversaryOptions, memoriesOnDate, summarizePeriod } from '../src/analytics/temporal.ts'
import type { CanonicalEvent, Coverage, Duration, History, Query } from '../src/domain/model.ts'

const listen = (ms: number): Duration => ({ kind: 'observed', ms })
const unknown: Duration = { kind: 'unknown' }
const estimated: Duration = { kind: 'estimated', ms: 90_000, method: 'catalog' }

function event(
  at: string,
  trackId: string | null,
  duration = listen(1000),
  support: Partial<
    Pick<CanonicalEvent, 'listenerId' | 'accountIds' | 'observationIds' | 'qualifies' | 'evidence'>
  > = {},
): CanonicalEvent {
  const id = `${support.accountIds?.join('-') ?? 'spotify'}-${at}-${trackId}`
  return {
    id,
    atMs: Date.parse(at),
    trackId,
    duration,
    accountIds: ['spotify'],
    listenerId: 'one',
    observationIds: [`raw-${id}`],
    qualifies: true,
    completion: duration.kind === 'unknown' ? 'unknown' : 'assumed',
    evidence: [],
    ...support,
  }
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
  timeZone: 'UTC',
  startDate: '2024-01-01',
  endDate: '2024-05-01',
  metric: 'count',
  view: 'complete',
  artistId: null,
}

const fixture: History = {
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
    coverage('2024-01-01', '2024-01-20', 'observed', 'lastfm'),
    coverage('2024-03-02', '2024-03-04'),
    coverage('2024-03-04', '2024-03-05'),
    coverage('2024-04-01', '2024-05-01', 'uncertain'),
    coverage('2024-01-01', '2024-05-01', 'observed', 'other'),
  ],
  events: [
    event('2024-03-04T00:00:00Z', 'a2', listen(0)),
    event('2024-01-06T00:00:00Z', 'b1', unknown),
    event('2024-01-05T00:00:00Z', 'a1', estimated),
    event('2024-01-03T00:00:00Z', 'b1', listen(180_000)),
    event('2024-01-01T00:00:00Z', 'a1', listen(120_000), {
      accountIds: ['spotify', 'lastfm'],
      observationIds: ['linked-playback', 'linked-repeat', 'linked-scrobble'],
      evidence: ['repeat', 'cross-start'],
    }),
    event('2024-01-02T00:00:00Z', 'a2', listen(60_000)),
    event('2024-01-04T00:00:00Z', null, listen(30_000)),
    event('2024-03-02T00:00:00Z', 'missing', listen(15_000)),
    event('2024-02-05T00:00:00Z', 'b1', estimated, { accountIds: ['lastfm'] }),
    event('2024-02-06T00:00:00Z', 'b1', unknown, { accountIds: ['lastfm'] }),
    event('2024-03-03T00:00:00Z', 'b1', listen(3000), { qualifies: false }),
    event('2024-04-01T00:00:00Z', 'a1', listen(60_000), { listenerId: 'two', accountIds: ['other'] }),
  ],
  rules: [],
}

test('aggregates event count, separate unknown tracks, stable rankings, coverage and artist detail', () => {
  const report = analyze(fixture, { ...query, artistId: 'a' })
  assert.deepEqual(report.months, [
    { key: '2024-01', coverage: 'observed', value: 6 },
    { key: '2024-02', coverage: 'observed', value: 2 },
    { key: '2024-03', coverage: 'partial', value: 2 },
    { key: '2024-04', coverage: 'unknown', value: null },
  ])
  assert.equal(report.count, 10)
  assert.equal(report.total, 10)
  assert.equal(report.rawCount, 13)
  assert.equal(report.nonQualifyingCount, 1)
  assert.equal(report.observedCount, 6)
  assert.equal(report.estimatedCount, 2)
  assert.equal(report.unknownDurationCount, 2)
  assert.equal(report.unknownTrackValue, 2)
  assert.deepEqual(report.byCategory, { personal: 10, shared: 0, child: 0, excluded: 0 })
  assert.deepEqual(
    report.artists.map((artist) => [artist.id, artist.value, artist.share]),
    [
      ['a', 4, 0.4],
      ['b', 4, 0.4],
    ],
  )
  assert.strictEqual(report.selected, report.artists[0])
  assert.deepEqual(report.selected, {
    id: 'a',
    name: 'Baker',
    value: 4,
    share: 0.4,
    series: [3, 0, 1, null],
    firstDate: '2024-01-01',
    lastDate: '2024-03-04',
    count: 4,
    observedMs: 180_000,
    estimatedMs: 90_000,
    unknownDurationCount: 0,
    albums: [{
      id: 'album-a', name: 'First Album', value: 4, artistId: 'a', artistName: 'Baker',
      firstDate: '2024-01-01', lastDate: '2024-03-04', count: 4,
      observedMs: 180_000, estimatedMs: 90_000, unknownDurationCount: 0,
    }],
    peakMonth: { key: '2024-01', coverage: 'observed', value: 3 },
    tracks: [
      {
        id: 'a1', name: 'Zeta', albumId: 'album-a', album: 'First Album', artistId: 'a', artistName: 'Baker', value: 2,
        firstDate: '2024-01-01', lastDate: '2024-01-05', count: 2,
        observedMs: 120_000, estimatedMs: 90_000, unknownDurationCount: 0,
      },
      {
        id: 'a2', name: 'Alpha', albumId: 'album-a', album: 'First Album', artistId: 'a', artistName: 'Baker', value: 2,
        firstDate: '2024-01-02', lastDate: '2024-03-04', count: 2,
        observedMs: 60_000, estimatedMs: 0, unknownDurationCount: 0,
      },
    ],
  })
  assert.equal(analyze(fixture, query).selected, null)
  assert.equal(analyze(fixture, { ...query, artistId: 'missing' }).selected, null)
})

test('duration sums observed and estimated milliseconds and omits unknown durations', () => {
  const report = analyze(fixture, { ...query, metric: 'duration' })
  assert.deepEqual(
    report.months.map((month) => month.value),
    [480_000, 90_000, 15_000, null],
  )
  assert.equal(report.total, 585_000)
  assert.equal(report.observedMs, 405_000)
  assert.equal(report.estimatedMs, 180_000)
  assert.equal(report.count, 10)
  assert.equal(report.unknownDurationCount, 2)
  assert.equal(report.unknownTrackValue, 45_000)
  const track = report.tracks.find(({ id }) => id === 'b1')
  assert.equal(track?.count, 4)
  assert.equal(track?.unknownDurationCount, 2)
  assert.equal(track?.value, 270_000)
  assert.equal(track?.lastDate, '2024-02-06')
  assert.deepEqual(
    report.artists.map((artist) => [artist.id, artist.value]),
    [
      ['a', 270_000],
      ['b', 270_000],
    ],
  )
  assert.deepEqual(
    report.artists.map((artist) => artist.share),
    [270_000 / 585_000, 270_000 / 585_000],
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

test('artist-month duration details separate estimates, missing time and observed zero', () => {
  const history = {
    ...fixture,
    events: [...fixture.events, event('2024-02-07T00:00:00Z', 'a1', unknown)],
  }
  const report = analyze(history, { ...query, metric: 'duration', artistId: 'a' })
  assert.equal(report.months[1].value, 90_000)
  assert.deepEqual(
    report.selected?.durationDetails,
    new Map([
      [0, { estimatedMs: 90_000, unknownCount: 0, recordedDuration: true }],
      [1, { estimatedMs: 0, unknownCount: 1, recordedDuration: false }],
    ]),
  )
  assert.equal(report.selected?.series[1], null)
  assert.equal(report.selected?.series[2], 0)
  assert.equal(report.selected?.series[3], null)
  assert.equal(report.total, 585_000)
})

test('unknown-only listener duration remains unavailable within confirmed coverage', () => {
  const duration = analyze(
    {
      ...fixture,
      coverage: [coverage('2024-01-01', '2024-05-01', 'observed', 'lastfm')],
      events: [
        event('2024-02-05T00:00:00Z', 'b1', unknown, { accountIds: ['lastfm'] }),
        event('2024-02-06T00:00:00Z', 'b1', unknown, { accountIds: ['lastfm'] }),
        event('2024-02-06T00:00:00Z', 'b1', listen(1000), { qualifies: false }),
        event('2024-04-01T00:00:00Z', 'a1', listen(60_000), { listenerId: 'two', accountIds: ['other'] }),
      ],
    },
    { ...query, metric: 'duration', artistId: 'b' },
  )
  assert.equal(duration.total, null)
  assert.equal(duration.count, 2)
  assert.equal(duration.unknownDurationCount, 2)
  assert.equal(duration.selected, null)
  const profile = duration.getArtistProfile('b')
  assert.equal(profile?.count, 2)
  assert.equal(profile?.unknownDurationCount, 2)
  assert.equal(profile?.lastDate, '2024-02-06')
  assert.equal(profile?.peakMonth, null)
  assert.equal(duration.getAlbumProfile('album-b')?.unknownDurationCount, 2)
  assert.equal(duration.getTrackProfile('b1')?.count, 2)
  assert.equal(duration.albums.length, 0)
  assert.equal(duration.tracks.length, 0)
  assert.ok(!duration.ranks.some((ranks) => ranks.has('b')))
  assert.deepEqual(
    duration.months.map((month) => [month.coverage, month.value]),
    Array.from({ length: 4 }, () => ['observed', null]),
  )

  const other = analyze(fixture, { ...query, listenerId: 'missing' })
  assert.equal(other.total, null)
  assert.equal(other.count, 0)
  assert.ok(other.months.every((month) => month.coverage === 'unknown'))
  const second = analyze(fixture, { ...query, listenerId: 'two' })
  assert.equal(second.total, 1)
  assert.equal(second.rawCount, 1)
  assert.ok(second.months.every((month) => month.coverage === 'observed'))
})

test('distinguishes no observations, unknown duration, zero duration, partial coverage and unsupported query dates', () => {
  const report = analyze(
    {
      ...fixture,
      events: [
        event('2023-12-31T00:00:00Z', 'a1'),
        event('2024-01-01T00:00:00Z', 'a2', unknown),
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
    { ...fixture, coverage: [], events: [event('2024-04-01T00:00:00Z', 'a1')] },
    query,
  )
  assert.deepEqual(
    withoutCoverage.months.map((month) => month.coverage),
    ['unknown', 'unknown', 'unknown', 'partial'],
  )
  assert.equal(withoutCoverage.total, 1)
  const empty = analyze({ ...fixture, events: [] }, query)
  assert.deepEqual(
    empty.months.map((month) => month.value),
    [0, 0, null, null],
  )
  assert.equal(empty.total, 0)
  assert.equal(empty.count, 0)
  assert.deepEqual(empty.artists, [])

  assert.deepEqual(analyze(fixture, { ...query, startDate: '2024-02-30' }).months, [])
  assert.deepEqual(analyze(fixture, { ...query, startDate: query.endDate }).months, [])
})

test('attributes linked events once from any supporting account and retains distinct canonical events', () => {
  const at = '2024-01-06T00:00:00Z'
  const history: History = {
    ...fixture,
    events: [
      event('2024-01-01T00:00:00Z', 'a1', listen(120_000), {
        accountIds: ['spotify', 'lastfm'],
        observationIds: ['linked-playback', 'linked-scrobble'],
        evidence: ['cross-start'],
      }),
      event(at, 'b1', listen(30_000)),
      event(at, 'b1', estimated, { accountIds: ['lastfm'] }),
      event('2024-04-01T00:00:00Z', 'a1', listen(2000), { qualifies: false }),
    ],
    rules: [
      { id: 'spotify', listenerId: 'one', priority: 1, accountId: 'spotify', category: 'personal' },
      { id: 'lastfm', listenerId: 'one', priority: 2, accountId: 'lastfm', category: 'shared' },
    ],
  }
  const complete = analyze(history, { ...query, metric: 'duration' })
  const personal = analyze(history, { ...query, metric: 'duration', view: 'personal' })
  assert.deepEqual(complete.byCategory, { personal: 1, shared: 2, child: 0, excluded: 0 })
  assert.deepEqual(personal.byCategory, complete.byCategory)
  assert.equal(complete.count, 3)
  assert.equal(personal.count, 1)
  assert.equal(complete.rawCount, 5)
  assert.equal(personal.rawCount, 5)
  assert.equal(complete.nonQualifyingCount, 1)
  assert.equal(personal.nonQualifyingCount, 1)
  assert.equal(complete.months.at(-1)?.coverage, 'partial')
  assert.equal(complete.total, 240_000)
  assert.equal(personal.total, 30_000)
  assert.equal(personal.observedMs, 30_000)
  assert.equal(personal.observedCount, 1)
  assert.equal(personal.estimatedMs, 0)
  assert.equal(personal.estimatedCount, 0)
})

test('uses priority, specificity, stable rule IDs, local times and all scopes without changing events', () => {
  const at = (localTimeZ: string, trackId = 'a1') => event(`2024-01-${localTimeZ}Z`, trackId)
  const events = [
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
  const library: History = {
    ...fixture,
    events,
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
  const library: History = {
    ...fixture,
    events: [event('2024-01-01T00:00:00Z', 'a1'), event('2024-01-02T00:00:00Z', 'a2')],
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
    events: [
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
  const library: History = {
    ...fixture,
    coverage: [coverage('2024-03-10T08:00:00Z', '2024-03-11T07:00:00Z')],
    events: [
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
  const library: History = {
    ...fixture,
    coverage: [coverage('2024-11-03T07:00:00Z', '2024-11-04T08:00:00Z')],
    events: [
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

test('period ranks include the full eligible artist population and use stable ties', () => {
  const report = analyze(fixture, { ...query, artistId: 'b' })
  assert.deepEqual([...report.ranks[0]], [['a', 1], ['b', 2]])
  assert.deepEqual([...report.ranks[1]], [['b', 1]])
  assert.deepEqual([...report.ranks[3]], [])
  assert.deepEqual(report.albums.map(({ id, value }) => [id, value]), [['album-a', 4], ['album-b', 4]])
  assert.deepEqual(report.tracks.map(({ id, value }) => [id, value]), [['b1', 4], ['a1', 2], ['a2', 2]])
  assert.equal(report.getArtistProfile('b'), report.selected)
})

test('weekly and yearly bins align to local calendar boundaries and honor clipped dates', () => {
  const report = analyze({
    ...fixture,
    coverage: [coverage('2023-12-31T08:00:00Z', '2024-01-03T08:00:00Z')],
    events: [
      event('2024-01-01T07:59:00Z', 'a1'),
      event('2024-01-01T08:00:00Z', 'b1'),
      event('2024-01-03T08:00:00Z', 'a2'),
    ],
  }, {
    ...query, startDate: '2023-12-31', endDate: '2024-01-03', timeZone: 'America/Los_Angeles',
  }, 'week')
  assert.deepEqual(report.months, [
    { key: '2023-12-25', coverage: 'observed', value: 1 },
    { key: '2024-01-01', coverage: 'observed', value: 1 },
  ])
  assert.deepEqual(report.yearly.map(({ key, value }) => [key, value]), [['2023', 1], ['2024', 1]])
  assert.deepEqual(report.monthly.map(({ key, value }) => [key, value]), [['2023-12', 1], ['2024-01', 1]])
  assert.equal(report.days[2].value, 0)
  assert.equal(report.rhythm[6][23], 1)
  assert.equal(report.rhythm[0][0], 1)
})

test('listening rhythm folds repeated fall local hours and does not invent a spring hour', () => {
  const localQuery = { ...query, timeZone: 'America/Los_Angeles' }
  const fall = analyze({
    ...fixture,
    coverage: [coverage('2024-11-03T07:00:00Z', '2024-11-04T08:00:00Z')],
    events: [event('2024-11-03T08:10:00Z', 'a1'), event('2024-11-03T09:10:00Z', 'a1')],
  }, { ...localQuery, startDate: '2024-11-03', endDate: '2024-11-04' }, 'year')
  assert.deepEqual(fall.days, [{ key: '2024-11-03', coverage: 'observed', value: 2 }])
  assert.deepEqual(fall.months, [{ key: '2024', coverage: 'observed', value: 2 }])
  assert.equal(fall.rhythm[6][1], 2)
  const spring = analyze({
    ...fixture,
    coverage: [coverage('2024-03-10T08:00:00Z', '2024-03-11T07:00:00Z')],
    events: [],
  }, { ...localQuery, startDate: '2024-03-10', endDate: '2024-03-12' })
  assert.deepEqual(spring.days, [
    { key: '2024-03-10', coverage: 'observed', value: 0 },
    { key: '2024-03-11', coverage: 'unknown', value: null },
  ])
  assert.equal(spring.rhythm[6][2], null)
  assert.equal(spring.rhythm[6][3], 0)
})

test('typed calendar destinations validate leap days, Monday bins and period boundaries', () => {
  const february = calendarPeriod('month', '2024-02')!
  const span = periodRange(february)
  assert.deepEqual(span, { startDate: '2024-02-01', endDate: '2024-03-01' })
  assert.equal(civilDays(span.startDate, span.endDate).length, 29)
  assert.deepEqual(adjacentPeriod(calendarPeriod('day', '2024-03-01')!, -1), calendarPeriod('day', '2024-02-29'))
  assert.equal(calendarPeriod('day', '2023-02-29'), null)
  assert.equal(calendarPeriod('month', '2024-13'), null)
  assert.equal(chartPeriod('week', '2024-02-02'), null)
  assert.equal(periodRange(chartPeriod('week', '2024-01-29')!).endDate, '2024-02-05')
  assert.equal(localDay(Date.parse('2024-03-01T07:59:59Z')), '2024-02-29')
  assert.equal(localDay(Date.parse('2024-03-01T08:00:00Z')), '2024-03-01')
  assert.ok(validMonthDay('02-29'))
  assert.ok(!validMonthDay('04-31'))
})

test('diary events use report filters, preserve unknowns and distinguish the two fall clock hours', () => {
  const personal: Query = { ...query, timeZone: 'America/Los_Angeles', view: 'personal', metric: 'duration' }
  const instant = '2024-11-03T08:30:00Z'
  const history: History = {
    ...fixture,
    coverage: [coverage('2024-11-03T07:00:00Z', '2024-11-04T08:00:00Z')],
    events: [
      { ...event('2024-11-03T09:15:00Z', null, unknown), id: 'unknown' },
      event('2024-11-04T08:00:00Z', 'b1'),
      { ...event(instant, 'a1', listen(1100)), id: 'z' },
      { ...event(instant, 'a2', estimated), id: 'a' },
      event('2024-11-03T06:59:59Z', 'b1'),
      event('2024-11-03T09:30:00Z', 'b1'),
      event('2024-11-03T10:00:00Z', 'a1', listen(1000), { qualifies: false }),
      event(instant, 'a1', listen(500), { listenerId: 'two' }),
    ],
    rules: [{ id: 'child', listenerId: 'one', priority: 1, trackId: 'b1', category: 'child' }],
  }
  const period = calendarPeriod('day', '2024-11-03')!
  const { coverage: status, report, diary } = summarizePeriod(history, personal, period, true)
  assert.equal(status, 'observed')
  assert.equal(report.count, 3)
  assert.equal(report.observedMs, 1100)
  assert.equal(report.estimatedMs, 90000)
  assert.equal(report.unknownDurationCount, 1)
  assert.deepEqual(diary?.entries.map(({ event }) => event.id), ['a', 'z', 'unknown'])
  assert.deepEqual(diary?.hours[1], { key: '1', coverage: 'observed', value: 91100, skipped: false, repeated: true })
  assert.equal(diary?.hours[2].value, 0)
  const complete = summarizePeriod(history, { ...personal, view: 'complete' }, period, true)
  assert.equal(complete.diary?.entries.length, 4)
  assert.equal(complete.report.count, 4)

  const spring = summarizePeriod({
    ...history, events: [], coverage: [coverage('2024-03-10T08:00:00Z', '2024-03-11T07:00:00Z')],
  }, { ...personal, metric: 'count' }, calendarPeriod('day', '2024-03-10')!, true)
  assert.equal(spring.coverage, 'observed')
  assert.equal(spring.report.count, 0)
  assert.equal(spring.diary?.hours[2].skipped, true)
  assert.equal(spring.diary?.hours[2].value, null)
  assert.equal(spring.diary?.hours[3].value, 0)
})

test('historical memories distinguish future, missing, partial and inactive dates across leap years', () => {
  const history: History = {
    ...fixture,
    coverage: [
      coverage('2012-02-29T08:00:00Z', '2012-03-01T08:00:00Z'),
      coverage('2020-02-29T18:00:00Z', '2020-03-01T08:00:00Z'),
    ],
    events: [event('2024-03-01T03:00:00Z', 'a1', unknown), event('2024-03-01T08:00:00Z', 'b1')],
  }
  const pacific = { ...query, timeZone: 'America/Los_Angeles' }
  const matches = memoriesOnDate(history, pacific, '02-29', Date.parse('2028-02-29T07:59:59Z'))
  assert.deepEqual(matches.map(({ period, summary }) => [period.key, summary?.coverage ?? 'future', summary?.report.total]), [
    ['2028-02-29', 'future', undefined],
    ['2024-02-29', 'partial', 1],
    ['2020-02-29', 'partial', null],
    ['2016-02-29', 'unknown', null],
    ['2012-02-29', 'observed', 0],
  ])
  assert.equal(memoriesOnDate(history, pacific, '02-29', Date.parse('2028-02-29T08:00:00Z'))[0].summary?.coverage, 'unknown')
  const timeMemories = memoriesOnDate(history, { ...pacific, metric: 'duration' }, '02-29', Date.parse('2024-03-01T08:00:00Z'))
  assert.equal(timeMemories[0].summary?.report.total, null)
  assert.equal(timeMemories[0].playHighlights?.artists[0].id, 'a')
  assert.deepEqual(memoriesOnDate(history, pacific, '02-30'), [])
})

test('first observed dates use lifetime evidence and attribution independently of the metric', () => {
  const history: History = {
    ...fixture, events: [
      event('2024-03-03T01:00:00Z', 'a1', unknown),
      event('2024-02-01T03:00:00Z', 'a1', listen(2000), { accountIds: ['lastfm'] }),
      event('2024-02-03T03:00:00Z', 'a2', unknown, { qualifies: false }),
      event('2024-02-04T03:00:00Z', 'a2', unknown),
    ],
    rules: [{ id: 'shared', listenerId: 'one', accountId: 'lastfm', priority: 1, category: 'shared' }],
  }
  const complete = { ...query, timeZone: 'America/Los_Angeles' }
  const personal = { ...complete, view: 'personal', metric: 'duration' } as const
  assert.equal(firstObserved(history, complete).artists.get('a'), '2024-01-31')
  assert.equal(firstObserved(history, personal).artists.get('a'), '2024-02-03')
  assert.equal(firstObserved(history, personal).tracks.get('a1'), '2024-03-02')
  assert.equal(firstObserved(history, personal), firstObserved(history, { ...personal, metric: 'count' }))
})

test('period composition leaves unavailable and observed zero bins empty and accounts for unidentified plays', () => {
  const report = analyze({ ...fixture, coverage: [coverage('2024-01-01', '2024-03-01')], events: [
    event('2024-01-01', 'a1'), event('2024-01-02', null), event('2024-04-01', 'b1', unknown),
  ] }, { ...query, metric: 'duration' })
  assert.deepEqual(report.months.map(row => row.value), [2000, 0, null, null])
  const displayed = composition(report, 1, false)
  const all = composition(report, 1, true)
  assert.equal(displayed.columns[0].sum, 1000)
  assert.deepEqual(all.columns[0].slices.map(row => [row.id, row.value]), [['a', 1000], ['other', 1000]])
  for (const column of all.columns.slice(1)) assert.deepEqual(column.slices, [])
})

test('memory highlights use date evidence, a minimum album count and distinct years', () => {
  const years = memoriesOnDate({ ...fixture, events: [
    event('2022-03-01', 'a1'),
    event('2023-03-01', 'a2'),
    ...Array.from({ length: 5 }, (_, i) => event('2024-03-01T10:0' + i + ':00Z', 'a2')),
    event('2024-03-01T11:00:00Z', null),
  ] }, query, '03-01', Date.parse('2024-05-01'))
  const first = new Map([['a', '2022-03-01']])
  assert.deepEqual(highlights(years, first), [
    'First Album · 5 of 6 plays', 'Baker on this date in 3 years', 'First observed in this history · Baker',
  ])
  first.set('b', '2025-01-01')
  assert.deepEqual(anniversaryOptions(first, '2024-05-01', '05-01'), ['03-01'])
  assert.deepEqual(anniversaryOptions(first, '2024-05-01', '03-01'), [])
})

test('quarter keys, clipped Pacific boundaries, true ranks and cross-year gaps', () => {
  const q = { ...query, timeZone: 'America/Los_Angeles', startDate: '2024-03-12', endDate: '2025-01-04' }
  const data = { ...fixture, coverage: [], events: [
    event('2024-03-11T22:00Z', 'a1'),
    event('2024-04-01T06:59Z', 'a1'),
    event('2024-04-01T07:00Z', 'b1'),
    event('2024-04-03T00:00Z', 'a2'),
    event('2025-01-01T07:59Z', 'a2'),
    event('2025-01-01T08:00Z', 'b1', unknown),
    event('2025-01-04T08:00Z', 'a2'),
  ] }
  const report = analyze(data, q, 'quarter')
  assert.deepEqual(report.months.map(m => m.key), ['2024-Q1','2024-Q2','2024-Q3','2024-Q4','2025-Q1'])
  assert.deepEqual(report.months.map(m => m.value), [1, 2, null, 1, 1])
  assert.equal(report.ranks[1].get('a'), 1)
  assert.equal(report.total, analyze(data, q).total)
  assert.deepEqual(report.getArtistProfile('b')?.series, [0, 1, null, 0, 1])
  assert.equal(analyze(data, { ...q, metric: 'duration' }, 'quarter').months[4].value, null)
  assert.equal(chartPeriod('quarter', '2024-Q5'), null)
  assert.deepEqual(periodRange(chartPeriod('quarter', '2024-Q4')!), { startDate: '2024-10-01', endDate: '2025-01-01' })
})
