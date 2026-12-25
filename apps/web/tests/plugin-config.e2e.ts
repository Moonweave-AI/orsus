// Web e2e scenario: plugin configuration — the Agent loop, shell and web search
// sections of the Settings page, one field edited through the real wire down to
// `$ORSUS_HOME/cordis.patch.yml`, the override badge and reset that layering
// produces, and a community bundle's row configuration registered by its own
// browser half on its Customize page. Zero model calls: everything is client
// state plus the settings document and the profile on a blank frame, so there
// is no fixture and a stray stream would fail loud on the open llm seam.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { join } from 'node:path'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  ensurePersonalSpace, openCustomize, openPlugin, ORGANIZATION_PROFILE, PLUGIN_CATEGORIES, pluginCategories,
} from './customize-support.ts'
import { openSettings, ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/plugin-config', import.meta.url))
const OFFICIAL_EXPECTED = join(SNAPSHOT_DIR, 'official.expected.md')
const ROW_EXPECTED = join(SNAPSHOT_DIR, 'row.expected.md')
const FIXTURE_PLUGINS = fileURLToPath(new URL('./fixtures/plugins', import.meta.url))
const MODE = webSnapshotMode()

describe('web e2e: plugin configuration pages', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    // The live-client fixture is a bundle with a browser half; switched on
    // below, that half registers its row's configuration into its Customize page.
    scaffold = await launchWebScaffold({
      ...ORGANIZATION_PROFILE,
      orsusSearch: { apiKeyEnv: 'ORSUS_PLUGIN_CONFIG_E2E_UNUSED_KEY' },
      profile: { packages: [{ dir: join(FIXTURE_PLUGINS, 'fixture-live-client') }] },
    })
    await ensurePersonalSpace(scaffold)
    browser = await chromium.launch()
    // Chinese browser: the pages assert the localized copy the client derives
    // from it, as the rest of the settings surface does.
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** The Settings page region. */
  function settingsPage(): Locator {
    return page.getByRole('region', { name: '设置', exact: true })
  }

  /** Open one section of the Settings page and wait for its form. */
  async function openSection(title: string): Promise<Locator> {
    if (await settingsPage().count() === 0) await openSettings(page, 'zh')
    const settings = settingsPage()
    await settings.getByRole('button', { name: title, exact: true }).click()
    await settings.locator('[id^="plugin-config-"]').first().waitFor({ timeout: 10_000 })
    return settings
  }

  /** The settings document as the Host has written it so far. */
  async function settingsDocument(): Promise<string> {
    return readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8').catch(() => '')
  }

  it('lists the configuration sections in Settings and the shipped capabilities in Customize', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-cards'))
    await openSettings(page, 'zh')
    for (const title of ['Agent 循环', '终端', '网页搜索']) {
      await settingsPage().getByRole('button', { name: title, exact: true }).waitFor({ timeout: 20_000 })
    }
    const customize = await openCustomize(page)
    for (const title of ['子智能体', '网页搜索', '智能体循环', '终端']) {
      await customize.getByRole('button', { name: title, exact: true }).waitFor({ timeout: 20_000 })
    }
    // A card opens the plugin's page; the fields stay in Settings.
    expect(await page.getByLabel('命令超时（毫秒）').count()).toBe(0)
    const snapshot = await captureStableAria(page, '[data-customize-page]', scaffold.workspaceCwd, {
      replacements: [[FIXTURE_PLUGINS, '{{fixtures}}']],
    })
    await compareOrRefreshGolden(OFFICIAL_EXPECTED, snapshot, MODE)
    // The snapshot records neither a search field's placeholder nor a closed menu's options.
    expect(await customize.getByRole('searchbox', { name: '搜索', exact: true }).getAttribute('placeholder')).toBe('搜索插件')
    expect(await pluginCategories(page)).toEqual(PLUGIN_CATEGORIES)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('saves the SearXNG base URL and resets it to the deployment default', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-search-api-settings'))
    const panel = await openSection('网页搜索')
    const endpoint = panel.locator('#plugin-config-web-search-endpoint')
    const save = panel.getByRole('button', { name: '保存', exact: true })
    expect(await endpoint.inputValue()).toBe('')
    expect(await save.isDisabled()).toBe(true)
    expect(await panel.getByText(/^已开启 JSON 结果/).count()).toBe(1)
    await endpoint.fill('http://127.0.0.1:8888')
    await save.click()
    await expect.poll(() => save.isDisabled()).toBe(true)
    await expect.poll(settingsDocument).toContain('baseURL: http://127.0.0.1:8888')
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await openSection('网页搜索')
    expect(await endpoint.inputValue()).toBe('http://127.0.0.1:8888')
    const snapshot = await captureStableAria(page, '[role="region"][data-section]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'web-search.expected.md'), snapshot, MODE)
    await panel.getByRole('button', { name: '恢复默认', exact: true }).click()
    expect(await endpoint.inputValue()).toBe('')
    await save.click()
    await expect.poll(() => save.isDisabled()).toBe(true)
    await expect.poll(settingsDocument).not.toContain('http://127.0.0.1:8888')
    expect(tripwire.pageErrors).toEqual([])
  })

  // Skipped: no page edits the subagent depth and capacity limits.
  it.skip('saves subagent limits and resets them to the deployment defaults', () => {})

  // Skipped: the subagent limit fields and their explanations have no page.
  it.skip('opens field explanations with the keyboard and retains unsaved edits', () => {})

  // Skipped: no page edits the models an Agent may choose for its subagents.
  it.skip('saves limits and the model allowlist together from the shared card', () => {})

  it('stages an edit and writes it only when saved', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-write'))
    const panel = await openSection('终端')
    const entry = [...scaffold.ctx.loader.entries()].find(row => row.options.id === 'bash-sandbox')!
    const fiber = entry.fiber

    const timeout = panel.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })
    // The composed default this deployment ships, before any user layer.
    expect(await timeout.inputValue()).toBe('60000')
    await timeout.fill('12000')
    await timeout.blur()

    // Nothing crosses the wire until the user saves: leaving the control is
    // not a decision to store the value.
    expect(await settingsDocument()).not.toContain('timeoutMs')
    const save = panel.getByRole('button', { name: '保存', exact: true })
    await expect.poll(() => save.isEnabled(), { timeout: 5_000 }).toBe(true)
    await save.click()

    await expect.poll(async () => (await settingsDocument()).includes('timeoutMs: 12000'), { timeout: 10_000 })
      .toBe(true)
    expect(scaffold.ctx.shell.resolve({ command: 'true' }).timeoutMs).toBe(12000)
    expect(entry.fiber === fiber).toBe(true)
    // Presence in the user layer is what the badge reports, and the reset is
    // offered only for a field that has one.
    await expect.poll(() => panel.getByText('已覆盖').count(), { timeout: 5_000 }).toBe(1)
    expect(await panel.getByRole('button', { name: '恢复默认' }).count()).toBe(1)
    // A settled form offers no save to repeat.
    await expect.poll(() => save.isDisabled(), { timeout: 5_000 }).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('drops a staged edit when the page is left, without touching the document', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-leave'))
    const panel = await openSection('终端')
    const timeout = panel.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })

    await timeout.fill('7000')
    await openSection('网页搜索')
    await openSection('终端')

    await expect.poll(() => panel.getByLabel('命令超时（毫秒）').inputValue(), { timeout: 5_000 }).toBe('12000')
    expect(await settingsDocument()).toContain('timeoutMs: 12000')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('refuses to save a draft that is not a number', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-invalid'))
    const panel = await openSection('终端')
    const timeout = panel.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })

    await timeout.fill('soon')

    const save = panel.getByRole('button', { name: '保存', exact: true })
    await expect.poll(() => save.isDisabled(), { timeout: 5_000 }).toBe(true)
    expect(await panel.getByText('请填数字；留空表示使用默认值。').count()).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('clears the field back to the composed default on reset', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-reset'))
    // Visiting another section first drops the unsaved draft of the case above.
    await openSection('网页搜索')
    const panel = await openSection('终端')
    const timeout = panel.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })
    expect(await timeout.inputValue()).toBe('12000')

    // The reset stages the composed default; the document still carries the
    // override until the save lands.
    await panel.getByRole('button', { name: '恢复默认' }).click()
    await expect.poll(() => timeout.inputValue(), { timeout: 5_000 }).toBe('60000')
    expect(await settingsDocument()).toContain('timeoutMs: 12000')

    await panel.getByRole('button', { name: '保存', exact: true }).click()

    await expect.poll(async () => (await settingsDocument()).includes('timeoutMs'), { timeout: 10_000 })
      .toBe(false)
    expect(await timeout.inputValue()).toBe('60000')
    expect(await panel.getByText('已覆盖').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('renders a community bundle\'s row configuration, registered by its browser half, on the bundle\'s page', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-row'))
    // Off, the bundle's browser half is not loaded and its page has nothing to configure.
    let detail = await openPlugin(page, '@fixture/live-client')
    expect(await detail.getByRole('tab', { name: '设置', exact: true }).count()).toBe(0)

    // Switched on, the Host recomposes and the browser half mounts without a reload.
    const customize = await openCustomize(page)
    await customize.getByRole('switch', { name: '启用 @fixture/live-client' }).click()
    detail = await openPlugin(page, '@fixture/live-client')
    await detail.getByRole('tab', { name: '设置', exact: true }).click({ timeout: 30_000 })
    const form = detail.getByRole('form', { name: '动态插件配置' })
    await form.getByLabel('问候语').fill('你好')
    await form.getByRole('button', { name: '保存' }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.liveSaves), { timeout: 5_000 }).toBe('1')

    const snapshot = await captureStableAria(page, '[data-plugin-config]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(ROW_EXPECTED, snapshot, MODE)

    // Another plugin's page is another subject; the fixture's configuration stays with its bundle.
    detail = await openPlugin(page, '终端')
    expect(await detail.locator('[data-live-config]').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('renders a bundle\'s detail action, badge and section contributions', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-detail'))
    // The case above switched the bundle on, so its browser half is mounted.
    let detail = await openPlugin(page, '@fixture/live-client')
    for (const place of ['action', 'badge', 'section']) {
      await expect.poll(() => detail.locator(`[data-live-${place}="bundle"]`).count(), { timeout: 10_000 }).toBe(1)
    }
    // The settings control of a running component opens the sections contributed for that component.
    expect(await detail.locator('[data-live-section="row"]').count()).toBe(0)
    const settings = detail.getByRole('button', { name: /的设置$/ })
    await settings.click()
    await expect.poll(() => detail.locator('[data-live-section="row"]').count(), { timeout: 5_000 }).toBe(1)
    await settings.click()
    await expect.poll(() => detail.locator('[data-live-section="row"]').count(), { timeout: 5_000 }).toBe(0)

    // Another plugin's page is another subject.
    detail = await openPlugin(page, '终端')
    expect(await detail.locator('[data-live-action], [data-live-badge], [data-live-section]').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['bundle.expected.md', 'official.expected.md', 'row.expected.md', 'subagent.expected.md', 'web-search.expected.md'])
  })
})
