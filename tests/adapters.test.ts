import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import type { Account } from '../src/domain/model.ts'
import { importDocuments } from '../src/ingest/adapters.ts'
import type { InputDocument } from '../src/ingest/contracts.ts'

const spotify: Account = { id: 'sound-account', listenerId: 'fixture-listener', provider: 'spotify' }
const lastfm: Account = { id: 'scrobble-account', listenerId: 'fixture-listener', provider: 'lastfm' }
const standardRow = {
  endTime: '2024-02-29 21:05',
  artistName: ' Sundial Esplanade ',
  trackName: 'Pencil Trails',
  msPlayed: 0,
}
const encoder = new TextEncoder()

function document(location: string, account: Account, data: unknown): InputDocument {
  return { location, account, bytes: encoder.encode(JSON.stringify(data)) }
}

test('Spotify standard imports UTC minute ends and retains valid sparse and repeated rows', async () => {
  const result = await importDocuments([
    document('no-format-in-filename.json', spotify, [
      standardRow,
      { ...standardRow, artistName: ' ', trackName: null, msPlayed: null },
      standardRow,
      { ...standardRow, endTime: '2023-02-29 00:00' },
      { ...standardRow, endTime: '2024-03-01 24:00' },
      { ...standardRow, endTime: '2024-02-29 21:05Z' },
      { ...standardRow, msPlayed: -1 },
      { ...standardRow, msPlayed: 1.25 },
      null,
    ]),
  ])

  assert.equal(result.imports[0].format, 'spotify-standard')
  assert.equal(result.imports[0].synthetic, false)
  assert.deepEqual(result.rejected, { 'invalid-timestamp': 3, 'invalid-duration': 2, 'invalid-row': 1 })
  const [first, sparse, repeated] = result.observations
  assert.equal(first.atMs, Date.UTC(2024, 1, 29, 21, 5))
  assert.equal(first.timestamp, 'end')
  assert.equal(first.precision, 'minute')
  assert.equal(first.kind, 'playback')
  assert.equal(first.original?.timestamp, standardRow.endTime)
  assert.equal(first.original?.artist, standardRow.artistName)
  assert.equal(first.original?.title, standardRow.trackName)
  assert.equal(first.original?.spotifyUri, undefined)
  assert.equal(first.trackId, null)
  assert.deepEqual(first.duration, { kind: 'observed', ms: 0 })
  assert.deepEqual(sparse.duration, { kind: 'unknown' })
  assert.equal(sparse.original?.artist, undefined)
  assert.equal(sparse.original?.title, undefined)
  assert.equal(sparse.original?.media, 'unknown')
  assert.equal(repeated.atMs, first.atMs)
  assert.notEqual(repeated.id, first.id)
  assert.notEqual(repeated.locator, first.locator)
  assert.equal(result.duplicateRows, 0)
})

test('Spotify extended keeps listening context, distinguishes episodes and discards sensitive fields', async () => {
  const music = {
    ts: '2024-02-29T21:05:36.023Z',
    ms_played: 9237,
    master_metadata_track_name: 'Pencil Trails',
    master_metadata_album_artist_name: 'Sundial Esplanade',
    master_metadata_album_album_name: 'Moss Notes',
    spotify_track_uri: 'spotify:track:1vHgpxA34CkjV8F12CZY63',
    ip_addr: '192.0.2.49',
    username: 'example-private-account',
    conn_country: 'example-private-precise-location',
    user_agent: 'example-private-agent',
    platform: 'Android OS 10 (example-private-device)',
    shuffle: true,
    skipped: false,
    reason_start: 'clickrow',
    reason_end: 'trackdone',
  }
  const result = await importDocuments([
    document('stream-data.json', spotify, [
      music,
      {
        ...music,
        ts: '2024-03-01T01:05:36+00:00',
        episode_name: 'The chalk lands',
        episode_show_name: 'Dusting the windowsill',
        spotify_episode_uri: 'spotify:episode:01LMK1f3pS2u2YYPpNQ5tG',
      },
      {
        ts: '2024-03-01T00:00:00Z',
        ms_played: null,
        master_metadata_track_name: '  ',
        platform: 'example-private-platform',
        reason_end: 'example-private-reason',
        skipped: true,
      },
      { ...music, ts: '2024-06-31T10:15:00Z' },
      { ...music, ts: '2024-06-30T10:15:00' },
      { ...music, ms_played: '9237' },
      { ts: '2024-06-30T10:15:00Z', username: 'example-private-unrelated' },
      standardRow,
    ]),
  ])

  assert.equal(result.imports[0].format, 'spotify-extended')
  assert.deepEqual(result.rejected, { 'invalid-timestamp': 2, 'invalid-duration': 1, 'invalid-row': 2 })
  const [song, episode, unknown] = result.observations
  assert.equal(song.atMs, Date.UTC(2024, 1, 29, 21, 5, 36, 23))
  assert.equal(song.precision, 'second')
  assert.deepEqual(song.duration, { kind: 'observed', ms: 9237 })
  assert.deepEqual(song.original, {
    timestamp: music.ts,
    title: music.master_metadata_track_name,
    artist: music.master_metadata_album_artist_name,
    album: music.master_metadata_album_album_name,
    spotifyUri: music.spotify_track_uri,
    media: 'music',
  })
  assert.deepEqual(song.context, {
    platform: 'android',
    shuffle: true,
    skipped: false,
    startReason: 'clickrow',
    endReason: 'trackdone',
  })
  assert.equal(episode.original?.media, 'episode')
  assert.equal(episode.original?.title, 'The chalk lands')
  assert.equal(episode.original?.episodeShow, 'Dusting the windowsill')
  assert.equal(episode.original?.spotifyUri, 'spotify:episode:01LMK1f3pS2u2YYPpNQ5tG')
  assert.equal(episode.original?.artist, undefined)
  assert.equal(episode.original?.album, undefined)
  assert.equal(episode.trackId, null)
  assert.equal(unknown.original?.media, 'unknown')
  assert.deepEqual(unknown.duration, { kind: 'unknown' })
  assert.equal(unknown.context?.platform, 'other')
  assert.equal(unknown.context?.endReason, undefined)
  assert.equal(unknown.context?.skipped, true)
  assert.doesNotMatch(JSON.stringify(result), /example-private-|192\.0\.2\.49/)
})

test('Last.fm traverses nested pages and preserves source evidence without pagination fields', async () => {
  const row = {
    date: { uts: '1709251200', '#text': '1 Mar 2024, 00:00' },
    name: 'Paper Sundial',
    artist: { '#text': 'Suspended Rulers', mbid: '11111111-2222-4333-8444-555555555555' },
    album: { '#text': '', mbid: '   ' },
    mbid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    url: 'https://example.test/private-fixture',
    image: [{ '#text': 'https://example.test/private-fixture-image' }],
  }
  const result = await importDocuments([
    document('pages.json', lastfm, {
      'private-fixture-wrapper': [
        {
          recenttracks: {
            track: [row, { ...row, date: undefined, '@attr': { nowplaying: 'true' } }],
            '@attr': { user: 'private-fixture-user', track: [row] },
          },
        },
        [
          {
            nested: {
              track: [
                { ...row, date: { uts: '1709251201' } },
                { ...row, date: { uts: '1709251200.5' } },
                { ...row, date: { uts: 1709251200 } },
                { ...row, date: { uts: '1709251200\n' } },
                { ...row, date: { uts: '8640000000001' } },
                { ...row, date: { uts: '1709251200000' } },
                { ...row, date: { uts: '-1' } },
                { ...row, date: {} },
                { ...row, '@attr': { nowplaying: true } },
              ],
            },
          },
        ],
      ],
    }),
  ])

  assert.equal(result.imports[0].format, 'lastfm-pages')
  assert.deepEqual(result.rejected, { 'now-playing': 2, 'invalid-timestamp': 7 })
  const [first, second] = result.observations
  assert.equal(result.observations.length, 2)
  assert.equal(first.kind, 'scrobble')
  assert.equal(first.timestamp, 'reported')
  assert.equal(first.precision, 'second')
  assert.equal(first.atMs, Date.UTC(2024, 2, 1))
  assert.equal(second.atMs - first.atMs, 1_000)
  assert.equal(first.locator, 'page/0/track/0')
  assert.equal(second.locator, 'page/1/track/0')
  assert.deepEqual(first.duration, { kind: 'unknown' })
  assert.deepEqual(first.context, { reportedDateText: row.date['#text'] })
  assert.equal(first.original?.timestamp, row.date.uts)
  assert.equal(first.original?.artist, row.artist['#text'])
  assert.equal(first.original?.artistMbid, row.artist.mbid)
  assert.equal(first.original?.album, undefined)
  assert.equal(first.original?.albumMbid, undefined)
  assert.equal(first.original?.recordingMbid, row.mbid)
  assert.equal(first.original?.title, row.name)
  assert.doesNotMatch(JSON.stringify(result), /private-fixture/)
})

test('ignored and malformed documents emit aggregate-only diagnostics', async () => {
  const result = await importDocuments([
    document('private-fixture-unrelated', spotify, [
      { username: 'private-fixture-user', ts: '2024-01-01T00:00:00Z' },
    ]),
    document('private-fixture-wrong-provider', lastfm, [standardRow]),
    document('private-fixture-track-container', lastfm, { track: ['private-fixture'] }),
    { location: 'private-fixture-malformed', account: spotify, bytes: encoder.encode('{"private-fixture":') },
    { location: 'private-fixture-invalid-utf8', account: spotify, bytes: Uint8Array.of(0xff) },
  ])

  assert.deepEqual(result, {
    imports: [],
    observations: [],
    ignoredFiles: 3,
    rejected: { 'invalid-json': 2 },
    duplicateFiles: 0,
    duplicateRows: 0,
  })
})

test('file fingerprints and observations are stable, with byte dedupe limited to an account', async () => {
  const secondAccount = { ...spotify, id: 'second-account' }
  const first = document('one/stream.json', spotify, [standardRow, standardRow, null])
  const archiveEntry = { ...first, location: 'archive.zip!/stream.json' }
  const otherAccount = { ...first, location: 'two/stream.json', account: secondAccount }
  const reformatted = {
    ...first,
    bytes: encoder.encode(JSON.stringify([standardRow, standardRow, null], null, 2)),
  }

  async function* files() {
    yield first
    yield archiveEntry
    yield archiveEntry
    yield otherAccount
    yield reformatted
  }

  const result = await importDocuments(files())
  assert.deepEqual(result.rejected, { 'invalid-row': 3 })
  assert.equal(result.duplicateFiles, 2)
  assert.equal(result.duplicateRows, 4)
  assert.equal(result.imports.length, 3)
  assert.equal(result.observations.length, 6)
  assert.equal(new Set(result.observations.map(({ id }) => id)).size, 6)
  const [original, separateAccount, separateContent] = result.imports
  assert.deepEqual(original.locations, [first.location, archiveEntry.location])
  assert.equal(original.fingerprint, createHash('sha256').update(first.bytes).digest('hex'))
  assert.equal(original.fingerprint, separateAccount.fingerprint)
  assert.notEqual(original.id, separateAccount.id)
  assert.notEqual(original.fingerprint, separateContent.fingerprint)
  const reimport = await importDocuments([archiveEntry, first])
  assert.equal(reimport.imports[0].id, original.id)
  assert.deepEqual(reimport.observations, result.observations.slice(0, 2))
})
