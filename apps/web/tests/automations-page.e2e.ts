/** The Automations page in the organization profile: creating from scratch, the table, and the layout at two widths. */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { ensurePersonalSpace, ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

it('creates a rule from an empty draft, lists it, and keeps the page usable when narrow', async () => {
  const scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, profile: { packages: [] } })
  try {
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]')
      await page.evaluate(() => { window.location.hash = '#/automations' })
      const automations = page.locator('[data-automation-page]')

      await automations.getByRole('heading', { name: 'Create an automation' }).waitFor({ timeout: 20_000 })
      await automations.getByRole('button', { name: /Build it yourself/ }).click()
      await automations.getByRole('textbox', { name: 'Name', exact: true }).fill('Weekly check')
      await automations.getByRole('textbox', { name: 'Notification text', exact: true }).fill('Look for late work.')
      await automations.getByRole('button', { name: 'Turn on', exact: true }).click()

      const table = automations.getByRole('table')
      await table.getByRole('button', { name: 'Weekly check', exact: true }).waitFor({ timeout: 20_000 })
      expect(await table.getByRole('columnheader', { name: 'Owner' }).isVisible()).toBe(true)

      await page.setViewportSize({ width: 640, height: 800 })
      await expect.poll(async () => await table.getByRole('columnheader', { name: 'Owner' }).isVisible()).toBe(false)
      expect(await automations.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)

      await table.getByRole('button', { name: 'Weekly check', exact: true }).click()
      await expect.poll(() => page.url()).toContain('#/automations/')
      await automations.getByRole('complementary', { name: 'Details' }).waitFor()
      expect(console.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
}, 120_000)
