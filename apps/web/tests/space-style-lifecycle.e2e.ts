/** Real lazy diagram bundles retain workspace styles across page moves and navigation. */
import { chromium, type Page } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/orsus-api-space-controller'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { REPO_ROOT, newEnglishPage, saveFailureShot, connectFreshWorkspace, openSettings } from './support.ts'

it('renders lazy diagrams after moving a page without removing workspace styles', async () => {
  const scaffold = await launchWebScaffold({})
  const browser = await chromium.launch()
  let active: Page | undefined
  try {
    const { spaceController } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Style lifecycle' })
    const create = (title: string, text = '') => spaceController.createPage({ spaceId: space.id, actorId: 'owner',
      title, kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text })
    const { page: parent } = await create('Diagram destination')
    const { page: diagram } = await create('Lazy diagram document',
      '# Diagram evidence\n\n```mermaid\nflowchart LR\n  A[Read] --> B[Review]\n```\n\n```mermaid\npie title Work\n  "Ready" : 3\n  "Pending" : 1\n```\n')
    const page = await newEnglishPage(browser)
    active = page
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const sidebar = page.getByRole('navigation', { name: 'Workspace navigation' })
    await page.locator('[data-sidebar-sections]').getByText('Pages', { exact: true }).click()
    await sidebar.getByRole('button', { name: 'Lazy diagram document', exact: true }).click()
    const styles = page.locator('style[data-plugin="@moonweaveai/orsus-client-ui-space"]')
    const initialStyles = await styles.count()
    expect(initialStyles).toBeGreaterThan(10)
    const diagrams = page.getByRole('img', { name: 'Mermaid diagram', exact: true })
    await expect.poll(() => diagrams.count()).toBe(2)
    for (const figure of await diagrams.all()) {
      await figure.scrollIntoViewIfNeeded()
      await expect.poll(() => figure.locator('svg').count()).toBeGreaterThan(0)
      expect(await styles.count()).toBe(initialStyles)
    }
    const current = scaffold.ctx.spaceRegistry.snapshot(space.id).pages.find(item => item.id === diagram.id)
    if (current === undefined) throw new Error('The diagram document is missing')
    await spaceController.updatePage({ pageId: diagram.id, actorId: 'owner', expectedHeadId: current.headRevisionId,
      parentId: parent.id, beforePageId: null })
    await openSettings(page, 'en')
    const settings = page.getByRole('region', { name: 'Settings', exact: true })
    await settings.waitFor()
    expect(await styles.count()).toBe(initialStyles)
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    await sidebar.getByRole('button', { name: 'Lazy diagram document', exact: true }).click()
    await diagrams.first().scrollIntoViewIfNeeded()
    await expect.poll(() => diagrams.first().locator('svg').count()).toBeGreaterThan(0)
    expect(await styles.count()).toBe(initialStyles)
    const output = join(REPO_ROOT, '.artifacts', 'style-lifecycle')
    await mkdir(output, { recursive: true })
    await page.screenshot({ path: join(output, 'moved-diagram.png'), fullPage: true })
    expect(tripwire.pageErrors).toEqual([])
    expect(await page.getByRole('alert').allTextContents()).toEqual([])
  } catch (error) {
    if (active !== undefined) await saveFailureShot(active, 'web-e2e-space-style-lifecycle')
    throw error
  } finally {
    await browser.close()
    await scaffold.close()
  }
})
