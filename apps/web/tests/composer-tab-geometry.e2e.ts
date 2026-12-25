/** Browser coverage for Composer residency and the full-height Trajectory. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import {
  assertFixtureInventory, compareOrRefreshGolden, launchWebScaffold, seedSession, watchConsole,
  webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/composer-tab-geometry', import.meta.url))

const GEOMETRY_EXPECTED = join(SNAPSHOT_DIR, 'geometry.expected.md')
const MODE = webSnapshotMode()

/** Long enough that the transcript overflows the lane's 1000px viewport; the scenario asserts the overflow rather than trusting it. */
const FIXTURE = createChatScrollFixture({
  markerPrefix: 'TAB_GEOMETRY',
  title: 'COMPOSER_TAB_GEOMETRY long session',
  turns: 24,
})
const SEED_ID = 'composer-tab-geometry-web-e2e'

async function openSeededSession(page: Page): Promise<void> {
  // Search collapsed into a header action; expand it before filling.
  const searchButton = page.getByRole('button', { name: 'Find sessions' })
  if (await searchButton.getAttribute('aria-expanded') !== 'true') await searchButton.click()
  const search = page.getByRole('textbox', { name: 'Session, workspace or agent', exact: true })
  await search.fill(FIXTURE.markers.user(1))
  const results = page.getByRole('group', { name: 'Search results' }).locator('[role="button"]')
  const deadline = Date.now() + 60_000
  for (;;) {
    if (await results.count() === 1) break
    if (Date.now() > deadline) throw new Error('seeded session never appeared in the sidebar search results')
    await page.waitForTimeout(200)
  }
  await results.click()
}

describe('web e2e: full-height Trajectory', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    await seedSession(scaffold, FIXTURE.log, SEED_ID)
    // Scrollbars must take layout space here or the comparison is vacuous.
    browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
    page = await newEnglishPage(browser, 1000)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await openSeededSession(page)
    await page.getByRole('tab', { name: 'Chat', exact: true }).waitFor({ timeout: 30_000 })
    await page.getByText(FIXTURE.markers.assistant(FIXTURE.turns), { exact: false }).last()
      .waitFor({ timeout: 30_000 })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('restores the same draft and leaves the ledger full-height at both widths', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-tab-geometry'))
    const chat = page.getByRole('tab', { name: 'Chat', exact: true })
    const trajectory = page.getByRole('tab', { name: 'Trajectory', exact: true })
    const input = page.locator('[data-composer-input]').first()
    const draft = 'Keep this draft while inspecting the trace.'
    await input.fill(draft)
    const existingEditor = await input.elementHandle()
    if (existingEditor === null) throw new Error('Conversation editor did not mount')
    const sessionId = await page.locator('[data-conversation-content]').first().getAttribute('data-conversation-session')
    expect(sessionId).toBe(SEED_ID)
    const snapshots = ['# Composer visibility across view tabs']
    for (const width of [1680, 800]) {
      await page.setViewportSize({ width, height: 1000 })
      await trajectory.focus()
      await trajectory.press('Enter')
      await input.waitFor({ state: 'hidden' })
      expect(await input.count()).toBe(1)
      const ledger = page.locator('[data-trajectory-scroll]')
      await ledger.waitFor()
      await expect.poll(() => ledger.evaluate((pane) => {
        const host = pane.closest('[data-conversation-scroll]')
        return host === null ? null : {
          reachesBottom: Math.abs(host.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom) <= 2,
          paddingBottom: getComputedStyle(pane).paddingBottom,
        }
      })).toEqual({ reachesBottom: true, paddingBottom: '0px' })
      expect(await trajectory.getAttribute('aria-selected')).toBe('true')
      expect(await trajectory.evaluate(tab => document.activeElement === tab)).toBe(true)
      await chat.focus()
      await chat.press('Enter')
      await input.waitFor()
      expect(await input.evaluate((node, remembered) => node === remembered, existingEditor)).toBe(true)
      expect(await input.textContent()).toBe(draft)
      expect(await chat.evaluate(tab => document.activeElement === tab)).toBe(true)
      expect(await page.locator('[data-conversation-content]').first().getAttribute('data-conversation-session')).toBe(sessionId)
      snapshots.push(`
## ${width}px

- Full-height ledger with hidden editor
- Same editor, draft, and Session on return to Chat
- Focus stays on the selected tab`)
    }
    await existingEditor.dispose()
    await compareOrRefreshGolden(GEOMETRY_EXPECTED, snapshots.join('\n'), MODE)
    await assertFixtureInventory(SNAPSHOT_DIR, ['geometry.expected.md'])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})
