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
  const personal = release.directions.find(d => d.friend === null)!.picks[0]
  const record = { artist: personal.artist, name: 'Night Ferry', credit: 'Night Ferry', group: 'night-ferry-new',
    title: 'First Crossing', year: 2020, kind: 'Album' as const }
  personal.research!.record = record
  personal.start = { kind: 'album', key: record.group, title: record.title, support: 'our_suggestion' }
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
    const first = page.locator('.find-lead')
    await page.goto(origin + '?demo=1#/discovery')
    await expect(first.locator('.find-start')).toHaveText('Start with First Crossing (2020)')
    await first.getByText('Why this pick').press('Enter')
    await expect(first.getByText(/doesn’t show whether they played First Crossing/)).toBeVisible()
    await page.goto(origin + '?demo=1#/compare')
    await expect(first.locator('.find-start')).toContainText('Winter Moorings')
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
