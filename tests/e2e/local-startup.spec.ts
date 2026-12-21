import { expect, test } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createServer } from 'vite'
import { localHistoryPlugin } from '../../scripts/local-history.ts'
import { localHistoryRoute } from '../../src/data/local-history.ts'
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
  coverage: [],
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
    const demo = page.locator('.quality summary').filter({ hasText: 'Synthetic data' })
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

    await page.getByRole('button', { name: 'Use demo' }).click()
    await expect(demo).toBeVisible()
    await page.reload()
    await expect(page.getByText('Fixture Listener', { exact: true })).toBeVisible()
    await page.goto(new URL('?demo=1', origin).href)
    await expect(demo).toBeVisible()

    await writeFile(path, 'invalid snapshot')
    await page.goto(origin)
    await expect(demo).toBeVisible()
    await expect(page.getByRole('status')).toContainText('Could not open the prepared history')
  } finally {
    await server.close()
  }
})
