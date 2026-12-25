/** The sidebar rows, the page header and the message box keep their place across pages and across the first message. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { fixtureUserPrompts, launchWebScaffold, selectedSessionFixture, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))

/** Sidebar parts that every page and every Session state share. */
const SIDEBAR = ['[data-sidebar-actions]', '[data-sidebar-nav] button', '[data-sidebar-sections]']

/** Message box parts of the Conversation page. */
const COMPOSER = ['[data-composer-card]', '[data-composer-footer]']

/** Rounded viewport boxes of every element matching each selector. */
async function boxes(page: Page, selectors: readonly string[]): Promise<Record<string, number[][]>> {
  return page.evaluate(list => Object.fromEntries(list.map(selector => [selector,
    [...document.querySelectorAll(selector)].map((element) => {
      const rect = element.getBoundingClientRect()
      return [rect.x, rect.y, rect.width, rect.height].map(Math.round)
    })])), [...selectors])
}

/** Height and title start of the header row the conversation column shows. */
async function conversationHeader(page: Page): Promise<{ height: number; title: number }> {
  return page.locator('[data-conversation-header-leading]').locator('..').evaluate((header) => {
    const text = document.createTreeWalker(header, NodeFilter.SHOW_TEXT)
    let title = Number.POSITIVE_INFINITY
    for (let node = text.nextNode(); node !== null; node = text.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0) title = Math.min(title, Math.round(rect.x))
    }
    return { height: Math.round(header.getBoundingClientRect().height), title }
  })
}

describe.skipIf(webSnapshotMode() === 'record')('web e2e: shell stability', () => {
  it.each([1440, 1160])('keeps the sidebar, header and message box in place at %i wide', async (width) => {
    const fixture = await selectedSessionFixture(FIXTURE, false)
    const scaffold = await launchWebScaffold({ replayFixture: fixture, compareReplaySession: false, paceMs: 50 })
    try {
      const browser = await chromium.launch()
      try {
        const page = await newEnglishPage(browser)
        const tripwire = watchConsole(page)
        await page.setViewportSize({ width, height: 900 })
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        await connectFreshWorkspace(page, scaffold.workspaceCwd)
        const all = [...SIDEBAR, ...COMPOSER]
        const blank = await boxes(page, all)
        const blankHeader = await conversationHeader(page)
        expect(blankHeader.height).toBe(44)
        expect(blank['[data-composer-card]']).toHaveLength(1)

        const prompts = fixtureUserPrompts(await readFile(fixture, 'utf8'))
        const settled = scaffold.whenTurnSettled()
        const input = page.locator('[data-composer-input]').first()
        await input.fill(prompts[0]!)
        await input.press('Enter')
        await page.locator('[data-phase="active"]').first().waitFor()
        expect(await boxes(page, COMPOSER)).toEqual(Object.fromEntries(COMPOSER.map(key => [key, blank[key]])))
        expect(await conversationHeader(page)).toEqual(blankHeader)
        await settled
        expect(await boxes(page, all)).toEqual(blank)

        const sidebar = Object.fromEntries(SIDEBAR.map(key => [key, blank[key]]))
        const rows = page.locator('[data-sidebar-nav] button')
        for (let index = 0; index < await rows.count(); index += 1) {
          await rows.nth(index).click()
          expect(await boxes(page, SIDEBAR)).toEqual(sidebar)
        }
        expect(tripwire.pageErrors).toEqual([])
      } finally {
        await browser.close()
      }
    } finally {
      await scaffold.close()
    }
  })

  it('keeps the sidebar rows in place while each More page of the organization profile is open', async () => {
    const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
    const scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
      extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
    })
    try {
      await scaffold.ctx.spaceRegistry.ensureCleanPersonalSpace('Shell tester', 'Shell stability evidence')
      const browser = await chromium.launch()
      try {
        const page = await newEnglishPage(browser)
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        const more = page.locator('[data-sidebar-more]')
        await more.waitFor()
        // Rows reserve their place from the first paint, so the measure waits only for the tab strip.
        await page.locator('[data-sidebar-sections]').waitFor()
        const sidebar = await boxes(page, SIDEBAR)
        await more.click()
        const names = await page.locator('[data-sidebar-view="more"] [data-panel-id]').evaluateAll(
          elements => elements.map(element => element.getAttribute('data-panel-id') ?? ''))
        expect(names.length).toBeGreaterThan(0)
        await more.click()
        for (const name of names) {
          await more.click()
          await page.locator(`[data-sidebar-view="more"] [data-panel-id="${name}"]`).click()
          await expect.poll(() => more.getAttribute('data-selected')).toBe('true')
          expect(await boxes(page, SIDEBAR)).toEqual(sidebar)
        }
      } finally {
        await browser.close()
      }
    } finally {
      await scaffold.close()
    }
  })
})
