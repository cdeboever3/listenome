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
      check((await page.locator('[data-artist="other"]').count()) === 1)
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
      await page.getByRole('button', { name: 'Artist heatmap', exact: true }).click()
      await page.locator('button.matrix-row').first().waitFor()
      check((await page.locator('button.matrix-row').count()) === 8)
    })
    await page.getByText('Choose featured artists', { exact: true }).click()
    const picker = page.getByLabel('Find artist').locator('xpath=ancestor::details')
    await measure('pageMs', async () => {
      await page.getByLabel('Next artists').click()
      await picker.getByRole('checkbox').first().waitFor()
    })
    await measure('searchMs', async () => {
      // The longest visible name is used only inside the page.
      check(
        await picker.evaluate((directory) => {
          const names = Array.from(directory.querySelectorAll('input[type=checkbox]')).map(
            (node) => node.getAttribute('aria-label')?.replace(/^Feature /, '') ?? '',
          )
          const input = directory.querySelector<HTMLInputElement>('input[type=search]')!
          const name = names.sort((a, b) => b.length - a.length)[0]
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          return !!name
        }),
      )
      check((await page.locator('button.matrix-row').count()) === 8)
    })
    await measure('featuredMs', async () => {
      const choice = picker.getByRole('checkbox').first()
      await choice.check()
      check(await choice.isChecked())
    })
    await measure('weeklyMs', async () => {
      await page.getByLabel('Aggregation').selectOption('week')
      await page.locator('button.matrix-row').first().waitFor()
    })
    await measure('yearlyMs', async () => {
      await page.getByLabel('Aggregation').selectOption('year')
      await page.locator('button.matrix-row').first().waitFor()
    })
    await measure('ranksMs', async () => {
      await page.getByRole('button', { name: 'Artist ranks', exact: true }).click()
      await page.locator('.rank-panel').first().waitFor()
    })
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await measure('trackRankMs', async () => {
      await page.getByRole('button', { name: 'Tracks', exact: true }).click()
      await page.locator('#rankings').getByRole('heading', { name: 'Top tracks', exact: true }).waitFor()
    })
    await measure('trackSearchMs', async () => {
      check(await page.locator('#rankings').evaluate((section) => {
        const titles = [...section.querySelectorAll('.rank strong')].map((node) => node.textContent ?? '')
        const title = titles.sort((a, b) => b.length - a.length)[0]
        const search = section.querySelector('input[type=search]')
        if (!title || !search) return false
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, title)
        search.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }))
      check((await page.locator('#rankings .rank').count()) > 0)
    })
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await measure('rhythmMs', async () => {
      await page.getByRole('button', { name: 'Listening activity', exact: true }).click()
      await page.getByRole('heading', { name: 'Listening by hour and weekday', exact: true }).waitFor()
    })
    await page.getByRole('button', { name: 'Artist heatmap', exact: true }).click()
    await page.getByLabel('Aggregation').selectOption('month')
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
    await page.getByRole('button', { name: 'Timeline', exact: true }).click()
    const session = await page.context().newCDPSession(page)
    const heap = await session.send('Runtime.getHeapUsage')
    await measure('profileMs', async () => {
      await page.getByRole('button', { name: 'View artist profile', exact: true }).click()
      await page.getByRole('region', { name: 'Artist listening profile' }).waitFor()
    })
    step = 'profile route'
    check(new URL(page.url()).hash === '#/library')
    step = 'return from profile'
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    for (let i = 0; i < totals.length; i++) {
      step = 'listener check ' + i
      if (i) await page.getByLabel('Listener').selectOption({ index: i })
      check((await number()) === totals[i].plays)
      check((await page.locator('footer').innerText()).includes('America/Los_Angeles'))
      const mode = page.getByRole('combobox', { name: 'Artists', exact: true })
      for (const value of ['highlights', 'peaks']) {
        step = 'timeline review ' + i + ' ' + value
        await mode.selectOption(value)
        for (const width of [390, 768, 1440]) {
          await page.setViewportSize({ width, height: 960 })
          await page.emulateMedia({ colorScheme: width === 768 ? 'dark' : 'light' })
          check(await page.evaluate(async () => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
            const plot = document.querySelector('.artist-stream')!
            const bounds = plot.getBoundingClientRect()
            const labels = [...plot.querySelectorAll('.direct')].map(el => el.getBoundingClientRect())
            return document.documentElement.scrollWidth <= innerWidth && !!plot.querySelector('.ribbon path') &&
              labels.every((a, j) => a.left >= bounds.left && a.right <= bounds.right &&
                labels.slice(j + 1).every(b => a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom))
          }))
          if (value === 'highlights') {
            step = 'full screen ' + i + ' ' + width
            const dialog = page.locator('dialog.explore')
            const open = async () => {
              await page.locator('.expand-history').click()
              await dialog.waitFor()
            }
            if (!i && width === 1440) await measure('fullScreenMs', open)
            else await open()
            check(await dialog.evaluate(async el => {
              await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
              const plot = el.querySelector('.artist-stream')!
              const bounds = plot.getBoundingClientRect()
              const labels = [...plot.querySelectorAll('.direct')].map(el => el.getBoundingClientRect())
              return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1 &&
                !!labels.length && labels.every((a, j) => a.left >= bounds.left && a.right <= bounds.right &&
                  labels.slice(j + 1).every(b => a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom))
            }))
            const count = await dialog.locator('.total-point').count()
            const zoom = async () => { await dialog.getByLabel('Zoom in', { exact: true }).click() }
            if (!i && width === 1440) await measure('zoomMs', zoom)
            else await zoom()
            check(await dialog.locator('.total-point').count() < count)
            await dialog.getByRole('searchbox').focus()
            await page.keyboard.press('Enter')
            check(await dialog.locator('.lens-pin').count() === 1)
            await page.keyboard.press('Escape')
            await dialog.waitFor({ state: 'detached' })
          }
          check(new URL(page.url()).hash === '#/history')
        }
      }
    }
    // Return to the primary fixture listener and exercise the same bounded
    // analytics and UI paths a user reaches from the calendar and chart controls.
    await page.getByLabel('Listener').selectOption({ index: 0 })
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await page.getByRole('button', { name: 'Listening activity', exact: true }).click()
    await page.getByLabel('Totals interval').selectOption('year')
    const yearChart = page.getByRole('group', { name: 'Listening totals' })
    await yearChart.press('End')
    await yearChart.press('ArrowLeft')
    await session.send('HeapProfiler.collectGarbage')
    const temporalStartHeap = await session.send('Runtime.getHeapUsage')
    await measure('yearSummaryColdMs', async () => {
      await yearChart.press('Enter')
      await page.getByRole('heading', { name: 'A year of listening' }).waitFor()
    })
    check(new URL(page.url()).hash === '#/history')
    const activeDate = page.getByRole('link', { name: / · [1-9][0-9,]* plays?$/ })
    const activeMonth = page.locator('.annual-calendar .calendar-month').filter({ has: activeDate }).last()
    await measure('monthSummaryMs', async () => {
      await activeMonth.locator('h3 a').click()
      await page.locator('.month-calendar').waitFor()
    })
    await measure('diaryMs', async () => {
      await page.locator('.month-calendar').getByRole('link', { name: / · [1-9][0-9,]* plays?$/ }).first().click()
      await page.locator('.diary-row').first().waitFor()
    })
    const adjacent = []
    for (let i = 0; i < 5; i++) {
      await measure('adjacentDiarySample', async () => {
        await page.getByRole('link', { name: /^Next day/ }).click()
        await page.getByRole('heading', { name: 'Listening diary' }).waitFor()
      })
      adjacent.push(timings.adjacentDiarySample)
    }
    delete timings.adjacentDiarySample
    timings.adjacentDiaryMedianMs = adjacent.sort((a, b) => a - b)[2]
    await measure('memoriesMs', async () => {
      await page.getByRole('button', { name: 'On This Day' }).click()
      await page.locator('.memory-years').waitFor()
    })
    check(new URL(page.url()).hash === '#/memories')
    const comparisons = []
    const pickerMonth = page.getByRole('combobox', { name: 'Month', exact: true })
    for (const value of ['02', '03', '04', '05', '06']) {
      await measure('comparisonSample', async () => {
        await pickerMonth.selectOption(value)
        await page.locator('.memory-years').waitFor()
      })
      comparisons.push(timings.comparisonSample)
    }
    delete timings.comparisonSample
    timings.arbitraryDateMedianMs = comparisons.sort((a, b) => a - b)[2]
    await measure('memoriesHoursMs', async () => {
      const hours = page.getByRole('button', { name: 'Hours', exact: true })
      await hours.click()
      check(await hours.getAttribute('aria-pressed') === 'true')
      await page.locator('.memory-years').waitFor()
    })
    await session.send('HeapProfiler.collectGarbage')
    const temporalEndHeap = await session.send('Runtime.getHeapUsage')
    step = 'memory navigation and layout across imports'
    for (let i = 0; i < totals.length; i++) {
      if (i) await page.getByLabel('Listener').selectOption({ index: i })
      await page.getByRole('button', { name: 'Surprise me' }).click()
      const story = page.locator('.story a').first()
      await story.waitFor()
      for (const width of [1440, 768, 390]) {
        await page.setViewportSize({ width, height: 960 })
        await page.emulateMedia({ colorScheme: width === 768 ? 'dark' : 'light' })
        check(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
          [...document.querySelectorAll('.story, .recurrence')].every(el => el.scrollWidth <= el.clientWidth + 1) &&
          !document.querySelector('.memories img')))
      }
      check(new URL(page.url()).hash === '#/memories')
      await story.click()
      await page.locator('.artist-profile, .entity-profile').waitFor()
      check(new URL(page.url()).hash === '#/library')
      await page.goBack()
      await story.waitFor()
    }
    await page.getByText('Use demo').click()
    await page.getByLabel('Open local history').waitFor({ state: 'attached' })
    step = 'privacy and console checks'
    check(!errors && !external)
    console.log({
      chromium: browser.version(),
      timings,
      usedHeapMiB: Math.round(heap.usedSize / 1048576),
      listeners: totals.length,
      temporalBeforeHeapMiB: Math.round(temporalStartHeap.usedSize / 1048576),
      temporalAfterHeapMiB: Math.round(temporalEndHeap.usedSize / 1048576),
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
