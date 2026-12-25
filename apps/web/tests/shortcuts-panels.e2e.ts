/** Sidebar commands through the shipped Loader, real sidebar/file/terminal owners, and Web keybinding editor. */
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium, type Browser, type Page, type Locator } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMessage, createUserMessage } from '@moonweaveai/orsus-llm'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace } from './support.ts'

const expected = fileURLToPath(new URL('./expected/shortcuts-panels', import.meta.url))
const mode = webSnapshotMode()
// The Files tool ships with the organization bundle, whose package resolves it. Its plugin also replaces the
// guide page, so the default guide's terminal and browser entries are exercised without it.
const organization = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)

/** Split a pane through the add menu; the new pane holds a New tab page. */
async function splitPane(page: Page, scope: Locator): Promise<void> {
  await scope.locator('[data-dockkit-add-tab]').first().click()
  await page.locator('[data-sidebar-right-add-split]').click()
  await page.locator('[data-sidebar-right-add="guide"]').click()
}

/** Reassign a spare Web combination through the actual editor, leaving browser-reserved defaults untouched. */
async function bind(page: Page, primary: string, label: string, previous?: string): Promise<void> {
  await page.keyboard.press(`${primary}+/`)
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true })
  await dialog.waitFor()
  if (label === 'Split' || label === 'Expand or restore sidebar') {
    const row = dialog.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Edit shortcut for ${label}`, exact: true }) })
    expect(await row.getByText(label, { exact: true }).count()).toBe(1)
    expect(await row.getByText('Focus a right sidebar pane first', { exact: true }).count()).toBe(0)
    expect(await row.getByText('Unavailable', { exact: true }).count()).toBe(0)
  }
  if (previous !== undefined) {
    await dialog.getByRole('button', { name: `Edit shortcut for ${previous}`, exact: true }).click()
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
    await dialog.getByRole('group').waitFor({ state: 'hidden' })
  }
  await dialog.getByRole('button', { name: `Edit shortcut for ${label}`, exact: true }).click()
  const recorder = dialog.getByRole('group', { name: label, exact: true })
  await recorder.waitFor()
  await page.keyboard.press(`${primary}+Shift+,`)
  await recorder.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
}

const platforms = [
  { platform: 'MacIntel', primary: 'Meta', aria: 'Shift+Meta+,' },
  { platform: 'Win32', primary: 'Control', aria: 'Control+Shift+,' },
]

/** Boot the plain composition plus `overlays` on one device label, with a settled Session and an unsent draft. */
async function openScene(browser: Browser, platform: string, primary: string, overlays: readonly string[]) {
  const scaffold: WebScaffold = await launchWebScaffold({
    extraInstallAnchors: [fileURLToPath(new URL('package.json', organization))],
    extraOverlayPath: [
      ...overlays,
      fileURLToPath(new URL('./fixtures/sidebar-terminal.patch.yml', import.meta.url)),
      fileURLToPath(new URL('./sidebar-browser.overlay.yml', import.meta.url)),
    ],
  })
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Shanghai', viewport: { width: 1680, height: 1000 } })
  const close = async (): Promise<void> => { try { await context.close() } finally { await scaffold.close() } }
  try {
    // Device-label/DOM branch evidence only; physical Windows input has its own acceptance checklist.
    await context.addInitScript((value) => { Object.defineProperty(navigator, 'platform', { value }) }, platform)
    const page = await context.newPage()
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    // The boot may already hold a Session in another Workspace, so pick the one in the connected directory.
    const cwd = join(scaffold.workspaceCwd, 'workspace')
    await expect.poll(() => scaffold.ctx.agents.list().some(agent => agent.session.header.cwd === cwd)).toBe(true)
    const agent = scaffold.ctx.agents.list().find(agent => agent.session.header.cwd === cwd)
    if (agent === undefined) throw new Error('The workspace did not create a Session')
    // A settled fixture activates the ordinary Session UI; this scenario issues no model requests.
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Prepare panel actions.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    agent.session.append('step/start', { turn: 1, step: 1 })
    agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'Panel actions are ready.' }], source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn: 1, step: 1 })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await scaffold.ctx.sessions.flush(agent.session)
    await page.getByText('Panel actions are ready.', { exact: true }).waitFor()
    const composer = page.locator('[data-composer-input]')
    await composer.click()
    await page.keyboard.insertText('T5 draft remains unsent')
    await page.keyboard.press(`${primary}+Alt+Enter`)
    expect(await composer.innerText()).toContain('T5 draft remains unsent')
    const eventCount = agent.session.seq
    const panel = page.locator('[data-sidebar-right-panel][data-sidebar-right-open]')
    return { scaffold, page, tripwire, composer, agent, eventCount, panel, close }
  } catch (error: unknown) {
    await close()
    throw error
  }
}

/** Dock pane outline and shadow, which stay plain whether or not a pane holds focus. */
const paneAppearanceOf = (panel: Locator) => panel.locator('[data-dockkit-pane]').evaluateAll(panes => panes.map((pane) => {
  const style = getComputedStyle(pane)
  return { outline: style.outlineStyle, shadow: style.boxShadow }
}))
const plainPane = { outline: 'none', shadow: 'none' }

// The fixture owns a POSIX shell; Windows has a separate physical-input acceptance run.
describe.skipIf(process.platform === 'win32')('Web sidebar shortcuts', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  }, 120_000)
  afterAll(async () => { await browser?.close() })

  it.each(platforms)('opens guide tools and focuses their pages with $platform bindings', async ({ platform, primary, aria }) => {
    const { scaffold, page, tripwire, composer, agent, eventCount, panel, close } = await openScene(browser, platform, primary, [])
    try {
      const paneAppearance = () => paneAppearanceOf(panel)

      for (const { label, previous } of [
        { label: 'Browser', previous: undefined },
        { label: 'New terminal', previous: 'Browser' },
      ]) {
        await bind(page, primary, label, previous)
        await composer.click()
        await page.keyboard.press(`${primary}+Shift+,`)
        const openedPage = label === 'Browser' ? panel.getByPlaceholder('Enter an HTTP(S) address')
          : panel.locator('[data-sidebar-terminal]')
        await openedPage.waitFor()
        const focusedAfterOpening = await panel.locator('[data-dockkit-pane]').evaluate(pane => pane.contains(document.activeElement))
        expect(await paneAppearance()).toEqual([plainPane])
        await page.keyboard.press(`${primary}+Alt+W`)
        await expect.poll(() => page.locator('[data-sidebar-right-open]').count(), { message: label }).toBe(0)
        expect(focusedAfterOpening, label).toBe(true)
        expect(await composer.innerText()).toBe('T5 draft remains unsent')
      }

      await bind(page, primary, 'Toggle right sidebar', 'New terminal')
      await composer.click()
      await page.keyboard.press(`${primary}+Shift+,`)
      await panel.waitFor()
      expect(await paneAppearance()).toEqual([plainPane])
      expect(await page.getByRole('button', { name: 'Collapse panel' }).getAttribute('aria-keyshortcuts')).toBe(aria)
      await panel.getByRole('tab').focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => page.locator('[data-sidebar-right-open]').count()).toBe(0)
      await page.keyboard.press(`${primary}+Shift+,`)
      await panel.waitFor()

      const terminalGuide = panel.locator('[data-sidebar-right-guide-entry="terminal"]').getByRole('button').first()
      await terminalGuide.hover()
      expect(await page.getByRole('tooltip').count()).toBe(0)
      await page.mouse.move(10, 10)
      await terminalGuide.focus()
      expect(await page.getByRole('tooltip').count()).toBe(0)

      const terminalEntry = panel.locator('[data-sidebar-right-guide-entry="terminal"]')
      const shellMenu = terminalEntry.getByRole('button', { name: 'Choose shell', exact: true })
      const titleBounds = await terminalEntry.getByText('Terminal', { exact: true }).boundingBox()
      const arrowBounds = await shellMenu.boundingBox()
      expect(arrowBounds!.x).toBeGreaterThanOrEqual(titleBounds!.x + titleBounds!.width)
      expect(arrowBounds!.x - titleBounds!.x - titleBounds!.width).toBe(8)
      await shellMenu.click()
      await page.getByRole('menu').waitFor()
      expect(await panel.locator('[data-sidebar-terminal]').count()).toBe(0)
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
      expect(await shellMenu.evaluate(element => element === document.activeElement)).toBe(true)

      await bind(page, primary, 'Browser', 'Toggle right sidebar')
      const browserGuide = panel.locator('[data-sidebar-right-guide-entry="browser"]')
      await browserGuide.hover()
      await browserGuide.focus()
      expect(await browserGuide.getAttribute('aria-keyshortcuts')).toBe(aria)
      expect(await page.getByRole('tooltip').count()).toBe(0)
      await composer.click()
      const selectedDraft = await composer.evaluate((element) => {
        const text = element.querySelector('[data-lexical-text]')!.firstChild!
        const selection = document.getSelection()!
        selection.setBaseAndExtent(text, 0, text, text.textContent!.length)
        return selection.toString()
      })
      await page.keyboard.press(`${primary}+Shift+,`)
      await panel.getByPlaceholder('Enter an HTTP(S) address').waitFor()
      expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(selectedDraft)
      await panel.getByPlaceholder('Enter an HTTP(S) address').focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.getByRole('tab', { name: /Browser/ }).count()).toBe(2)
      expect(await panel.locator('[data-dockkit-pane]').evaluate(pane => document.activeElement === pane)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane])
      await page.keyboard.press(`${primary}+Alt+W`)
      await expect.poll(() => panel.getByRole('tab', { name: /Browser/ }).count()).toBe(1)
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.getByRole('tab', { name: /Browser/ }).count()).toBe(2)
      await expect.poll(() => panel.getByRole('button', { name: 'Disable sandbox restrictions', exact: true }).isEnabled()).toBe(true)
      await compareOrRefreshGolden(join(expected, 'browser.expected.md'),
        await captureStableAria(page, '[data-sidebar-right-panel]', scaffold.workspaceCwd), mode)
      expect(await composer.innerText()).toContain('T5 draft remains unsent')
      expect(agent.session.seq).toBe(eventCount)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally { await close() }
  })

  it.each(platforms.flatMap(platform => (['left', 'right'] as const).map(closeFirst => ({ ...platform, closeFirst }))))('targets panes and closes $closeFirst first with $platform bindings', async ({ platform, primary, closeFirst }) => {
    const { scaffold, page, tripwire, composer, agent, eventCount, panel, close } = await openScene(browser, platform, primary,
      [fileURLToPath(new URL('./fixtures/workspace-files.patch.yml', import.meta.url))])
    try {
      const paneAppearance = () => paneAppearanceOf(panel)

      await bind(page, primary, 'Open Files')
      await composer.click()
      await page.keyboard.press(`${primary}+Shift+,`)
      await panel.locator('[data-dockkit-tab]').filter({ hasText: 'Files' }).waitFor()
      expect(await panel.locator('[data-dockkit-pane]').evaluate(pane => document.activeElement === pane)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane])
      await page.keyboard.press(`${primary}+Shift+,`)
      expect(await panel.locator('[data-dockkit-tab]').filter({ hasText: 'Files' }).count()).toBe(1)
      expect(await panel.locator('[data-dockkit-pane]').evaluate(pane => document.activeElement === pane)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane])

      await bind(page, primary, 'Expand or restore sidebar', 'Open Files')
      await composer.click()
      await page.keyboard.press(`${primary}+Shift+,`)
      // The expanded panel offers Restore; at its own width it offers Expand.
      expect(await panel.getByRole('button', { name: 'Restore sidebar', exact: true }).count()).toBe(0)
      const filesTab = panel.locator('[data-dockkit-tab]').filter({ hasText: 'Files' })
      await filesTab.focus()
      await expect.poll(() => filesTab.evaluate(element => document.activeElement === element)).toBe(true)
      await page.keyboard.press(`${primary}+Shift+,`)
      await panel.getByRole('button', { name: 'Restore sidebar', exact: true }).waitFor()
      expect(await paneAppearance()).toEqual([plainPane])
      expect(await composer.innerText()).toContain('T5 draft remains unsent')
      expect(agent.session.seq).toBe(eventCount)

      await bind(page, primary, 'Split', 'Expand or restore sidebar')
      await panel.locator('[data-dockkit-tab]').filter({ hasText: 'Files' }).focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.locator('[data-dockkit-pane]').count()).toBe(2)
      const left = panel.locator('[data-dockkit-pane][data-dockkit-column="0"]')
      const right = panel.locator('[data-dockkit-pane][data-dockkit-column="1"]')
      expect(await right.evaluate(pane => document.activeElement === pane)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane, plainPane])

      // One strip spans the split, so a pane's tabs are the chips naming it rather than its descendants.
      const tabsOf = async (pane: Locator) =>
        panel.locator(`[data-dockkit-tab][data-dockkit-pane-of="${await pane.getAttribute('data-dockkit-pane')}"]`)

      await bind(page, primary, 'Open Files', 'Split')
      await (await tabsOf(right)).focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.locator('[data-dockkit-tab]').filter({ hasText: 'Files' }).count()).toBe(2)
      await page.keyboard.press(`${primary}+Shift+,`)
      expect(await (await tabsOf(right)).filter({ hasText: 'Files' }).count()).toBe(1)
      // The tool key replaced the selected New tab page.
      expect(await (await tabsOf(right)).allInnerTexts()).toEqual(['Files'])

      await bind(page, primary, 'New terminal', 'Open Files')
      await (await tabsOf(right)).filter({ hasText: 'Files' }).focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await right.locator('[data-sidebar-terminal]').waitFor()
      await expect.poll(() => right.locator('.xterm-rows').innerText()).toContain('bash-')
      await right.locator('.xterm-helper-textarea').focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(async () => (await tabsOf(right)).count()).toBe(3)
      await expect.poll(() => right.locator('.xterm-rows').innerText()).toContain('bash-')
      expect(await (await tabsOf(left)).count()).toBe(1)
      await compareOrRefreshGolden(join(expected, 'panels.expected.md'),
        await captureStableAria(page, '[data-sidebar-right-panel]', scaffold.workspaceCwd), mode)
      await bind(page, primary, 'Refresh current page', 'New terminal')
      await right.locator('.xterm-helper-textarea').focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      expect(await (await tabsOf(right)).count()).toBe(3)
      await (await tabsOf(left)).filter({ hasText: 'Files' }).click()
      await writeFile(join(scaffold.workspaceCwd, 'workspace', 't6-refresh.txt'), 'page refresh evidence\n')
      await (await tabsOf(left)).filter({ hasText: 'Files' }).focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await left.getByText('t6-refresh.txt', { exact: true }).waitFor()
      // The Files tool has no reload button; its own refresh is in the tree's context menu.
      await left.getByText('t6-refresh.txt', { exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Refresh', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
      await bind(page, primary, 'Close current page or window', 'Refresh current page')
      await (await tabsOf(right)).last().focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(async () => (await tabsOf(right)).count()).toBe(2)
      expect(await (await tabsOf(left)).count()).toBe(1)
      await panel.getByRole('button', { name: 'Restore sidebar', exact: true }).click()
      await composer.click()
      await page.keyboard.press(`${primary}+Shift+,`)
      expect(await (await tabsOf(right)).count()).toBe(2)
      await compareOrRefreshGolden(join(expected, 'page-actions.expected.md'),
        await captureStableAria(page, '[data-sidebar-right-panel]', scaffold.workspaceCwd), mode)
      const menuTab = (await tabsOf(left)).filter({ hasText: 'Files' })
      await menuTab.locator('[data-dockkit-tab-close]').focus()
      await page.getByRole('tooltip').filter({ hasText: 'Close' }).waitFor()
      for (let attempt = 0; attempt < 2; attempt++) {
        await menuTab.click({ button: 'right' })
        await page.getByRole('menu').waitFor()
        expect(await page.getByRole('tooltip').count()).toBe(0)
        expect(await page.getByRole('menuitem').getAttribute('aria-keyshortcuts')).toBeNull()
        if (attempt === 0) {
          await compareOrRefreshGolden(join(expected, 'tab-menu.expected.md'),
            await captureStableAria(page, '[data-dockkit-tab-menu]', scaffold.workspaceCwd), mode)
        } else {
          await page.getByRole('menuitem').focus()
        }
        await page.keyboard.press('Escape')
        await page.getByRole('menu').waitFor({ state: 'detached' })
        expect(await (await tabsOf(left)).count()).toBe(1)
        expect(await (await tabsOf(right)).count()).toBe(2)
      }
      expect(await menuTab.evaluate(tab => tab === document.activeElement)).toBe(true)
      expect(await menuTab.evaluate(tab => getComputedStyle(tab).outlineStyle)).toBe('none')
      await (await tabsOf(closeFirst === 'right' ? right : left)).last().focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.getByRole('tab').count()).toBe(2)
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.getByRole('tab').count()).toBe(1)
      expect(await panel.locator('[data-dockkit-pane]').count()).toBe(1)
      expect(await panel.locator('[data-dockkit-pane]').evaluate(pane => pane === document.activeElement)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane])
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => page.locator('[data-sidebar-right-open]').count()).toBe(0)
      await page.getByRole('button', { name: 'Tool panel', exact: true }).click()
      await panel.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
      await splitPane(page, panel)
      await expect.poll(() => panel.locator('[data-dockkit-pane]').count()).toBe(2)
      await (await tabsOf(closeFirst === 'left' ? left : right)).focus()
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => panel.getByRole('tab').count()).toBe(1)
      expect(await panel.locator('[data-dockkit-pane]').evaluate(pane => pane === document.activeElement)).toBe(true)
      expect(await paneAppearance()).toEqual([plainPane])
      await compareOrRefreshGolden(join(expected, 'guide-close.expected.md'),
        await captureStableAria(page, '[data-sidebar-right-panel]', scaffold.workspaceCwd), mode)
      await page.keyboard.press(`${primary}+Shift+,`)
      await expect.poll(() => page.locator('[data-sidebar-right-open]').count()).toBe(0)
      expect(await composer.innerText()).toContain('T5 draft remains unsent')
      expect(agent.session.seq).toBe(eventCount)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally { await close() }
  })
})
