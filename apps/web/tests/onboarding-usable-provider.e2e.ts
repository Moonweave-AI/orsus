// Keyless browser e2e: a user who configures some OTHER provider is not asked
// for the official Orsus key. The shipped composition offers a direct DeepSeek
// route, so first use starts at the provider picker on Models. The Orsus
// adapter stays mounted without a credential throughout. Zero model calls:
// configuration is pure settings/credentials/llm-domain traffic.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { chooseSelectOption, openSettings, ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/onboarding-usable-provider', import.meta.url))
const DISMISSED_EXPECTED = join(SNAPSHOT_DIR, 'dismissed.expected.md')
const MODE = webSnapshotMode()
/** The Orsus account and API-key steps of first use. */
const FIRST_RUN_DIALOGS = ['开始使用', '添加一个 API Key 开始使用']

describe.skipIf(MODE === 'record')('web e2e: another usable provider ends first-run onboarding', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ orsusMissingCredential: true })
    browser = await chromium.launch()
    // The scenario asserts the shipped Chinese copy, so the browser asks for it.
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('starts first use at the provider picker instead of asking for an Orsus key', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-onboarding-setup-card-cancel'))
    await openSettings(page, 'zh')
    const settings = page.getByRole('region', { name: '设置', exact: true })
    await settings.waitFor({ timeout: 10_000 })
    for (const name of FIRST_RUN_DIALOGS) expect(await page.getByRole('dialog', { name, exact: true }).count()).toBe(0)
    await settings.getByRole('button', { name: '模型', exact: true }).click()

    const add = settings.getByRole('button', { name: '添加模型提供商' })
    await expect.poll(async () => add.isEnabled(), { timeout: 10_000 }).toBe(true)
    await add.click()
    const sheet = page.getByRole('dialog', { name: '添加模型提供商', exact: true })
    await chooseSelectOption(sheet, '提供商', 'minimax-cn')
    await sheet.getByRole('textbox', { name: 'API 密钥', exact: true }).waitFor({ timeout: 10_000 })

    // Cancelling the draft stores nothing and opens no other prompt.
    await sheet.getByRole('button', { name: '取消', exact: true }).click()
    await sheet.waitFor({ state: 'detached', timeout: 10_000 })
    expect(await page.getByRole('dialog').count()).toBe(0)
    const dismissed = await captureStableAria(page, '[role="region"][data-section="models"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(DISMISSED_EXPECTED, dismissed, MODE)

    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('stops prompting for Orsus once the other provider can serve requests', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-onboarding-other-provider'))
    const settings = page.getByRole('region', { name: '设置', exact: true })
    await settings.getByRole('button', { name: '添加模型提供商' }).click()
    const sheet = page.getByRole('dialog', { name: '添加模型提供商', exact: true })
    await chooseSelectOption(sheet, '提供商', 'minimax-cn')
    await sheet.getByRole('textbox', { name: 'API 密钥', exact: true }).fill('sk-e2e-minimax')
    await sheet.getByRole('button', { name: '保存', exact: true }).click()
    await settings.getByText('已保存 minimax-cn。', { exact: true }).waitFor({ timeout: 15_000 })

    // Only minimax-cn is reachable; Orsus still holds no credential.
    const document = await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')
    expect(document).toContain('apiKeyEnv: MINIMAX_CN_API_KEY')
    const credentials = await readFile(join(scaffold.harnessHome, '.credentials.yaml'), 'utf8')
    expect(credentials).toContain('MINIMAX_CN_API_KEY: sk-e2e-minimax')
    expect(credentials).not.toContain('ORSUS_API_KEY')

    const warningsBefore = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningsBefore)
    await page.waitForSelector('[class*="frame"]', { timeout: 15_000 })
    // The regression: the step read only the official route's credential, so a
    // fully configured user was taken over on every blank session.
    for (const name of FIRST_RUN_DIALOGS) {
      await expect.poll(async () => page.getByRole('dialog', { name, exact: true }).count(), { timeout: 10_000 }).toBe(0)
    }
    expect(await page.locator('#root').evaluate(root => (root as HTMLElement).inert)).toBe(false)

    // The Models page agrees: the configured provider is a row and no key field is open.
    await openSettings(page, 'zh')
    await settings.waitFor({ timeout: 10_000 })
    await settings.getByRole('button', { name: '模型', exact: true }).click()
    await settings.getByRole('button', { name: '编辑 minimax-cn' }).waitFor({ timeout: 10_000 })
    expect(await settings.getByRole('textbox', { name: 'API 密钥', exact: true }).count()).toBe(0)

    expect((await page.content()).includes('sk-e2e-minimax')).toBe(false)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, ['dismissed.expected.md'])
  })
})
