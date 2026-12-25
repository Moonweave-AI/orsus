// Web e2e scenario: plugin management on the organization profile's Customize page over a
// managed scaffold profile: installed bundles, their rows, and bundle enablement. Zero
// model calls: everything is client state, seeded Session state, profile files, and the settings
// document, so there is no fixture and a stray stream would fail loud on the open llm seam.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { FiberState } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { join } from 'node:path'
import {
  SCAFFOLD_DEFAULTS_BUNDLE, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  ensurePersonalSpace, openCustomize, openPlugin, ORGANIZATION_PROFILE, PLUGIN_CATEGORIES, pluginCategories,
} from './customize-support.ts'
import {
  ZH_BROWSER_LOCALE, openSettings, PLUGIN_TOGGLE_SETTLE_MS, saveFailureShot, sidebarRows,
} from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/plugin-manager', import.meta.url))
const MANAGER_EXPECTED = join(SNAPSHOT_DIR, 'manager.expected.md')
const LIVE_EXPECTED = join(SNAPSHOT_DIR, 'live-enabled.expected.md')
const FIXTURE_PLUGINS = fileURLToPath(new URL('./fixtures/plugins', import.meta.url))
const MODE = webSnapshotMode()
/** The profile manifest's bundles as the scaffold initializes them. */
const SCAFFOLD_BUNDLES = ['@moonweaveai/orsus-base', '@moonweaveai/orsus-web-app', SCAFFOLD_DEFAULTS_BUNDLE]

/** The profile bundle list in one scaffold harness home. */
async function profileBundlesOf(home: string): Promise<string[]> {
  const manifest = JSON.parse(await readFile(join(home, 'profiles', 'scaffold', 'package.json'), 'utf8')) as {
    orsus?: { profile: { bundles: string[] } }
  }
  return manifest.orsus!.profile.bundles
}

describe('web e2e: plugin manager', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      ...ORGANIZATION_PROFILE,
      profile: { packages: [{ dir: join(FIXTURE_PLUGINS, 'fixture-bundle') }], bundles: ['@fixture/missing-bundle'] },
    })
    await ensurePersonalSpace(scaffold)
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** Change the UI language through Settings. */
  async function setLanguage(language: 'en' | 'zh'): Promise<void> {
    if ((await page.locator('html').getAttribute('lang'))?.startsWith(language) === true) return
    const current = language === 'en' ? 'zh' : 'en'
    await openSettings(page, current)
    const settings = page.getByRole('region', { name: current === 'zh' ? '设置' : 'Settings', exact: true })
    const section = current === 'zh' ? '语言与地区' : 'Language & region'
    await settings.getByRole('navigation').getByRole('button', { name: section, exact: true }).click()
    await page.getByRole('tab', { name: language === 'en' ? 'English' : '简体中文', exact: true }).click()
    await expect.poll(() => page.locator('html').getAttribute('lang')).toBe(language === 'en' ? 'en' : 'zh-CN')
    await page.keyboard.press('Escape')
  }

  /** One file under the harness home, or the empty string while it does not exist. */
  async function homeFile(...segments: string[]): Promise<string> {
    return readFile(join(scaffold.harnessHome, ...segments), 'utf8').catch(() => '')
  }

  it('keeps the toolbar actions of the plugin list on one line as the available width changes', async () => {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE, reducedMotion: 'reduce' })
    try {
      const probe = await context.newPage()
      const consoleWatch = watchConsole(probe)
      await probe.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const customize = await openCustomize(probe)
      const add = customize.getByRole('button', { name: '添加', exact: true })
      await add.waitFor()
      const toolbar = customize.getByRole('tablist').locator('xpath=ancestor::*[.//input][1]')
      for (const width of [1680, 1024, 768, 520, 440, 390]) {
        await probe.setViewportSize({ width, height: 1000 })
        await expect.poll(() => toolbar.evaluate((element) => {
          const range = document.createRange()
          const bounds = element.getBoundingClientRect()
          return Array.from(element.querySelectorAll('button')).filter((button) => {
            const rect = button.getBoundingClientRect()
            const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
            const tops: number[] = []
            while (walker.nextNode()) {
              if (!walker.currentNode.textContent?.trim()) continue
              range.selectNodeContents(walker.currentNode)
              for (const line of range.getClientRects()) tops.push(line.top)
            }
            const wrapped = tops.length > 0 && Math.max(...tops) - Math.min(...tops) >= 1
            return wrapped || rect.left < bounds.left - 1 || rect.right > bounds.right + 1
          }).map(button => button.textContent)
        }), { message: `${String(width)}px toolbar actions` }).toEqual([])
      }
      await add.click()
      await probe.getByRole('menu').waitFor()
      await probe.keyboard.press('Escape')
      await expect.poll(() => probe.getByRole('menu').count()).toBe(0)
      expect(await add.evaluate(element => element === document.activeElement)).toBe(true)
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await context.close()
    }
  })

  // Customize's loading placeholder is not tied to its plugin cards, so there is no skeleton-to-card alignment to measure.
  it.skip('aligns the first-read skeleton with the loaded plugin cards', () => {})

  // Customize has no manual refresh control.
  it.skip('delays refresh hints and keeps cards through manual refresh, failure, and retry', () => {})

  it('starts with an unavailable selected bundle and lets the user clear its error', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-missing-bundle'))
    expect((await scaffold.ctx.pluginManager.listBundles()).find(row => row.name === '@fixture/missing-bundle'))
      .toMatchObject({ enabled: true, installed: false, removable: true, error: { code: 'operation-error' }, rows: [] })
    // The page names the failure and offers the switch that its text asks for.
    const detail = await openPlugin(page, '@fixture/missing-bundle')
    await detail.getByRole('alert').getByText(/此插件加载失败/).waitFor()
    await detail.getByRole('button', { name: '卸载', exact: true }).waitFor()
    await detail.getByRole('switch', { name: '启用', exact: true }).or(detail.getByRole('switch', { name: '已启用', exact: true })).click()
    await expect.poll(() => profileBundlesOf(scaffold.harnessHome), { timeout: 10_000 }).toEqual(SCAFFOLD_BUNDLES)
    expect((await scaffold.ctx.pluginManager.listBundles()).some(row => row.name === '@fixture/missing-bundle')).toBe(false)
  }, 60_000)

  it('lists the installed bundles with their switches and leaves the installation\'s own to Settings', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-list'))
    const customize = await openCustomize(page)
    const toggle = customize.getByRole('switch', { name: '启用 @fixture/bundle', exact: true })
    await toggle.waitFor({ timeout: 20_000 })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    expect(await customize.getByRole('button', { name: '检查器', exact: true }).count()).toBe(0)
    // A bundle that is off still shows the rows its patch declares, without switches.
    const detail = await openPlugin(page, '@fixture/bundle')
    await detail.getByRole('region', { name: '组件', exact: false }).getByText('fixture-row').waitFor({ timeout: 10_000 })
    expect(await detail.getByRole('switch', { name: /fixture/i }).count()).toBe(0)
    await detail.getByRole('button', { name: '卸载', exact: true }).waitFor({ timeout: 5_000 })
    await openCustomize(page)
    await compareOrRefreshGolden(MANAGER_EXPECTED, await captureStableAria(page, '[data-customize-page]', scaffold.workspaceCwd), MODE)
    // The snapshot records neither a search field's placeholder nor a closed menu's options.
    expect(await customize.getByRole('searchbox', { name: '搜索', exact: true }).getAttribute('placeholder')).toBe('搜索插件')
    expect(await pluginCategories(page)).toEqual(PLUGIN_CATEGORIES)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps off-state switch thumbs light in both themes', async () => {
    // The off-state thumb must stay light so an operable toggle cannot read as
    // disabled, whose only other difference is reduced opacity.
    const chooseTheme = async (label: string) => {
      await openSettings(page, 'zh')
      const settings = page.getByRole('region', { name: '设置', exact: true })
      await settings.getByRole('navigation').getByRole('button', { name: '外观', exact: true }).click()
      await settings.getByRole('tablist', { name: '颜色模式', exact: true }).getByRole('tab', { name: label, exact: true }).click()
    }
    for (const [theme, label] of [['light', '浅色'], ['dark', '深色']] as const) {
      await chooseTheme(label)
      await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(theme === 'dark')
      const customize = await openCustomize(page)
      const toggle = customize.getByRole('switch', { name: '启用 @fixture/bundle', exact: true })
      await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
      const appearance = await toggle.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return {
          width: bounds.width,
          height: bounds.height,
          thumb: getComputedStyle(element.firstElementChild ?? element).backgroundColor,
          opacity: getComputedStyle(element).opacity,
        }
      })
      expect(appearance).toEqual({
        width: 32,
        height: 18,
        thumb: 'rgb(255, 255, 255)',
        opacity: '1',
      })
    }
    // Leave the shared page in the default theme for the tests after this one.
    await chooseTheme('浅色')
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(false)
  })

  it('prefers manifest icons for packages and reads exported icons for subpath plugins', async () => {
    const fixtureIcon = `data:image/svg+xml;base64,${(await readFile(join(FIXTURE_PLUGINS, 'fixture-bundle/icon.svg'))).toString('base64')}`
    const customize = await openCustomize(page)
    const images: string[] = []
    const checkImage = async (root: Locator, source: string, label: string) => {
      const image = root.locator('img').first()
      await image.waitFor()
      expect(await image.getAttribute('src')).toBe(source)
      await image.evaluate(async (node: HTMLImageElement) => { await node.decode() })
      expect(await image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
      images.push(`${label}: manifest image, decoded`)
    }
    const worktreeSvg = fileURLToPath(new URL('../../../packages/experimental/tool-worktree/icon.svg', import.meta.url))
    const worktreeIcon = `data:image/svg+xml;base64,${(await readFile(worktreeSvg)).toString('base64')}`
    // Customize draws no per-component artwork, so only each package's own icon is checked.
    const cardOf = (name: string) => customize.getByRole('button', { name, exact: true }).locator('..')
    await checkImage(cardOf('@fixture/bundle'), fixtureIcon, 'Third-party bundle card')
    await checkImage(cardOf('Git 工作树'), worktreeIcon, 'Disabled Git Worktrees card')
    await checkImage(await openPlugin(page, 'Git 工作树'), worktreeIcon, 'Git Worktrees detail')
    await checkImage(await openPlugin(page, '@fixture/bundle'), fixtureIcon, 'Third-party bundle detail')
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'icons.expected.md'), images.join('\n'), MODE)
    expect(tripwire.pageErrors).toEqual([])
  })

  // Customize has no optional feature preview on a plugin's page.
  it.skip('shows an optional feature preview before activation and leaves other plugin details unchanged', () => {})

  it('localizes independent exports and falls back per field without activating the plugins', async () => {
    // Customize names a component from its module, so the per-export copy is checked on the Host read.
    const bundle = (await scaffold.ctx.pluginManager.listBundles()).find(row => row.name === '@fixture/bundle')
    const meta = (moduleName: string) => bundle?.rows.find(row => row.moduleName === moduleName)?.meta
    expect(meta('@fixture/bundle/search')).toMatchObject({
      title: { zh: '文件搜索', en: 'File Search' }, description: { zh: '搜索工作区中的文件。' },
    })
    expect(meta('@fixture/bundle/review')).toMatchObject({ title: { zh: '代码审查' }, description: { zh: '审查工作区中的改动。' } })
    expect([...scaffold.ctx.loader.entries()].some(entry => entry.options.name.startsWith('@fixture/bundle'))).toBe(false)
  })

  it('updates built-in names and descriptions when the UI language changes', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-locale'))
    const detail = await openPlugin(page, 'Git 工作树')
    await detail.getByText('让智能体创建新的 Git 分支与工作树，并在其中继续工作。', { exact: true }).waitFor()
    try {
      await setLanguage('en')
      const english = await openPlugin(page, 'Git Worktrees')
      await english.getByText('Let the agent create a new Git branch and worktree, then continue there.', { exact: true }).waitFor()
      const customize = await openCustomize(page)
      expect(await customize.getByRole('switch', { name: 'Enable Git Worktrees', exact: true }).count()).toBe(1)
    } finally {
      await setLanguage('zh')
    }
    const customize = await openCustomize(page)
    await customize.getByRole('button', { name: 'Git 工作树', exact: true }).waitFor()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('enables the Team tools and browser plugin with one bundle switch', async () => {
    // The organization profile ships Agent Teams itself, so the bundle is installed and switched on a plain Web host,
    // through the Host operation the plugin switch calls, with the command palette that opens the Team panel.
    const scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./fixtures/command-palette.patch.yml', import.meta.url)),
      extraInstallAnchors: [fileURLToPath(new URL('../../../packages/experimental/org-system-profile/package.json', import.meta.url))],
      profile: { packages: [{ dir: fileURLToPath(new URL('../../../packages/experimental/agent-team-profile', import.meta.url)) }] },
    })
    onTestFinished(() => scaffold.close())
    const bundleName = '@moonweaveai/orsus-experimental-agent-team-profile'
    const teamRows = () => [...scaffold.ctx.loader.entries()]
      .filter(entry => ['agent-team', 'tool-agent-team', 'ui-agent-team'].includes(entry.options.id))
    const teamPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const teamTripwire = watchConsole(teamPage)
    onTestFailed(() => saveFailureShot(teamPage, 'web-e2e-plugin-manager-team'))
    try {
      const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
      const created = await scaffold.ctx.sessionController.create({ sessionId: SessionId('plugin-manager-team'), workspaceId: workspace.id })
      const agent = scaffold.ctx.agents.get(created.sessionId)
      if (agent === undefined) throw new Error('Team conversation did not mount an Agent')
      // Session actions render only after the conversation leaves its blank state.
      agent.session.append('turn/start', { turn: 1 })
      agent.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Team UI lifecycle' }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await scaffold.ctx.sessionController.rename({ sessionId: created.sessionId, title: 'Team UI lifecycle' })
      await scaffold.ctx.sessions.flush(agent.session)
      await teamPage.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await sidebarRows(teamPage).filter({ has: teamPage.getByText('Team UI lifecycle', { exact: true }) }).click()
      // The current crumb renders as plain text inside the zh-labeled hierarchy nav.
      await teamPage.getByRole('navigation', { name: '会话层级' })
        .getByText('Team UI lifecycle', { exact: true }).waitFor()
      // The Team panel opens from the command palette, which lists it only while the bundle is mounted.
      const palette = teamPage.getByRole('dialog', { name: '命令面板', exact: true })
      const teamEntry = palette.getByRole('option', { name: /^智能体团队/u })
      const searchTeam = async (): Promise<void> => {
        await teamPage.getByRole('button', { name: '搜索或跳转', exact: true }).click()
        await palette.getByRole('combobox', { name: '搜索命令、页面与会话', exact: true }).fill('智能体团队')
      }
      const closePalette = async (): Promise<void> => {
        await teamPage.keyboard.press('Escape')
        await palette.waitFor({ state: 'hidden' })
      }
      const teamEntryCount = async (): Promise<number> => {
        await searchTeam()
        const count = await teamEntry.count()
        await closePalette()
        return count
      }
      const openTeamPanel = async (): Promise<void> => {
        await searchTeam()
        await teamEntry.click()
        await teamPage.getByRole('dialog', { name: '智能体团队', exact: true }).waitFor()
      }
      expect(await teamEntryCount()).toBe(0)
      expect((await scaffold.ctx.pluginManager.setBundleEnabled(bundleName, true)).application).toBe('applied')
      try {
        await expect.poll(() => teamRows().filter(entry => entry.fiber?.state === FiberState.ACTIVE).length, { timeout: 20_000 }).toBe(3)
        await expect.poll(teamEntryCount, { timeout: 20_000 }).toBe(1)
        await openTeamPanel()
        const teamPanel = teamPage.getByRole('dialog', { name: '智能体团队', exact: true })
        await teamPanel.getByText('Team 暂不可用', { exact: true }).waitFor()
        await teamPage.reload({ waitUntil: 'load' })
        await openTeamPanel()
        await teamPanel.getByText('暂无共享任务，可以通过对话创建').waitFor()
        await teamPanel.getByText('lead', { exact: true }).waitFor()
        expect(await profileBundlesOf(scaffold.harnessHome))
          .toEqual([...SCAFFOLD_BUNDLES, '@moonweaveai/orsus-experimental-agent-team-profile'])
        const listed = (await scaffold.ctx.pluginManager.listBundles()).find(row => row.name === bundleName)
        expect(listed?.rows.map(row => row.rowId)).toEqual(expect.arrayContaining(['agent-team', 'tool-agent-team', 'ui-agent-team']))
      } finally {
        await scaffold.ctx.pluginManager.setBundleEnabled(bundleName, false)
        await expect.poll(() => teamRows().filter(entry => entry.fiber?.state === FiberState.ACTIVE).length, { timeout: 20_000 }).toBe(0)
        await expect.poll(teamEntryCount, { timeout: 20_000 }).toBe(0)
      }
      expect(teamTripwire.pageErrors).toEqual([])
      expect(teamTripwire.warnings).toEqual([])
    } finally {
      await teamPage.close()
    }
  }, 60_000)

  it('mounts the delivered Automation tasks rows without a bundle switch', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-schedule'))
    const customize = await openCustomize(page)
    expect(await customize.getByRole('switch', { name: '启用 自动化任务', exact: true }).count()).toBe(0)
    // The organization profile turns `ui-schedule` off, so the delivered rows are read from the plain Web composition.
    const delivered = await launchWebScaffold()
    try {
      const rows = [...delivered.ctx.loader.entries()].filter(entry => ['schedule', 'ui-schedule'].includes(entry.options.id))
      expect(rows).toHaveLength(2)
      expect(rows.every(entry => entry.fiber?.state === FiberState.ACTIVE)).toBe(true)
    } finally {
      await delivered.close()
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps IME confirmation Enter in install fields and submits only a plain Enter', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-ime-enter'))
    const customize = await openCustomize(page)
    await customize.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitem', { name: '从链接添加…', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '从链接添加' })
    const field = dialog.getByRole('textbox', { name: '粘贴链接、仓库、包名、命令或 JSON', exact: true })
    const manifest = await homeFile('profiles', 'scaffold', 'package.json')
    const submitted: string[] = []
    const record = (request: { url: () => string; postData: () => string | null }) => {
      if (request.postData()?.includes('installExtensionFromSource') === true) submitted.push(request.url())
    }
    page.on('request', record)
    try {
      await field.fill('ime-confirm-package')
      // The source field is multi-line: Enter adds a line, and Ctrl or Command Enter submits.
      for (const event of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
        await field.dispatchEvent('keydown', {
          key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...event,
        })
      }
      await field.press('Enter')
      expect(await field.inputValue()).toBe('ime-confirm-package\n')
      expect(submitted).toEqual([])
      await field.fill('Not A Package')
      await field.press('ControlOrMeta+Enter')
      await expect.poll(() => submitted.length, { timeout: 10_000 }).toBe(1)
    } finally {
      page.off('request', record)
    }
    expect(await homeFile('profiles', 'scaffold', 'package.json')).toBe(manifest)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }, 60_000)

  it('checks a spec before installing it and words what the check refused', async () => {
    // Customize words no per-reason refusal for a package spec, so the Host check is asserted directly.
    const manager = scaffold.ctx.pluginManager
    expect(await manager.inspect('@fixture/bundle')).toMatchObject({ status: 'refused', problem: 'already-installed' })
    expect(await manager.inspect(join(scaffold.harnessHome, 'no-such-plugin'))).toMatchObject({ status: 'refused' })
    expect(await manager.inspect('Not A Package')).toMatchObject({ status: 'refused', problem: 'invalid-spec' })
  }, 60_000)

  it('enables a bundle into the profile manifest, mounts its rows live, and switches one of them', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-enable'))
    const panel = await openCustomize(page)
    const toggle = panel.getByRole('switch', { name: '启用 @fixture/bundle' })
    await toggle.waitFor({ timeout: 20_000 })
    const mounted = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'fixture-row')
    expect(mounted()?.fiber?.state).toBeUndefined()

    await toggle.click()

    await expect.poll(() => profileBundlesOf(scaffold.harnessHome), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual([...SCAFFOLD_BUNDLES, '@fixture/bundle'])
    // A live profile: the row mounts once the whole tree recomposed, the switch is on, and nothing waits for a restart.
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).toBe(2)
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
    expect(await panel.getByText(/下次启动生效/).count()).toBe(0)
    const snapshot = await captureStableAria(page, '[data-customize-page]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(LIVE_EXPECTED, snapshot, MODE)
    // The snapshot records neither a search field's placeholder nor a closed menu's options.
    expect(await panel.getByRole('searchbox', { name: '搜索', exact: true }).getAttribute('placeholder')).toBe('搜索插件')
    expect(await pluginCategories(page)).toEqual(PLUGIN_CATEGORIES)
    // The pack's page lists its rows as the Host runs them, each with a switch that writes the profile patch.
    const detail = await openPlugin(page, '@fixture/bundle')
    const rowSwitch = detail.getByRole('region', { name: '组件', exact: false })
      .getByRole('switch', { name: '启用 @fixture/bundle', exact: true })
    await rowSwitch.waitFor({ timeout: 10_000 })
    expect(await rowSwitch.getAttribute('aria-checked')).toBe('true')
    await rowSwitch.click()
    await expect.poll(async () => (await homeFile('profiles', 'scaffold', 'cordis.patch.yml')).includes('fixture-row'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe(true)
    await expect.poll(() => rowSwitch.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
    // A disabled entry keeps its disposed fiber; only an active one counts as mounted.
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).not.toBe(2)
    await rowSwitch.click()
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).toBe(2)
    await openCustomize(page)

    await toggle.click()
    await expect.poll(() => mounted()?.fiber?.state, { timeout: 20_000 }).not.toBe(2)
    await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'manager.expected.md', 'live-enabled.expected.md', 'missing-bundle.expected.md', 'exports.expected.md', 'exports-en.expected.md', 'icons.expected.md', 'loading.expected.md', 'refresh.expected.md',
      'ime-enter.expected.md', 'header-responsive.expected.md', 'preview.expected.md',
    ])
  })
})


describe('web e2e: startup-applied plugin management', () => {
  it('saves a bundle selection that waits for the next start and keeps its rows read-only', async () => {
    const scaffold = await launchWebScaffold({
      ...ORGANIZATION_PROFILE,
      profile: { hmr: false, packages: [{ dir: join(FIXTURE_PLUGINS, 'fixture-bundle') }] },
    })
    let browser: Browser | undefined
    try {
      await ensurePersonalSpace(scaffold)
      browser = await chromium.launch()
      const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const tripwire = watchConsole(page)
      onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-manager-live'))
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const panel = await openCustomize(page)
      const toggle = panel.getByRole('switch', { name: '启用 @fixture/bundle' })
      await toggle.waitFor({ timeout: 20_000 })
      const mounted = () => [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'fixture-row')
      expect(mounted()?.fiber?.state).toBeUndefined()
      await toggle.click()
      // The selection is saved and the switch turns on, but nothing mounts before the next start.
      await expect.poll(() => profileBundlesOf(scaffold.harnessHome), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual([...SCAFFOLD_BUNDLES, '@fixture/bundle'])
      await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
      expect(mounted()?.fiber?.state).toBeUndefined()
      // The pack's page lists its rows from their declarations, with no live entry to switch.
      const detail = await openPlugin(page, '@fixture/bundle')
      const components = detail.getByRole('region', { name: '组件', exact: false })
      await components.getByText('fixture-row').waitFor({ timeout: 10_000 })
      expect(await components.getByRole('switch').count()).toBe(0)
      await openCustomize(page)

      await toggle.click()
      await expect.poll(() => profileBundlesOf(scaffold.harnessHome), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual(SCAFFOLD_BUNDLES)
      await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser?.close()
      await scaffold.close()
    }
  }, 60_000)
})
