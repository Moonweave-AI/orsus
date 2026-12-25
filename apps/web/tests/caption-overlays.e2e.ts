/** Browser geometry for Settings, dialogs, and their menus under Windows caption markers. */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { ensurePersonalSpace, openCustomize, ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

/** Height of the simulated Windows caption row. */
const CAPTION = 40

it('keeps Settings, dialogs, and menus clear of the Windows caption across fullscreen transitions', async () => {
  const scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, profile: { packages: [] } })
  try {
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 520, height: 600 }, locale: ZH_BROWSER_LOCALE })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]')
      await page.evaluate((caption) => {
        document.documentElement.setAttribute('data-windows-titlebar', '')
        document.documentElement.style.setProperty('--dsw-windows-titlebar-height', `${caption}px`)
      }, CAPTION)
      const setFullscreen = (value: boolean) => page.evaluate(
        next => document.documentElement.toggleAttribute('data-fullscreen', next), value)

      await page.evaluate(() => { window.location.hash = '#/settings/language' })
      const settings = page.getByRole('region', { name: '设置', exact: true })
      await settings.waitFor()
      const sheet = page.locator('main')
      for (const fullscreen of [false, true, false]) {
        await setFullscreen(fullscreen)
        // The app menu keeps its caption row in fullscreen, so the page stays below it.
        await expect.poll(async () => (await sheet.boundingBox())?.y).toBe(CAPTION + 8)
        const box = (await settings.boundingBox())!
        expect(box.y).toBeGreaterThan((await sheet.boundingBox())!.y)
        expect(box.y + box.height).toBe(592)
      }
      await settings.locator('button[aria-haspopup]').last().click()
      const menu = page.getByRole('listbox')
      await menu.waitFor()
      const menuRect = (await menu.boundingBox())!
      expect(menuRect.y).toBeGreaterThanOrEqual(CAPTION + 20)
      expect(menuRect.y + menuRect.height).toBeLessThanOrEqual(588)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      expect(await settings.isVisible()).toBe(true)

      const customize = await openCustomize(page)
      await customize.getByRole('button', { name: '添加', exact: true }).click()
      await page.getByRole('menuitem', { name: '从链接添加…', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '从链接添加', exact: true })
      await dialog.waitFor()
      const mask = dialog.locator('..').locator(':scope > [aria-hidden="true"]')
      // The dialog is content-sized: a short window makes it fill the height between its clearances.
      for (const height of [600, 460]) {
        await page.setViewportSize({ width: 520, height })
        for (const fullscreen of [false, true, false]) {
          await setFullscreen(fullscreen)
          const margin = fullscreen ? 20 : CAPTION + 12
          await expect.poll(async () => {
            const box = await dialog.boundingBox()
            return box !== null && box.y >= margin && box.y + box.height <= height - margin
          }, { timeout: 5_000 }).toBe(true)
          expect((await mask.boundingBox())?.y).toBe(fullscreen ? 0 : CAPTION)
          expect(await dialog.getByRole('button', { name: '关闭', exact: true }).isVisible()).toBe(true)
          expect(await dialog.getByRole('button', { name: '安装并启用' }).isVisible()).toBe(true)
        }
      }
      for (const platform of ['darwin', 'browser']) {
        await page.evaluate((value) => {
          document.documentElement.removeAttribute('data-windows-titlebar')
          document.documentElement.removeAttribute('data-fullscreen')
          if (value === 'darwin') document.documentElement.setAttribute('data-platform', value)
          else document.documentElement.removeAttribute('data-platform')
        }, platform)
        await expect.poll(async () => (await dialog.boundingBox())?.y).toBe(platform === 'darwin' ? 68 : 32)
        expect((await mask.boundingBox())?.y).toBe(0)
      }
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})
