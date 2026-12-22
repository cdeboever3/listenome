import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoArtwork, localArtwork, offline } from '../src/data/artwork.ts'

test('artwork is local, release-specific and absent for private data even on a demo ID collision', () => {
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
