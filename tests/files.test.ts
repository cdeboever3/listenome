import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { zipSync } from 'fflate'
import { discover, documents, validateMapping, type Mapping } from '../scripts/files.ts'
import { importDocuments } from '../src/ingest/adapters.ts'

function fixtureRoot(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'listenome-files-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function writeFixture(root: string, location: string, bytes: Uint8Array): void {
  const path = join(root, location)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}

function json(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}

function linkFixtureAccounts(mapping: Mapping): Mapping {
  const listenerId = mapping.listeners[0].id
  return {
    listeners: [mapping.listeners[0]],
    accounts: mapping.accounts
      .filter((account) => account.directory.endsWith('/shared-folder-name'))
      .map((account) => ({ ...account, listenerId })),
  }
}

test('discovery proposes one listener per source directory until accounts are explicitly linked', (t) => {
  const root = fixtureRoot(t)
  for (const directory of [
    'spotify/unmapped',
    'spotify/shared-folder-name',
    'lastfm/shared-folder-name',
    'lastfm/.hidden',
    'unrecognized-provider/shared-folder-name',
  ]) {
    mkdirSync(join(root, directory), { recursive: true })
  }
  writeFixture(root, 'spotify/standalone.json', json([]))

  const proposal = discover(root)
  assert.deepEqual(
    proposal.accounts.map((account) => account.directory),
    ['spotify/shared-folder-name', 'spotify/unmapped', 'lastfm/shared-folder-name'],
  )
  assert.equal(proposal.listeners.length, 3)
  assert.equal(new Set(proposal.accounts.map((account) => account.listenerId)).size, 3)
  assert.deepEqual(
    proposal.listeners.map((listener) => [listener.name, listener.timeZone]),
    [
      ['Listener 1', 'America/Los_Angeles'],
      ['Listener 2', 'America/Los_Angeles'],
      ['Listener 3', 'America/Los_Angeles'],
    ],
  )
  assert.deepEqual(discover(root), proposal)
  assert.equal(validateMapping(root, proposal), 0)

  const linked = linkFixtureAccounts(proposal)
  assert.deepEqual(
    linked.accounts.map((account) => account.provider),
    ['spotify', 'lastfm'],
  )
  assert.equal(new Set(linked.accounts.map((account) => account.listenerId)).size, 1)
  assert.equal(new Set(linked.accounts.map((account) => account.id)).size, 2)
  assert.equal(validateMapping(root, linked), 1)
})

test('account mapping checks duplicate identifiers, directory assignments, time zones and path traversal', (t) => {
  const root = fixtureRoot(t)
  mkdirSync(join(root, 'spotify/shared-folder-name'), { recursive: true })
  mkdirSync(join(root, 'lastfm/shared-folder-name'), { recursive: true })
  const proposal = discover(root)
  const [first, second] = proposal.accounts
  const [listener] = proposal.listeners

  assert.throws(
    () =>
      validateMapping(root, {
        ...proposal,
        listeners: [...proposal.listeners, listener],
      }),
    /Invalid listener/,
  )
  assert.throws(
    () =>
      validateMapping(root, {
        ...proposal,
        listeners: [{ ...listener, timeZone: 'Invalid/FixtureZone' }, proposal.listeners[1]],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      validateMapping(root, {
        ...proposal,
        accounts: [first, { ...second, id: first.id }],
      }),
    /Invalid account/,
  )
  assert.throws(
    () =>
      validateMapping(root, {
        ...proposal,
        accounts: [...proposal.accounts, { ...first, id: 'duplicate-directory-account' }],
      }),
    /Invalid account/,
  )

  const traversal = {
    ...proposal,
    accounts: [{ ...first, directory: 'spotify/../lastfm/shared-folder-name' }, second],
  }
  assert.throws(() => validateMapping(root, traversal), /Invalid account/)
  assert.throws(() => documents(root, traversal).next(), /Invalid account/)
})

test('source documents import nested archive members, extracted copies and a ZIP-only listen', async (t) => {
  const root = fixtureRoot(t)
  const spotifyCopy = json([
    {
      endTime: '2024-07-01 12:34',
      artistName: 'Parchment Keys',
      trackName: 'Atrium',
      msPlayed: 120_000,
    },
  ])
  const spotifyZipOnly = json([
    {
      ts: '2024-07-01T13:00:00Z',
      ms_played: 180_000,
      master_metadata_track_name: 'Folded Paper',
      master_metadata_album_artist_name: 'Parchment Keys',
      master_metadata_album_album_name: 'Ink Layers',
      spotify_track_uri: 'spotify:track:1vHgpxA34CkjV8F12CZY63',
    },
  ])
  const lastfmPage = json({
    recenttracks: {
      track: [
        {
          date: { uts: '1719835200' },
          name: 'Calligraphy',
          artist: { '#text': 'Parchment Keys' },
        },
      ],
    },
  })
  const extracted = 'spotify/shared-folder-name/extracted/StreamingHistory0.json'
  const spotifyArchive = 'spotify/shared-folder-name/downloads/export.zip'
  const lastfmArchive = 'lastfm/shared-folder-name/export.zip'
  const irrelevantJson = json({ username: 'fabricated-ignored-value' })
  writeFixture(root, extracted, spotifyCopy)
  writeFixture(root, 'spotify/shared-folder-name/extracted/YourLibrary.json', irrelevantJson)
  writeFixture(
    root,
    spotifyArchive,
    zipSync({
      'account-data': {
        history: { 'StreamingHistory0.json': spotifyCopy },
        'YourLibrary.json': irrelevantJson,
      },
      'extended-history': { 'Streaming_History_Audio_2024.json': spotifyZipOnly },
      __MACOSX: { 'StreamingHistory0.json': spotifyCopy },
    }),
  )
  writeFixture(
    root,
    lastfmArchive,
    zipSync({ pages: { '001.json': lastfmPage, 'README.txt': irrelevantJson } }),
  )

  const mapping = linkFixtureAccounts(discover(root))
  const sources = [...documents(root, mapping)]
  const archivedCopy = `${spotifyArchive}!account-data/history/StreamingHistory0.json`
  const archivedExtended = `${spotifyArchive}!extended-history/Streaming_History_Audio_2024.json`
  const archivedPage = `${lastfmArchive}!pages/001.json`
  assert.deepEqual(
    sources.map((source) => source.location).sort(),
    [extracted, archivedCopy, archivedExtended, archivedPage].sort(),
  )
  assert.equal(new Set(sources.map((source) => source.account.listenerId)).size, 1)

  const result = await importDocuments(documents(root, mapping))
  assert.deepEqual(result.rejected, {})
  assert.equal(result.ignoredFiles, 0)
  assert.equal(result.duplicateFiles, 1)
  assert.equal(result.duplicateRows, 1)
  assert.equal(result.observations.length, 3)
  const standard = result.imports.find((batch) => batch.format === 'spotify-standard')
  const extended = result.imports.find((batch) => batch.format === 'spotify-extended')
  const scrobbles = result.imports.find((batch) => batch.format === 'lastfm-pages')
  assert.ok(standard && extended && scrobbles)
  assert.deepEqual([...(standard.locations ?? [])].sort(), [extracted, archivedCopy].sort())
  assert.deepEqual(extended.locations, [archivedExtended])
  assert.deepEqual(scrobbles.locations, [archivedPage])
  assert.equal(standard.accountId, extended.accountId)
  assert.notEqual(standard.accountId, scrobbles.accountId)
  assert.deepEqual(result.observations.map((observation) => observation.original?.title).sort(), [
    'Atrium',
    'Calligraphy',
    'Folded Paper',
  ])
  assert.equal(
    result.observations.find((observation) => observation.importId === extended.id)?.original?.title,
    'Folded Paper',
  )
})
