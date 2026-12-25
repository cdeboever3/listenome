import { expect, test } from '@playwright/test'
import { reconcile } from '../../src/analytics/reconcile.ts'
import { summarizePeriod } from '../../src/analytics/temporal.ts'
import { initialQuery } from '../../src/app/query.ts'
import { amount, count } from '../../src/app/format.ts'
import { generateLibrary } from '../../src/data/synthetic.ts'

const library = reconcile(generateLibrary()).history
const initial = initialQuery(library)

test('year chart directly opens a summary, with months, days and scoped profiles', async ({ page }) => {
  await page.goto('/#/history?view=complete&metric=duration&chart=streamgraph&interval=year&from=2024-02-12&until=2024-03-01')
  const plot = page.getByRole('group', { name: 'Total listening by year' })
  await plot.press('Home')
  await expect(page.getByRole('tooltip')).toContainText('2024')
  await expect(page.getByRole('link', { name: /Open period/ })).toHaveCount(0)
  await plot.press('Enter')
  const year = page.getByRole('heading', { name: '2024', level: 1 })
  await expect(year).toBeFocused()
  await expect(page.getByText('Jan 1, 2024 – Dec 31, 2024')).toBeVisible()
  await expect(page.getByLabel('Attribution')).toHaveValue('complete')
  await expect(page.getByRole('button', { name: 'Hours', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Date range')).toHaveCount(0)
  const total = summarizePeriod(library, { ...initial, view: 'complete', metric: 'duration' }, { scale: 'year', key: '2024' }).report
  await expect(page.locator('.period-figures')).toContainText(count(total.count) + ' plays')
  await expect(page.locator('.period-figures')).toContainText(amount(total.observedMs + total.estimatedMs, 'duration') + ' hours')

  await expect(page.locator('.annual-calendar .calendar-tile')).toHaveCount(366)
  const february = page.getByRole('link', { name: 'Feb 2024', exact: true })
  await february.click()
  await expect(page.getByRole('heading', { name: 'Feb 2024', exact: true, level: 1 })).toBeFocused()
  const febLayout = page.getByRole('group', { name: 'Feb 2024 calendar' })
  await expect(febLayout.locator('> span').nth(10)).toHaveText('1')
  await expect(febLayout.getByRole('link')).toHaveCount(29)
  const feb28 = febLayout.getByRole('link', { name: /^Feb 28, 2024/ })
  await feb28.press('ArrowRight')
  const leap = febLayout.getByRole('link', { name: /^Feb 29, 2024/ })
  await expect(leap).toBeFocused()
  await leap.press('Enter')
  await expect(page.getByRole('heading', { name: 'Feb 29, 2024', level: 1 })).toBeFocused()
  const diary = page.locator('.diary-row')
  const summary = summarizePeriod(library, { ...initial, view: 'complete', metric: 'duration' }, { scale: 'day', key: '2024-02-29' }, true)
  await expect(diary).toHaveCount(summary.report.count)
  const times = await diary.locator('time').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('datetime')))
  expect(times).toEqual(summary.diary!.entries.map(({ event }) => new Date(event.atMs).toISOString()))
  const track = diary.locator('.diary-track').first()
  const name = (await track.textContent())!
  await track.click()
  await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeFocused()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(track).toBeFocused()
  await page.getByRole('link', { name: 'Next day · Mar 1, 2024' }).click()
  await expect(page.getByRole('heading', { name: 'Mar 1, 2024', level: 1 })).toBeFocused()
  await page.goBack()
  await expect(page.getByRole('link', { name: 'Next day · Mar 1, 2024' })).toBeFocused()
  await page.goBack()
  await expect(leap).toBeFocused()
  await page.goBack()
  await expect(february).toBeFocused()
  await page.goBack()
  await expect(plot).toBeFocused()
  await expect(page.getByLabel('Date range')).toHaveValue('active')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.goForward()
  await expect(year).toBeVisible()
  await page.getByLabel('Listener').selectOption('inez-marsh')
  const otherListener = library.listeners.find(({ id }) => id === 'inez-marsh')!
  const otherYear = summarizePeriod(library, { ...initialQuery(library, otherListener), view: 'complete', metric: 'duration' },
    { scale: 'year', key: '2024' }).report
  await expect(year).toBeVisible()
  await expect(page.locator('.period-figures')).toContainText(count(otherYear.count) + ' plays')
})

test('activity remembers its month and aggregation, and a clipped weekly bar opens only included days', async ({ page }) => {
  await page.goto('/#/history?chart=activity&from=2024-02-02&until=2024-04-01')
  await page.getByLabel('Calendar month').selectOption('2024-02')
  await page.getByLabel('Totals interval').selectOption('year')
  const calendar = page.getByRole('group', { name: 'Feb 2024 calendar' })
  await expect(calendar.locator('.calendar-outside')).toHaveText('1')
  const date = calendar.getByRole('link', { name: /^Feb 2, 2024/ })
  await date.click()
  await page.goBack()
  await expect(date).toBeFocused()
  await expect(page.getByLabel('Calendar month')).toHaveValue('2024-02')
  await expect(page.getByLabel('Totals interval')).toHaveValue('year')

  await page.getByRole('button', { name: 'Timeline' }).click()
  await page.getByLabel('Aggregation').selectOption('week')
  const plot = page.locator('.listening-totals')
  await plot.press('Home')
  await plot.press('Enter')
  const links = page.locator('.calendar-tile a')
  await expect(links).toHaveText(['2', '3', '4'])
  await links.nth(1).click()
  await expect(page.getByRole('heading', { name: 'Feb 3, 2024', level: 1 })).toBeFocused()
  await page.goBack()
  await expect(links.nth(1)).toBeFocused()
})

test('On This Day uses Pacific today, offers a leap date and compares historical years', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-01T07:45:00Z'))
  await page.goto('/')
  await page.getByRole('button', { name: 'On This Day' }).click()
  await expect(page.getByRole('heading', { name: 'February 28 through the years' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Day', exact: true }).selectOption('29')
  await expect(page.getByText('February 29 comparisons include leap years only.')).toBeVisible()
  await expect(page.locator('.memory-years')).not.toContainText('Future date')
  await expect(page.locator('.memory-stamp h3')).toHaveText(['2024', '2020', '2016'])
  const memory = page.getByRole('link', { name: 'Open diary · Feb 29, 2024' })
  await memory.click()
  await expect(page.getByRole('heading', { name: 'Feb 29, 2024', level: 1 })).toBeFocused()
  await page.goBack()
  await expect(memory).toBeFocused()
  await expect(page.getByRole('combobox', { name: 'Day', exact: true })).toHaveValue('29')
  await page.getByRole('combobox', { name: 'Month', exact: true }).selectOption('12')
  await page.getByLabel('Show years without recorded plays').check()
  await expect(page.locator('.memory-year').first()).toContainText('Future date')
  await expect(page.locator('.memory-year').first().getByRole('link')).toHaveCount(0)
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Day', exact: true })).toHaveValue('28')
  await expect(page.getByRole('button', { name: 'Today', exact: true })).toBeDisabled()
})

test('keyboard help and optional tour expose their content and remember completion or dismissal', async ({ page }) => {
  await page.goto('/#/history?chart=heatmap&peak=1')
  const help = page.getByLabel('Chart help for Artist heatmap')
  await help.press('Enter')
  await expect(help).toBeFocused()
  await expect(page.locator('.chart-help[data-open]')).toMatchAriaSnapshot(`
    - button "Chart help for Artist heatmap" [expanded]
    - paragraph: /own peak/
    - paragraph: /arrow keys/
    - paragraph: /qualifying listening event/
  `)
  await page.getByLabel('Heatmap intensity').selectOption('absolute')
  await expect(page.locator('.chart-help[data-open]')).toContainText('one shared scale')
  await help.press('Space')
  await expect(help).toBeFocused()
  await expect(page.locator('.chart-help[data-open]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Hours', exact: true }).press('Enter')
  await help.press('Enter')
  await expect(page.locator('.chart-help[data-open]')).toContainText('measured and estimated')

  const tour = page.getByRole('button', { name: 'Tour temporal exploration' })
  await tour.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Tour temporal exploration' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  const restart = page.getByRole('button', { name: 'Restart tour' })
  await expect(restart).toBeFocused()
  await page.reload()
  await restart.press('Enter')
  await expect(dialog).toContainText('Step 1 of 3')
  await dialog.getByRole('button', { name: 'Next', exact: true }).press('Enter')
  await dialog.getByRole('button', { name: 'Next', exact: true }).press('Enter')
  await dialog.getByRole('button', { name: 'Finish tour' }).press('Enter')
  await expect(restart).toBeFocused()
  await page.reload()
  await expect(restart).toBeVisible()
  const tourState = await page.evaluate(() => localStorage.getItem('listenome.tour.temporal-v1'))
  expect(tourState).toBe('completed')
})

test('synthetic temporal views stay readable in both themes on desktop, tablet and touch phone', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== baseURL) errors.push('Unexpected external request')
    })

    for (const [name, width, height, colorScheme, route] of [
      ['year', 1440, 960, 'light', 'history/year/2024'],
      ['month', 768, 1024, 'dark', 'history/month/2024-02'],
      ['diary', 390, 844, 'light', 'history/day/2024-02-29'],
      ['memories', 320, 850, 'dark', 'memories/02-29'],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme })
      await page.goto('/#/' + route)
      await page.evaluate(() => document.fonts.ready)
      await expect(page.locator('main > .quality')).toHaveCount(name === 'memories' ? 0 : 1)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await expect(page.locator('main h1')).toBeVisible()
      await page.screenshot({ path: 'screenshots/temporal-' + name + '.png' })
      if (name === 'year') await page.locator('.annual-calendar').screenshot({ path: 'screenshots/temporal-year-calendar.png' })
      if (name === 'diary') {
        await page.locator('.diary-row').first().scrollIntoViewIfNeeded()
        await page.screenshot({ path: 'screenshots/temporal-diary-entries.png' })
      }
      if (name === 'month') {
        const help = page.getByLabel('Chart help for Daily listening')
        await help.tap()
        await expect(help).toHaveAttribute('aria-expanded', 'true')
        await page.getByRole('link', { name: /^Feb 29, 2024/ }).tap()
        await expect(page.getByRole('heading', { name: 'Listening diary' })).toBeVisible()
      }
    }
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('memory navigation wraps the leap calendar and surprise opens an observed anniversary', async ({ page }) => {
  await page.goto('/#/memories/12-31')
  await page.getByLabel('Next date').click()
  await expect(page.locator('.memory-picker h2')).toContainText('January 1')
  await page.getByLabel('Previous date').click()
  await expect(page.locator('.memory-picker h2')).toContainText('December 31')
  await page.evaluate(() => { Math.random = () => 0 })
  await page.getByRole('button', { name: 'Surprise me' }).click()
  await expect(page.locator('.memory-note').filter({ hasText: 'First recorded listen' }).first()).toBeVisible()
  await page.locator('.memory-music h4 a').first().click()
  await expect(page.locator('.artist-profile')).toBeVisible()
  await page.goBack()
  await expect(page.locator('.memory-music h4 a').first()).toBeFocused()
})

test('touch opens a yearly total and its monthly totals directly', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } })
  try {
    await page.goto('/#/history?interval=year')
    await page.locator('.total-point[data-month="2024"]').tap()
    await expect(page.locator('h1')).toHaveText('2024')
    await page.locator('.activity-plot .listening-bar').nth(1).tap()
    await expect(page.locator('h1')).toHaveText('Feb 2024')
    await page.locator('.calendar-tile a').last().tap()
    await expect(page.locator('h1')).toHaveText('Feb 29, 2024')
  } finally {
    await page.close()
  }
})

test('memory evidence opens exact albums, surrounding profiles and recurring dates', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } })
  try {
    await page.goto('/#/memories/01-01')
    const recurring = page.getByRole('complementary', { name: 'Across the years' })
    await expect(recurring).toContainText('different calendar years')
    const matched = recurring.locator('.memory-dates a').first()
    await matched.press('Enter')
    await expect(page.getByRole('heading', { name: 'Listening diary' })).toBeVisible()
    await page.goBack()
    await expect(matched).toBeFocused()
    const year = page.locator('.memory-year').filter({ has: page.getByRole('heading', { name: '2024' }) })
    await expect(year).toHaveClass(/has-art/)
    await expect(year.locator('.memory-art img').first()).toBeVisible()
    const album = year.getByRole('link', { name: 'Portraits in Transit', exact: true })
    await album.tap()
    await expect(page.getByRole('region', { name: 'Album listening profile' })).toBeVisible()
    await page.goBack()
    await expect(album).toBeFocused()
    await expect(page.getByText('Data details', { exact: true })).toHaveCount(1)
    const diagnostics = page.locator('.quality')
    await diagnostics.locator('summary').press('Enter')
    await expect(diagnostics.getByText('Coverage for this date')).toBeVisible()
    await expect(diagnostics.getByRole('list', { name: 'Evidence by story' })).toContainText('measured')
    await expect(diagnostics.getByRole('list', { name: 'Evidence by story' })).toContainText('Full history')
    await year.getByRole('link', { name: 'Open month · 2024-01' }).tap()
    await expect(page.locator('.month-calendar')).toBeVisible()
    await page.goBack()
    await page.goto('/#/memories/02-29')
    const window = page.locator('.nearby a').first()
    await window.press('Enter')
    await expect(page.locator('.artist-profile')).toBeVisible()
    await expect(page.locator('h1')).toHaveText('Glass Orchard')
    await expect(page.locator('.summary')).toContainText('Feb 26, 2024 – Mar 3, 2024')
    await page.goBack()
    await expect(window).toBeFocused()
    await page.getByLabel('Next date').tap()
    await expect(page.locator('.memory-picker h2')).toContainText('March 1')
  } finally {
    await page.close()
  }
})
