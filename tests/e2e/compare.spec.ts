import { test, expect } from '@playwright/test'

for (const [device,width,height] of [['desktop',1440,960],['tablet',768,1024],['mobile',390,844]] as const) {
  test.describe(device, () => {
    test.use({ hasTouch: device !== 'desktop', viewport: { width, height } })
    test('Compare is readable and interactive in both themes', async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', req => { if (!req.url().startsWith('http://127.0.0.1:4183/')) errors.push(req.url()) })
      await page.goto('/')
      await page.getByRole('button',{ name: 'Compare',exact:true }).click()
      await expect(page.locator('.pair-pick')).toHaveCount(3)
      await page.evaluate(() => document.fonts.ready)
      for (const colorScheme of ['light','dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await page.screenshot({ path: 'screenshots/Compare-' + colorScheme + '-' + device + '.png', fullPage: true })
      }
      const row = page.locator('.pair-row').first()
      if (device !== 'desktop') await row.tap()
      else await row.press('Enter')
      await expect(row).toHaveAttribute('aria-expanded','true')
      const profile = page.locator('.pair-evidence button').last()
      await profile.click()
      await expect(page.getByRole('region',{ name: 'Artist listening profile' })).toBeVisible()
      await expect(page.getByLabel('Listener',{ exact:true })).toHaveValue('rowan-vale')
      await page.goBack()
      await expect(profile).toBeFocused()
      await page.getByRole('button',{ name: 'Chart help for Side by side' }).click()
      await expect(page.locator('.chart-help-copy')).toBeVisible()
      await page.getByRole('button',{ name: 'Genres',exact:true }).click()
      await row.click()
      await expect(page.locator('.pair-evidence button').first()).toBeVisible()
      await page.getByLabel('Compare with').selectOption('inez-marsh')
      await page.getByLabel('Attribution').selectOption('complete')
      await page.getByRole('button',{name:'Hours',exact:true}).click()
      await expect(page.locator('.pair')).toContainText('estimated')
      await page.getByLabel('Verified artists only').check()
      await page.getByLabel('Show preferences').selectOption('right')
      await expect(page.locator('.pair-axis')).toContainText('Inez Marsh')
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      expect(errors).toEqual([])
    })
  })
}

test('Compare search, category profiles, discovery and first recorded days restore context', async ({page}) => {
  await page.goto('/#/compare')
  for (const lens of ['Recordings','Albums']) {
    await page.getByRole('button',{name:lens,exact:true}).click()
    await page.getByLabel('Search comparison').fill('Night Ferry')
    await page.locator('.pair-row').first().click()
    await page.locator('.pair-evidence button').first().click()
    await expect(page).toHaveURL(new RegExp('/library/' + (lens === 'Albums' ? 'album' : 'track') + '/'))
    await page.goBack()
    await expect(page.getByLabel('Search comparison')).toHaveValue('Night Ferry')
  }
  await page.locator('.pair-pick h3 button').first().click()
  await expect(page.locator('h1')).toHaveText('Lower Concourse')
  await page.goBack()
  await page.locator('.pair-first button').first().click()
  await expect(page.getByRole('heading',{name:'Listening diary'})).toBeVisible()
  await page.goBack()
  await expect(page.locator('.pair-first button').first()).toBeFocused()
})
