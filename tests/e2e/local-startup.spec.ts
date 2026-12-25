import { expect, test } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createServer } from 'vite'
import { localHistoryPlugin } from '../../scripts/local-history.ts'
import { localArtworkRoute, localCompareRoute, localEditorialRoute, localHistoryRoute, localSavedRoute } from '../../src/data/local-history.ts'
import type { SavedPick } from '../../src/data/saved.ts'
import { snapshot } from '../../src/data/snapshot.ts'
import type { History } from '../../src/domain/model.ts'

const fixture: History = {
  listeners: [{ id: 'fixture', name: 'Fixture Listener', timeZone: 'UTC' }],
  accounts: [{ id: 'fixture-account', listenerId: 'fixture', provider: 'spotify' }],
  imports: [
    {
      id: 'import-fixture',
      accountId: 'fixture-account',
      format: 'spotify-standard',
      version: '1',
      synthetic: true,
    },
  ],
  events: [
    {
      id: 'observation-fixture:0',
      atMs: Date.UTC(2024, 0, 1, 16),
      listenerId: 'fixture',
      accountIds: ['fixture-account'],
      observationIds: ['observation-fixture:0'],
      trackId: 'track',
      duration: { kind: 'observed', ms: 180000 },
      qualifies: true,
      completion: 'unknown',
      evidence: [],
    },
  ],
  artists: [{ id: 'artist', name: 'Fixture Artist', ownerId: 'fixture' }],
  albums: [{ id: 'album', artistId: 'artist', name: 'Fixture Album' }],
  recordings: [{ id: 'recording', artistId: 'artist', name: 'Fixture Song' }],
  tracks: [
    { id: 'track', albumId: 'album', recordingId: 'recording', artistId: 'artist', name: 'Fixture Song' },
  ],
  rules: [],
  coverage: [{
    accountId: 'fixture-account', status: 'observed',
    startMs: Date.parse('2020-01-01T08:00:00Z'), endMs: Date.parse('2020-01-02T08:00:00Z'),
  }],
}

test('local startup opens a prepared history and falls back to the demo when necessary', async ({
  page,
}, info) => {
  const path = info.outputPath('history.listenome.gz')
  await mkdir(dirname(path), { recursive: true })
  const server = await createServer({
    configFile: false,
    plugins: [react(), localHistoryPlugin(path)],
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    logLevel: 'silent',
  })
  try {
    await server.listen()
    const origin = server.resolvedUrls!.local[0]
    const endpoint = new URL(localHistoryRoute, origin).href
    const demo = page.locator('footer').filter({ hasText: 'Fictional listening history' })
    await page.goto(origin)
    await expect(demo).toBeVisible()

    await writeFile(path, gzipSync(JSON.stringify(snapshot(fixture))))
    const fetched = page.waitForResponse((res) => res.url() === endpoint && res.status() === 200)
    await page.reload()
    expect((await fetched).headers()['cache-control']).toBe('no-store')
    await expect(page.getByText('Fixture Listener', { exact: true })).toBeVisible()
    await expect(page.getByTestId('total')).toHaveText('1 plays')

    const direct = await page.request.get(endpoint)
    expect(direct.status()).toBe(204)
    const otherOrigin = await page.request.get(endpoint, {
      headers: {
        origin: 'http://127.0.0.1:4173',
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
      },
    })
    expect(otherOrigin.status()).toBe(204)

    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await page.getByRole('searchbox').fill('Fixture Artist')
    await page.getByRole('button', { name: 'View Fixture Artist profile' }).click()
    await expect(page.locator('h1')).toHaveText('Fixture Artist')
    await expect(page).toHaveTitle('Library · Listenome')
    expect(new URL(page.url()).hash).toBe('#/library')
    expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/fixture|artist/i)
    await page.goBack()
    await expect(page.getByRole('searchbox')).toHaveValue('Fixture Artist')
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await page.getByRole('button', { name: 'Listening activity' }).click()
    const date = page.getByRole('link', { name: /Jan 1, 2024 · 1 play/ })
    await date.click()
    await expect(page.getByRole('heading', { name: 'Listening diary' })).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/history')
    const privateEntry = await page.evaluate(() => JSON.stringify(history.state))
    for (const privateValue of ['fixture', '2024', 'Jan', 'duration', 'calendar'])
      expect(privateEntry).not.toContain(privateValue)
    await page.goBack()
    await expect(date).toBeFocused()
    await page.goForward()
    await expect(page.getByRole('heading', { name: 'Listening diary' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'History', level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Listening diary' })).toHaveCount(0)

    await page.getByRole('button', { name: 'On This Day' }).click()
    const memories = page.getByRole('region', { name: 'Historical listening memories' })
    await memories.getByRole('combobox', { name: 'Month', exact: true }).selectOption('01')
    await memories.getByRole('combobox', { name: 'Day', exact: true }).selectOption('01')
    await expect(memories.getByRole('article')).toHaveCount(1)
    await expect(memories.getByRole('article')).toContainText('First recorded listen in this history.')
    await expect(memories.getByRole('link', { name: 'Fixture Artist' })).toBeVisible()
    await expect(memories.locator('.cover img')).toHaveCount(0)
    await memories.getByLabel('Show years without recorded plays').check()
    for (const year of ['2020', '2021']) {
      await expect(memories.getByRole('article').filter({ has: page.getByRole('heading', { name: year, exact: true }) }))
        .toContainText('No plays recorded')
    }
    await expect(memories.getByRole('article').filter({ hasText: /missing coverage|partial coverage|confirmed inactivity/i })).toHaveCount(0)
    const diagnostics = memories.locator('.quality')
    await expect(memories.getByText('Data details', { exact: true })).toHaveCount(1)
    await expect(diagnostics.getByText('Coverage for this date')).toBeHidden()
    await diagnostics.locator('summary').click()
    const coverage = diagnostics.getByRole('list', { name: 'Coverage by date' })
    await expect(coverage.getByText('Jan 1, 2020 · Confirmed inactivity')).toBeVisible()
    await expect(coverage.getByText('Jan 1, 2021 · Missing coverage')).toBeVisible()
    await expect(coverage.getByText('Jan 1, 2024 · Partial coverage')).toBeVisible()

    await page.getByRole('button', { name: 'Use demo' }).click()
    await expect(page.locator('footer')).toContainText('Fictional listening history')
    await page.reload()
    await expect(page.getByText('Fixture Listener', { exact: true })).toBeVisible()
    await page.goto(new URL('?demo=1', origin).href)
    await expect(demo).toBeVisible()

    const mbid = '12345678-1234-1234-1234-123456789abc'
    const filename = mbid + '-0123456789abcdef.png'
    const cache = join(dirname(path), 'artwork')
    await mkdir(join(cache, 'images'), { recursive: true })
    const imagePath = join(cache, 'images', filename)
    await writeFile(imagePath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMFAAAAAASUVORK5CYII=',
      'base64',
    ))
    await writeFile(join(cache, 'artwork.json'), JSON.stringify({
      version: 1,
      albums: {
        album: {
          matchStatus: 'matched',
          artworkStatus: 'available',
          approvedFront: true,
          confidence: 'canonical-id',
          file: 'images/' + filename,
          releaseMbid: 'eee74123-4321-4321-4321-abcd01234567',
          artworkReleaseMbid: mbid,
          attributionUrl: 'https://musicbrainz.org/release/' + mbid + '/cover-art',
        },
      },
    }))
    const externalRequests: string[] = []
    page.on('request', (request) => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== new URL(origin).origin)
        externalRequests.push(request.url())
    })
    expect((await page.request.get(new URL(localArtworkRoute, origin).href)).status()).toBe(204)
    expect((await page.request.get(new URL(localArtworkRoute + '/' + filename, origin).href)).status()).toBe(204)
    async function openArtist() {
      await page.goto(origin)
      await page.getByRole('button', { name: 'Library', exact: true }).click()
      await page.getByRole('searchbox').fill('Fixture Artist')
      await page.getByRole('button', { name: 'View Fixture Artist profile' }).click()
    }
    await openArtist()
    const art = page.getByRole('img', { name: 'Cover of Fixture Album' }).first()
    await expect(art).toBeVisible()
    await expect.poll(() => art.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
    await writeFile(imagePath, 'invalid image')
    await openArtist()
    await expect(page.getByRole('img', { name: 'Artwork unavailable' }).first()).toBeVisible()
    await expect(art).toHaveCount(0)
    expect(externalRequests).toEqual([])

    await writeFile(path, 'invalid snapshot')
    await page.goto(origin)
    await expect(demo).toBeVisible()
    await expect(page.locator('.notice[role=status]')).toContainText('Could not open the prepared history')
  } finally {
    await server.close()
  }
})

test('private comparison checks snapshot binding and keeps both listeners out of navigation state', async ({page},info) => {
  const path = info.outputPath('history.listenome.gz')
  await mkdir(dirname(path), { recursive:true })
  const bytes = gzipSync(JSON.stringify(snapshot({
    ...fixture,
    listeners: [...fixture.listeners,{id:'peer',name:'Second Person',timeZone:'UTC'}],
    imports: [...fixture.imports,{...fixture.imports[0],id:'import-other',accountId:'other'}],
    accounts: [...fixture.accounts,{id:'other',listenerId:'peer',provider:'spotify'}],
    events: [...fixture.events,{...fixture.events[0],id:'second',listenerId:'peer',accountIds:['other'],observationIds:['observation-other:0']}],
  })))
  await writeFile(path,bytes)
  const server = await createServer({
    configFile:false,plugins:[react(),localHistoryPlugin(path)],
    server:{host:'127.0.0.1',port:0,hmr:false,watch:null}, logLevel:'silent',
  })
  try {
    await server.listen()
    const origin = server.resolvedUrls!.local[0]
    const url = new URL(localCompareRoute,origin).href
    const denied = await page.request.get(url)
    expect(denied.status()).toBe(204)
    expect(denied.headers()['cache-control']).toBe('no-store')
    let digest = 'wrong'
    await page.route(url, route => {
      const body = gzipSync(JSON.stringify({
        provenance:{ resolution_schema_version:3, snapshot_id:'demo', catalog_fingerprint:'demo',
          source_history_sha256:digest,generation_id:'test' },
        artist:[['artist','verified','cross-artist']], recording:[['recording','probable','cross-recording']],
        album:[['album','missing_source_album',null]], genres:[], tagsLicense:'CC-BY-NC-SA-3.0',
      }))
      return route.fulfill({ body, headers:{ 'Content-Length':String(body.length),'Content-Type':'application/gzip' } })
    })
    await page.goto(origin+'#/compare')
    await expect(page.getByText(/Compare needs a prepared history/)).toBeVisible()
    digest = createHash('sha256').update(bytes).digest('hex')
    await page.reload()
    await expect(page.locator('.pair-row')).toHaveCount(1)
    await page.getByRole('button',{name:'Albums',exact:true}).click()
    await expect(page.getByText(/No albums to compare yet/)).toBeVisible()
    await page.getByRole('button',{name:'Songs',exact:true}).click()
    await page.getByLabel('Search comparison').fill('Fixture')
    await page.locator('.pair-row').click()
    expect(new URL(page.url()).hash).toBe('#/compare')
    await expect(page).toHaveTitle('Compare · Listenome')
    expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/fixture|peer|second|cross|recording/i)
    await page.locator('.pair-evidence button').last().click()
    await expect(page).toHaveTitle('Library · Listenome')
    expect(new URL(page.url()).hash).toBe('#/library')
    await page.goBack()
    await expect(page.getByLabel('Search comparison')).toHaveValue('Fixture')

    // Only the page itself can read a published collection, and only while it matches its digest.
    const editorial = () => page.evaluate(async route => {
      const res = await fetch(route,{mode:'same-origin'})
      return [res.status, await res.text()]
    }, localEditorialRoute)
    expect(await editorial()).toEqual([204,''])
    const folder = join(dirname(path),'recommendations'), id = '0123456789abcdef', release = '{"private":true}'
    await mkdir(join(folder,'releases'),{recursive:true})
    await writeFile(join(folder,'releases',id+'.json'),release)
    const pointer = (release_id: string) => writeFile(join(folder,'current.json'),
      JSON.stringify({release_id,sha256:createHash('sha256').update(release).digest('hex')}))
    await pointer(id)
    expect(await editorial()).toEqual([200,release])
    expect((await page.request.get(new URL(localEditorialRoute,origin).href)).status()).toBe(204)
    await pointer('../current')
    expect(await editorial()).toEqual([204,''])
    await pointer(id)
    await writeFile(join(folder,'releases',id+'.json'),release+' ')
    expect(await editorial()).toEqual([204,''])

    // Saved picks reach the private folder through this page alone, and stay out of browser storage.
    const pick: SavedPick = { id:'fixture|peer|x', saved_at_utc:'2026-01-02T03:04:05.000Z', recipient:'fixture', friend:'peer', friend_name:'Second Person',
      artist:{key:'x',name:'Saved Artist'}, start:null, category:'essential', headline:'A headline', note:'A note.',
      source:{kind:'automatic',release_id:null,model:null,prompt_version:null,engine_version:'e',generation_id:null,snapshot_id:null,similarity_version:null} }
    const change = (body?: unknown, type = 'application/json') => page.evaluate(async ([route,text,type]) => {
      const res = await fetch(route!,{mode:'same-origin',...(text && {method:'POST',headers:{'Content-Type':type!},body:text})})
      return [res.status, await res.text()] as const
    }, [localSavedRoute, body ? JSON.stringify(body) : '', type])
    expect(await change()).toEqual([200,'[]'])
    expect((await change({save:pick}))[0]).toBe(200)
    expect((await change({save:{...pick,id:7}}))[0]).toBe(422)
    expect((await change({remove:pick.id},'text/plain'))[0]).toBe(204)
    const outside = await page.request.post(new URL(localSavedRoute,origin).href,{data:{remove:pick.id},
      headers:{origin:'http://127.0.0.1:4173','sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty'}})
    expect(outside.status()).toBe(204)
    await page.reload()
    expect(JSON.parse((await change())[1])).toEqual([pick])
    expect(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage,history.state,location.href]))).not.toMatch(/Saved Artist/)
    expect((await change({remove:pick.id}))[1]).toBe('[]')
  } finally {
    await server.close()
  }
})
