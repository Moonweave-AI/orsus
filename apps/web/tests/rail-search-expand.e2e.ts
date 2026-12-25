// Web e2e scenario: the search button that stands beside a sidebar a person
// collapsed, in the assembled application under a real browser click.
//
// From 1024px the collapsed column is hidden and the frame's leading seat holds
// the sidebar control and a search button. One click expands the sidebar and
// opens the Session search with keyboard focus. The same click keeps bubbling to
// document after the button is gone, outside the search box, and the search
// stays open. Closing the search leaves the sidebar expanded; the sidebar
// control collapses it again.
//
// The 860-1023px icon rail always holds one search button of its own, on every
// section. The narrower drawer offers only the sidebar control, because its
// search opens with it.
//
// Closing the search with Escape leaves the keyboard on the search button.
//
// Zero model calls: every gesture is client layout, so no session content is needed.
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

/** Longer than WorkspaceBrowser's delayed focus after an expand (EXPAND_SLIDE_MS, 300ms). */
const FOCUS_SETTLE_MS = 600

describe('web e2e: the search button beside a collapsed sidebar', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  const searchButtons = () => page.getByRole('button', { name: 'Find sessions', exact: true })
  const leadingButtons = () => page.locator('[data-shell-leading] button').filter({ visible: true })
  const leadingNames = () => leadingButtons().evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
  const searchInput = () => page.getByPlaceholder('Session, workspace or agent')
  const inputHasFocus = () => searchInput().evaluate(element => document.activeElement === element)

  /** Collapse the sidebar with its own control and wait for the leading controls. */
  const collapseSidebar = async () => {
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
    await expect.poll(leadingNames, { timeout: 10_000 }).toEqual(['Expand sidebar', 'Find sessions'])
    // The sidebar's own search leaves with its column, so one search button remains.
    await expect.poll(() => searchButtons().count(), { timeout: 10_000 }).toBe(1)
  }

  /** Click the leading search button once and check the opened search after the click and its delayed focus. */
  const openSearchFromLeadingButton = async () => {
    await searchButtons().click()
    await expect.poll(leadingNames, { timeout: 10_000 }).toEqual([])
    await expect.poll(inputHasFocus, { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(FOCUS_SETTLE_MS)
    expect(await searchButtons().getAttribute('aria-expanded')).toBe('true')
    expect(await inputHasFocus()).toBe(true)
  }

  it('opens the focused search from one click and returns to the collapsed state', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-rail-search-expand'))
    await page.setViewportSize({ width: 1280, height: 800 })
    await collapseSidebar()

    await openSearchFromLeadingButton()

    // A later click outside the empty search closes it.
    await page.mouse.click(900, 700)
    await expect.poll(() => searchButtons().getAttribute('aria-expanded'), { timeout: 10_000 }).toBe('false')
    await collapseSidebar()

    await openSearchFromLeadingButton()
    await page.keyboard.type('abc')
    expect(await searchInput().inputValue()).toBe('abc')
    await page.keyboard.press('Escape')
    await expect.poll(() => searchButtons().getAttribute('aria-expanded'), { timeout: 10_000 }).toBe('false')
    expect(await searchInput().inputValue()).toBe('')
    expect(await searchButtons().evaluate(element => document.activeElement === element)).toBe(true)

    await collapseSidebar()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('opens the search while the sidebar is on its Pages section', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-rail-search-pages'))
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.reload({ waitUntil: 'load' })
    const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true })
    await page.getByRole('button', { name: /^(Expand|Collapse) sidebar$/ }).first().waitFor()
    if (await expand.isVisible()) await expand.click()
    await page.getByText('Pages', { exact: true }).click()
    await collapseSidebar()

    await openSearchFromLeadingButton()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('offers one search button in the icon rail on every section and none beside the drawer', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-rail-search-narrow'))
    await page.setViewportSize({ width: 1000, height: 800 })
    await expect.poll(() => page.locator('[data-rail]').count(), { timeout: 10_000 }).toBe(1)
    const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true })
    const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true })
    // The rail's own search button mounts once the wide content has faded out.
    const railSettled = () => expect.poll(() => page.locator('[data-sidebar-search]').count(), { timeout: 10_000 }).toBe(1)
    const collapseToRail = async () => {
      await collapse.click()
      await railSettled()
      expect(await expand.count()).toBe(1)
    }
    await railSettled()
    for (const section of ['Pages', 'Sessions']) {
      // A section button of the rail expands the sidebar over the page on that section.
      await page.getByRole('button', { name: section, exact: true }).click()
      await collapseToRail()
      expect(await searchButtons().count()).toBe(1)
      await searchButtons().click()
      await expect.poll(inputHasFocus, { timeout: 10_000 }).toBe(true)
      // The key closes the search and leaves the sidebar open.
      await page.keyboard.press('Escape')
      await collapseToRail()
    }

    // The drawer: the leading seat holds the sidebar control alone.
    await page.setViewportSize({ width: 700, height: 800 })
    await expect.poll(leadingNames, { timeout: 10_000 }).toEqual(['Expand sidebar'])
    await expect.poll(() => searchButtons().count(), { timeout: 10_000 }).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
