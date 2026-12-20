import { expect, test } from '@playwright/test'
import { generateLibrary } from '../../src/data/synthetic.ts'
import { analyze } from '../../src/analytics/report.ts'
import { initialQuery } from '../../src/app/query.ts'
import { amount } from '../../src/app/format.ts'

import { reconcile } from '../../src/analytics/reconcile.ts'
const library = reconcile(generateLibrary()).history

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
    for (const concept of ['Archive', 'Atlas']) {
      await page.getByRole('button', { name: concept, exact: true }).click()
      await expect(page.locator('.app')).toHaveClass(new RegExp(concept.toLowerCase()))
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.screenshot({
        path: 'screenshots/' + concept.toLowerCase() + '-' + device + '.png',
        fullPage: true,
      })
    }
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
  await page.getByRole('button', { name: 'Atlas', exact: true }).click()
  await page.getByLabel('Find artist').fill('Glass Orchard')
  await expect(page.locator('button.matrix-row')).toHaveCount(1)
  await page.locator('button.matrix-row').first().click()
  await expect(page.locator('h3')).toHaveText('Glass Orchard')
})

test('Ribbon, tooltip, ranking, matrix and concept share focus', async ({ page }) => {
  const row = page.locator('.rank').nth(1)
  const name = await row.locator('strong').innerText()
  const path = page.getByRole('button', { name: 'Select ' + name, exact: true })
  await path.focus()
  await path.press('ArrowRight')
  await expect(page.getByRole('tooltip')).toContainText(name)
  await path.press('Enter')
  await expect(row).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('h3')).toHaveText(name)
  await page.getByRole('button', { name: 'Atlas', exact: true }).click()
  await expect(page.locator('h3')).toHaveText(name)
  await expect(page.locator('button.matrix-row').nth(1)).toHaveAttribute('aria-pressed', 'true')
  await page.locator('button.matrix-row').nth(2).click()
  const next = await page.locator('h3').innerText()
  expect(next).not.toEqual(name)
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.locator('.rank').nth(2)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await expect(page.locator('.selection')).toHaveCount(0)
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.locator('.matrix')).toBeVisible()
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
  await expect(page.locator('h3')).toHaveText(expected.artists[1].name)
  await page.getByLabel('Date range').selectOption('2015-01-01')
  await expect(page.locator('.selection')).toHaveCount(0)
  await page.locator('.legend button').last().click()
  await expect(page.locator('.rank')).toHaveCount(18)
  await page.locator('.rank').nth(10).click()
  await expect(page.locator('.legend [aria-pressed=true]')).toHaveCount(1)
})

test('Compact tablet and phone layouts support interaction with a partial source', async ({ page }) => {
  await page.getByLabel('Listener').selectOption('inez-marsh')
  await page.getByRole('button', { name: 'Atlas', exact: true }).click()
  for (const width of [1024, 820, 600, 360, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await expect
      .poll(() => page.locator('.matrix').evaluate((e) => e.scrollWidth - e.clientWidth))
      .toBeLessThanOrEqual(1)
  }
  await expect(page.locator('.matrix .caption')).toContainText('Quarterly')
  await page.locator('button.matrix-row').nth(3).click()
  await expect(page.locator('button.matrix-row').nth(3)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Timeline', exact: true }).click()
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
  await page.getByRole('button', { name: 'Atlas', exact: true }).click()
  const cells = page.locator('.cells').first()
  const box = await cells.boundingBox()
  await cells.hover({ position: { x: box!.width - 2, y: 10 } })
  await expect(page.getByRole('tooltip')).toContainText('Dec 2025')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.matrix .caption')).toContainText('Quarterly')
  await expect(page.locator('h3')).toHaveText(analyze(library, initialQuery(library)).artists[0].name)
})
