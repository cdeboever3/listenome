import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { importDocuments } from '../src/ingest/adapters.ts'
import { resolveCatalog } from '../src/ingest/identity.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { diagnostics } from '../scripts/diagnose.ts'
import { analyze } from '../src/analytics/report.ts'
import { initialQuery } from '../src/app/query.ts'
import { snapshot, restore, openLocal } from '../src/data/snapshot.ts'
import type { Account } from '../src/domain/model.ts'

const accounts: Account[] = [
  { id: 'sp', provider: 'spotify', listenerId: 'a' },
  { id: 'lf', provider: 'lastfm', listenerId: 'a' },
]
const documents = [
  {
    location: 'fixture-source-A',
    account: accounts[0],
    bytes: Buffer.from(
      JSON.stringify([
        { endTime: '2024-01-01 00:03', msPlayed: 180000, artistName: 'Sample', trackName: 'Fixture' },
      ]),
    ),
  },
  {
    location: 'fixture-source-B',
    account: accounts[1],
    bytes: Buffer.from(
      JSON.stringify([
        {
          track: [
            { artist: { '#text': 'Sample' }, name: 'Fixture', date: { uts: '1704067200' } },
            { artist: { '#text': 'Sample' }, name: 'Fixture', date: { uts: '1672531200' } },
          ],
        },
      ]),
    ),
  },
]
test('compressed projection preserves canonical analytics, source links and cross-service boundaries', async () => {
  const imported = await importDocuments(documents)
  const resolved = resolveCatalog(imported.observations, 'a')
  const { history } = reconcile({
    ...resolved,
    accounts,
    imports: imported.imports,
    coverage: [],
    rules: [],
    listeners: [{ id: 'a', name: 'Sample', timeZone: 'UTC' }],
  })
  const projection = snapshot(history)
  const blob = JSON.stringify(projection)
  assert.ok(!blob.includes('fixture-source-'))
  const file = new File([Uint8Array.from(gzipSync(blob))], 'history.listenome.gz')
  const loaded = await openLocal(file)
  const query = initialQuery(loaded)
  assert.equal(query.startDate, '2022-12-01')
  assert.equal(query.endDate, '2024-01-01')
  const { getArtistProfile: loadedProfile, getAlbumProfile: loadedAlbum, getTrackProfile: loadedTrack, ...loadedReport } =
    analyze(loaded, query)
  const { getArtistProfile: originalProfile, getAlbumProfile: originalAlbum, getTrackProfile: originalTrack, ...originalReport } =
    analyze(history, query)
  assert.deepEqual(loadedReport, originalReport)
  for (const artist of history.artists) {
    assert.deepEqual(loadedProfile(artist.id), originalProfile(artist.id))
  }
  for (const album of history.albums) {
    assert.deepEqual(loadedAlbum(album.id), originalAlbum(album.id))
  }
  for (const track of history.tracks) {
    assert.deepEqual(loadedTrack(track.id), originalTrack(track.id))
  }
  assert.equal(loaded.events.length, 2)
  assert.deepEqual(
    loaded.events.map((e) => [e.id, e.observationIds]),
    history.events.map((e) => [e.id, e.observationIds]),
  )
  assert.deepEqual(loaded.events[1].accountIds, ['sp', 'lf'])
  assert.equal(analyze(loaded, query).rawCount, 3)
  assert.equal(analyze(loaded, query).unknownDurationCount, 1)
  assert.equal(analyze(loaded, query).months[1].coverage, 'unknown')
  assert.throws(() => restore({ ...projection, version: 0 }))
  assert.throws(() => restore({ ...projection, accounts: [] }))
  await assert.rejects(openLocal(new File(['bad'], 'bad.gz')))
})

test('a standalone scrobble account imports with unavailable hours and no inferred overlap', async () => {
  const imported = await importDocuments([documents[1]])
  const resolved = resolveCatalog(imported.observations, 'a')
  const { history, candidates } = reconcile({
    ...resolved,
    accounts: [accounts[1]],
    imports: imported.imports,
    coverage: [],
    rules: [],
    listeners: [{ id: 'a', name: 'Sample', timeZone: 'UTC' }],
  })
  const stats = diagnostics(history, resolved.observations, candidates)
  assert.equal(stats.inBoth, null)
  assert.equal(stats.plays, 2)
  assert.equal(stats.unknown, 2)
  assert.equal(analyze(history, { ...initialQuery(history), metric: 'duration' }).total, null)
})
