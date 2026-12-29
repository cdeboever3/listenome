import { expect, test } from '@playwright/test'

for (const [device, width, height] of [['desktop',1440,960],['tablet',768,1024],['phone',390,844]] as const) {
  test.describe(device, () => {
    test.use({ hasTouch: device !== 'desktop', viewport: { width, height } })
    test('personal discovery, profiles and saved notes stay with the listener', async ({ page }) => {
      const faults: string[] = []
      page.on('pageerror', error => faults.push(error.message))
      page.on('request', request => {
        if (!request.url().startsWith('http://127.0.0.1:4183/')) faults.push(request.url())
      })
      await page.goto('/')
      const nav = page.getByRole('button', { name: 'Discovery', exact: true })
      if (device === 'desktop') await nav.press('Enter')
      else await nav.tap()
      await expect(page.locator('.find')).toHaveCount(5)
      const lead = page.locator('.find-lead')
      await expect(lead).toContainText('The last train')
      await expect(lead.locator('img')).toBeVisible()
      await expect(page.getByLabel('Compare with')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await page.screenshot({ path: 'screenshots/Discovery-' + colorScheme + '-' + device + '.png', fullPage: true })
      }
      await lead.getByText('Why this pick').press('Enter')
      await expect(lead).toContainText('Fictional session notes')
      const profile = lead.locator('details button').first()
      await profile.click()
      await expect(page).toHaveURL(/library\/track\//)
      await page.goBack()
      await expect(profile).toBeFocused()
      await lead.getByRole('button', { name: 'Save for later' }).click()
      await page.reload()
      await page.getByRole('button', { name: 'Your list (1)' }).click()
      await expect(page.locator('.find-list')).toContainText('Personal Discovery')
      await page.getByLabel('Listener', { exact: true }).selectOption('rowan-vale')
      await expect(page.locator('.find')).toHaveCount(0)
      await expect(page.locator('.finds')).toContainText('no curated collection')
      await expect(page.locator('.finds')).not.toContainText('Night Ferry')
      await expect(page.getByRole('button', { name: /Your list/ })).toHaveCount(0)
      expect(faults).toEqual([])
    })
  })
}

test('Automatic is local to a direction and filters preserve the comparison fallback', async ({ page }) => {
  await page.goto('/#/compare')
  const curated = page.getByRole('button', { name: 'Curated', exact: true })
  await expect(curated).toHaveAttribute('aria-pressed','true')
  await page.getByRole('button', { name: 'Automatic', exact: true }).click()
  await page.getByLabel('Compare with').selectOption('noa-bennett')
  await expect(curated).toHaveCount(0)
  await expect(page.locator('.finds')).toContainText('Automatic picks')
  await page.getByLabel('Compare with').selectOption('rowan-vale')
  await expect(curated).toHaveAttribute('aria-pressed','true')
  await page.getByRole('button', { name: 'Automatic', exact: true }).click()
  await page.getByLabel('Listener', { exact: true }).selectOption('rowan-vale')
  await expect(page.getByLabel('Compare with')).toHaveValue('mira-ellis')
  await page.getByLabel('Listener', { exact: true }).selectOption('mira-ellis')
  await expect(curated).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('.pair-row').first()).toBeVisible()
})
