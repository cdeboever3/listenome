import assert from 'node:assert/strict'
import test from 'node:test'
import { artworkFetcher, cachedRecord, enrichAlbum, priorityAlbums, ProviderCooldown } from '../scripts/artwork-enrichment.ts'

const release = 'e95dfc91-ed85-47b3-a870-6844dbdc39fa'
const group = '75d59708-347a-4129-8e9b-c60cccd61621'
const identity = { title: 'A "Sonic" Album', artist: 'The Fixture Band' }
const exact = { id: group, title: identity.title, score: 100, 'artist-credit': [{ artist: { name: identity.artist } }] }
const noWrite = async () => { throw Error('unexpected image write') }

test('ranks unique canonical albums by qualifying event count', () => {
  const history = {
    albums: [
      { id: 'album-b', name: 'B', artistId: 'artist' },
      { id: 'album-a', name: 'A', artistId: 'artist', identifiers: { musicbrainz: release } },
    ],
    artists: [{ id: 'artist', name: identity.artist }],
    tracks: [
      { id: 'a', albumId: 'album-a' }, { id: 'a2', albumId: 'album-a' }, { id: 'b', albumId: 'album-b' },
    ],
    events: [
      { trackId: 'a', qualifies: true }, { trackId: 'b', qualifies: true },
      { trackId: 'a2', qualifies: true }, { trackId: 'b', qualifies: false },
    ],
  }
  const sorted = priorityAlbums(history)
  assert.deepEqual(sorted.map(({ id, count }) => [id, count]), [['album-a', 2], ['album-b', 1]])
  assert.equal(sorted[0].identity.release, release)
})

test('known release bypasses text search and caches the provenance of approved thumbnail', async () => {
  const urls: string[] = []
  const request = async (url: URL) => {
    urls.push(url.href)
    if (urls.length === 1) return Response.json({ ...exact, id: release })
    if (urls.length === 2) return Response.json({
      release: 'https://musicbrainz.org/release/' + release,
      images: [
        { approved: false, front: true, thumbnails: { '250': 'https://coverartarchive.org/unapproved.jpg' } },
        { approved: true, front: true, thumbnails: { '250': 'https://coverartarchive.org/approved.jpg' } },
      ],
    })
    return new Response(Buffer.from([255, 216, 255, 217]), { headers: { 'Content-Type': 'image/jpeg' } })
  }
  const files: string[] = []
  const confirmed = { ...identity, release }
  const result = await enrichAlbum(confirmed, request, async file => { files.push(file) })
  assert.deepEqual(urls, ['https://musicbrainz.org/ws/2/release/' + release + '?inc=artist-credits&fmt=json',
    'https://coverartarchive.org/release/' + release, 'https://coverartarchive.org/approved.jpg'])
  assert.equal(result.confidence, 'canonical-id')
  assert.equal(result.artworkStatus, 'available')
  assert.equal(result.attributionUrl, 'https://musicbrainz.org/release/' + release + '/cover-art')
  assert.deepEqual(files, ['images/' + release + '.jpg'])
  assert.equal(cachedRecord(confirmed, result), result)
  assert.equal(cachedRecord({ ...confirmed, title: 'Changed' }, result), undefined)
})

test('requires exact artist and album credit and separates matched albums with missing art', async () => {
  const urls: URL[] = []
  const result = await enrichAlbum(identity, async url => {
    urls.push(url)
    if (urls.length === 1) return Response.json({ count: 1, 'release-groups': [exact] })
    return new Response(null, { status: 404 })
  }, noWrite)
  assert.deepEqual([...urls[0].searchParams.keys()], ['query', 'fmt', 'limit'])
  const query = urls[0].searchParams.get('query')!
  assert.ok(query.includes('A \\"Sonic\\" Album'))
  assert.ok(query.includes(identity.artist))
  assert.equal(result.confidence, 'exact-title-and-credit')
  assert.equal(result.matchStatus, 'matched')
  assert.equal(result.artworkStatus, 'missing')
  assert.equal(urls[1].pathname, '/release-group/' + group)
})

test('declines ambiguity, truncated search results and weak credit', async () => {
  const cases = [
    { count: 2, groups: [exact, { ...exact, id: release }], status: 'ambiguous' },
    { count: 40, groups: [exact], status: 'ambiguous' },
    { count: 1, groups: [{ ...exact, 'artist-credit': [{ name: 'Other Artist' }] }], status: 'unresolved' },
    { count: 1, groups: [{ ...exact, score: 89 }], status: 'unresolved' },
  ]
  for (const candidate of cases) {
    let requests = 0
    const result = await enrichAlbum(identity, async () => {
      requests++
      return Response.json({ count: candidate.count, 'release-groups': candidate.groups })
    }, noWrite)
    assert.equal(requests, 1)
    assert.equal(result.matchStatus, candidate.status)
    assert.equal(result.artworkStatus, 'unchecked')
  }
})

test('retries rate limiting, waits for retry-after, and rejects unrelated redirects', async () => {
  const waits: number[] = []
  let attempts = 0
  const request = artworkFetcher('Listenome test', async (_url, init) => {
    assert.equal((init?.headers as Record<string, string>)['User-Agent'], 'Listenome test')
    assert.equal(init?.redirect, 'manual')
    if (++attempts === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
    return new Response(null, { status: 302, headers: { Location: 'https://example.test/' } })
  }, (async (ms: number) => { waits.push(ms) }) as typeof import('node:timers/promises').setTimeout)
  await assert.rejects(request(new URL('https://musicbrainz.org/ws/2/release-group'), 'application/json'), /Invalid provider location/)
  assert.equal(attempts, 2)
  assert.ok(waits.some(ms => ms >= 1900))
})

test('transient cover fetch failure preserves the established match', async () => {
  const result = await enrichAlbum({ ...identity, release }, async url => {
    if (url.hostname === 'musicbrainz.org') return Response.json({ ...exact, id: release })
    throw Error('provider unavailable')
  }, noWrite)
  assert.equal(result.matchStatus, 'matched')
  assert.equal(result.artworkStatus, 'unchecked')
  assert.equal(result.reason, 'provider-error')
})

test('leaves placeholder albums without a release ID unresolved without querying', async () => {
  let requests = 0
  const result = await enrichAlbum({ ...identity, title: 'Unknown album' }, async () => {
    requests++
    return Response.json({})
  }, noWrite)
  assert.equal(requests, 0)
  assert.equal(result.reason, 'missing-identity')
})

test('defers the batch when the provider requests a long cooldown', async () => {
  let attempts = 0
  const request = artworkFetcher('Listenome test', async () => {
    attempts++
    return new Response(null, { status: 503, headers: { 'Retry-After': '120' } })
  })
  await assert.rejects(enrichAlbum(identity, request, noWrite), ProviderCooldown)
  assert.equal(attempts, 1)
})

test('even a canonical release must agree with the title and artist before requesting art', async () => {
  for (const response of [{ ...exact, id: release, title: 'Another edition' }, { ...exact, id: release }]) {
    const seen: string[] = []
    const result = await enrichAlbum({ ...identity, release, artistMbid: group }, async url => {
      seen.push(url.hostname)
      return Response.json(response)
    }, noWrite)
    assert.deepEqual(seen, ['musicbrainz.org'])
    assert.equal(result.matchStatus, 'unresolved')
  }
})

test('artist MBID replaces the credit in a text search and archive provenance reaches the browser', async () => {
  const { cachedArtwork } = await import('../src/data/artwork.ts')
  const result = await enrichAlbum({ ...identity, artistMbid: release }, async url => {
    if (url.hostname === 'musicbrainz.org') {
      const query = url.searchParams.get('query')!
      assert.ok(query.includes('arid:' + release) && !query.includes(identity.artist))
      return Response.json({ count: 1, 'release-groups': [
        { ...exact, score: '100', 'artist-credit': [{ artist: { id: release } }] },
      ] })
    }
    if (url.pathname === '/release-group/' + group) return Response.json({
      release: 'https://musicbrainz.org/release/' + release,
      images: [{ approved: true, front: true, thumbnails: { '250': 'https://coverartarchive.org/front.jpg' } }],
    })
    return new Response(Buffer.from([255, 216, 255, 217]), { headers: { 'Content-Type': 'image/jpeg' } })
  }, async () => {})
  const art = cachedArtwork({ version: 1, albums: { fixture: result } }, [{ id: 'fixture' }]).lookup('fixture')
  assert.equal(art?.confidence, 'exact-title-and-credit')
  assert.equal(art?.releaseId, release)
})

test('offline plan, explicit mock run and repeat use only a private sibling cache', async t => {
  const { mkdir, mkdtemp, writeFile, readFile, readdir, rm } = await import('node:fs/promises')
  const { join, resolve } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { gzipSync } = await import('node:zlib')
  const { execFileSync } = await import('node:child_process')
  const root = await mkdtemp(join(tmpdir(), 'listenome-art-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'app')
  const dir = join(root, 'listenome-private')
  await mkdir(cwd)
  await mkdir(dir)
  await writeFile(join(dir, 'history.listenome.gz'), gzipSync(JSON.stringify({
    version: 2, listeners: [{ id: 'private-listener', timeZone: 'UTC' }],
    accounts: [{ id: 'private-account', listenerId: 'private-listener' }],
    imports: [{ id: 'import-fiction', accountId: 'private-account' }],
    artists: [{ id: 'artist', name: identity.artist }],
    albums: [{ id: 'album', artistId: 'artist', name: identity.title, identifiers: { musicbrainz: release } }],
    tracks: [{ id: 'track', albumId: 'album' }],
    rows: [[1700000000000, 0, 1000, '', true, 'unknown', ['0:1'], []]],
  })))
  const mock = join(cwd, 'mock.mjs')
  await writeFile(mock, `
    const urls = []
    globalThis.fetch = async url => {
      urls.push(url.href)
      if (urls.length === 1) return Response.json(${JSON.stringify({ ...exact, id: release })})
      return new Response(null, {status: 404})
    }
    process.on('exit', () => {
      const expected = process.argv.includes('--online') && process.env.FIRST === 'yes'
        ? ['https://musicbrainz.org/ws/2/release/${release}?inc=artist-credits&fmt=json', 'https://coverartarchive.org/release/${release}']
        : []
      if (JSON.stringify(urls) !== JSON.stringify(expected)) process.exitCode = 10
    })
  `)
  function run(args: string[], first = false) {
    const stdout = execFileSync(process.execPath, ['--import', mock, resolve('scripts/enrich-artwork.ts'), ...args],
      { cwd, encoding: 'utf8', env: { ...process.env, FIRST: first ? 'yes' : 'no' } })
    assert.ok(!stdout.includes(identity.artist) && !stdout.includes(release))
    return JSON.parse(stdout)
  }
  assert.equal(run([]).planned, 1)
  assert.deepEqual(await readdir(dir), ['history.listenome.gz'])
  assert.equal(run(['--preview']).planned, 1)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'artwork-preview.json'), 'utf8')), [{ ...identity, release }])
  const batch = run(['--online'], true)
  assert.equal(batch.coverage.matched, 1)
  assert.equal(batch.artwork.missing, 1)
  assert.equal(run(['--online']).planned, 0)
  assert.equal(run(['--refresh']).planned, 1)
})
