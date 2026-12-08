/** The built Memory workspace keeps named sources and every page of records reachable. */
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

it('shows conversation titles, scrolls through records, and loads the next page', async () => {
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
      expect(await explorer.innerText()).not.toContain(sourceId)
      await explorer.getByText(sourceTitle, { exact: true }).first().waitFor()
      await explorer.locator('[data-memory-menu]').first().click()
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      expect(await page.getByRole('menuitem', { name: 'Edit', exact: true }).count()).toBe(0)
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
      const shots = process.env.ORSUS_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await explorer.evaluate(element => element.scrollTo(0, 0))
        await page.screenshot({ path: join(shots, 'memory-table-light.png'), animations: 'disabled' })
      }
      await explorer.locator('[data-memory-view-tab="sources"]').click()
      await explorer.locator('[data-memory-sources-panel]').getByText(sourceTitle, { exact: true }).waitFor()
      expect(await explorer.innerText()).not.toContain(sourceId)
      await explorer.locator('[data-memory-view-tab="graph"]').click()
      await explorer.getByRole('img', { name: 'Knowledge graph', exact: true }).waitFor()
      const cards = explorer.locator('[data-graph-node-card]')
      expect(await cards.count()).toBe(13)
      expect(await cards.evaluateAll(nodes => nodes.every((node) => {
        const box = node.getBoundingClientRect()
        return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
      }))).toBe(true)
      expect(await explorer.locator('[data-edge-id]').count()).toBe(12)
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'memory-graph-light.png'), animations: 'disabled' })
      await page.emulateMedia({ colorScheme: 'dark' })
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'memory-graph-dark.png'), animations: 'disabled' })
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await host.close()
  }
})
