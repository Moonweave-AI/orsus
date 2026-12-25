// UI-only geometry for the Automations page header; no model calls or task mutations.
//
// The page shows a visible title with its New button, under the frame's
// breadcrumb bar that names the page. From 768px New stands beside the title;
// below that the title row's actions take their own line under the title.
import { fileURLToPath } from 'node:url'
import { chromium, type Locator } from 'playwright'
import { expect, it } from 'vitest'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'

/** Widest viewport at which the page header puts its actions on their own line (PageHeader.module.css). */
const STACKED_MAX = 767

/**
 * Measure the title row and the breadcrumb bar above it.
 * @param header - the page header that holds the title and New.
 * @returns where New stands and whether every part is whole, apart and focused.
 */
function headerGeometry(header: Locator) {
  return header.evaluate((element) => {
    const title = element.querySelector('h1')!
    const button = element.querySelector('button')!
    const subtitle = title.nextElementSibling!
    const crumbs = document.querySelector('nav [aria-current="page"]:not(button)')!
    const bar = crumbs.closest('nav')!
    const page = element.closest('[data-testid="task-manager-page"]')!.getBoundingClientRect()
    const lines = (node: Element) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size
    }
    const apart = (a: DOMRect, b: DOMRect) =>
      a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1
    const inside = (rect: DOMRect) => rect.left >= page.left - 1 && rect.right <= page.right + 1
      && rect.left >= -1 && rect.right <= window.innerWidth + 1
    const titleRect = title.getBoundingClientRect()
    const buttonRect = button.getBoundingClientRect()
    return {
      titleShown: titleRect.width > 1 && titleRect.height > 1 && lines(title) === 1,
      crumbShown: crumbs.getBoundingClientRect().width > 1 && lines(crumbs) === 1 && inside(crumbs.getBoundingClientRect()),
      // The button has a fixed height, so a wrapped label shows as overflow or as two text lines.
      buttonSingleLine: button.scrollHeight <= button.clientHeight
        && Array.from(button.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).every((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return range.getClientRects().length === 1
        }),
      placement: buttonRect.left >= titleRect.right - 1
        ? 'beside' as const
        : buttonRect.top >= subtitle.getBoundingClientRect().bottom - 1 ? 'below' as const : 'overlapping' as const,
      apart: [title, subtitle, bar].every(node => apart(buttonRect, node.getBoundingClientRect())),
      contained: inside(titleRect) && inside(buttonRect),
      focused: document.activeElement === button,
    }
  })
}

it('keeps the automation title and New whole, apart and focused across widths', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const browser = await chromium.launch()
    try {
      const facts: string[] = []
      for (const language of ['en', 'zh'] as const) {
        const context = await browser.newContext({
          viewport: { width: 1680, height: 1000 },
          locale: language === 'en' ? 'en-US' : 'zh-CN',
          reducedMotion: 'reduce',
        })
        try {
          const page = await context.newPage()
          const consoleWatch = watchConsole(page)
          await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
          const title = language === 'en' ? 'Automations' : '自动化'
          await page.getByRole('button', { name: title, exact: true }).click()
          const panel = page.getByTestId('task-manager-page')
          const heading = panel.getByRole('heading', { level: 1, name: title, exact: true })
          await heading.waitFor()
          const header = heading.locator('xpath=ancestor::header')
          const create = header.getByRole('button', { name: language === 'en' ? 'New' : '新建', exact: true })
          const crumb = page.getByRole('navigation', { name: language === 'en' ? 'Breadcrumb' : '层级路径', exact: true })
            .getByRole('listitem')
          // The subtitle counts the loaded tasks, so it appears once the catalog has settled.
          await header.getByText(language === 'en' ? /automations are enabled/ : /个已开启/).waitFor()
          await page.evaluate(() => document.fonts.ready)
          await create.focus()
          for (const width of [1680, 800, 520, 440, 390, 430, 1024]) {
            await page.setViewportSize({ width, height: 1000 })
            const placement = width > STACKED_MAX ? 'beside' as const : 'below' as const
            await expect.poll(() => headerGeometry(header), { timeout: 10_000 }).toEqual({
              titleShown: true, crumbShown: true, buttonSingleLine: true, placement,
              apart: true, contained: true, focused: true,
            })
            expect(await crumb.allInnerTexts()).toEqual([title])
            expect(await crumb.getAttribute('aria-current')).toBe('page')
            facts.push(`${language} ${width}px: breadcrumb names the page; title and New single-line, New ${placement} the title; apart and contained; New retains focus`)
          }
          if (language === 'en') {
            // At 477px the sidebar opens as a drawer over the page, which keeps its stacked header.
            await page.setViewportSize({ width: 477, height: 1000 })
            await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
            await page.getByRole('dialog', { name: 'Navigation', exact: true }).waitFor()
            await expect.poll(() => headerGeometry(header), { timeout: 10_000 }).toMatchObject({
              titleShown: true, buttonSingleLine: true, placement: 'below', apart: true, contained: true,
            })
            facts.push('en 477px with sidebar drawer open: title and New single-line, New below the title; apart and contained')
          }
          expect(consoleWatch.pageErrors).toEqual([])
        } finally {
          await context.close()
        }
      }
      await compareOrRefreshGolden(
        fileURLToPath(new URL('./expected/schedule-header.expected.md', import.meta.url)),
        `# Automation tasks header\n\n${facts.join('\n')}`,
        webSnapshotMode(),
      )
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
