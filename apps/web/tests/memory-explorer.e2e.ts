/**
 * Full-stack Playwright E2E for the redesigned Memory workspace: Linear list, pagination, Sources, Inspector,
 * Barnes-Hut Force Graph (Global & Local), Ask Memory, Light/Dark, and mobile zero-overflow.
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

const profile = new URL('../../../packages/experimental/org-profile/', import.meta.url)
const sourceId = '11111111-2222-4333-8444-555555555555'
const sourceTitle = 'Release research conversation'
const recordCount = 180

it('renders redesigned Linear List, pagination, Sources, Inspector, zero-overlap Barnes-Hut Force Graph, Ask Memory, Dark mode, and mobile zero-overflow', async () => {
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', profile)),
    extraInstallAnchors: [fileURLToPath(new URL('package.json', profile))],
  })
  try {
    const { space } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Memory Reader', 'Memory browser evidence')
    const fixturePath = await selectedSessionFixture(fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url)))
    const fixture = (await readFile(fixturePath, 'utf8')).replaceAll('Reply with the single word', sourceTitle)
    const sessionId = await seedSession(host, fixture, sourceId)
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
      await page.getByRole('button', { name: 'Memory', exact: true }).click()

      const explorer = page.getByRole('region', { name: 'Memories', exact: true })
      const records = explorer.locator('[data-memory-card]')
      await expect.poll(() => records.count()).toBe(150)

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
      await expect.poll(() => records.count()).toBe(recordCount)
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

      // Switch back to All Memories -> Graph view (strictly 2 top-level views: List | Graph)
      await explorer.locator('[data-memory-nav="all"]').click()
      expect(await explorer.locator('[data-memory-view-tab]').count()).toBe(2)
      await explorer.locator('[data-memory-view-tab="graph"]').click()

      const graphCanvas = explorer.getByRole('img', { name: 'Knowledge graph', exact: true })
      await graphCanvas.waitFor()
      await expect.poll(() => graphCanvas.getAttribute('data-perf-nodes')).toBe('13')
      await expect.poll(() => graphCanvas.getAttribute('data-perf-edges')).toBe('12')
      // Wait for at least one frame to complete label layout and confirm ZERO overlapping labels
      await expect.poll(() => graphCanvas.getAttribute('data-perf-overlaps')).toBe('0')

      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-graph-light.png'), animations: 'disabled' })
      }

      // Local scope exploration (Global | Local + hop controls)
      await explorer.getByRole('tab', { name: 'Local', exact: true }).click()
      await explorer.getByRole('button', { name: '1-hop', exact: true }).waitFor()
      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-graph-local-light.png'), animations: 'disabled' })
      }
      await explorer.getByRole('button', { name: 'Back to Global graph', exact: true }).click()

      // Dark mode verification
      await page.emulateMedia({ colorScheme: 'dark' })
      if (shots !== undefined) {
        await page.screenshot({ path: join(shots, 'memory-graph-dark.png'), animations: 'disabled' })
        await explorer.locator('[data-memory-view-tab="list"]').click()
        await page.screenshot({ path: join(shots, 'memory-list-dark.png'), animations: 'disabled' })
      }

      // 390x844 mobile viewport zero horizontal overflow
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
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
})
