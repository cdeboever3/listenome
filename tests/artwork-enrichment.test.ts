import assert from 'node:assert/strict'
import test from 'node:test'
import type { ArtworkRecord } from '../scripts/artwork-enrichment.ts'
import { artworkFetcher, cachedRecord, enrichAlbum, priorityAlbums, ProviderCooldown, representativeArtworkPolicy, reuseReleaseGroupCover } from '../scripts/artwork-enrichment.ts'

const release = 'e95dfc91-ed85-47b3-a870-6844dbdc39fa'
const group = '75d59708-347a-4129-8e9b-c60cccd61621'
const identity = { title: 'A "Sonic" Album', artist: 'The Fixture Band' }
const exact = { id: group, title: identity.title, score: 100, 'artist-credit': [{ artist: { name: identity.artist } }] }
const releaseRow = { ...exact, id: release, status: 'Official' }
const jpeg = () => new Response(Buffer.from([255, 216, 255, 217]), { headers: { 'Content-Type': 'image/jpeg' } })
const cover = (name: string, fields: object = {}) => ({
  approved: true, front: true, types: ['Front'], thumbnails: { '250': 'https://coverartarchive.org/' + name + '.jpg' },
  ...fields,
})
const listing = (source: string, images: ReturnType<typeof cover>[]) =>
  Response.json({ release: 'https://musicbrainz.org/release/' + source, images })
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
    if (urls.length === 1) return Response.json(releaseRow)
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
  assert.deepEqual(urls, ['https://musicbrainz.org/ws/2/release/' + release + '?inc=artist-credits+release-groups&fmt=json',
    'https://coverartarchive.org/release/' + release, 'https://coverartarchive.org/approved.jpg'])
  assert.equal(result.confidence, 'canonical-id')
  assert.equal(result.artworkStatus, 'available')
  assert.equal(result.attributionUrl, 'https://musicbrainz.org/release/' + release + '/cover-art')
  assert.equal(files.length, 1)
  assert.match(files[0], new RegExp('^images/' + release + '-[0-9a-f]{16}\\.jpg$'))
  assert.equal(result.artworkReleaseMbid, release)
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
    if (url.hostname === 'musicbrainz.org') return Response.json(releaseRow)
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
    if (url.pathname === '/ws/2/release/' + release) {
      return Response.json({ ...releaseRow, 'release-group': { id: group } })
    }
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
  assert.equal(result.releaseMbid, undefined)
  assert.equal(result.artworkReleaseMbid, release)
  assert.equal(result.releaseGroupMbid, group)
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
    version: 2, listeners: [{ id: 'private-listener', timeZone: 'UTC' }, { id: 'another-listener', timeZone: 'UTC' }],
    accounts: [{ id: 'private-account', listenerId: 'private-listener' }, { id: 'another-account', listenerId: 'another-listener' }],
    imports: [{ id: 'import-fiction', accountId: 'private-account' }, { id: 'import-another', accountId: 'another-account' }],
    artists: [{ id: 'artist', name: identity.artist }],
    albums: [
      { id: 'album', artistId: 'artist', name: identity.title, identifiers: { musicbrainz: release } },
      { id: 'text-only', artistId: 'artist', name: 'Text match' },
      { id: 'another-album', artistId: 'artist', name: 'Another album', identifiers: { musicbrainz: group } },
    ],
    tracks: [{ id: 'track', albumId: 'album' }, { id: 'text', albumId: 'text-only' }, { id: 'another', albumId: 'another-album' }],
    rows: [
      [1700000000000, 0, 1000, '', true, 'unknown', ['0:1'], []],
      [1700000001000, 1, 1000, '', true, 'unknown', ['0:2'], []],
      [1700000002000, 2, 1000, '', true, 'unknown', ['1:1'], []],
    ],
  })))
  const mock = join(cwd, 'mock.mjs')
  await writeFile(mock, `
    const urls = []
    globalThis.fetch = async url => {
      urls.push(url.href)
      if (urls.length === 1) return Response.json(${JSON.stringify(releaseRow)})
      return new Response(null, {status: 404})
    }
    process.on('exit', () => {
      const expected = process.argv.includes('--online') && process.env.FIRST === 'yes'
        ? ['https://musicbrainz.org/ws/2/release/${release}?inc=artist-credits+release-groups&fmt=json', 'https://coverartarchive.org/release/${release}']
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
  const scope = ['--listener', '1', '--release-ids-only']
  assert.equal(run([]).planned, 3)
  assert.equal(run(['--listener', '1']).planned, 2)
  assert.equal(run(scope).planned, 1)
  assert.deepEqual(await readdir(dir), ['history.listenome.gz'])
  assert.equal(run([...scope, '--preview']).planned, 1)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'artwork-preview.json'), 'utf8')), [{ ...identity, release }])
  const batch = run([...scope, '--online'], true)
  assert.equal(batch.coverage.matched, 1)
  assert.equal(batch.artwork.missing, 1)
  assert.equal(run([...scope, '--online']).planned, 0)
  assert.equal(run([...scope, '--refresh']).planned, 1)
  assert.equal(run([...scope, '--refresh-artwork']).planned, 0)
  assert.equal(run([...scope, '--refresh-artwork', '--refresh']).planned, 1)
})


test('In Rainbows refresh preserves the promo edition identity and chooses the representative album cover', async () => {
  const album = { title: 'In Rainbows', artist: 'Radiohead', release }
  const inRainbowsGroup = '6e335887-60ba-38f0-95af-fae7774336bf'
  const official = 'e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45'
  const legacy: ArtworkRecord = {
    identity: album, matchStatus: 'matched', confidence: 'canonical-id', releaseMbid: release,
    artworkStatus: 'available', file: 'images/' + release + '.jpg', checkedAt: '2026-12-23T12:00:00Z',
  }
  const paths: string[] = []
  const refreshed = await enrichAlbum(album, async url => {
    paths.push(url.hostname + url.pathname)
    assert.equal(url.searchParams.has('query'), false)
    assert.equal(url.searchParams.get('inc') === 'artist-credits+release-groups', false)
    if (url.pathname === '/ws/2/release/' + release) {
      return Response.json({ id: release, status: 'Promotion', 'release-group': { id: inRainbowsGroup } })
    }
    if (url.pathname === '/release-group/' + inRainbowsGroup) return listing(official, [
      cover('promo-disc', { types: ['Front', 'Medium'] }),
      cover('back', { types: ['Front', 'Back'] }),
      cover('media-photo', { comment: 'Photograph of the CD' }),
      cover('cover', { front: true }),
    ])
    if (url.pathname === '/ws/2/release/' + official) {
      return Response.json({ id: official, status: 'Official', 'release-group': { id: inRainbowsGroup } })
    }
    assert.equal(url.pathname, '/cover.jpg')
    return jpeg()
  }, async () => {}, legacy)
  assert.deepEqual(paths, [
    'musicbrainz.org/ws/2/release/' + release, 'coverartarchive.org/release-group/' + inRainbowsGroup,
    'musicbrainz.org/ws/2/release/' + official, 'coverartarchive.org/cover.jpg',
  ])
  assert.equal(refreshed.matchCheckedAt, legacy.checkedAt)
  assert.equal(refreshed.confidence, legacy.confidence)
  assert.equal(refreshed.releaseMbid, release)
  assert.equal(refreshed.releaseGroupMbid, inRainbowsGroup)
  assert.equal(refreshed.artworkReleaseMbid, official)
  assert.equal(refreshed.artworkSelection, 'release-group')
  assert.equal(refreshed.artworkStatus, 'available')
})

test('a promotional representative and a booklet are skipped in favor of an approved official fallback', async () => {
  const official = 'd4e08a8b-375d-474d-b960-9aaad7c04d30'
  const matched: ArtworkRecord = {
    identity: { ...identity, release }, matchStatus: 'matched', confidence: 'canonical-id',
    releaseMbid: release, releaseStatus: 'Promotion', releaseGroupMbid: group,
    artworkStatus: 'unchecked', checkedAt: '2026-12-23T12:00:00Z',
  }
  const result = await enrichAlbum(matched.identity, async url => {
    if (url.pathname === '/release-group/' + group) return listing(release, [cover('group-promo')])
    if (url.pathname === '/ws/2/release') {
      assert.equal(url.searchParams.get('status'), 'official')
      assert.equal(url.searchParams.get('release-group'), group)
      return Response.json({ releases: [{ id: release, status: 'Promotion' }, { id: official, status: 'Official' }] })
    }
    if (url.pathname === '/release/' + official) return listing(official, [
      cover('booklet', { types: ['Front', 'Booklet'] }),
      cover('unapproved', { approved: false }),
      cover('official', { front: false }),
    ])
    assert.equal(url.pathname, '/official.jpg')
    return jpeg()
  }, async () => {}, matched)
  assert.equal(result.artworkSelection, 'official-release')
  assert.equal(result.artworkReleaseMbid, official)
  assert.equal(result.releaseMbid, release)
})

test('local catalog hint bypasses MusicBrainz API lookups and fetches CAA directly for representative release', async () => {
  const official = 'e9b0f69e-ee3d-36ed-8c12-f8ee65f87e45'
  const paths: string[] = []
  const result = await enrichAlbum(identity, async url => {
    paths.push(url.hostname + url.pathname)
    assert.notEqual(url.hostname, 'musicbrainz.org')
    if (url.pathname === '/release/' + official) return listing(official, [cover('local-rep')])
    assert.equal(url.pathname, '/local-rep.jpg')
    return jpeg()
  }, async () => {}, undefined, {
    identity,
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified',
    confidence: 'exact-title-and-credit',
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group',
    releaseGroupMbid: group,
    releaseStatus: 'Official',
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      approvalVerifiedLocally: false,
      metadataLicenseSpdx: 'CC-BY-NC-SA-3.0',
      hasOfficialFront: true,
      representativeOfficialReleaseMbid: official,
      officialFrontReleaseMbids: [official],
    },
  })
  assert.deepEqual(paths, ['coverartarchive.org/release/' + official, 'coverartarchive.org/local-rep.jpg'])
  assert.equal(result.resolutionSource, 'local-catalog')
  assert.equal(result.artworkEvidence, 'cover-art-archive-api')
  assert.equal(result.artworkMetadataLicenseSpdx, 'CC-BY-NC-SA-3.0')
  assert.equal(result.releaseGroupMbid, group)
  assert.equal(result.artworkSelection, 'release-group')
  assert.equal(result.artworkReleaseMbid, official)
  assert.equal(result.artworkStatus, 'available')
})

test('local catalog hint with confirmed CAA miss records snapshot-specific negative evidence with zero network calls', async () => {
  let requests = 0
  const result = await enrichAlbum(identity, async () => {
    requests++
    throw Error('unexpected network call')
  }, noWrite, undefined, {
    identity,
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified',
    confidence: 'exact-title-and-credit',
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group',
    releaseGroupMbid: group,
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      metadataLicenseSpdx: 'CC-BY-NC-SA-3.0',
      hasOfficialFront: false,
      officialFrontReleaseMbids: [],
    },
  })
  assert.equal(requests, 0)
  assert.equal(result.matchStatus, 'matched')
  assert.equal(result.resolutionSource, 'local-catalog')
  assert.equal(result.artworkStatus, 'missing')
  assert.equal(result.artworkEvidence, 'local-caa-dump')
  assert.equal(result.artworkCatalogSnapshotId, 'mb-20261216__canon-20261217')
  assert.equal(result.artworkMetadataLicenseSpdx, 'CC-BY-NC-SA-3.0')
})

test('local catalog hint preserves representative -> exact official release -> other official releases order', async () => {
  const rep = '11111111-1111-1111-1111-111111111111'
  const other1 = '22222222-2222-2222-2222-222222222222'
  const other2 = '33333333-3333-3333-3333-333333333333'
  const other3 = '44444444-4444-4444-4444-444444444444'
  const exactOfficial = release
  const paths: string[] = []
  const result = await enrichAlbum({ ...identity, release: exactOfficial }, async url => {
    paths.push(url.pathname)
    if (url.pathname === '/release/' + rep) return listing(rep, [])
    if (url.pathname === '/release/' + exactOfficial) return listing(exactOfficial, [cover('exact-cover')])
    if (url.pathname === '/exact-cover.jpg') return jpeg()
    return new Response(null, { status: 404 })
  }, async () => {}, undefined, {
    identity: { ...identity, release: exactOfficial },
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified',
    confidence: 'canonical-id',
    matchMethod: 'mbid_release_exact',
    matchScope: 'exact_release',
    releaseMbid: exactOfficial,
    releaseGroupMbid: group,
    releaseStatus: 'Official',
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      hasOfficialFront: true,
      exactReleaseHasOfficialFront: true,
      representativeOfficialReleaseMbid: rep,
      officialFrontReleaseMbids: [rep, other1, other2, other3, exactOfficial],
    },
  })
  // Exact official release MUST be tried right after representative, before other1/other2/other3!
  assert.deepEqual(paths, ['/release/' + rep, '/release/' + exactOfficial, '/exact-cover.jpg'])
  assert.equal(result.artworkStatus, 'available')
  assert.equal(result.artworkReleaseMbid, exactOfficial)
  assert.equal(result.artworkSelection, 'official-release')
})

test('stale or non-verified local catalog hint is ignored', async () => {
  const mbPaths: string[] = []
  const result = await enrichAlbum(identity, async url => {
    if (url.hostname === 'musicbrainz.org') {
      mbPaths.push(url.pathname)
      if (url.pathname === '/ws/2/release-group') return Response.json({ count: 1, 'release-groups': [exact] })
      return Response.json({ releases: [] })
    }
    return new Response(null, { status: 404 })
  }, noWrite, undefined, {
    identity: { ...identity, title: 'Different Album' },
    resolutionStatus: 'verified',
    confidence: 'exact-title-and-credit',
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group',
    releaseGroupMbid: group,
  })
  assert.equal(mbPaths[0], '/ws/2/release-group')
  assert.equal(result.resolutionSource, 'musicbrainz-api')
})

test('newer catalog snapshot invalidates snapshot-specific local-caa-dump negative cache entries', async t => {
  const { mkdir, mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { join, resolve } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { gzipSync } = await import('node:zlib')
  const { execFileSync } = await import('node:child_process')
  const root = await mkdtemp(join(tmpdir(), 'listenome-snap-neg-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'app')
  const dir = join(root, 'listenome-private')
  await mkdir(cwd)
  await mkdir(join(dir, 'artwork'), { recursive: true })
  await mkdir(join(dir, 'catalog-resolution'), { recursive: true })
  await writeFile(join(dir, 'history.listenome.gz'), gzipSync(JSON.stringify({
    version: 2,
    listeners: [{ id: 'l1', timeZone: 'UTC' }],
    accounts: [{ id: 'a1', listenerId: 'l1' }],
    imports: [{ id: 'import-1', accountId: 'a1' }],
    artists: [{ id: 'artist', name: identity.artist }],
    albums: [{ id: 'album', artistId: 'artist', name: identity.title }],
    tracks: [{ id: 'track', albumId: 'album' }],
    rows: [[1700000000000, 0, 1000, '', true, 'unknown', ['0:1'], []]],
  })))
  // Seed a local-caa-dump miss from snapshot-old
  await writeFile(join(dir, 'artwork', 'artwork.json'), JSON.stringify({
    version: 1,
    albums: {
      album: {
        identity,
        matchStatus: 'matched',
        artworkStatus: 'missing',
        artworkEvidence: 'local-caa-dump',
        artworkCatalogSnapshotId: 'mb-old__canon-old',
        artworkPolicy: 2,
        checkedAt: '2026-12-20T00:00:00Z',
      },
    },
  }))
  const runOffline = (snapshotId: string, passHints = true) => {
    const hintsPath = join(dir, 'catalog-resolution', 'artwork-hints.json')
    const cliArgs = passHints
      ? [resolve('scripts/enrich-artwork.ts'), '--catalog-hints', hintsPath]
      : [resolve('scripts/enrich-artwork.ts')]
    return writeFile(hintsPath, JSON.stringify({
      version: 2,
      snapshotId,
      albums: {
        album: {
          identity,
          snapshotId,
          resolutionStatus: 'verified',
          confidence: 'exact-title-and-credit',
          matchMethod: 'artist_and_rg_exact_unique',
          matchScope: 'release_group',
          releaseGroupMbid: group,
          caa: { snapshotId, checkedAgainstLocalDump: true, hasOfficialFront: true, officialFrontReleaseMbids: [release] },
        },
      },
    })).then(() => JSON.parse(execFileSync(process.execPath, cliArgs, { cwd, encoding: 'utf8' })))
  }
  // Without explicit --catalog-hints, exported hints are NOT auto-loaded!
  const defaultRun = await runOffline('mb-new__canon-new', false)
  assert.equal(defaultRun.localCatalog.snapshotId, null)
  assert.equal(defaultRun.localCatalog.matchedInScope, 0)
  // Same snapshot with explicit --catalog-hints -> cached local miss stays ready (planned = 0)
  assert.equal((await runOffline('mb-old__canon-old', true)).planned, 0)
  // Newer snapshot with explicit --catalog-hints -> stale negative evidence invalidated (planned = 1)!
  assert.equal((await runOffline('mb-new__canon-new', true)).planned, 1)
})


test('verified local hint supersedes stale previous releaseGroupMbid during refresh without MusicBrainz fallback', async () => {
  const staleGroup = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const official = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const previous: ArtworkRecord = {
    identity,
    matchStatus: 'matched',
    confidence: 'exact-title-and-credit',
    releaseGroupMbid: staleGroup,
    artworkStatus: 'missing',
    artworkPolicy: 1,
    checkedAt: '2026-12-20T00:00:00Z',
  }
  const paths: string[] = []
  const result = await enrichAlbum(identity, async url => {
    paths.push(url.hostname + url.pathname)
    assert.notEqual(url.hostname, 'musicbrainz.org')
    if (url.pathname === '/release/' + official) return listing(official, [cover('fresh-rep')])
    if (url.pathname === '/fresh-rep.jpg') return jpeg()
    return new Response(null, { status: 404 })
  }, async () => {}, previous, {
    identity,
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified',
    confidence: 'exact-title-and-credit',
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group',
    releaseGroupMbid: group,
    releaseStatus: 'Official',
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      metadataLicenseSpdx: 'CC-BY-NC-SA-3.0',
      hasOfficialFront: true,
      representativeOfficialReleaseMbid: official,
      officialFrontReleaseMbids: [official],
    },
  })
  assert.deepEqual(paths, ['coverartarchive.org/release/' + official, 'coverartarchive.org/fresh-rep.jpg'])
  assert.equal(result.releaseGroupMbid, group)
  assert.equal(result.resolutionSource, 'local-catalog')
  assert.equal(result.artworkCatalogSnapshotId, 'mb-20261216__canon-20261217')
  assert.equal(result.artworkStatus, 'available')
  assert.notEqual(result.matchCheckedAt, previous.checkedAt)
})

test('transient CAA provider error under local hint preserves snapshot and metadata license provenance', async () => {
  const official = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  const result = await enrichAlbum(identity, async () => {
    throw Error('Provider unavailable')
  }, noWrite, undefined, {
    identity,
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified',
    confidence: 'exact-title-and-credit',
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group',
    releaseGroupMbid: group,
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      metadataLicenseSpdx: 'CC-BY-NC-SA-3.0',
      hasOfficialFront: true,
      representativeOfficialReleaseMbid: official,
      officialFrontReleaseMbids: [official],
    },
  })
  assert.equal(result.matchStatus, 'matched')
  assert.equal(result.reason, 'provider-error')
  assert.equal(result.resolutionSource, 'local-catalog')
  assert.equal(result.artworkEvidence, 'cover-art-archive-api')
  assert.equal(result.artworkCatalogSnapshotId, 'mb-20261216__canon-20261217')
  assert.equal(result.artworkMetadataLicenseSpdx, 'CC-BY-NC-SA-3.0')
})

test('reuseReleaseGroupCover shares validated policy-2 covers across duplicate local album IDs only when safe', () => {
  const donor: ArtworkRecord = {
    identity,
    matchStatus: 'matched',
    artworkStatus: 'available',
    confidence: 'canonical-id',
    releaseGroupMbid: group,
    artworkPolicy: representativeArtworkPolicy,
    artworkSelection: 'release-group',
    artworkReleaseMbid: release,
    file: 'images/' + release + '-0123456789abcdef.jpg',
    approvedFront: true,
    thumbnailUrl: 'https://coverartarchive.org/front.jpg',
    attributionUrl: 'https://musicbrainz.org/release/' + release + '/cover-art',
    checkedAt: '2026-12-25T00:00:00Z',
  }
  const siblingIdentity = { title: 'A "Sonic" Album (Deluxe)', artist: identity.artist }
  const hint = {
    identity: siblingIdentity,
    snapshotId: 'mb-20261216__canon-20261217',
    resolutionStatus: 'verified' as const,
    confidence: 'exact-title-and-credit' as const,
    matchMethod: 'artist_and_rg_exact_unique',
    matchScope: 'release_group' as const,
    releaseGroupMbid: group,
    caa: {
      snapshotId: 'mb-20261216__canon-20261217',
      checkedAgainstLocalDump: true,
      metadataLicenseSpdx: 'CC-BY-NC-SA-3.0',
      hasOfficialFront: true,
      officialFrontReleaseMbids: [release],
    },
  }
  const reused = reuseReleaseGroupCover(siblingIdentity, hint, donor)
  assert.ok(reused)
  assert.equal(reused.file, donor.file)
  assert.equal(reused.releaseGroupMbid, group)
  assert.equal(reused.identity.title, siblingIdentity.title)
  assert.equal(reused.resolutionSource, 'local-catalog')
  assert.equal(reuseReleaseGroupCover(siblingIdentity, hint, { ...donor, artworkPolicy: 1 }), undefined)
  assert.equal(reuseReleaseGroupCover(siblingIdentity, hint, { ...donor, releaseGroupMbid: release }), undefined)
})

test('CLI rejects hints bound to a mismatched history SHA-256 and deduplicates sibling release groups', async t => {
  const { createHash } = await import('node:crypto')
  const { mkdir, mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { join, resolve } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { gzipSync } = await import('node:zlib')
  const { execFileSync } = await import('node:child_process')
  const root = await mkdtemp(join(tmpdir(), 'listenome-dedupe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'app')
  const dir = join(root, 'listenome-private')
  await mkdir(cwd)
  await mkdir(join(dir, 'artwork', 'images'), { recursive: true })
  await mkdir(join(dir, 'catalog-resolution'), { recursive: true })
  const gz = gzipSync(JSON.stringify({
    version: 2,
    listeners: [{ id: 'l1', timeZone: 'UTC' }],
    accounts: [{ id: 'a1', listenerId: 'l1' }],
    imports: [{ id: 'import-1', accountId: 'a1' }],
    artists: [{ id: 'artist', name: identity.artist }],
    albums: [
      { id: 'alb-1', artistId: 'artist', name: identity.title },
      { id: 'alb-2', artistId: 'artist', name: 'Deluxe Edition' },
    ],
    tracks: [{ id: 't1', albumId: 'alb-1' }, { id: 't2', albumId: 'alb-2' }],
    rows: [
      [1700000000000, 0, 1000, '', true, 'unknown', ['0:1'], []],
      [1700000001000, 1, 1000, '', true, 'unknown', ['0:2'], []],
    ],
  }))
  await writeFile(join(dir, 'history.listenome.gz'), gz)
  const sha = createHash('sha256').update(gz).digest('hex')
  const imgFile = 'images/' + release + '-0123456789abcdef.jpg'
  await writeFile(join(dir, 'artwork', imgFile), Buffer.from([255, 216, 255, 217]))
  await writeFile(join(dir, 'artwork', 'artwork.json'), JSON.stringify({
    version: 1,
    albums: {
      'alb-1': {
        identity,
        matchStatus: 'matched',
        artworkStatus: 'available',
        confidence: 'exact-title-and-credit',
        releaseGroupMbid: group,
        artworkPolicy: 2,
        artworkSelection: 'release-group',
        artworkReleaseMbid: release,
        file: imgFile,
        approvedFront: true,
        attributionUrl: 'https://musicbrainz.org/release/' + release + '/cover-art',
        checkedAt: '2026-12-25T00:00:00Z',
      },
      'alb-2': {
        identity: { title: 'Deluxe Edition', artist: identity.artist },
        matchStatus: 'unresolved',
        artworkStatus: 'unchecked',
        reason: 'no-exact-match',
        checkedAt: '2026-12-20T00:00:00Z',
      },
    },
  }))
  const hintsPath = join(dir, 'catalog-resolution', 'artwork-hints.json')
  const makeHints = (historySha: string) => JSON.stringify({
    version: 2,
    snapshotId: 'mb-20261216__canon-20261217',
    sourceHistorySha256: historySha,
    albums: {
      'alb-1': {
        identity,
        snapshotId: 'mb-20261216__canon-20261217',
        resolutionStatus: 'verified',
        confidence: 'exact-title-and-credit',
        matchMethod: 'artist_and_rg_exact_unique',
        matchScope: 'release_group',
        releaseGroupMbid: group,
        caa: { snapshotId: 'mb-20261216__canon-20261217', checkedAgainstLocalDump: true, hasOfficialFront: true, officialFrontReleaseMbids: [release] },
      },
      'alb-2': {
        identity: { title: 'Deluxe Edition', artist: identity.artist },
        snapshotId: 'mb-20261216__canon-20261217',
        resolutionStatus: 'verified',
        confidence: 'exact-title-and-credit',
        matchMethod: 'artist_and_rg_exact_unique',
        matchScope: 'release_group',
        releaseGroupMbid: group,
        caa: { snapshotId: 'mb-20261216__canon-20261217', checkedAgainstLocalDump: true, hasOfficialFront: true, officialFrontReleaseMbids: [release] },
      },
    },
  })
  // Mismatched history SHA-256 MUST fail!
  await writeFile(hintsPath, makeHints('0'.repeat(64)))
  assert.throws(() => execFileSync(process.execPath, [resolve('scripts/enrich-artwork.ts'), '--catalog-hints', hintsPath], { cwd, stdio: 'pipe' }))

  // Matching history SHA-256 upgrades alb-2 via 0-request RG cache hit (0 planned network covers)!
  await writeFile(hintsPath, makeHints(sha))
  const plan = JSON.parse(execFileSync(process.execPath, [resolve('scripts/enrich-artwork.ts'), '--catalog-hints', hintsPath, '--hints-only'], { cwd, encoding: 'utf8' }))
  assert.equal(plan.planned, 0)
  assert.equal(plan.dryRun.rgCacheHitsAvailable, 1)
  assert.equal(plan.dryRun.expectedRequestsEstimate, 0)
})
