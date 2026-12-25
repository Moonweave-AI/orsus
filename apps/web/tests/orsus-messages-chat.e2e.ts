/** Historical Messages provider replay preserves its recorded identity and Orsus model group. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchWebScaffold, selectedSessionFixture, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspaceZh, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

const MODE = webSnapshotMode()
const SNAPSHOT_ROOT = fileURLToPath(new URL('../../../snapshots/web/', import.meta.url))
const recordings = [
  { scenario: 'orsus-messages-chat', provider: 'orsus-messages', model: 'orsus-v4-flash' },
  { scenario: 'deepseek-messages-chat', provider: 'deepseek-messages', model: 'deepseek-v4-flash' },
] as const

for (const recording of recordings) {
  const SNAPSHOT_DIR = join(SNAPSHOT_ROOT, recording.scenario)
  const FIXTURE = join(SNAPSHOT_DIR, 'session.v3.jsonl')
  describe.skipIf(MODE === 'record')(`web e2e: Messages conversation (${recording.scenario})`, () => {
    let scaffold: WebScaffold
    let browser: Browser
    let page: Page
    let tripwire: ReturnType<typeof watchConsole>
    let replayFixture: string
    let recordedBytes: string

    beforeAll(async () => {
      replayFixture = await selectedSessionFixture(FIXTURE, false)
      recordedBytes = await readFile(replayFixture, 'utf8')
      scaffold = await launchWebScaffold({
        replayFixture,
        paceMs: 5,
        replayProviders: [{
          id: recording.provider, name: 'Orsus',
          models: [{
            id: recording.model, name: 'Orsus-V4-Flash',
            contextWindow: 1_000_000, defaultMaxTokens: 256_000,
            reasoningEfforts: ['off', 'low', 'high', 'max'], defaultReasoningEffort: 'high',
          }],
        }],
      })
      await scaffold.ctx.agentDefaultModel.saveSelection({ provider: recording.provider, model: recording.model })
      browser = await chromium.launch()
      page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    }, 120_000)

    afterAll(async () => {
      try { await browser?.close() } finally { await scaffold?.close() }
    })

    it('replays the historical Messages provider while displaying Orsus in the model selector', async () => {
      onTestFailed(() => saveFailureShot(page, `web-e2e-${recording.scenario}`))
      const prompts = fixtureUserPrompts(recordedBytes)
      expect(prompts).toHaveLength(1)
      expect(scaffold.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: recording.provider, model: recording.model })
      await page.getByRole('button', { name: /^选择模型/ }).click()
      await page.getByRole('menuitem', { name: /模型/ }).click()
      await page.getByText('Orsus', { exact: true }).waitFor()
      await page.getByRole('button', { name: /^选择模型/ }).click()
      const input = page.locator('[data-composer-input]').first()
      const settled = scaffold.whenTurnSettled()
      await input.fill(prompts[0]!)
      await input.press('Enter')
      const sessionId = await settled
      const session = scaffold.ctx.sessions.get(sessionId)!
      expect(session.requestHeader()?.config.provider).toBe(recording.provider)
      expect(session.requestHeader()?.config.model).toBe(recording.model)
      await page.getByText('MESSAGES_WEB_READY', { exact: true }).waitFor()
      // The Session title and the usage line reach the page after the Turn has ended.
      await page.getByRole('button', { name: '重命名会话' }).filter({ hasText: '只回复' }).waitFor()
      await page.getByRole('button', { name: /缓存命中/ }).waitFor()
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'ui.expected.md'),
        await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd), MODE)
      expect(tripwire.pageErrors).toEqual([])
      expect(await readFile(replayFixture, 'utf8'), 'recorded generation remains unchanged').toBe(recordedBytes)
    })

    it('keeps the recorded-session inventory closed', async () => {
      await assertFixtureInventory(SNAPSHOT_DIR, ['session.v3.jsonl', 'ui.expected.md'])
    })
  })
}
