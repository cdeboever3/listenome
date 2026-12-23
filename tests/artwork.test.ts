import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cachedArtwork, demoArtwork, localArtwork, offline } from '../src/data/artwork.ts'

test('artwork is local, release-specific and absent from the offline provider even on a demo ID collision', () => {
  const albums = Array.from({ length: 10 }, (_, i) => ({ id: 'release-' + i }))
  const provider = demoArtwork(albums)
  const art = provider.lookup('release-0')!
  assert.match(art.image, /^data:image\//)
  assert.equal(art.confidence, 'verified-id')
  assert.equal(art.releaseId, 'release-0')
  assert.ok(art.rights && art.source)
  assert.equal(provider.lookup('release-0'), art)
  assert.equal(provider.lookup('release-8'), undefined)
  assert.equal(offline.lookup('release-0'), undefined)
  for (const overrides of [{ image: 'https://example.org/art' }, { rights: '' }, { source: '' }]) {
    const untrusted = localArtwork(new Map([['release-0', { ...art, ...overrides }]]))
    assert.equal(untrusted.lookup('release-0'), undefined)
  }
})

test('private artwork requires a matched release, approved local image path and attribution', () => {
  const releaseMbid = '12345678-1234-1234-1234-123456789abc'
  const file = 'images/' + releaseMbid + '.jpg'
  const entry = {
    releaseMbid, file, approvedFront: true, matchStatus: 'matched', artworkStatus: 'available', confidence: 'canonical-id',
    attributionUrl: 'https://musicbrainz.org/release/' + releaseMbid + '/cover-art',
  }
  const albums = [{ id: 'fixture' }]
  const provider = cachedArtwork({ version: 1, albums: { fixture: entry, another: entry } }, albums)
  assert.match(provider.lookup('fixture')!.image, /^\/__listenome\/local-artwork\//)
  assert.equal(provider.lookup('fixture')!.releaseId, releaseMbid)
  assert.equal(provider.lookup('another'), undefined)
  assert.equal(cachedArtwork({ version: 2, albums: { fixture: entry } }, albums).lookup('fixture'), undefined)
  for (const override of [
    { file: 'images/../' + releaseMbid + '.jpg' },
    { file: 'https://example.org/image.jpg' },
    { file: file + '\n' },
    { attributionUrl: 'https://example.org/' },
    { releaseMbid: 'mismatch' },
    { confidence: 'uncertain' },
    { approvedFront: false },
    { matchStatus: 'ambiguous' },
    { artworkStatus: 'missing' },
  ]) {
    const untrusted = cachedArtwork({ version: 1, albums: { fixture: { ...entry, ...override } } }, albums)
    assert.equal(untrusted.lookup('fixture'), undefined)
  }
})
