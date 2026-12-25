/** Settings page controls share radius and card materials across the account, preset, and model sections. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AccountView } from '@moonweaveai/orsus-account/types'
import type {} from '@moonweaveai/orsus-account'
import type {} from '@moonweaveai/orsus-api-session-controller'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode,
} from './scaffold.ts'
import { openSettings, ZH_BROWSER_LOCALE } from './support.ts'

const EXPECTED = fileURLToPath(new URL('./expected/settings-appearance', import.meta.url))

/** @param element - Rendered control or card. @returns Its visible geometry and material. */
function appearance(element: Locator) {
  return element.evaluate((node) => {
    const style = getComputedStyle(node)
    return {
      radius: style.borderRadius, border: style.borderTopWidth, stroke: style.borderTopColor,
      fill: style.backgroundColor, height: Math.round(node.getBoundingClientRect().height),
    }
  })
}

/** Open the settings page on one section. */
async function openSection(page: Page, settingsName: string, label: string): Promise<Locator> {
  const settings = page.getByRole('region', { name: settingsName, exact: true })
  await settings.getByRole('navigation').getByRole('button', { name: label, exact: true }).click({ timeout: 10_000 })
  return settings
}

/** Sign the scenario in with synthetic identity and wallets; renderer, RPC, and settings remain real. */
async function launchSignedIn() {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  await scaffold.ctx.settings.mutate('ui-settings-account', [
    { op: 'set', path: ['step'], value: 'done' },
    { op: 'set', path: ['completion'], value: 'completed' },
  ])
  const account = scaffold.ctx.orsusAccount
  const state: AccountView = {
    status: 'credential-stored', attempt: null,
    links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
  }
  // The usage cards appear only for recorded activity, so one call on the day before the fixed clock is supplied.
  const time = Date.UTC(2026, 8, 14, 4)
  const mocks = [
    vi.spyOn(scaffold.ctx.sessionController, 'usageReport').mockResolvedValue({
      points: [{ time, sessionId: 'usage-chat', parentId: '', title: '周报整理', model: 'deepseek-chat',
        output: 1200, plugin: 0, skill: 0, reasoning: 300, cacheRead: 4000, cacheMiss: 1000 }],
      calls: [{ time, name: 'read_file', kind: 'plugin' }],
      messages: [{ time, model: 'deepseek-chat', cache: 'hit', role: 'assistant' }],
      longestTaskMs: 0,
      days: [],
    }),
    vi.spyOn(account, 'getState').mockResolvedValue(state),
    vi.spyOn(account, 'getProfile').mockResolvedValue({
      status: 'ready', value: { id: null, name: 'Radius example', contact: 'r***@example.com', avatarUrl: null },
    }),
    vi.spyOn(account, 'getBalance').mockResolvedValue({
      status: 'ready', value: [{ currency: 'CNY', balance: '128.50' }],
      bonusWallets: [{ currency: 'CNY', balance: '12.00' }],
    }),
    vi.spyOn(account, 'watch').mockImplementation(async function* (signal) {
      yield state
      if (signal.aborted) return
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    }),
  ]
  onTestFinished(() => { mocks.forEach((mock) => { mock.mockRestore() }) })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE, timezoneId: 'Asia/Shanghai',
  })
  await page.addInitScript(() => { Object.defineProperty(globalThis, 'orsusDesktop', { value: { protocolVersion: 1 } }) })
  // The account page's usage calendar names each of the last 365 days, so its picture needs a fixed date.
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00Z'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'zh')
  return { scaffold, page }
}

it('shares settings card materials and control sizes in both palettes', async () => {
  const { scaffold, page } = await launchSignedIn()
  const dialog = page.getByRole('region', { name: '设置', exact: true })

  for (const [palette, label] of [['light', '浅色'], ['dark', '深色']] as const) {
    await openSection(page, '设置', '外观')
    await dialog.getByRole('tablist', { name: '颜色模式', exact: true }).getByRole('tab', { name: label, exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(palette === 'dark')
    await openSection(page, '设置', '通知')
    const selector = await appearance(dialog.getByRole('button', { name: '默认权限 · 帮我批准', exact: true }))
    expect(selector).toMatchObject({ radius: '9999px', height: 32 })
    // Settings is a page in the main column, so its frame has no corner radius.
    expect((await appearance(dialog)).radius).toBe('0px')

    await openSection(page, '设置', '账号与用量统计')
    const section = dialog.getByRole('region', { name: '账号与用量统计', exact: true })
    await expect.poll(() => section.innerText()).toContain('¥128.50')
    const profile = await appearance(section.locator('[class*="_stats"]'))
    const usageCard = await appearance(section.locator('section[class*="_card"]').first())
    const material = { radius: profile.radius, border: profile.border, fill: profile.fill }
    expect(material).toMatchObject({ radius: '12px', border: '0px' })
    expect(material.fill).not.toBe('rgba(0, 0, 0, 0)')
    expect(usageCard).toMatchObject(material)
    const topUpButton = section.getByRole('button', { name: '充值', exact: true })
    const topUp = await appearance(topUpButton)
    expect(topUp).toMatchObject({ radius: '9999px', height: 28 })
    await compareOrRefreshGolden(join(EXPECTED, 'account.expected.md'),
      await captureStableAria(page, 'section[aria-label="账号与用量统计"]', scaffold.workspaceCwd), webSnapshotMode())

    await openSection(page, '设置', '会话预设')
    const preset = dialog.locator('li[data-agent-preset-id]').first()
    await preset.waitFor()
    // On the full Settings page presets are flat rows, not cards (AgentPresetSection.module.css [data-full-page]).
    expect((await appearance(preset)).radius).toBe('0px')

    await openSection(page, '设置', '模型')
    await dialog.getByRole('button', { name: '添加模型提供商', exact: true }).click()
    // The full page adds a provider in a side sheet, outside the settings region.
    const sheet = page.getByRole('dialog', { name: '添加模型提供商', exact: true })
    const field = sheet.getByRole('button', { name: '提供商' }).and(sheet.locator('[aria-haspopup="listbox"]'))
    await field.waitFor()
    // Control heights are read once the sheet's entry motion, which scales it, has finished.
    await expect.poll(() => sheet.evaluate(element => document.getAnimations().filter(animation =>
      animation.playState === 'running' && animation.effect instanceof KeyframeEffect
      && animation.effect.target?.contains(element) === true).length)).toBe(0)
    expect(await appearance(field)).toMatchObject({ radius: '8px', height: 32 })
    const save = await appearance(sheet.getByRole('button', { name: '保存', exact: true }))
    expect(save).toMatchObject({ radius: '9999px', height: 32 })
    await compareOrRefreshGolden(join(EXPECTED, `${palette}.expected.md`),
      JSON.stringify({ card: material, selector, topUp, save }, null, 2), webSnapshotMode())
    await sheet.getByRole('button', { name: '取消', exact: true }).click()
  }
})

// The account section has no usage link at present; this check fails until one is offered.
it('sizes the usage link like the account controls', async () => {
  const { page } = await launchSignedIn()
  const dialog = await openSection(page, '设置', '账号与用量统计')
  const usage = dialog.getByRole('link', { name: '查询用量', exact: true })
  await usage.waitFor({ timeout: 10_000 })
  expect(await appearance(usage)).toMatchObject({ radius: '9999px', height: 28 })
})

// Skipped: no page shows built-in plugin cards. Customize lists plugins as flat rows with a top rule (Customize.module.css .shelfCard)
// and has no built-in inventory.
it.skip('gives built-in plugin entries the settings card material', async () => {
  const { page } = await launchSignedIn()
  const dialog = await openSection(page, '设置', '账号与用量统计')
  const stats = dialog.locator('[class*="_stats"]')
  await stats.waitFor()
  const profile = await appearance(stats)
  await openSection(page, '设置', '内置插件')
  await dialog.getByRole('button', { name: /^全局/ }).click()
  const plugin = dialog.locator('[data-plugin-scope="global"] [data-plugin-entry]').first()
  await plugin.waitFor()
  expect(await appearance(plugin)).toMatchObject({
    radius: profile.radius, border: profile.border, stroke: profile.stroke, fill: profile.fill,
  })
})

it('applies personal density and restores it from the Host on reload', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1249, height: 820 }, locale: 'en-US', colorScheme: 'light' })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

  async function openAppearance() {
    await openSettings(page, 'en')
    return await openSection(page, 'Settings', 'Appearance')
  }

  const dialog = await openAppearance()
  const density = dialog.getByRole('tablist', { name: 'Interface density', exact: true })
  const bodyToken = (name: string) => page.locator('body').evaluate((element, property) => getComputedStyle(element).getPropertyValue(property).trim(), name)
  const rowHeight = () => density.evaluate(element => element.parentElement?.getBoundingClientRect().height ?? 0)
  const defaultRow = await rowHeight()

  await density.getByRole('tab', { name: 'Comfortable', exact: true }).click()
  await expect.poll(() => bodyToken('--dsw-ui-density-offset')).toBe('4px')
  await expect.poll(rowHeight).toBe(defaultRow + 4)

  await page.reload({ waitUntil: 'load' })
  await expect.poll(() => bodyToken('--dsw-ui-density-offset')).toBe('4px')
  const restored = await openAppearance()
  await expect.poll(() => restored.getByRole('tablist', { name: 'Interface density', exact: true })
    .getByRole('tab', { name: 'Comfortable', exact: true }).getAttribute('aria-selected')).toBe('true')
  await restored.getByRole('button', { name: 'Reset appearance', exact: true }).click()
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect.poll(() => bodyToken('--dsw-ui-density-offset')).not.toBe('4px')
})

// The member Appearance page has no accent color preference at present (themes
// carry the accent); this check fails until one is offered.
it('applies a personal accent and restores it from the Host on reload', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1249, height: 820 }, locale: 'en-US', colorScheme: 'light' })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

  async function openAppearance() {
    await openSettings(page, 'en')
    return await openSection(page, 'Settings', 'Appearance')
  }

  const dialog = await openAppearance()
  const bodyToken = (name: string) => page.locator('body').evaluate((element, property) => getComputedStyle(element).getPropertyValue(property).trim(), name)
  await dialog.getByRole('group', { name: 'Accent color', exact: true })
    .getByRole('button', { name: 'Teal', exact: true }).click({ timeout: 10_000 })
  await expect.poll(() => bodyToken('--dsw-alias-link')).toBe('#24656a')
  await expect.poll(() => scaffold.ctx.settings.describe().find(row => row.ns === 'ui-theme')?.value)
    .toMatchObject({ accent: 'teal' })

  await page.reload({ waitUntil: 'load' })
  await expect.poll(() => bodyToken('--dsw-alias-link')).toBe('#24656a')
  const restored = await openAppearance()
  await expect.poll(() => restored.getByRole('button', { name: 'Teal', exact: true }).getAttribute('aria-pressed')).toBe('true')
  await restored.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect.poll(() => bodyToken('--dsw-alias-link')).not.toBe('#24656a')
})
