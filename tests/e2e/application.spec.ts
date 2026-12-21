import { expect, test } from '@playwright/test'
import { generateLibrary } from '../../src/data/synthetic.ts'
import { analyze } from '../../src/analytics/report.ts'
import { initialQuery } from '../../src/app/query.ts'
import { amount, month, percent } from '../../src/app/format.ts'

import { streamComposition } from '../../src/analytics/chart.ts'
import type { Report } from '../../src/domain/report.ts'
import { reconcile } from '../../src/analytics/reconcile.ts'
const library = reconcile(generateLibrary()).history

const featuredShare = (report: Report, units: string) =>
  'Featured artists · ' + percent(streamComposition(report).share) + ' of total ' + units

const errors: string[] = []
test.beforeEach(async ({ page }) => {
  errors.length = 0
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:4173/')) errors.push(request.url())
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Listening history' })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await test.step('No startup errors', async () => expect(errors).toEqual([]))
})
test.afterEach(() => expect(errors).toEqual([]))

for (const [device, width, height] of [
  ['desktop', 1440, 960],
  ['tablet', 768, 1024],
  ['mobile', 390, 844],
] as const) {
  test('Review ' + device, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await expect(page.getByRole('group', { name: 'Design concept' })).toHaveCount(0)
    for (const view of ['Overview', 'History']) {
      await page.getByRole('button', { name: view, exact: true }).click()
      const chart = view === 'History' ? '.matrix' : '.ribbon'
      await expect(page.locator(chart).first()).toBeVisible()
      if (view === 'Overview') {
        const note = await page.locator('.featured-share').boundingBox()
        const stream = await page.locator('.artist-stream').boundingBox()
        const firstBar = await page.locator('.listening-bar').first().boundingBox()
        expect(note!.x).toBeGreaterThanOrEqual(stream!.x)
        expect(note!.x + note!.width).toBeLessThan(firstBar!.x)
        expect(note!.height).toBeGreaterThan(note!.width)
        expect(note!.y).toBeGreaterThan(stream!.y)
        expect(note!.y + note!.height).toBeLessThan(stream!.y + stream!.height - 34)
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.screenshot({ path: 'screenshots/' + view.toLowerCase() + '-' + device + '.png' })
    }
    if (device !== 'mobile') {
      for (const [name, filename] of [['Artist ranks', 'ranks'], ['Listening activity', 'activity']]) {
        await page.getByRole('button', { name, exact: true }).click()
        await expect(page.getByRole('heading', { name: filename === 'activity' ? 'Daily listening' : name })).toBeVisible()
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await page.screenshot({ path: 'screenshots/' + filename + '-' + device + '.png', fullPage: filename === 'activity' })
      }
      await page.getByRole('button', { name: 'Artist heatmap', exact: true }).click()
    }
    await page.getByRole('button', { name: 'View artist profile' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    await expect(page.getByRole('region', { name: 'Artist listening profile' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: 'screenshots/artist-profile-' + device + '.png' })
  })
}

test('Filters, unified listeners, attribution and measured time', async ({ page }) => {
  const total = page.getByTestId('total')
  const start = initialQuery(library)
  const personal = analyze(library, start)
  await expect(total).toHaveText(amount(personal.total, 'count') + ' plays')
  await page.getByLabel('Attribution').selectOption('complete')
  const complete = analyze(library, { ...start, view: 'complete' })
  expect(complete.count).toBeGreaterThan(personal.count)
  await expect(total).toHaveText(amount(complete.total, 'count') + ' plays')
  await page.getByRole('button', { name: 'Hours' }).click()
  await page.getByLabel('Date range').selectOption('2023-01-01')
  const recent = analyze(library, { ...start, startDate: '2023-01-01', view: 'complete', metric: 'duration' })
  await expect(total).toHaveText(amount(recent.total, 'duration') + ' hours')
  await expect(page.locator('.rank').first()).toContainText(recent.artists[0].name)
  await expect(page.getByLabel('Source')).toHaveCount(0)
  await page.getByLabel('Listener').selectOption('inez-marsh')
  await expect(page.getByRole('button', { name: 'Hours', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.locator('.quality summary')).toContainText('estimated hours')
  await expect(total).toContainText('hours')
  await page.getByLabel('Listener').selectOption('noa-bennett')
  await expect(page.locator('.quality summary')).toContainText('Incomplete coverage')
  await page.getByRole('button', { name: 'Plays', exact: true }).click()
  await expect(total).toContainText('plays')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const rows = page.locator('button.matrix-row .matrix-name .clamp')
  const featured = await rows.allTextContents()
  await page.getByText('Choose featured artists', { exact: true }).click()
  await page.getByLabel('Find artist').fill('Glass Orchard')
  await expect(rows).toHaveText(featured)
  await page.getByRole('button', { name: 'Open Glass Orchard profile', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Glass Orchard' })).toBeFocused()
})

test('Overview, History visualizations and artist profile share focus', async ({ page }) => {
  await page.getByLabel('Attribution').selectOption('complete')
  await page.getByRole('button', { name: 'Hours', exact: true }).click()
  await page.getByLabel('Date range').selectOption('2023-01-01')
  const total = await page.getByTestId('total').innerText()
  const row = page.locator('.rank').nth(1)
  const name = await row.locator('strong').innerText()
  const path = page.getByRole('button', { name: 'Select ' + name, exact: true })
  await path.focus()
  await path.press('ArrowRight')
  await expect(page.getByRole('tooltip')).toContainText(name)
  await path.press('Enter')
  await expect(row).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#spotlight h3')).toHaveText(name)
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const selected = page.locator('button.matrix-row').nth(1)
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await selected.focus()
  await selected.press('Home')
  await expect(page.getByRole('tooltip')).toContainText('Jan 2023')
  await page.getByRole('button', { name: 'Streamgraph', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Select ' + name, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByTestId('total')).toHaveText(total)
  await expect(page.getByLabel('Date range')).toHaveValue('2023-01-01')
  await expect(page.getByLabel('Attribution')).toHaveValue('complete')
  await expect(page.getByRole('button', { name: 'Hours', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('button', { name: 'Artist heatmap', exact: true }).click()
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'View artist profile' }).click()
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeFocused()
  await expect(page.locator('.artist-profile .track').nth(3)).toBeVisible()
  await expect(page.locator('.artist-profile .track').first()).toContainText('hours')
  await page.getByRole('button', { name: 'Back to History' }).click()
  await expect(page.getByRole('button', { name: 'View artist profile' })).toBeFocused()
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('total')).toHaveText(total)
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await expect(selected).toHaveAttribute('aria-pressed', 'false')
})

test('Custom month boundaries, single month, reset and pointer selection', async ({ page }) => {
  await page.getByLabel('Date range').selectOption('custom')
  await page.getByLabel('From').fill('2020-02')
  await page.getByLabel('Through').fill('2020-02')
  await page.getByRole('button', { name: 'Apply range' }).click()
  const expected = analyze(library, {
    ...initialQuery(library),
    startDate: '2020-02-01',
    endDate: '2020-03-01',
  })
  await expect(page.getByTestId('total')).toHaveText(amount(expected.total, 'count') + ' plays')
  await page.locator('.ribbon path').nth(1).click()
  await expect(page.locator('#spotlight h3')).toHaveText(expected.artists[1].name)
  await page.getByLabel('Date range').selectOption('2015-01-01')
  await expect(page.locator('.selection')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Other', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Include Other' }).click()
  await page.getByRole('button', { name: 'Other', exact: true }).click()
  await expect(page.locator('.rank')).toHaveCount(18)
  await page.locator('.rank').nth(10).click()
  await expect(page.locator('.legend [aria-pressed=true]')).toHaveCount(1)
  const start = initialQuery(library)
  const report = analyze(library, start)
  const promoted = analyze(library, { ...start, artistId: report.artists[10].id })
  await expect(page.locator('.featured-share')).toHaveText(featuredShare(promoted, 'plays'))
})

test('Compact tablet and phone layouts support interaction with a partial source', async ({ page }) => {
  await page.getByLabel('Listener').selectOption('inez-marsh')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  for (const width of [1024, 820, 600, 360, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await expect
      .poll(() => page.locator('.matrix').evaluate((e) => e.scrollWidth - e.clientWidth))
      .toBeLessThanOrEqual(1)
  }
  await expect(page.locator('.matrix .caption')).toContainText('Monthly')
  await page.locator('button.matrix-row').nth(3).click()
  await expect(page.locator('button.matrix-row').nth(3)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Streamgraph', exact: true }).click()
  await expect(page.locator('.ribbon [aria-pressed=true]')).toHaveCount(1)
})

test('Resizing with a late monthly tooltip and cancelling custom dates are safe', async ({ page }) => {
  const range = page.getByLabel('Date range')
  await range.selectOption('custom')
  await page.getByLabel('From').fill('2022-08')
  await page.keyboard.press('Escape')
  await range.selectOption('custom')
  await expect(page.getByLabel('From')).toHaveValue('2015-01')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const cells = page.locator('.cells').first()
  const box = await cells.boundingBox()
  await cells.hover({ position: { x: box!.width - 2, y: 10 } })
  await expect(page.getByRole('tooltip')).toContainText('Dec 2025')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.matrix .caption')).toContainText('Monthly')
  await expect(page.locator('#spotlight h3')).toHaveText(
    analyze(library, initialQuery(library)).artists[0].name,
  )
})

test('Total listening shares month inspection and filters, independently of artist focus', async ({
  page,
}) => {
  const totals = page.getByRole('group', { name: 'Total listening by month' })
  const tooltip = page.getByRole('tooltip')
  const barHeights = () =>
    totals
      .locator('.listening-bar')
      .evaluateAll((bars) => bars.map((bar) => Number(bar.getAttribute('height'))))
  const query = initialQuery(library)
  const personal = analyze(library, query)
  const share = page.locator('.artist-stream .featured-share')
  await expect(share).toHaveText(featuredShare(personal, 'plays'))
  await expect(page.locator('.artist-panel-heading')).not.toContainText('%')

  await expect(totals.locator('.listening-bar')).toHaveCount(personal.months.length)
  const heights = await barHeights()
  const first = personal.months[0]
  expect(heights[0] / heights[1]).toBeCloseTo(first.value! / personal.months[1].value!, 8)
  await totals.press('Home')
  await expect(tooltip).toContainText(month(first.key))
  await expect(tooltip).toContainText(amount(first.value, 'count') + ' plays')
  const cursors = page.locator('.listening-panels .cursor-line')
  await expect(cursors).toHaveCount(2)
  expect(await cursors.first().getAttribute('x1')).toEqual(await cursors.last().getAttribute('x1'))
  await totals.press('Enter')
  await expect(tooltip).toContainText('Month pinned')
  await totals.press('Escape')
  await expect(tooltip).toHaveCount(0)

  const bar = totals.locator('.listening-bar').nth(1)
  await bar.hover()
  await expect(tooltip).toContainText(month(personal.months[1].key))
  await bar.click()
  await page.getByRole('heading', { name: 'Listening history' }).hover()
  await expect(tooltip).toContainText('Month pinned')
  await totals.press('Escape')

  await page.locator('.rank').nth(1).click()
  await expect(page.locator('.ribbon [aria-pressed=true]')).toHaveCount(1)
  expect(await barHeights()).toEqual(heights)
  await page.getByRole('button', { name: 'Include Other' }).click()
  expect(await barHeights()).toEqual(heights)
  await expect(page.getByRole('button', { name: 'Other', exact: true })).toBeVisible()
  await expect(share).toHaveText(featuredShare(personal, 'plays'))

  await page.getByLabel('Attribution').selectOption('complete')
  await totals.press('Home')
  const complete = analyze(library, { ...query, view: 'complete' })
  await expect(share).toHaveText(featuredShare(complete, 'plays'))
  await expect(tooltip).toContainText(amount(complete.months[0].value, 'count') + ' plays')
  expect(await barHeights()).not.toEqual(heights)
  await page.getByRole('button', { name: 'Hours', exact: true }).click()
  await page.getByLabel('Date range').selectOption('2023-01-01')
  const hours = analyze(library, { ...query, view: 'complete', metric: 'duration', startDate: '2023-01-01' })
  await expect(share).toHaveText(featuredShare(hours, 'hours'))
  await totals.press('Home')
  await expect(totals.locator('.listening-bar')).toHaveCount(36)
  await expect(tooltip).toContainText('Jan 2023')
  await expect(tooltip).toContainText(amount(hours.months[0].value, 'duration') + ' hours')
  await expect(page.locator('.timeline-heading').first()).toContainText('Monthly hours')

  const listener = library.listeners.find((person) => person.id === 'rowan-vale')!
  await page.getByLabel('Date range').selectOption('2015-01-01')
  await page.getByLabel('Listener').selectOption(listener.id)
  const gaps = analyze(library, { ...initialQuery(library, listener), view: 'complete', metric: 'duration' })
  await expect(share).toHaveText(featuredShare(gaps, 'hours'))
  const gap = gaps.months.find((interval) => interval.value === null)!
  await expect(totals.locator('.listening-bar')).toHaveCount(
    gaps.months.filter((interval) => interval.value !== null).length,
  )
  await expect(totals.locator(`[data-month="${gap.key}"]`)).toHaveCount(0)
  await expect(totals.locator('.time-gap').first()).toBeVisible()
  const artistPlot = page.locator('.artist-stream')
  expect(await artistPlot.locator('.time-gap').first().getAttribute('x')).toEqual(
    await totals.locator('.time-gap').first().getAttribute('x'),
  )
  const ribbon = page.locator('.ribbon path').first()
  await ribbon.press('Home')
  await expect(tooltip).toContainText(month(gaps.months[0].key))
  await expect(cursors).toHaveCount(2)
})

test('Dark mode follows the system initially and remembers an explicit choice', async ({ page }) => {
  const toggle = page.getByRole('button', { name: 'Dark mode' })
  const app = page.locator('.app')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(app).toHaveCSS('background-color', 'rgb(24, 24, 22)')
  await page.getByLabel('Attribution').selectOption('complete')
  await page.getByRole('button', { name: 'Hours', exact: true }).click()
  const total = await page.getByTestId('total').innerText()
  await page.locator('.rank').nth(1).click()
  const artist = await page.locator('.rank[aria-pressed=true] strong').innerText()

  await toggle.press('Space')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(app).toHaveCSS('background-color', 'rgb(250, 249, 245)')
  await expect(page.getByTestId('total')).toHaveText(total)
  await expect(page.getByLabel('Attribution')).toHaveValue('complete')
  await expect(page.locator('.rank[aria-pressed=true] strong')).toHaveText(artist)

  await page.reload()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await page.emulateMedia({ colorScheme: 'light' })
  await toggle.click()
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')

  await page.setViewportSize({ width: 1440, height: 960 })
  await expect(page.locator('.listening-bar').first()).toHaveCSS('fill', 'rgb(166, 161, 149)')
  await page.screenshot({ path: 'screenshots/overview-dark-desktop.png' })
  await page.getByRole('group', { name: 'Total listening by month' }).press('Home')
  await expect(page.getByRole('tooltip')).toHaveCSS('color', 'rgb(242, 239, 229)')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(toggle).toBeVisible()
  await expect(page.locator('.matrix')).toBeVisible()
  await page.screenshot({ path: 'screenshots/history-dark-mobile.png' })
  await page.getByLabel('Date range').selectOption('custom')
  const dialog = page.getByRole('dialog', { name: 'Choose dates' })
  await expect(dialog).toHaveCSS('background-color', 'rgb(24, 24, 22)')
  await expect(dialog.getByLabel('From')).toHaveCSS('color-scheme', 'dark')
})

test('Artist profile chart has readable scales, accurate inspection and coverage gaps', async ({ page }) => {
  const listener = library.listeners.find((person) => person.id === 'inez-marsh')!
  const query = initialQuery(library, listener)
  const report = analyze(library, query)
  const artist = report.artists[0]
  const gapIndex = report.months.findIndex(({ coverage }) => coverage === 'unknown')
  const zeroIndex = artist.series.indexOf(0)

  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByLabel('Listener').selectOption(listener.id)
  await expect(page.locator('.rank .spark text')).toHaveCount(0)
  await page.getByRole('button', { name: 'View artist profile' }).click()
  const figure = page.locator('.artist-history')
  const plot = figure.getByRole('group', { name: 'Listening history', exact: true })
  const ticks = plot.locator('.artist-history-tick')
  const tip = page.getByRole('tooltip')
  await expect(figure.locator('figcaption')).toContainText('Monthly plays')
  await expect(figure.locator('figcaption')).toContainText(month(report.months[0].key) + ' – ' + month(report.months.at(-1)!.key))
  await expect(plot.locator('.total-tick').first()).toHaveText('0')
  await expect(ticks).toHaveText(['2015', '2017', '2019', '2021', '2023', '2025'])
  await expect(plot.locator('.gridline')).toHaveCount(6)
  await expect(plot.locator('.partial-mark').first()).toBeAttached()
  await expect(plot.locator('.time-partial')).toHaveCount(0)
  const segments = await plot.locator('.artist-history-area').getAttribute('d')
  expect(segments!.match(/Z/g)!.length).toBeGreaterThan(1)
  await page.screenshot({ path: 'screenshots/artist-history-desktop.png', fullPage: false })

  await plot.press('Home')
  await expect(tip).toContainText(month(report.months[0].key))
  await expect(tip).toContainText('Unavailable')
  await expect(tip).toContainText('Partial coverage')
  await plot.press('ArrowRight')
  await expect(tip).toContainText(month(report.months[1].key))
  await plot.press('Escape')
  await expect(tip).toHaveCount(0)

  const gap = await plot.locator('.time-gap').nth(artist.series.slice(0, gapIndex).filter((value) => value === null).length).boundingBox()
  await page.mouse.move(gap!.x + gap!.width / 2, gap!.y + 12)
  await expect(tip).toContainText(month(report.months[gapIndex].key))
  await expect(tip).toContainText('Unavailable')
  await expect(tip).toContainText('No known coverage')
  const zero = await plot.locator('.artist-history-zero').first().boundingBox()
  await page.mouse.move(zero!.x + zero!.width / 2, gap!.y + 12)
  await expect(tip).toContainText(month(report.months[zeroIndex].key))
  await expect(tip).toContainText('0 plays')

  await page.getByRole('button', { name: 'Hours', exact: true }).click()
  const hours = analyze(library, { ...query, metric: 'duration', artistId: artist.id })
  await expect(figure.locator('figcaption')).toContainText('Monthly hours')
  await expect(figure).toContainText('Includes estimated listening time')
  const estimatedIndex = hours.months.findIndex((_, i) => (hours.selected?.durationDetails?.get(i)?.estimatedMs ?? 0) > 0)
  expect(estimatedIndex).toBeGreaterThanOrEqual(0)
  await plot.press('Home')
  for (let i = 0; i < estimatedIndex; i++) await plot.press('ArrowRight')
  await expect(tip).toContainText(amount(hours.selected!.series[estimatedIndex], 'duration') + ' hours')
  await expect(tip).toContainText('Estimated')
  await expect(tip).toContainText('Measured')
  await plot.press('Escape')
  await page.getByRole('button', { name: 'Dark mode' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(ticks).toHaveText(['2015', '2018', '2021', '2024'])
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await figure.scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'screenshots/artist-history-dark-mobile.png' })

  await page.getByLabel('Date range').selectOption({ label: 'Last year' })
  await expect(figure.locator('figcaption')).toContainText('Oct 2024 – Sep 2025')
  await expect(ticks.first()).toHaveText('Oct 2024')
  await expect(tip).toHaveCount(0)
})

test('Featured artists and pinned time persist across history charts and profile navigation', async ({ page }) => {
  await page.getByLabel('Date range').selectOption('2023-01-01')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  const report = analyze(library, { ...initialQuery(library), startDate: '2023-01-01' })
  const [first, second] = report.artists.slice(8, 10)
  const rows = page.locator('button.matrix-row .matrix-name .clamp')
  const original = await rows.allTextContents()
  await expect(rows).toHaveCount(8)
  await page.getByText('Choose featured artists', { exact: true }).click()
  const search = page.getByLabel('Find artist')
  await page.getByLabel('Featured count').selectOption('4')
  await expect(rows).toHaveCount(4)
  await page.getByLabel('Featured count').selectOption('8')
  await page.getByLabel('Heatmap intensity').selectOption('peak')
  await expect(page.locator('.matrix .caption').last()).toContainText('each artist’s peak')
  for (const artist of [first, second]) {
    await search.fill(artist.name)
    const choice = page.getByRole('checkbox', { name: 'Feature ' + artist.name, exact: true })
    await expect(choice).not.toBeChecked()
    await choice.check()
    await expect(rows.getByText(artist.name, { exact: true })).toBeVisible()
  }
  await search.fill(first.name)
  await expect(rows.getByText(second.name, { exact: true })).toBeVisible()
  expect(await rows.allTextContents()).not.toEqual(original)

  await page.getByRole('button', { name: 'Streamgraph', exact: true }).click()
  const totals = page.getByRole('group', { name: 'Total listening by month' })
  const ribbon = page.locator('.ribbon path').first()
  const smoothed = await ribbon.getAttribute('d')
  const bars = await totals.locator('.listening-bar').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('height')))
  await page.getByLabel('Smoothing').selectOption('0')
  await expect(ribbon).not.toHaveAttribute('d', smoothed!)
  expect(await totals.locator('.listening-bar').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('height')))).toEqual(bars)
  await totals.press('Home')
  await totals.press('Enter')
  await expect(page.getByRole('tooltip')).toContainText('Jan 2023')
  await expect(page.getByRole('tooltip')).toContainText('Month pinned')
  for (const view of ['Artist heatmap', 'Artist ranks', 'Streamgraph']) {
    await page.getByRole('button', { name: view, exact: true }).click()
    if (view === 'Artist heatmap') await expect(page.getByText('Pinned Jan 2023', { exact: true })).toBeVisible()
    else await expect(page.getByRole('tooltip')).toContainText('Jan 2023')
  }
  await page.getByRole('button', { name: 'Hours', exact: true }).click()
  await expect(page.getByTestId('total')).toContainText('hours')
  const aggregation = page.getByLabel('Aggregation')
  await aggregation.selectOption('week')
  const weekly = page.getByRole('group', { name: 'Total listening by week' })
  await expect(weekly.locator('.listening-bar')).toHaveCount(
    analyze(library, { ...initialQuery(library), startDate: '2023-01-01', metric: 'duration' }, 'week')
      .months.filter((interval) => interval.value !== null).length,
  )
  await aggregation.selectOption('year')
  await page.getByRole('button', { name: 'Artist ranks', exact: true }).click()
  await page.getByLabel('Ranking values').selectOption('share')
  const category = page.getByLabel('Ranking category')
  for (const type of ['album', 'track', 'artist']) {
    await category.selectOption(type)
    await expect(category).toHaveValue(type)
    await expect(page.locator('.bump')).toBeVisible()
  }
  await page.getByRole('button', { name: 'Artist heatmap', exact: true }).click()
  const chooser = page.getByText('Choose featured artists', { exact: true })
  if (!(await search.isVisible())) await chooser.click()
  await search.fill(first.name)
  await page.getByRole('button', { name: 'Open ' + first.name + ' profile', exact: true }).click()
  const heading = page.getByRole('heading', { level: 1, name: first.name, exact: true })
  await expect(heading).toBeFocused()
  const link = page.url()
  const deepLink = await page.context().newPage()
  try {
    await deepLink.goto(link)
    await expect(deepLink.getByRole('heading', { level: 1, name: first.name, exact: true })).toBeVisible()
  } finally {
    await deepLink.close()
  }
  await page.goBack()
  await expect(page.getByLabel('Aggregation')).toHaveValue('year')
  await expect(page.getByLabel('Date range')).toHaveValue('2023-01-01')
  await expect(page.getByRole('button', { name: 'Hours', exact: true })).toHaveAttribute('aria-pressed', 'true')
  for (const artist of [first, second]) {
    await expect(rows.getByText(artist.name, { exact: true })).toBeVisible()
  }
})

test('A single local date filters listening activity', async ({ page }) => {
  await page.getByLabel('Date range').selectOption('custom')
  await page.getByLabel('Date precision').selectOption('day')
  await page.getByLabel('From').fill('2023-02-14')
  await page.getByLabel('Through').fill('2023-02-14')
  await page.getByRole('button', { name: 'Apply range' }).click()
  const expected = analyze(library, {
    ...initialQuery(library),
    startDate: '2023-02-14',
    endDate: '2023-02-15',
  })
  await expect(page.getByTestId('total')).toHaveText(amount(expected.total, 'count') + ' plays')
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Listening activity', exact: true }).click()
  for (const name of ['Listening by hour and weekday', 'Daily listening', 'Listening totals']) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
  await expect(page.getByLabel('Calendar month')).toHaveValue('2023-02')
})

test('Album and track rankings open related profiles and preserve browser history', async ({ page }) => {
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.getByLabel('Ranking category').selectOption('album')
  await page.getByLabel('Ranking values').selectOption('share')
  const ranked = page.locator('#rankings .rank').first()
  const report = analyze(library, initialQuery(library))
  const album = report.albums[0]
  await expect(ranked).toContainText(album.name)
  await expect(ranked.locator('.rank-quantity')).toHaveText(percent(album.value / report.total!))
  await ranked.click()
  const albumHeading = page.getByRole('heading', { level: 1, name: album.name, exact: true })
  await expect(albumHeading).toBeFocused()
  const tracks = page.getByRole('region', { name: 'Album listening profile' }).locator('.track')
  const firstTrack = report.tracks.find((track) => track.albumId === album.id)!
  await expect(tracks.first()).toContainText(firstTrack.name)
  await tracks.first().click()
  await expect(page.getByRole('heading', { level: 1, name: firstTrack.name, exact: true })).toBeFocused()
  await expect(page.getByRole('region', { name: 'Track listening profile' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to previous profile' }).click()
  await expect(tracks.first()).toBeFocused()
  await page.goBack()
  await expect(ranked).toBeFocused()
  await expect(page.getByLabel('Ranking category')).toHaveValue('album')
  await expect(page.getByLabel('Ranking values')).toHaveValue('share')
})
