/** The Plugins page in a real browser: its tabs, search, addresses, the connect dialog of an app, and a narrow window. */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { ensurePersonalSpace, openCustomize, ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

it('browses apps, plugins, and skills, keeps addresses, and fits a narrow window', async () => {
  const scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, profile: { packages: [] } })
  try {
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]')

      // An old address leads to the matching tab.
      const plugins = await openCustomize(page)
      await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/plugins/plugins')

      await plugins.getByRole('tab', { name: 'Apps' }).click()
      await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/plugins')
      const search = plugins.getByRole('searchbox')
      await search.fill('forgejo')
      await plugins.getByRole('button', { name: 'Forgejo', exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/plugins/forgejo')
      await plugins.getByRole('heading', { name: 'Forgejo', exact: true }).waitFor()

      // The connect dialog asks for the address and the token, and cannot be sent while they are empty.
      await plugins.getByRole('button', { name: 'Connect', exact: true }).first().click()
      const dialog = page.getByRole('dialog', { name: 'Connect Forgejo' })
      await dialog.waitFor()
      expect(await dialog.getByRole('button', { name: /^Connect/ }).isDisabled()).toBe(true)
      await dialog.getByRole('button', { name: 'Cancel' }).click()

      await page.goBack()
      await search.waitFor()
      await plugins.getByRole('tab', { name: 'Skills' }).click()
      await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/plugins/skills')

      await page.setViewportSize({ width: 390, height: 844 })
      await plugins.getByRole('tab', { name: 'Apps' }).click()
      const overflow = await plugins.locator('[data-page-scroll]').evaluate(node => node.scrollWidth - node.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
