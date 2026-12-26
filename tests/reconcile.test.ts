import { calibrate } from '../scripts/diagnose.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reconcile } from '../src/analytics/reconcile.ts'
import { analyze } from '../src/analytics/report.ts'
import type { Duration, Library, Observation, Original, Query } from '../src/domain/model.ts'
import { resolveCatalog } from '../src/ingest/identity.ts'

const observed = (ms: number): Duration => ({ kind: 'observed', ms })
const unknown: Duration = { kind: 'unknown' }
const original = (timestamp: string): Original => ({
  timestamp,
  artist: 'Night Orchard',
  album: 'Soft Sky',
  title: 'Fern',
})
type ObservationOptions = Partial<Omit<Observation, 'kind' | 'timestamp'>>

function playback(id: string, timestamp: string, options: ObservationOptions = {}): Observation {
  return {
    id,
    atMs: Date.parse(timestamp),
    accountId: 'spotify',
    importId: 'extended',
    trackId: 'fern',
    kind: 'playback',
    timestamp: 'end',
    precision: 'second',
    duration: observed(180_000),
    original: original(timestamp),
    ...options,
  }
}

function scrobble(id: string, timestamp: string, options: ObservationOptions = {}): Observation {
  return {
    id,
    atMs: Date.parse(timestamp),
    accountId: 'lastfm',
    importId: 'lastfm-pages',
    trackId: 'fern',
    kind: 'scrobble',
    timestamp: 'reported',
    precision: 'second',
    duration: unknown,
    original: original(timestamp),
    ...options,
  }
}

function library(observations: readonly Observation[]): Library {
  return {
    listeners: [
      { id: 'one', name: 'One', timeZone: 'UTC' },
      { id: 'two', name: 'Two', timeZone: 'UTC' },
    ],
    accounts: [
      { id: 'spotify', listenerId: 'one', provider: 'spotify' },
      { id: 'lastfm', listenerId: 'one', provider: 'lastfm' },
      { id: 'other-lastfm', listenerId: 'two', provider: 'lastfm' },
    ],
    imports: [
      { id: 'extended', accountId: 'spotify', format: 'spotify-extended', version: 'test', synthetic: true },
      {
        id: 'extended-copy',
        accountId: 'spotify',
        format: 'spotify-extended',
        version: 'test',
        synthetic: true,
      },
      {
        id: 'extended-extra',
        accountId: 'spotify',
        format: 'spotify-extended',
        version: 'test',
        synthetic: true,
      },
      { id: 'standard', accountId: 'spotify', format: 'spotify-standard', version: 'test', synthetic: true },
      { id: 'lastfm-pages', accountId: 'lastfm', format: 'lastfm-pages', version: 'test', synthetic: true },
      {
        id: 'other-pages',
        accountId: 'other-lastfm',
        format: 'lastfm-pages',
        version: 'test',
        synthetic: true,
      },
    ],
    coverage: [],
    artists: [{ id: 'night-orchard', name: 'Night Orchard' }],
    albums: [{ id: 'soft-sky', artistId: 'night-orchard', name: 'Soft Sky' }],
    recordings: [{ id: 'fern-recording', artistId: 'night-orchard', name: 'Fern' }],
    tracks: [
      {
        id: 'fern',
        artistId: 'night-orchard',
        albumId: 'soft-sky',
        recordingId: 'fern-recording',
        name: 'Fern',
      },
    ],
    observations,
    rules: [],
  }
}

const query: Query = {
  listenerId: 'one',
  timeZone: 'UTC',
  startDate: '2024-01-01',
  endDate: '2024-02-01',
  metric: 'duration',
  view: 'complete',
  artistId: null,
}

test('keeps repeated rows from the same file and reconciles multiplicity across exports', () => {
  const timestamp = '2024-01-04T12:03:30Z'
  // Skips this short can really repeat within a second. Longer plays can't.
  const skip = (id: string, options: ObservationOptions = {}) => playback(id, timestamp, { duration: observed(300), ...options })
  const originals = ['first', 'second', 'third'].map((id) => skip(id))
  const otherPlay = playback('later-play', '2024-01-04T12:06:30Z')
  const sameImport = reconcile(library([...originals, otherPlay]))
  assert.equal(sameImport.history.events.length, 4)
  assert.equal(sameImport.history.diagnostics?.one.repeats, 0)

  const rows = [
    ...originals,
    otherPlay,
    skip('copy-first', { importId: 'extended-copy' }),
    skip('copy-second', { importId: 'extended-copy' }),
    skip('extra-first', { importId: 'extended-extra' }),
  ]
  const historyLibrary = library(rows)
  const before = structuredClone(historyLibrary)
  const { history } = reconcile(historyLibrary)
  assert.deepEqual(historyLibrary, before)
  assert.deepEqual(history.events.map((event) => event.observationIds.length).sort(), [1, 1, 2, 3])
  assert.deepEqual(
    history.events.flatMap((event) => event.observationIds).sort(),
    rows.map((row) => row.id).sort(),
  )
  assert.equal(history.diagnostics?.one.raw, 7)
  assert.equal(history.diagnostics?.one.repeats, 3)
  assert.equal(history.diagnostics?.one.canonical, 4)
  for (const event of history.events) {
    const imports = event.observationIds.map((id) => rows.find((row) => row.id === id)?.importId)
    assert.equal(new Set(imports).size, imports.length)
  }
})

test('a newer export that restates an old play adds no second play', () => {
  const spotifyUri = 'spotify:track:fern'
  const said = (timestamp: string, changes: Partial<Original> = {}) => ({ ...original(timestamp), spotifyUri, ...changes })
  const [at, later] = ['2024-05-01T10:00:01.000Z', '2024-05-01T10:00:00.000Z']
  const old = playback('old', at, { original: said(at) })
  const restated = (id: string, options: ObservationOptions = {}) =>
    playback(id, later, { importId: 'extended-copy', original: said(later, { title: 'Fern (Remastered)' }), context: { skipped: false }, ...options })
  const events = (...rows: Observation[]) => reconcile(library(rows)).history.events
  const [merged, ...rest] = events(old, restated('new'))
  assert.equal(rest.length, 0)
  assert.deepEqual([...merged.observationIds].sort(), ['new', 'old'])
  // A different length, track or a gap beyond a second stays separate.
  assert.equal(events(old, restated('new', { duration: observed(180_001) })).length, 2)
  assert.equal(events(old, restated('new', { original: said(later, { spotifyUri: 'spotify:track:moss' }) })).length, 2)
  assert.equal(events(old, restated('new', { atMs: old.atMs - 2000 })).length, 2)
  // Either wording can still agree with a scrobble or a standard export.
  const scrobbled = scrobble('heard', '2024-05-01T09:57:00.000Z')
  assert.equal(events(restated('new'), old, scrobbled, playback('minute', later, { importId: 'standard', precision: 'minute' })).length, 1)
})

test('one export listing a play twice counts once, while very short repeats keep their count', () => {
  const at = '2024-05-01T10:00:00.000Z'
  const twice = (ms: number, atMs = Date.parse(at)) => reconcile(library([
    playback('a', at, { duration: observed(ms) }), playback('b', at, { duration: observed(ms), atMs }),
  ])).history.events.length
  assert.equal(twice(180_000), 1)
  assert.equal(twice(180_000, Date.parse(at) + 1000), 1)
  assert.equal(twice(180_000, Date.parse(at) + 180_000), 2)
  assert.equal(twice(400), 2)
  assert.equal(twice(0), 2)
})

test('a play ending on the minute matches the previous minute of a standard export', () => {
  const exact = playback('exact', '2024-05-01T10:01:00.000Z')
  const minute = (time: string) => playback('minute', time, { importId: 'standard', precision: 'minute' })
  const count = (time: string) => reconcile(library([exact, minute(time)])).history.events.length
  assert.equal(count('2024-05-01T10:00:00.000Z'), 1)
  assert.equal(count('2024-05-01T10:02:00.000Z'), 2)
})

test('reconciles Spotify precision overlaps using the measured duration and end minute', () => {
  const extended = playback('extended', '2024-01-04T12:03:45Z')
  const standardOptions = { importId: 'standard', precision: 'minute' } as const
  const standard = playback('standard', '2024-01-04T12:03:00Z', standardOptions)
  const followingMinute = playback('following-minute', '2024-01-04T12:04:00Z', standardOptions)
  const differentDuration = playback('different-duration', '2024-01-04T12:03:00Z', {
    ...standardOptions,
    duration: observed(65_000),
  })
  const { history, candidates } = reconcile(library([standard, extended, followingMinute, differentDuration]))
  assert.deepEqual(
    history.events.find((event) => event.id === extended.id),
    {
      id: extended.id,
      confidence: 'high',
      listenerId: 'one',
      accountIds: ['spotify'],
      observationIds: [extended.id, standard.id],
      atMs: extended.atMs,
      trackId: 'fern',
      duration: observed(180_000),
      qualifies: true,
      completion: 'unknown',
      evidence: ['spotify-overlap'],
    },
  )
  assert.equal(history.events.length, 3)
  assert.equal(history.diagnostics?.one.spotifyOverlap, 1)
  assert.ok(
    candidates.some(
      (candidate) => candidate.left === extended.id && candidate.right === differentDuration.id,
    ),
  )
})

test('links distinct start-time pairs one-to-one using observed duration and preserves account attribution', () => {
  const rows = [
    playback('play-one', '2024-01-04T12:03:00Z'),
    playback('play-two', '2024-01-04T12:09:00Z'),
    scrobble('scrobble-one', '2024-01-04T12:00:00Z', {
      duration: { kind: 'estimated', ms: 165_000, method: 'fixture' },
    }),
    scrobble('scrobble-two', '2024-01-04T12:06:00Z'),
    scrobble('other', '2024-01-04T12:00:00Z', { accountId: 'other-lastfm', importId: 'other-pages' }),
  ]
  const { history, candidates } = reconcile({
    ...library(rows),
    rules: [{ id: 'shared', priority: 1, listenerId: 'one', accountId: 'lastfm', category: 'shared' }],
  })
  assert.deepEqual(candidates, [])
  assert.deepEqual(
    history.events.map((event) => [event.listenerId, event.observationIds]),
    [
      ['one', ['play-one', 'scrobble-one']],
      ['one', ['play-two', 'scrobble-two']],
      ['two', ['other']],
    ],
  )
  for (const event of history.events.filter((event) => event.listenerId === 'one')) {
    assert.deepEqual(event.duration, observed(180_000))
    assert.deepEqual(new Set(event.accountIds), new Set(['spotify', 'lastfm']))
    assert.deepEqual(event.evidence, ['cross-start'])
  }
  const complete = analyze(history, query)
  assert.equal(complete.count, 2)
  assert.equal(complete.rawCount, 4)
  assert.equal(complete.total, 360_000)
  assert.deepEqual(complete.byCategory, { personal: 0, shared: 2, child: 0, excluded: 0 })
  assert.equal(analyze(history, { ...query, view: 'personal' }).count, 0)
  assert.equal(analyze(history, { ...query, listenerId: 'two', metric: 'count' }).count, 1)
})

test('keeps competing cross-provider pairs unresolved', () => {
  const { history, candidates } = reconcile(
    library([
      playback('play-one', '2024-01-04T12:03:00Z'),
      playback('play-two', '2024-01-04T12:03:02Z'),
      scrobble('scrobble', '2024-01-04T12:00:00Z'),
    ]),
  )
  assert.equal(history.events.length, 3)
  assert.ok(history.events.every((event) => event.observationIds.length === 1))
  assert.equal(history.diagnostics?.one.cross, 0)
  assert.deepEqual(candidates, [
    { left: 'play-one', right: 'scrobble', reason: 'competing' },
    { left: 'play-two', right: 'scrobble', reason: 'competing' },
  ])
})

test('keeps unsupported scrobbles unknown and estimates from a repeated reliable playback mode', () => {
  const lastfm = scrobble('scrobble', '2024-01-05T12:00:00Z')
  const first = playback('first', '2024-01-04T12:03:00Z')
  const second = playback('second', '2024-01-04T12:06:00Z')
  const third = playback('third', '2024-01-04T12:09:00Z')
  const skipped = playback('skip', '2024-01-04T12:10:00Z', {
    duration: observed(70_000),
    context: { skipped: true },
  })
  const outlier = playback('long', '2024-01-04T12:30:00Z', { duration: observed(1_200_000) })
  const unsupported = reconcile(library([first, second, skipped, outlier, lastfm])).history.events.find(
    ({ id }) => id === lastfm.id,
  )
  assert.deepEqual(unsupported?.duration, unknown)
  assert.equal(unsupported?.completion, 'assumed')
  assert.equal(unsupported?.qualifies, true)

  const { history } = reconcile(library([first, second, third, skipped, outlier, lastfm]))
  const supported = history.events.find(({ id }) => id === lastfm.id)
  assert.deepEqual(supported?.duration, { kind: 'estimated', ms: 180_000, method: 'playback-mode' })
  assert.equal(supported?.completion, 'assumed')
  assert.equal(history.events.find(({ id }) => id === first.id)?.completion, 'likely')
  assert.equal(history.events.find(({ id }) => id === skipped.id)?.completion, 'partial')
  assert.equal(history.events.find(({ id }) => id === outlier.id)?.completion, 'unknown')
})

test('preserves zero playbacks and episodes for provenance while excluding them from metrics', () => {
  const timestamp = '2024-01-04T12:00:00Z'
  const zero = playback('zero', timestamp, { duration: observed(0) })
  const episode = playback('episode', timestamp, {
    original: { timestamp, media: 'episode', title: 'A talk' },
    trackId: null,
  })
  const matchedTime = scrobble('scrobble', timestamp)
  const { history } = reconcile(library([zero, episode, matchedTime]))
  assert.equal(history.events.length, 3)
  assert.deepEqual(
    history.events
      .filter((event) => !event.qualifies)
      .map(({ id }) => id)
      .sort(),
    ['episode', 'zero'],
  )
  const report = analyze(history, { ...query, metric: 'count' })
  assert.equal(report.count, 1)
  assert.equal(report.rawCount, 3)
  assert.equal(report.nonQualifyingCount, 2)
  assert.equal(report.byCategory.personal, 1)
})

test('folds conservative text variants and preserves album editions, title qualifiers and different accents', () => {
  const timestamp = '2024-01-04T12:00:00Z'
  const row = (id: string, artist: string, album: string, title: string) =>
    scrobble(id, timestamp, { original: { timestamp, artist, album, title } })
  const rows = [
    row('base', 'Pêche', 'Soft Sky', 'A bird’s wing'),
    row('folded', 'Pe\u0302che', ' soft  sky ', "A Bird's Wing"),
    row('edition', 'Pêche', 'Soft Sky (Deluxe)', 'A bird’s wing'),
    row('version', 'Pêche', 'Soft Sky', 'A bird’s wing (live)'),
    row('accent', 'Peche', 'Soft Sky', 'A bird’s wing'),
  ]
  const resolved = resolveCatalog(rows, 'one')
  const [base, folded, edition, version, accent] = resolved.observations
  assert.equal(base.trackId, folded.trackId)
  assert.equal(new Set([base.trackId, edition.trackId, version.trackId, accent.trackId]).size, 4)
  assert.equal(resolved.artists.length, 2)
  assert.notEqual(resolveCatalog(rows, 'two').observations[0].trackId, base.trackId)
})

test('preserves conflicting identifiers and keeps text-only matches ambiguous', () => {
  const timestamp = '2024-01-04T12:00:00Z'
  const names = original(timestamp)
  const rows = [
    playback('identifier-one', timestamp, { original: { ...names, spotifyUri: 'spotify:track:exampleOne' } }),
    playback('identifier-two', timestamp, { original: { ...names, spotifyUri: 'spotify:track:exampleTwo' } }),
    scrobble('missing-id', timestamp),
    playback('episode', timestamp, { original: { ...names, media: 'episode' } }),
  ]
  const { observations, tracks, counts } = resolveCatalog(rows, 'one')
  assert.equal(new Set(observations.slice(0, 3).map((row) => row.trackId)).size, 3)
  assert.equal(observations[2].identity, 'ambiguous')
  assert.equal(tracks.find((track) => track.id === observations[2].trackId)?.identifiers?.spotify, undefined)
  assert.equal(observations[3].trackId, null)
  assert.equal(observations[3].identity, 'unmatched')
  assert.equal(counts.unmatched, 1)
})

test('does not link ambiguous fallback identities even when provider timestamps agree', () => {
  const prior = '2024-01-02T12:00:00Z'
  const rows = [
    playback('identifier-one', prior, {
      original: { ...original(prior), spotifyUri: 'spotify:track:exampleOne' },
    }),
    playback('identifier-two', prior, {
      original: { ...original(prior), spotifyUri: 'spotify:track:exampleTwo' },
    }),
    playback('no-id-play', '2024-01-04T12:03:00Z', { precision: 'minute', importId: 'standard' }),
    scrobble('no-id-scrobble', '2024-01-04T12:00:00Z'),
  ]
  const resolved = resolveCatalog(rows, 'one')
  const [, , play, heard] = resolved.observations
  assert.equal(play.trackId, heard.trackId)
  assert.equal(play.identity, 'ambiguous')
  assert.equal(heard.identity, 'ambiguous')
  const { history, candidates } = reconcile({ ...library(rows), ...resolved })
  assert.equal(history.events.length, 4)
  assert.deepEqual(candidates, [{ left: play.id, right: heard.id, reason: 'identity' }])
})

test('an account rule on a corroborating edition classifies the whole linked event', () => {
  const source = library([
    playback('measured', '2024-01-04T12:03:01Z'),
    scrobble('reported', '2024-01-04T12:00:00Z', { trackId: 'edition', identity: 'ambiguous' }),
  ])
  const { history } = reconcile({
    ...source,
    tracks: [...source.tracks, { ...source.tracks[0], id: 'edition' }],
    rules: [
      {
        id: 'local',
        priority: 1,
        listenerId: 'one',
        accountId: 'lastfm',
        trackId: 'edition',
        category: 'shared',
      },
    ],
  })
  assert.equal(history.events.length, 1)
  assert.equal(history.events[0].confidence, 'high')
  assert.deepEqual(history.events[0].evidence, ['cross-release'])
  assert.equal(analyze(history, query).total, 180000)
  assert.equal(analyze(history, { ...query, view: 'personal' }).count, 0)
})

test('uses a catalog duration for a scrobble even without a playback', () => {
  const source = library([scrobble('single', '2024-01-04T12:00:00Z')])
  const { history } = reconcile({ ...source, recordings: [{ ...source.recordings[0], durationMs: 216000 }] })
  assert.deepEqual(history.events[0].duration, { kind: 'estimated', ms: 216000, method: 'catalog' })
})

test('malformed identifiers survive in provenance but cannot join unrelated entities', () => {
  const stamp = '2024-01-01T00:00:00Z'
  const rows = ['A', 'B'].map((artist) =>
    scrobble(artist, stamp, {
      original: { ...original(stamp), artist, artistMbid: 'unknown', recordingMbid: 'unknown' },
    }),
  )
  const result = resolveCatalog(rows, 'one')
  assert.equal(result.artists.length, 2)
  assert.equal(result.counts.text, 2)
  assert.equal(result.observations[0].original?.artistMbid, 'unknown')
})

test('timestamp calibration includes out-of-threshold pairs and ignores clusters', () => {
  const rows = [playback('a', '2024-01-04T12:05:00Z'), scrobble('b', '2024-01-04T12:00:00Z')]
  assert.deepEqual(calibrate(rows), {
    pairs: 1,
    endMs: [300000, 300000, 300000],
    startMs: [120000, 120000, 120000],
  })
  assert.equal(calibrate([...rows, scrobble('c', '2024-01-04T12:06:00Z')]).pairs, 0)
})
