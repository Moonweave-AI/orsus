/** Shared steps for browser tests that manage plugins on the organization profile's Customize page. */
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from 'playwright'
import type {} from '@moonweaveai/orsus-space'
import type { WebScaffold } from './scaffold.ts'

const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)

/** Scaffold options that mount the organization profile, which owns the Customize page, with the in-page folder picker. */
export const ORGANIZATION_PROFILE = {
  extraOverlayPath: [
    fileURLToPath(new URL('cordis.patch.yml', profile)),
    fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  ],
  extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
}

/**
 * Create the personal Space that the organization profile's pages need.
 * @param scaffold - running scaffold launched with {@link ORGANIZATION_PROFILE}.
 */
export async function ensurePersonalSpace(scaffold: WebScaffold): Promise<void> {
  await scaffold.ctx.spaceRegistry.ensureCleanPersonalSpace('Test owner')
}

/**
 * Refuse the memory engine's own model requests, so that a conversation recorded without memory keeps its recorded answers.
 * The replay model hands its recording to the first caller, and memory asks before the conversation does. Every other request passes.
 * @param scaffold - running scaffold launched with {@link ORGANIZATION_PROFILE} and a replay fixture.
 */
export function refuseMemoryModelRequests(scaffold: WebScaffold): void {
  scaffold.ctx.on('llm/stream', (options, next) => {
    if (options.sessionId !== undefined || !JSON.stringify(options.system ?? '').includes('memory-processing operation')) return next()
    throw new Error('This recorded conversation has no answers for memory requests')
  }, { prepend: true })
}

/**
 * Open Customize on its installed plugins, leaving any plugin page that was open.
 * @param page - signed-in browser page.
 * @returns the Customize page.
 */
export async function openCustomize(page: Page): Promise<Locator> {
  await page.evaluate(() => { window.location.hash = '#/customize/plugins' })
  const customize = page.locator('[data-customize-page]')
  await customize.locator('[data-page-scroll]').waitFor({ timeout: 20_000 })
  return customize
}

/**
 * Read the categories that the filter menu of the plugin list offers, and close the menu again.
 * @param page - signed-in browser page with Simplified Chinese texts and the plugin list open.
 * @returns the category names in menu order.
 */
export async function pluginCategories(page: Page): Promise<string[]> {
  await page.locator('[data-customize-page]').getByRole('button', { name: '筛选', exact: true }).click()
  await page.getByRole('menuitem', { name: '分类', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '自定义', exact: true }).waitFor()
  const names = await page.locator('[role="menuitemradio"]:not([data-menu-back])').allInnerTexts()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('menu').first().waitFor({ state: 'hidden' })
  return names
}

/** Categories of the plugin list in menu order. */
export const PLUGIN_CATEGORIES = ['开发工程', '调研检索', '办公文档', '浏览器与桌面', '数据与运维', '通信协作', '自定义']

/**
 * Open one installed plugin's own page from its card.
 * @param page - signed-in browser page.
 * @param name - plugin name as the card shows it.
 * @returns the plugin's page.
 */
export async function openPlugin(page: Page, name: string): Promise<Locator> {
  const customize = await openCustomize(page)
  await customize.getByRole('button', { name, exact: true }).click()
  const detail = page.locator('[data-plugin-page]')
  await detail.waitFor({ timeout: 10_000 })
  return detail
}
