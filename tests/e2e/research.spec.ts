import { expect, test } from '@playwright/test'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import type { Release } from '../../src/editorial/contract.ts'

test('research notes disclose sources offline and save the selected album across release changes', async ({ page }) => {
  // Substitute fictional data in memory. Never open the local history routes or change the shipped demo.
  const release: Release = JSON.parse(readFileSync('src/data/demo-editorial.json', 'utf8'))
  const lead = release.directions[0].picks[0]
  lead.research = { version: 1, friendSong: 'recording-hollow-pier-1-1', recipientSongs: [], sources: [{
    title: 'Band interview', url: 'https://example.org/interview', summary: 'Tessa Maro played in both bands.',
    basis: 'fact', accessed: '2026-12-26',
  }] }
  lead.start = { kind: 'album', key: 'hollow-pier-2', title: 'Winter Moorings', support: 'friend_export_names_album' }
  lead.evidence = []
  const server = await createServer({ configFile: false, logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } })
  try {
    await server.listen()
    const origin = server.resolvedUrls!.local[0]
    const external: string[] = []
    await page.route('**/*', route => {
      const url = route.request().url()
      if (!url.startsWith(origin)) { external.push(url); return route.abort() }
      if (url.includes('/demo-editorial.json')) return route.fulfill({
        contentType: 'text/javascript', body: 'export default ' + JSON.stringify(release),
      })
      return route.continue()
    })
    await page.goto(origin + '?demo=1#/compare')
    const first = page.locator('.find-lead')
    await first.getByText('Why this pick').press('Enter')
    const link = first.getByRole('link', { name: 'Band interview' })
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('href', 'https://example.org/interview')
    await expect(first).toContainText('Undertow Waltz')
    await first.getByRole('button', { name: 'Save for later' }).click()
    await expect(first.getByRole('button', { name: 'Saved' })).toBeVisible()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await first.screenshot({ path: 'screenshots/Research-' + width + '.png', animations: 'disabled' })
    }
    release.directions = []
    await page.reload()
    await page.getByRole('button', { name: 'Your list (1)' }).click()
    await expect(page.locator('.find-list')).toContainText(lead.start.title)
    await expect(page.getByRole('button', { name: 'Curated', exact: true })).toHaveCount(0)
    expect(external).toEqual([])
  } finally {
    await server.close()
  }
})
