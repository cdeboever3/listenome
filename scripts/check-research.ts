// Optional local acceptance check for an approved release. Print counts only. No screenshots or traces.
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { current } from './editorial.ts'
import { output } from './files.ts'

const release = current(join(output, 'recommendations'))
if (!release || release.release_id !== process.argv[2] || !release.directions.length ||
  !release.directions.every(d => d.picks.length && d.picks.every(p => p.research)))
  throw Error('Specify the active, researched release ID')

const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true, watch: null, hmr: false }, logLevel: 'silent' })
let checked = 0, picks = 0, covers = 0, citations = 0, errors = 0, blocked = 0
try {
  await server.listen()
  const origin = server.resolvedUrls!.local[0]
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    page.on('pageerror', () => errors++)
    await page.route('**/*', route => {
      if (route.request().url().startsWith(origin) && route.request().method() === 'GET') return route.continue()
      blocked++
      return route.abort()
    })
    await page.goto(origin)
    await page.getByText('Use demo', { exact: true }).waitFor()
    for (const d of release.directions) {
      const area = d.friend ? 'compare' : 'discovery'
      await page.getByLabel('Listener', { exact: true }).selectOption(d.recipient)
      await page.locator('[data-nav-focus="nav-' + area + '"]').click()
      if (d.friend) {
        await page.getByLabel('Compare with').selectOption(d.friend)
        await page.getByRole('button', { name: 'Curated', exact: true, pressed: true }).waitFor({ timeout: 90000 })
      }
      await page.locator('.find-lead').waitFor({ timeout: 90000 })
      const cards = page.locator('.find')
      if (await cards.count() !== d.picks.length) throw Error()
      for (const [i, note] of d.picks.entries()) {
        const card = cards.nth(i)
        if (await card.locator('h3,h4').textContent() !== note.headline) throw Error()
        const sources = card.locator('.find-sources a')
        if (await sources.count() !== note.research!.sources.length) throw Error()
        citations += await sources.count()
        picks++
      }
      const loaded = await page.locator('.find-sleeve img').evaluateAll(async images => {
        const covers = images as HTMLImageElement[]
        for (const image of covers) image.loading = 'eager'
        await Promise.all(covers.map(image => image.decode()))
        return covers.filter(image => image.naturalWidth > 0).length
      })
      covers += loaded
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        if (!await page.evaluate(area => location.hash === '#/' + area && document.documentElement.scrollWidth <= innerWidth &&
          document.title === (area === 'discovery' ? 'Discovery' : 'Compare') + ' · Listenome', area)) throw Error()
      }
      checked++
    }
    if (errors || blocked) throw Error()
    console.log({ checked, picks, citations, covers, errors, blocked })
  } finally {
    await browser.close()
  }
} catch {
  console.error('Release check failed', { checked, picks, citations, covers, errors, blocked })
  process.exitCode = 1
} finally {
  await server.close()
}
