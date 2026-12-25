/** Optional message bundle loads its browser settings without enabling message acquisition. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { ensurePersonalSpace, openPlugin, ORGANIZATION_PROFILE } from './customize-support.ts'
import { newEnglishPage } from './support.ts'

it('loads the message bundle page, persists settings, and keeps the native runtime disabled', async () => {
  const root = fileURLToPath(new URL('../../../packages/experimental/', import.meta.url))
  const scaffold = await launchWebScaffold({
    ...ORGANIZATION_PROFILE,
    profile: { packages: [
      { dir: join(root, 'messages-profile'), enabled: true },
      { dir: join(root, 'messages') },
      { dir: join(root, 'client-ui-messages') },
    ] },
  })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    await ensurePersonalSpace(scaffold)
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const consoleWatch = watchConsole(page)
    const open = async () => {
      const panel = await openPlugin(page, 'WeChat & QQ Messaging')
      await panel.getByRole('tab', { name: 'Settings', exact: true }).click()
      await panel.getByLabel('Private storage directory', { exact: true }).waitFor()
      return panel
    }
    // The webhook address carries the port this run listens on.
    const replacements = [[scaffold.harnessHome, '{{home}}'], [new URL(scaffold.authenticatedUrl).origin, '{{origin}}']] as const
    await page.goto(scaffold.authenticatedUrl)
    let panel = await open()
    expect([...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'messages')?.fiber).toBeDefined()
    expect(await panel.getByRole('switch', { name: 'Allow message queries' }).getAttribute('aria-checked')).toBe('false')
    await panel.getByText('Configured WeChat sources can run continuously when their existing Keychain credentials are accessible.', { exact: false }).waitFor()
    await panel.getByText('Message runtime is disabled.', { exact: true }).waitFor()
    await panel.getByLabel('Private storage directory', { exact: true }).fill(join(scaffold.harnessHome, 'private-messages'))
    await panel.getByLabel('Authorized account IDs', { exact: true }).fill('test-account')
    await panel.getByLabel('Authorized conversation IDs', { exact: true }).fill('test-conversation')
    await panel.getByLabel('Native service executable', { exact: true }).fill(join(scaffold.harnessHome, 'message-service'))
    await panel.getByLabel('Executable SHA-256', { exact: true }).fill('0'.repeat(64))
    for (const [label, value] of [['Request timeout (ms)', '10000'], ['Maximum concurrent requests', '4'], ['Shutdown timeout (ms)', '5000'], ['Native health check interval (ms)', '5000'], ['Native reconnect delay (ms)', '5000']] as const) {
      await panel.getByLabel(label, { exact: true }).fill(value)
    }
    await panel.getByRole('button', { name: 'Add WeChat source', exact: true }).click()
    await panel.getByLabel('WeChat db_storage directory', { exact: true }).fill(join(scaffold.harnessHome, 'test-account/db_storage'))
    await panel.getByLabel('Source account ID', { exact: true }).fill('test-account')
    await panel.getByLabel('Verified reader executable', { exact: true }).fill(join(scaffold.harnessHome, 'wechat-scan'))
    await panel.getByLabel('Reader SHA-256', { exact: true }).fill('a'.repeat(64))
    await panel.getByRole('button', { name: 'Configure QQ provider', exact: true }).click()
    await panel.getByLabel('QQ account number', { exact: true }).fill('10001')
    await panel.getByLabel('Authorized account IDs', { exact: true }).fill('test-account, 10001')
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    const saved = () => readFile(join(scaffold.harnessHome, 'profiles/scaffold/cordis.patch.yml'), 'utf8')
    await expect.poll(saved, { timeout: 10000 }).toContain('test-conversation')
    await expect.poll(() => panel.getByRole('button', { name: 'Save', exact: true }).isDisabled()).toBe(true)
    await page.reload()
    panel = await open()
    expect(await panel.getByLabel('Authorized account IDs', { exact: true }).inputValue()).toBe('test-account, 10001')
    expect(await panel.getByLabel('Authorized conversation IDs', { exact: true }).inputValue()).toBe('test-conversation')
    expect(await panel.getByLabel('Source account ID', { exact: true }).inputValue()).toBe('test-account')
    expect(await panel.getByLabel('QQ account number', { exact: true }).inputValue()).toBe('10001')
    expect(await panel.getByRole('button', { name: 'Prepare built-in provider', exact: true }).isDisabled()).toBe(true)
    expect(await panel.getByRole('button', { name: 'Export captured messages', exact: true }).first().isDisabled()).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect([...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'messages')?.fiber).toBeDefined()
    expect(await panel.getByRole('switch', { name: 'Allow message queries' }).getAttribute('aria-checked')).toBe('false')
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/messages-settings.expected.md', import.meta.url)), await captureStableAria(page, '[data-plugin-page]', scaffold.workspaceCwd, { replacements }), webSnapshotMode())
    const entry = [...scaffold.ctx.loader.entries()].find(row => row.options.id === 'messages')
    if (entry === undefined) throw new Error('message_entry_missing')
    await scaffold.ctx.settings.update('messages', { qqBridge: {
      enabled: false, account: '10001', socket: join(scaffold.harnessHome, 'qq/bridge.sock'),
      intervalMs: 1000, requestTimeoutMs: 5000, responseBytes: 65536, historyPages: 10,
    } })
    await page.reload()
    panel = await open()
    await panel.getByRole('switch', { name: 'Local QQ capture', exact: true }).waitFor()
    expect(await panel.getByRole('link', { name: 'Open provider signature-service authorization' }).count()).toBe(0)
    expect(await panel.getByRole('button', { name: 'Open QQ login window', exact: true }).isDisabled()).toBe(true)
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/messages-local-qq.expected.md', import.meta.url)), await captureStableAria(page, '[data-plugin-page]', scaffold.workspaceCwd, { replacements }), webSnapshotMode())
    expect(consoleWatch.pageErrors).toEqual([])
  } finally {
    await browser?.close()
    await scaffold.close()
  }
}, 90000)
