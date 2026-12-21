// Standalone private check. No Playwright traces, screenshots, raw labels or assertion dumps.
import { chromium } from '@playwright/test'
import { preview } from 'vite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { output } from './files.ts'

const origin = 'http://127.0.0.1:4193'
const server = await preview({
  preview: { host: '127.0.0.1', port: 4193, strictPort: true },
  logLevel: 'silent',
})
let step = 'launch'
try {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 960 } })
    let errors = 0,
      external = 0
    page.on('pageerror', () => errors++)
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors++
    })
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === origin && route.request().method() === 'GET')
        return route.continue()
      external++
      return route.abort()
    })
    const timings: Record<string, number> = {}
    async function measure(label: string, fn: () => Promise<void>) {
      step = label
      const start = performance.now()
      await fn()
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      )
      timings[label] = Math.round(performance.now() - start)
    }
    const totals = JSON.parse(readFileSync(join(output, 'diagnostics.json'), 'utf8')).listeners
    const check = (x: boolean) => {
      if (!x) throw Error()
    }
    const number = async () => Number((await page.getByTestId('total').innerText()).replace(/[^\d.]/g, ''))
    await measure('demoMs', async () => {
      await page.goto(origin)
      await page.locator('.ribbon path').first().waitFor()
    })
    await measure('localLoadMs', async () => {
      await page.getByLabel('Open local history').setInputFiles(join(output, 'history.listenome.gz'))
      await page.getByText('Use demo').waitFor()
      check((await number()) === totals[0].plays)
    })
    step = 'stream composition'
    if (await page.getByRole('button', { name: 'Include Other' }).count()) {
      await page.getByRole('button', { name: 'Include Other' }).click()
      check((await page.locator('.legend button').count()) === 9)
      await page.getByRole('button', { name: 'Hide Other' }).click()
    }
    await measure('focusMs', async () => {
      await page.locator('.rank').nth(2).click()
      check((await page.locator('.rank[aria-pressed=true]').count()) === 1)
    })
    await measure('hoursMs', async () => {
      await page.getByRole('button', { name: 'Hours', exact: true }).click()
      check(Math.abs((await number()) - (totals[0].observedMs + totals[0].estimatedMs) / 3600000) < 0.051)
    })
    await measure('heatmapMs', async () => {
      await page.getByRole('button', { name: 'History', exact: true }).click()
      await page.locator('button.matrix-row').first().waitFor()
      check((await page.locator('button.matrix-row').count()) <= 20)
    })
    await measure('pageMs', async () => {
      await page.getByLabel('Next artists').click()
      await page.locator('button.matrix-row').first().click()
    })
    await measure('searchMs', async () => {
      // The longest visible name is used only inside the page.
      check(
        await page.evaluate(() => {
          const names = Array.from(document.querySelectorAll('.matrix-name')).map(
            (node) => node.lastChild?.textContent ?? '',
          )
          const input = document.querySelector<HTMLInputElement>('.directory input')!
          const name = names.sort((a, b) => b.length - a.length)[0]
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          return !!name
        }),
      )
    })
    check((await page.locator('button.matrix-row').count()) > 0)
    await page.locator('button.matrix-row').first().click()
    for (const width of [768, 390, 320, 1440]) {
      step = 'responsive ' + width
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      )
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await measure('rangeMs', async () => {
      await page.getByLabel('Date range').selectOption({ label: 'Last 3 years' })
    })
    await page.getByLabel('Date range').selectOption({ label: 'All years' })
    await page.getByRole('button', { name: 'Plays', exact: true }).click()
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    const session = await page.context().newCDPSession(page)
    const heap = await session.send('Runtime.getHeapUsage')
    for (let i = 0; i < totals.length; i++) {
      step = 'listener check ' + i
      if (i) await page.getByLabel('Listener').selectOption({ index: i })
      check((await number()) === totals[i].plays)
      check((await page.locator('footer').innerText()).includes('America/Los_Angeles'))
    }
    await page.getByRole('button', { name: 'View artist profile' }).click()
    await page.getByRole('region', { name: 'Artist listening profile' }).waitFor()
    await page.getByRole('button', { name: 'Back to Overview' }).click()
    await page.getByText('Use demo').click()
    await page.getByLabel('Open local history').waitFor({ state: 'attached' })
    step = 'privacy and console checks'
    check(!errors && !external)
    console.log({
      chromium: browser.version(),
      timings,
      usedHeapMiB: Math.round(heap.usedSize / 1048576),
      listeners: totals.length,
      errors,
      external,
    })
  } finally {
    await browser.close()
  }
} catch {
  console.error('Private verification failed at', step)
  process.exitCode = 1
} finally {
  await server.close()
}
