// Recorded-session Sidebar geometry and per-Session view state through the shipped browser composition.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, compareOrRefreshGolden,
  fixtureUserPrompts, launchWebScaffold, seedSession, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/details-session-lifecycle', import.meta.url))
const HANDLES_EXPECTED = join(SNAPSHOT_DIR, 'handles.expected.md')
const SIDEBAR_EXPECTED = join(SNAPSHOT_DIR, 'sidebar.expected.md')
const BLANK_EXPECTED = join(SNAPSHOT_DIR, 'blank-session.expected.md')
const SHOT_DIR = fileURLToPath(new URL('../../../.artifacts/screenshots/0907-sidebar-rules', import.meta.url))
const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url))
const SEED_FIXTURE = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const PROMPT = 'Reply with the single word LIGHTHOUSE and stop.'
const MODE = webSnapshotMode()

/** Open a New tab page through the strip's add menu. */
async function openNewTab(page: Page, add: Locator): Promise<void> {
  await add.click()
  await page.locator('[data-sidebar-right-add="guide"]').click()
}

/** Split a pane through the add menu; the new pane holds a New tab page. */
async function splitPane(page: Page, scope: Locator): Promise<void> {
  await scope.locator('[data-dockkit-add-tab]').first().click()
  await page.locator('[data-sidebar-right-add-split]').click()
  await page.locator('[data-sidebar-right-add="guide"]').click()
}

/** Last AppFrame grid track in CSS pixels. */
async function detailsTrack(page: Page): Promise<number> {
  return await appFrame(page).evaluate((element) => {
    const tracks = getComputedStyle(element).gridTemplateColumns.split(' ')
    return Number.parseFloat(tracks.at(-1) ?? 'NaN')
  })
}

/** First AppFrame grid track in CSS pixels. */
async function sidebarTrack(page: Page): Promise<number> {
  return await appFrame(page).evaluate((element) => {
    const tracks = getComputedStyle(element).gridTemplateColumns.split(' ')
    return Number.parseFloat(tracks[0] ?? 'NaN')
  })
}

/** AppFrame is the only product element with an inline grid track template. */
function appFrame(page: Page) {
  return page.locator('[style*="grid-template-columns"]').first()
}

/** Render the two column-resize handles without platform-dependent coordinates. */
async function handleSnapshot(page: Page): Promise<string> {
  const handles = await page.locator('[class*="handle"]').evaluateAll(elements =>
    elements.map(element => ({
      side: element.getAttribute('data-side'),
      cursor: getComputedStyle(element).cursor,
      pillGenerated: getComputedStyle(element, '::after').content !== 'none',
    })))
  return [
    '# AppFrame drag handles',
    '',
    ...handles.flatMap(handle => [
      `## ${handle.side}`,
      '',
      '- hit strip present: true',
      `- cursor: ${handle.cursor}`,
      `- pill generated: ${String(handle.pillGenerated)}`,
      '',
    ]),
  ].join('\n').trimEnd()
}

/** Rendered frame tracks, rounded only to remove browser subpixel allocation. */
async function columns(page: Page): Promise<number[]> {
  return await appFrame(page).evaluate(element =>
    getComputedStyle(element).gridTemplateColumns.split(' ').map(value => Math.round(Number.parseFloat(value))))
}

/** Select panes by visual column rather than retained-host DOM order. */
function paneAt(column: Locator, index: number): Locator {
  return column.locator(`[data-dockkit-pane][data-dockkit-column="${index}"]`)
}

/** Tab order and selection inside each docked pane, independent of generated ids. */
async function paneSnapshot(page: Page) {
  return await page.locator('[data-rightbar-col] [data-dockkit-pane]').evaluateAll(panes => panes
    .sort((left, right) => Number(left.getAttribute('data-dockkit-column')) - Number(right.getAttribute('data-dockkit-column')))
    .map(pane => ({
      active: pane.hasAttribute('data-dockkit-pane-active'),
      // One tab strip stands over the split panes; each chip names the pane that owns it.
      tabs: [...document.querySelectorAll(
        `[data-rightbar-col] [data-dockkit-tab][data-dockkit-pane-of="${pane.getAttribute('data-dockkit-pane') ?? ''}"]`,
      )].map(tab => ({
        title: tab.querySelector('[data-dockkit-tab-title]')?.textContent?.trim(),
        selected: tab.getAttribute('aria-selected') === 'true',
      })),
    })))
}

/** Product-visible geometry, pane state, and expanded Files directories at a settled checkpoint. */
async function sidebarSnapshot(page: Page) {
  // A toggle holds data-animating until transitionend or its 600ms fallback
  // (ui-layout AppFrame); computed transition values are stable only after it
  // drops, so capturing earlier races the settle window.
  await expect.poll(() => appFrame(page).evaluate(frame => frame.hasAttribute('data-animating'))).toBe(false)
  const geometry = await appFrame(page).evaluate((frame) => {
    const panel = frame.querySelector<HTMLElement>('[data-sidebar-right-panel]')
    if (panel === null) throw new Error('Sidebar panel is not mounted')
    const expanded = panel.hasAttribute('data-sidebar-right-open')
    const rect = panel.getBoundingClientRect()
    const style = getComputedStyle(panel)
    const handle = frame.querySelector('[data-side="rightbar"]')
    return {
      viewport: [window.innerWidth, window.innerHeight],
      columns: getComputedStyle(frame).gridTemplateColumns.split(' ').map(value => Math.round(Number.parseFloat(value))),
      // An element with no transition rule computes `all` over 0s, which eases nothing.
      columnTransition: getComputedStyle(frame).transitionDuration.split(', ').every(value => value === '0s')
        ? 'none' : getComputedStyle(frame).transitionProperty,
      expanded,
      mode: panel.getAttribute('data-sidebar-right-panel'),
      panelContentWidth: expanded ? Math.round(Number.parseFloat(style.width)) : 0,
      panelOuterWidth: expanded ? Math.round(rect.width) : 0,
      coversViewport: expanded && rect.x === 0 && rect.y === 0
        && Math.round(rect.width) === window.innerWidth && Math.round(rect.height) === window.innerHeight,
      resizeHandleWidth: handle === null ? 0 : Math.round(handle.getBoundingClientRect().width),
      expandedDirectories: [...panel.querySelectorAll('[data-tree-type="directory"][aria-expanded="true"]')]
        .map(button => button.textContent?.trim()),
    }
  })
  return { ...geometry, panes: await paneSnapshot(page) }
}

/** The native pointer gesture used for the left column's width preference. */
async function dragSidebar(page: Page, target: number): Promise<void> {
  const grip = await page.locator('[data-side="sidebar"]').boundingBox()
  if (grip === null) throw new Error('Sidebar resize handle is not rendered')
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  try {
    await page.mouse.move(target, grip.y + grip.height / 2, { steps: 6 })
  } finally {
    await page.mouse.up()
  }
  await expect.poll(() => sidebarTrack(page)).toBe(target)
}

describe.skipIf(MODE === 'record')('web e2e: details panel follows the current Session lifecycle', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  const sessionEvents: string[] = []

  beforeAll(async () => {
    const fixture = await readFile(FIXTURE, 'utf8')
    expect(fixtureUserPrompts(fixture)).toEqual([PROMPT])
    // The organization bundle's Files tool, which also supplies the New tab page.
    scaffold = await launchWebScaffold({
      replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false,
      extraInstallAnchors: [fileURLToPath(new URL('../../../packages/experimental/org-system-profile/package.json', import.meta.url))],
      extraOverlayPath: fileURLToPath(new URL('./fixtures/workspace-files.patch.yml', import.meta.url)),
    })
    await seedSession(scaffold, await readFile(SEED_FIXTURE, 'utf8'), 'details-session-lifecycle-seed')
    scaffold.ctx.on('session/event', (_session, event) => { sessionEvents.push(event.type) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await appFrame(page).waitFor({ timeout: 30_000 })
    expect(await page.locator('[data-sidebar-right-open]').count()).toBe(0)
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      await scaffold?.close()
    }
  })

  it('retains each Session sidebar and applies normal, expanded, and narrow-column geometry', async () => {
    onTestFailed(async () => {
      await mkdir(SHOT_DIR, { recursive: true })
      await saveFailureShot(page, `screenshots/0907-sidebar-rules/details-session-lifecycle-${MODE}-${process.pid}`)
    })
    const blankColumn = page.locator('[data-rightbar-col]')
    const workspace = join(scaffold.workspaceCwd, 'workspace')
    await writeFile(join(workspace, 'before-chat.md'), '# Before the first message\n\nWorkspace preview is available.\n')
    await page.locator('[data-sidebar-right-toggle][aria-expanded="false"]').waitFor({ state: 'visible' })
    await page.screenshot({ path: join(SHOT_DIR, `blank-collapsed-${MODE}-${process.pid}.png`), fullPage: true })
    await page.locator('[data-sidebar-right-toggle]').click()
    await blankColumn.locator('[data-workbench-launcher="files"]').click()
    await blankColumn.locator('[data-tree-path="before-chat.md"]').click()
    // A text file opens in the Files tool's own editor, beside the tree.
    const editor = blankColumn.locator('[data-workbench-file-editor]')
    const expectFileShown = async (): Promise<void> => {
      await editor.waitFor()
      await expect.poll(() => editor.inputValue()).toContain('# Before the first message\n\nWorkspace preview is available.')
    }
    await expectFileShown()
    await page.getByText('What should we work on?', { exact: false }).waitFor()
    const blankPanes = await paneSnapshot(page)
    expect(blankPanes.map(pane => pane.tabs.map(tab => tab.title))).toEqual([['Files']])
    await page.screenshot({ path: join(SHOT_DIR, `blank-preview-${MODE}-${process.pid}.png`), fullPage: true })

    const blankViewport = page.viewportSize()!
    try {
      await page.locator('[data-sidebar-right-toggle]').click()
      await blankColumn.locator('[data-dockkit-pane]').first().waitFor({ state: 'hidden' })
      await page.setViewportSize({ width: 390, height: blankViewport.height })
      await expect.poll(() => columns(page)).toEqual([0, 390, 0])
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => blankColumn.locator('[data-sidebar-right-open]').count()).toBe(1)
      await expect.poll(() => blankColumn.locator('[data-dockkit-host="dock"]:not([hidden])').evaluate(element => getComputedStyle(element).transform))
        .toBe('none')
      await expect.poll(() => blankColumn.locator('[data-sidebar-right-panel]').getAttribute('data-sidebar-right-panel'))
        .toBe('bottom')
      await expectFileShown()
      await page.locator('[data-sidebar-right-toggle]').click()
      await blankColumn.locator('[data-dockkit-pane]').first().waitFor({ state: 'hidden' })
    } finally {
      await page.setViewportSize(blankViewport)
    }
    await expect.poll(() => columns(page)).toEqual([284, blankViewport.width - 284, 0])
    await page.locator('[data-sidebar-right-toggle]').click()
    await openNewTab(page, blankColumn.locator('[data-dockkit-add-tab]'))
    await blankColumn.locator('[data-workbench-launcher="terminal"]').click()
    const agent = scaffold.ctx.agents.list().find(agent => agent.session.header.cwd === workspace)
    if (agent === undefined) throw new Error('Blank Session has no workspace Agent')
    await expect.poll(() => scaffold.ctx.terminalController.list(agent.id).map(terminal => terminal.state)).toEqual(['running'])
    await page.locator('.xterm-helper-textarea:visible').click()
    await page.keyboard.insertText('node -e "require(\'fs\').writeFileSync(\'before-chat-terminal.txt\',\'READY\')"')
    await page.keyboard.press('Enter')
    await expect.poll(() => readFile(join(workspace, 'before-chat-terminal.txt'), 'utf8')).toBe('READY')
    expect(sessionEvents).not.toContain('turn/start')
    expect(sessionEvents).not.toContain('user/message')
    await blankColumn.locator('[data-dockkit-tab][aria-selected="true"]').hover()
    // The tab disappears before the Host finishes process cleanup; close responds after quiescence.
    const [closed] = await Promise.all([
      page.waitForResponse('**/api/terminal/close'),
      blankColumn.locator('[data-dockkit-tab][aria-selected="true"] [data-dockkit-tab-close]').click(),
    ])
    expect(await closed.json()).toMatchObject({ result: { ok: true } })
    expect(scaffold.ctx.terminalController.list(agent.id)).toEqual([])
    await blankColumn.locator('[data-dockkit-tab]').filter({ hasText: 'Files' }).click()
    // Coming back to the Files tab must show the file that was open in it.
    expect.soft(await editor.isVisible(), 'open file after returning to the Files tab').toBe(true)
    await compareOrRefreshGolden(BLANK_EXPECTED, [
      '# Blank Session workspace sidebar', '',
      '- No selected Session: the panel is closed',
      '- Selected workspace before first message: the toggle opens the panel',
      '- Files: before-chat.md opens in the Files editor',
      '- Narrow viewport: the reopened file fills the viewport',
      '- Terminal: writes a file in the selected workspace before any user message or turn', '',
      `\`\`\`json\n${JSON.stringify(await paneSnapshot(page), null, 2)}\n\`\`\``,
    ].join('\n'), MODE)

    const settled = scaffold.whenTurnSettled()
    const input = page.locator('[data-composer-input]').first()
    await input.fill(PROMPT)
    await input.press('Enter')
    await settled
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor({ timeout: 15_000 })
    expect(await paneSnapshot(page)).toEqual(blankPanes)
    // Soft, so that the geometry and per-Session state below are still judged when the file was closed.
    expect.soft(await editor.isVisible(), 'open file after the first turn').toBe(true)
    const filesTab = blankColumn.locator('[data-dockkit-tab]').filter({ hasText: 'Files' })
    await filesTab.hover()
    await filesTab.locator('[data-dockkit-tab-close]').click()

    await expect.poll(() => detailsTrack(page), { timeout: 5_000 }).toBe(0)
    expect(await page.getByText('Details', { exact: true }).isVisible()).toBe(false)
    await compareOrRefreshGolden(HANDLES_EXPECTED, await handleSnapshot(page), MODE)

    const sidebarBefore = await sidebarTrack(page)
    const sidebarHandle = page.locator('[data-side="sidebar"]')
    const sidebarBox = await sidebarHandle.boundingBox()
    expect(sidebarBox).not.toBeNull()
    const dragStartX = sidebarBox!.x + sidebarBox!.width / 2
    await page.mouse.move(dragStartX, sidebarBox!.y + 200)
    await page.mouse.down()
    await page.mouse.move(dragStartX + 70, sidebarBox!.y + 200, { steps: 6 })
    await page.mouse.up()
    await expect.poll(() => sidebarTrack(page), { timeout: 5_000 }).toBe(sidebarBefore + 70)

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await appFrame(page).waitFor({ timeout: 30_000 })
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor({ timeout: 15_000 })
    await expect.poll(() => detailsTrack(page), { timeout: 5_000 }).toBe(0)
    expect(await page.getByText('Details', { exact: true }).isVisible()).toBe(false)

    await page.getByRole('button', { name: /^(?:New session|新.*会话)$/ }).last().click()
    await page.getByText('What should we work on?', { exact: false }).waitFor({ timeout: 15_000 })
    await expect.poll(() => detailsTrack(page), { timeout: 5_000 }).toBe(0)
    expect(await page.getByText('Details', { exact: true }).isVisible()).toBe(false)

    const original = page.locator('[data-row-key^="session:"] > [role="button"]').filter({ hasText: 'Reply with the single word' }).first()
    await original.click()
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor({ timeout: 15_000 })
    await expect.poll(() => detailsTrack(page), { timeout: 5_000 }).toBe(0)
    expect(await page.getByText('Details', { exact: true }).isVisible()).toBe(false)

    const ungrouped = page.getByText('Ungrouped', { exact: true })
    const ungroupedRow = ungrouped.locator('..')
    if (await ungroupedRow.getAttribute('aria-expanded') !== 'true') await ungrouped.click()
    await expect.poll(() => ungroupedRow.getAttribute('aria-expanded')).toBe('true')
    // A cold Session's row may still show its cwd until its history loads.
    const seeded = ungroupedRow.locator('..').locator('..').locator('[data-row-key^="session:"] > [role="button"]')
    await expect.poll(() => seeded.count()).toBe(1)
    await seeded.click()
    await page.getByText('DONE', { exact: true }).waitFor({ timeout: 15_000 })
    await expect.poll(() => detailsTrack(page), { timeout: 5_000 }).toBe(0)

    const viewport = page.viewportSize()
    if (viewport === null) throw new Error('expected a fixed viewport')
    const column = page.locator('[data-rightbar-col]')
    const panel = column.locator('[data-sidebar-right-panel]')
    const panes = column.locator('[data-dockkit-pane]')
    // The panel's default width; the frame's track adds the 8px inset beside it.
    const normalWidth = 408
    const normalColumns = [284, viewport.width - 284 - normalWidth - 8, normalWidth + 8]
    const expandedColumns = [284, 368, viewport.width - 284 - 368]
    const checkpoints: string[] = ['# Recorded-session Sidebar states']
    const checkpoint = async (label: string): Promise<void> => {
      checkpoints.push(`## ${label}\n\n\`\`\`json\n${JSON.stringify(await sidebarSnapshot(page), null, 2)}\n\`\`\``)
    }
    const select = async (row: Locator, reply: string): Promise<void> => {
      await row.click()
      await expect.poll(() => row.getAttribute('aria-current')).toBe('page')
      await page.getByText(reply, { exact: true }).waitFor({ timeout: 15_000 })
    }
    const open = async (expected: number[] = normalColumns): Promise<void> => {
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => column.locator('[data-sidebar-right-open]').count()).toBe(1)
      await expect.poll(() => columns(page)).toEqual(expected)
      // The panel takes its place without a slide.
      await expect.poll(() => panel.evaluate(element => getComputedStyle(element).transform))
        .toBe('none')
    }
    const close = async (): Promise<void> => {
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => column.locator('[data-sidebar-right-open]').count()).toBe(0)
      // Closing publishes state before the frame's grid transition finishes.
      await appFrame(page).evaluate(async (frame) => {
        await Promise.allSettled(frame.getAnimations().map(animation => animation.finished))
      })
      await expect.poll(() => detailsTrack(page)).toBe(0)
      await panel.locator('[data-dockkit-pane]').first().waitFor({ state: 'hidden' })
    }

    await select(original, 'LIGHTHOUSE')
    await open()
    await column.locator('[data-workbench-launcher="files"]').click()
    // Pane borders stay inside the grid width; the shared panel owns no border.
    await expect.poll(() => sidebarSnapshot(page), { timeout: 5_000 })
      .toMatchObject({ mode: 'push', panelContentWidth: normalWidth, panelOuterWidth: normalWidth, resizeHandleWidth: 7 })
    await expect.poll(async () => ({
      filesVisible: await column.locator('[data-workbench-files] [data-tree-path]').first().isVisible(),
      errors: tripwire.pageErrors,
    })).toEqual({ filesVisible: true, errors: [] })
    await openNewTab(page, column.locator('[data-dockkit-add-tab]'))
    await splitPane(page, column)
    await expect.poll(() => panes.count()).toBe(2)
    await paneAt(column, 1).locator('[data-workbench-launcher="files"]').click()
    const firstPane = await paneAt(column, 0).getAttribute('data-dockkit-pane')
    await column.locator(`[data-dockkit-tab][data-dockkit-pane-of="${firstPane ?? ''}"]`).filter({ hasText: 'Files' }).click()
    await expect.poll(() => paneAt(column, 0).locator('[data-workbench-files]').count()).toBe(1)
    const retainedA = await paneSnapshot(page)
    // Splitting from a pane that already shows a New tab moves that page into the new pane, where Files then replaces it.
    expect(retainedA.map(pane => pane.tabs.map(tab => tab.title))).toEqual([['Files'], ['Files']])
    await checkpoint('A normal: two panes')

    await column.locator('[data-sidebar-right-mode="fullscreen"]').click()
    await expect.poll(() => columns(page)).toEqual(expandedColumns)
    expect(await sidebarSnapshot(page)).toMatchObject({ mode: 'push', resizeHandleWidth: 0, coversViewport: false })
    expect(await paneSnapshot(page)).toEqual(retainedA)
    await checkpoint('A expanded: Conversation column at 368px')

    // Closing the expanded panel keeps its expanded mode; reopening after the
    // round trip must restore that mode.
    await close()
    expect((await sidebarSnapshot(page)).columnTransition).toBe('none')
    await checkpoint('A closed with the expanded mode retained')
    await select(seeded, 'DONE')
    await expect.poll(() => detailsTrack(page)).toBe(0)
    await open()
    expect(await column.locator('[data-sidebar-right-mode="fullscreen"]').count()).toBe(1)
    await column.locator('[data-workbench-launcher="files"]').click()
    const workspaceDirectory = column.locator('[data-tree-type="directory"][data-tree-path="workspace"]')
    await workspaceDirectory.waitFor({ timeout: 15_000 })
    // The tree opens only its first folder by itself; the child listing crosses the same Remote as the root listing.
    await workspaceDirectory.click()
    await expect.poll(() => workspaceDirectory.getAttribute('aria-expanded')).toBe('true')
    await column.locator('[data-tree-path^="workspace/"]').first().waitFor({ timeout: 15_000 })
    expect(await column.locator('[data-workbench-files] [role="alert"]').count()).toBe(0)
    const retainedB = await paneSnapshot(page)
    expect(retainedB.map(pane => pane.tabs.map(tab => tab.title))).toEqual([['Files']])
    await close()
    await checkpoint('B closed: independent pane and expanded workspace directory')

    await select(original, 'LIGHTHOUSE')
    await expect.poll(() => detailsTrack(page)).toBe(0)
    expect(await column.locator('[data-sidebar-right-mode="push"]').count()).toBe(1)
    expect(await paneSnapshot(page)).toEqual(retainedA)
    await open(expandedColumns)
    expect(await paneSnapshot(page)).toEqual(retainedA)
    await checkpoint('A restored: expanded mode, tabs, and panes')
    await column.locator('[data-sidebar-right-mode="push"]').click()
    await expect.poll(async () => (await sidebarSnapshot(page)).panelContentWidth, { timeout: 5_000 }).toBe(normalWidth)

    await select(seeded, 'DONE')
    await expect.poll(() => detailsTrack(page)).toBe(0)
    expect(await column.locator('[data-sidebar-right-mode="fullscreen"]').count()).toBe(1)
    expect(await paneSnapshot(page)).toEqual(retainedB)
    await open()
    await expect.poll(() => workspaceDirectory.getAttribute('aria-expanded')).toBe('false')
    // Automatic expansion follows the root listing on remount.
    await expect.poll(async () => (await sidebarSnapshot(page)).expandedDirectories).toEqual(['.orsus-home'])
    expect(await paneSnapshot(page)).toEqual(retainedB)
    await checkpoint('B restored: normal mode and collapsed Files directory')
    await close()
    await select(original, 'LIGHTHOUSE')
    await expect.poll(() => columns(page)).toEqual(normalColumns)
    expect(await column.locator('[data-sidebar-right-open]').count()).toBe(1)
    expect(await paneSnapshot(page)).toEqual(retainedA)
    await checkpoint('A restored: expanded normal panel')

    try {
      await page.setViewportSize({ width: 1024, height: viewport.height })
      // Frame measurement and the grid transition can finish after setViewportSize returns.
      await expect.poll(() => columns(page), { timeout: 5_000 }).toEqual([284, 388, 352])
      await dragSidebar(page, 420)
      // The 596px Session column is below the side-by-side minimum, so the open panel takes the bottom row.
      await expect.poll(() => columns(page)).toEqual([420, 604, 0])
      expect(await column.locator('[data-sidebar-right-open]').count()).toBe(1)
      expect(await panel.getAttribute('data-sidebar-right-panel')).toBe('bottom')
      expect(await paneSnapshot(page)).toEqual(retainedA)
      await checkpoint('A narrow column: panel under the Conversation')
      await page.setViewportSize(viewport)
      await expect.poll(() => columns(page)).toEqual([420, viewport.width - 420 - normalWidth - 8, normalWidth + 8])
      expect(await column.locator('[data-sidebar-right-open]').count()).toBe(1)
      await checkpoint('A widened: panel beside the Conversation')

      await page.setViewportSize({ width: 390, height: viewport.height })
      await expect.poll(() => columns(page)).toEqual([0, 390, 0])
      expect(await sidebarSnapshot(page)).toMatchObject({ mode: 'bottom', resizeHandleWidth: 0, coversViewport: false })
      await checkpoint('A bottom row at 390px')
      await page.locator('[data-sidebar-right-toggle]').click()
      await expect.poll(() => column.locator('[data-sidebar-right-open]').count()).toBe(0)
      await page.setViewportSize(viewport)
      await expect.poll(() => columns(page)).toEqual([420, viewport.width - 420, 0])
      expect(await paneSnapshot(page)).toEqual(retainedA)
      expect(await panel.getAttribute('data-sidebar-right-panel')).toBe('push')
      expect(await column.locator('[data-sidebar-right-open]').count()).toBe(0)
      await checkpoint('A closed under the Conversation: widening does not reopen')
    } finally {
      await page.setViewportSize(viewport)
    }

    await compareOrRefreshGolden(SIDEBAR_EXPECTED, checkpoints.join('\n\n'), MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['handles.expected.md', 'sidebar.expected.md', 'blank-session.expected.md'])
  })
})
