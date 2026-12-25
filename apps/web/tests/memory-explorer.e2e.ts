/**
 * Full-stack Playwright E2E for the redesigned Memory workspace: Linear list, pagination, Sources, Inspector,
 * the property-graph map and one name's surroundings, Ask Memory, Light/Dark, and mobile zero-overflow.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import {
  launchWebScaffold, seedSession, selectedSessionFixture, watchConsole,
} from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const profile = new URL('../../../packages/experimental/org-system-profile/', import.meta.url)
const sourceId = '11111111-2222-4333-8444-555555555555'
const sourceTitle = 'Release research conversation'
const recordCount = 180

it('persists project edits, controls recall and deletion, and navigates Memory lists, sources, graphs and Ask across viewports', async () => {
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
  })
  try {
    const { space } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Memory Reader', 'Memory browser evidence')
    const fixturePath = await selectedSessionFixture(fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url)))
    const fixture = (await readFile(fixturePath, 'utf8')).replaceAll('Reply with the single word', sourceTitle)
    const sessionId = await seedSession(host, fixture, sourceId)
    const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
    await host.ctx.spaceRegistry.setMount(space.id, workspace.id)
    await workspace.attachSession(sessionId)
    const resident = ResidentId(`space:${space.id}`)
    for (let index = 0; index < recordCount; index++) {
      const entity = `Research topic ${String(index % 12 + 1).padStart(2, '0')}`
      await host.ctx.memory.remember({
        resident, scope: { layer: 'space', id: space.id },
        statement: `Research memory ${String(index + 1).padStart(3, '0')}: ${entity} supports the release.`,
        entities: ['Release', entity], validFrom: new Date('2026-12-01T10:00:00.000Z'),
        source: { session: sessionId, seq: 8 }, trust: 'internal',
        relations: [{ sourceEntity: 'Release', relation: 'includes', targetEntity: entity }],
      })
    }
    await host.ctx.memory.recordEpisode({
      resident, scope: { layer: 'space', id: space.id }, session: sessionId,
      fromSeq: 8, toSeq: 12, summary: 'The release research and supporting topics.', commitments: [],
    })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.setViewportSize({ width: 1280, height: 800 })
      const tripwire = watchConsole(page)
      await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('button', { name: /^Switch space · / }).click()
      await page.getByRole('menuitemradio').filter({ has: page.getByText(space.title, { exact: true }) }).click()
      page.setDefaultTimeout(12_000)
      // Memory is one of the sidebar's secondary entries, behind More.
      await page.getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('button', { name: 'Memory', exact: true }).click()

      const explorer = page.getByRole('region', { name: 'Memories', exact: true })
      // Memory opens on Summary, which reads every memory; the list opened by its own address starts with one page.
      await page.getByRole('tab', { name: 'All', exact: true }).click()
      await page.reload({ waitUntil: 'load' })
      const records = explorer.locator('[data-memory-card]')
      await records.nth(149).waitFor({ state: 'attached' })
      expect(await records.count()).toBe(150)

      // Readable conversation title is displayed and raw Session UUID never leaks into UI copy
      expect(await explorer.innerText()).not.toContain(sourceId)
      await explorer.getByText(sourceTitle, { exact: true }).first().waitFor()

      // Row overflow Menu opens via MenuSurface and dismisses cleanly on Escape
      await explorer.locator('[data-memory-menu]').first().click()
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      expect(await page.getByRole('menuitem', { name: 'Edit', exact: true }).count()).toBe(0)

      // Contextual Inspector is closed by default, opens on click, and shows details
      expect(await explorer.getByLabel('Memory details', { exact: true }).count()).toBe(0)
      await records.first().click()
      await explorer.getByLabel('Memory details', { exact: true }).waitFor()
      const shots = process.env.ORSUS_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: join(shots, 'memory-list-inspector-light.png'), animations: 'disabled' })
      }
      await explorer.getByRole('button', { name: 'Close', exact: true }).click()
      expect(await explorer.getByLabel('Memory details', { exact: true }).count()).toBe(0)

      // Scroll through first page and load remaining records via cursor pagination
      await records.last().scrollIntoViewIfNeeded()
      const lastBox = await records.last().boundingBox()
      expect(lastBox).not.toBeNull()
      expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(800)
      await explorer.getByRole('button', { name: 'Load more memories', exact: true }).click()
      await records.nth(recordCount - 1).waitFor({ state: 'attached' })
      expect(await records.count()).toBe(recordCount)
      await records.last().scrollIntoViewIfNeeded()
      const moreBox = await records.last().boundingBox()
      expect(moreBox).not.toBeNull()
      expect(moreBox!.y + moreBox!.height).toBeLessThanOrEqual(800)

      if (shots !== undefined) {
        await records.first().scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(shots, 'memory-list-light.png'), animations: 'disabled' })
      }

      // Sidebar Sources stream displays readable source titles without raw Session UUIDs
      await explorer.locator('[data-memory-nav="sources"]').click()
      await explorer.locator('[data-memory-sources-panel]').getByText(sourceTitle, { exact: true }).waitFor()
      expect(await explorer.innerText()).not.toContain(sourceId)

      // Back to All Memories, then its one button to the map: 13 names, the 180 memories folded into them
      await explorer.locator('[data-memory-nav="all"]').click()
      await explorer.getByRole('tab', { name: 'Map', exact: true }).click()

      const map = explorer.locator('[data-memory-map]')
      await map.waitFor()
      await expect.poll(() => map.locator('[data-map-node]').count()).toBe(13)
      await expect.poll(() => map.locator('[data-map-link]:not([data-mention])').count()).toBe(12)
      // No two names on the map may overlap.
      await expect.poll(() => map.locator('[data-map-node] > span[class*="name"]').count()).toBeGreaterThan(0)
      await expect.poll(() => map.locator('[data-map-node] > span[class*="name"]').evaluateAll((names) => {
        const boxes = names.map(name => name.getBoundingClientRect())
        return boxes.filter((one, index) => boxes.slice(index + 1).some(other =>
          one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom)).length
      })).toBe(0)

      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-graph-light.png'), animations: 'disabled' })
      }

      // A double click shows what surrounds one name (1 or 2 links)
      // The circle's button is a zero-size anchor, so its drawn child takes the pointer.
      await map.locator('[data-map-node="ent:release"] > span').first().dblclick()
      await map.locator('[data-map-tools]').getByRole('tab', { name: 'Direct links', exact: true }).waitFor()
      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-graph-local-light.png'), animations: 'disabled' })
      }
      await map.locator('[data-map-tools]').getByRole('button', { name: 'Show everything', exact: true }).click()

      await explorer.getByRole('tab', { name: 'All', exact: true }).click()
      const original = 'Rainfall release check belongs to project Aurora.'
      const revised = 'Rainfall release check belongs to project Aurora on Friday.'
      await explorer.getByRole('button', { name: 'Add memory', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Memory statement').fill(original)
      const scope = dialog.getByRole('button', { name: 'Scope', exact: true })
      await scope.click()
      await page.getByRole('listbox').getByRole('option', { name: 'Project', exact: true }).click()
      expect(await scope.innerText()).toBe('Project')
      await dialog.getByLabel('Tags (comma-separated, optional)').fill('Aurora, release')
      await dialog.getByRole('button', { name: 'Save memory' }).click()
      await dialog.waitFor({ state: 'hidden' })
      const projectOnly = explorer.locator('[data-memory-nav="layer:project"]')
      await projectOnly.click()
      await records.getByText(original, { exact: true }).click()
      const details = explorer.getByLabel('Memory details', { exact: true })
      await details.getByRole('button', { name: 'Edit', exact: true }).click()
      await details.getByLabel('Memory statement').fill(revised)
      const tags = details.getByLabel('Tags (comma-separated, optional)')
      expect(await tags.inputValue()).toBe('Aurora, release')
      await tags.fill('')
      await details.getByRole('button', { name: 'Save', exact: true }).click()
      await records.getByText(revised, { exact: true }).waitFor()
      await details.getByRole('button', { name: 'Pin', exact: true }).click()
      await details.getByRole('button', { name: 'Unpin', exact: true }).waitFor()
      await details.getByRole('button', { name: 'Pause recall', exact: true }).click()
      await details.getByRole('button', { name: 'Resume recall', exact: true }).waitFor()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      await explorer.locator('[data-memory-nav="pinned"]').click()
      await records.getByText(revised, { exact: true }).click()
      await details.getByRole('button', { name: 'Resume recall', exact: true }).click()
      await details.getByRole('button', { name: 'Pause recall', exact: true }).waitFor()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      await page.reload({ waitUntil: 'load' })
      if (!await explorer.isVisible()) {
        await page.getByRole('button', { name: 'More', exact: true }).click()
        await page.getByRole('button', { name: 'Memory', exact: true }).click()
      }
      await projectOnly.click()
      await records.getByText(revised, { exact: true }).click()
      await details.getByRole('button', { name: 'Unpin', exact: true }).waitFor()
      await details.getByRole('button', { name: 'Edit', exact: true }).click()
      expect(await tags.inputValue()).toBe('')
      await details.getByRole('button', { name: 'Cancel', exact: true }).click()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      const traces: string[] = []
      page.on('request', (request) => {
        if (request.url().endsWith('/api/knowledgePage/traceRecall')) traces.push(request.url())
      })
      await explorer.getByRole('button', { name: /Search or ask/ }).click()
      await page.getByRole('tab', { name: 'Ask memory', exact: true }).click()
      const question = page.getByRole('textbox', { name: 'Ask Memory', exact: true })
      await question.fill('Rainfall')
      await question.press('Enter')
      await page.getByRole('heading', { name: 'Answer', exact: true }).waitFor()
      expect(traces).toHaveLength(1)
      await page.keyboard.press('Escape')
      await records.getByText(revised, { exact: true }).click()
      await details.getByRole('button', { name: 'Delete', exact: true }).click()
      await page.getByRole('dialog', { name: 'Forget this memory?' }).getByRole('button', { name: 'Confirm forget' }).click()
      await explorer.locator('[data-deletion-receipt]').waitFor()
      await records.getByText(revised, { exact: true }).waitFor({ state: 'detached' })
      await explorer.locator('[data-memory-nav="all"]').click()
      await records.nth(149).waitFor({ state: 'attached' })
      await explorer.getByRole('tab', { name: 'Map', exact: true }).click()
      await map.waitFor()

      // Dark mode verification
      await page.emulateMedia({ colorScheme: 'dark' })
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'memory-graph-dark.png'), animations: 'disabled' })
      await explorer.getByRole('tab', { name: 'All', exact: true }).click()
      await explorer.getByRole('button', { name: 'Dismiss', exact: true }).click()
      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-list-dark.png'), animations: 'disabled' })
      }

      // 390x844 mobile viewport zero horizontal overflow
      await page.setViewportSize({ width: 390, height: 844 })
      for (const section of ['procedures', 'review', 'models', 'entities', 'sources', 'pinned', 'layer:space', 'all']) {
        const tab = explorer.locator('[data-memory-nav="' + section + '"]')
        await tab.click()
        expect(await tab.getAttribute('aria-current')).toBe('page')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      }
      await records.nth(149).waitFor({ state: 'attached' })
      expect(await explorer.getByRole('alert').count()).toBe(0)
      await explorer.getByRole('button', { name: /Search or ask/ }).click()
      await page.getByRole('textbox', { name: 'Search & ask memory', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-mobile-dark.png'), animations: 'disabled' })
      }

      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await host.close()
  }
}, 180_000)
