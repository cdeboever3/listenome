import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateLibrary } from '../src/data/synthetic.ts'

const library = generateLibrary()
const miraSpotify = 'mira-ellis-spotify'
const miraLastfm = 'mira-ellis-lastfm'
const trackById = new Map(library.tracks.map((track) => [track.id, track]))

test('synthetic generation is repeatable and can be scaled down', () => {
  const sample = generateLibrary({ seed: 351, scale: 0.025 })
  assert.deepEqual(sample, generateLibrary({ seed: 351, scale: 0.025 }))
  assert.notDeepEqual(sample.observations, generateLibrary({ seed: 352, scale: 0.025 }).observations)
  assert.ok(sample.observations.length > 0 && sample.observations.length < library.observations.length / 10)
  const empty = generateLibrary({ scale: 0 })
  assert.deepEqual(empty.observations, [])
  assert.deepEqual(empty.coverage, library.coverage)
  assert.throws(() => generateLibrary({ scale: -1 }), RangeError)
})

test('events reference consistent synthetic accounts, imports, and catalog entities', () => {
  const listeners = new Set(library.listeners.map(({ id }) => id))
  const accounts = new Map(library.accounts.map((account) => [account.id, account]))
  const imports = new Map(library.imports.map((batch) => [batch.id, batch]))
  const artists = new Set(library.artists.map(({ id }) => id))
  const albums = new Map(library.albums.map((album) => [album.id, album]))
  const recordings = new Map(library.recordings.map((recording) => [recording.id, recording]))
  const observationIds = new Set<string>()
  const observedArtists = new Map(library.listeners.map(({ id }) => [id, new Set<string>()]))
  assert.equal(listeners.size, 5)
  assert.equal(library.observations.length >= 130_000 && library.observations.length <= 220_000, true)
  assert.ok(library.accounts.every(({ listenerId }) => listeners.has(listenerId)))
  assert.ok(library.imports.every(({ accountId, synthetic }) => accounts.has(accountId) && synthetic))
  for (const track of library.tracks) {
    assert.ok(artists.has(track.artistId))
    assert.equal(albums.get(track.albumId)?.artistId, track.artistId)
    assert.equal(recordings.get(track.recordingId)?.artistId, track.artistId)
  }
  let previous = -Infinity
  let missingTracks = 0
  let skips = 0
  let zeroDurations = 0
  for (const observation of library.observations) {
    const account = accounts.get(observation.accountId)
    const batch = imports.get(observation.importId)
    assert.ok(account && batch)
    assert.equal(batch.accountId, account.id)
    assert.ok(observation.atMs >= previous)
    previous = observation.atMs
    assert.equal(observationIds.has(observation.id), false)
    observationIds.add(observation.id)
    if (observation.trackId !== null) {
      const track = trackById.get(observation.trackId)
      assert.ok(track)
      observedArtists.get(account.listenerId)?.add(track.artistId)
    } else {
      missingTracks++
    }
    if (account.provider === 'lastfm') {
      assert.equal(batch.format, 'lastfm-pages')
      assert.equal(observation.kind, 'scrobble')
      assert.equal(observation.timestamp, 'reported')
      assert.equal(observation.duration.kind, 'unknown')
    } else {
      assert.equal(observation.kind, 'playback')
      assert.equal(observation.timestamp, 'end')
      assert.equal(observation.duration.kind, 'observed')
      if (observation.duration.kind === 'observed') {
        assert.ok(Number.isInteger(observation.duration.ms) && observation.duration.ms >= 0)
        if (observation.duration.ms === 0) zeroDurations++
      }
      if (observation.context?.skipped) skips++
      assert.equal(observation.precision, batch.format === 'spotify-standard' ? 'minute' : 'second')
    }
    assert.equal(observation.atMs % (observation.precision === 'minute' ? 60_000 : 1_000), 0)
  }
  assert.ok(missingTracks > 100 && skips > 100 && zeroDurations > 10)
  assert.ok([...observedArtists.values()].every((played) => played.size < library.artists.length))
})

test('coverage follows local midnights and preserves source gaps', () => {
  assert.deepEqual(
    library.coverage.filter(({ accountId }) => accountId === miraSpotify),
    [
      {
        accountId: miraSpotify,
        startMs: Date.parse('2015-01-01T08:00:00Z'),
        endMs: Date.parse('2026-01-01T08:00:00Z'),
        status: 'observed',
      },
    ],
  )
  // Melbourne was still on daylight time at midnight on the day clocks fell back.
  assert.equal(
    library.coverage.find(({ accountId }) => accountId === 'dev-sarin-spotify')?.startMs,
    Date.parse('2018-03-31T13:00:00Z'),
  )
  const miraScrobbles = library.coverage.filter(({ accountId }) => accountId === miraLastfm)
  assert.ok(miraScrobbles[0].endMs < miraScrobbles[1].startMs)
  assert.equal(miraScrobbles[1].status, 'uncertain')
  assert.equal(miraScrobbles[1].endMs, miraScrobbles[2].startMs)
  for (const { atMs, accountId } of library.observations) {
    assert.ok(
      library.coverage.some(
        (window) => window.accountId === accountId && window.startMs <= atMs && atMs < window.endMs,
      ),
    )
  }
})

test('Mira has distinct artist eras and mirrored observations with independent provenance', () => {
  const mirroredStarts = new Set<string>()
  const totals = new Map<string, number>()
  const firstYears = new Map<string, number>()
  const spotify = library.observations.filter(({ accountId }) => accountId === miraSpotify)
  for (const { atMs, accountId, trackId } of library.observations) {
    if (accountId === miraLastfm) mirroredStarts.add(`${atMs}:${trackId}`)
  }
  let matched = 0
  for (const { atMs, duration, trackId } of spotify) {
    if (!trackId) continue
    const track = trackById.get(trackId)
    assert.ok(track)
    totals.set(track.artistId, (totals.get(track.artistId) ?? 0) + 1)
    if (!firstYears.has(track.artistId)) firstYears.set(track.artistId, new Date(atMs).getUTCFullYear())
    if (duration.kind !== 'observed') continue
    const start = Math.floor((atMs - duration.ms) / 1_000) * 1_000
    if (mirroredStarts.has(`${start}:${trackId}`) || mirroredStarts.has(`${start + 1_000}:${trackId}`))
      matched++
  }
  const coreCount = [...totals.values()]
    .sort((a, b) => b - a)
    .slice(0, 8)
    .reduce((total, count) => total + count, 0)
  assert.ok(coreCount / spotify.length > 0.8 && coreCount / spotify.length < 0.9)
  assert.ok(new Set(firstYears.values()).size >= 7)
  assert.ok(matched > 10_000 && matched < spotify.length)
})

test('the same song is heard at bedtime and in daytime, with shared seasonal plays scoped separately', () => {
  const bedtime = library.rules.find(({ category }) => category === 'child')
  assert.ok(bedtime?.trackId && bedtime.startDate && bedtime.endDate && bedtime.minutes)
  assert.equal(bedtime.accountId, miraSpotify)
  assert.equal(bedtime.listenerId, library.listeners[0].id)
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: library.listeners[0].timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const winterRules = library.rules.filter(({ category }) => category === 'shared')
  assert.ok(
    winterRules.every(
      ({ accountId, albumId }) =>
        accountId === miraSpotify && library.albums.some(({ id }) => id === albumId),
    ),
  )
  let night = 0
  let daytime = 0
  let seasonal = 0
  for (const { atMs, accountId, trackId } of library.observations) {
    if (accountId !== miraSpotify || trackId === null) continue
    const albumId = trackById.get(trackId)?.albumId
    if (trackId !== bedtime.trackId && albumId !== winterRules[0]?.albumId) continue
    const [date, time] = local.format(atMs).split(' ')
    if (trackId === bedtime.trackId && bedtime.startDate <= date && date < bedtime.endDate) {
      const [hours, minutes] = time.split(':').map(Number)
      const minute = hours * 60 + minutes
      if (bedtime.minutes[0] <= minute && minute < bedtime.minutes[1]) night++
      if (minute < 18 * 60) daytime++
    }
    for (const rule of winterRules) {
      if (
        rule.albumId === albumId &&
        rule.startDate &&
        rule.endDate &&
        rule.startDate <= date &&
        date < rule.endDate
      )
        seasonal++
    }
  }
  assert.ok(night > 1_000 && daytime > 100 && seasonal > 300)
})
