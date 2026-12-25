// Browser geometry for a pending approval whose model-supplied command would
// push the actions outside the viewport without a one-line preview and a capped details box.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { once } from 'node:events'
import WebSocket from 'ws'
import type { SessionEvent } from '@moonweaveai/orsus-session'
// Empty type import: carries the approval package's session-event merge, so
// the decided-outcome assertion below type-checks against the real union.
import type {} from '@moonweaveai/orsus-user-approval'
import {
  assertFinalWorkspaceSnapshot, assertFixtureInventory, captureStableAria, compareOrRefreshGolden, fixtureUserPrompts,
  launchFilesystemReplay, recordFixture, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/approval-composer', import.meta.url))
const FIXTURE = join(SNAPSHOT_DIR, 'session.v3.jsonl')
// The golden covers the stable waiting panel; direct assertions cover its answer.
const UI_EXPECTED = join(SNAPSHOT_DIR, 'ui.expected.md')
const MODE = webSnapshotMode()

// Unrelated tokens keep the recorded model from compressing the payload into a
// short shell loop that would not overflow the card.
const TOKENS = Array.from({ length: 220 }, (_, index) => `tok${((index + 1) * 7919 % 99991).toString(36)}`).join(' ')
const PROMPT = `Write a file named notes.txt in the workspace containing exactly this text on one line: ${TOKENS}. Use one bash command with the literal text inline. Then reply with the single word DONE and stop.`

describe.each(MODE === 'record' ? ['button'] as const : ['button', 'keyboard'] as const)('web e2e: approval takeover through %s', (method) => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  const sessionEvents: SessionEvent[] = []

  beforeAll(async () => {
    scaffold = await launchFilesystemReplay(MODE === 'record' ? {} : { replayFixture: FIXTURE, paceMs: 15, compareReplaySession: true })
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('caps the long command, answers through the panel, and runs the escalated command', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-approval'))
    if (MODE !== 'record') {
      expect(fixtureUserPrompts(await readFile(FIXTURE, 'utf8'))).toEqual([PROMPT])
    }
    const input = page.locator('[data-composer-input]').first()
    await input.waitFor({ timeout: 10_000 })

    await page.locator('[aria-label^="Access mode"]').click()
    await page.getByRole('menuitemradio', { name: 'Ask for approval' }).click()
    await expect.poll(
      () => page.locator('[aria-label^="Access mode, current: Ask for approval"]').count(),
      { timeout: 15_000 },
    ).toBe(1)

    const connectUrl = new URL(scaffold.authenticatedUrl)
    connectUrl.pathname = '/connect'
    connectUrl.searchParams.set('interactions', 'none')
    const connected = await fetch(connectUrl, { redirect: 'manual', headers: { accept: 'application/json' } })
    expect(connected.status).toBe(302)
    const cookie = connected.headers.get('set-cookie')!.split(';', 1)[0]!
    const muxUrl = new URL(connected.headers.get('location')!, connectUrl)
    muxUrl.protocol = muxUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    const passive = new WebSocket(muxUrl, { headers: { cookie } })
    const passiveClosed = new Promise<void>((resolve) => { passive.once('close', resolve) })
    passive.on('error', () => { /* The open/message waits below report carrier errors. */ })
    onTestFinished(async () => { passive.terminate(); await passiveClosed })
    const passiveFrames: string[] = []
    const refused = Promise.withResolvers<string>()
    passive.on('message', (data) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data)
        : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data)
      const text = bytes.toString('utf8')
      passiveFrames.push(text)
      refused.resolve(text)
    })
    await once(passive, 'open')
    passive.once('error', (error) => { refused.reject(error) })
    passive.send(JSON.stringify({ type: 'open', streamId: 'passive-events', endpoint: '$events', payload: { args: {} } }))
    expect(JSON.parse(await refused.promise)).toMatchObject({
      type: 'error', streamId: 'passive-events', error: { code: 'gateway/interactions-forbidden' },
    })

    const settled = scaffold.whenTurnSettled(MODE === 'record' ? 240_000 : 60_000)
    await input.fill(PROMPT)
    await input.press('Enter')

    const panel = page.locator('[data-approval-key]')
    await panel.waitFor({ timeout: MODE === 'record' ? 180_000 : 60_000 })
    const scroll = panel.locator('[data-approval-scroll]')
    await expect.poll(() => scroll.getByText(/tok/).count(), { timeout: 15_000 }).toBeGreaterThan(0)

    if (MODE !== 'record') {
      const chat = page.getByRole('tab', { name: 'Chat', exact: true })
      await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
      await panel.waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: 'Review the pending request in Chat' }).click()
      await panel.waitFor()
      expect(await chat.evaluate(tab => document.activeElement === tab)).toBe(true)
      const snapshot = await captureStableAria(page, '[data-approval-key]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)

      const original = page.viewportSize() ?? { width: 1680, height: 1000 }
      // Closed, the command is one line; the details box shows all of it behind its own scrollbar.
      const preview = panel.locator('[data-approval-preview-compact]')
      expect(await preview.textContent()).toContain(TOKENS)
      expect((await preview.boundingBox())!.height).toBeLessThanOrEqual(22)
      await panel.getByRole('button', { name: 'Details', exact: true }).click()
      for (const height of [1000, 700]) {
        await page.setViewportSize({ width: 900, height })
        const geometry = await panel.evaluate((root) => {
          const details = root.querySelector<HTMLElement>('[data-approval-details]')
          const card = details?.closest('section') ?? null
          const rows = [...root.querySelectorAll<HTMLElement>('button')].map(button => button.getBoundingClientRect())
          return {
            buttons: rows.length,
            text: details?.textContent ?? '',
            detailsHeight: details?.getBoundingClientRect().height ?? Number.NaN,
            scrolls: details !== null && details.scrollHeight > details.clientHeight,
            cardBottom: card === null ? Number.NaN : card.getBoundingClientRect().bottom,
            actionsTop: Math.min(...rows.map(rect => rect.top)),
            actionsBottom: Math.max(...rows.map(rect => rect.bottom)),
            viewport: window.innerHeight,
          }
        })
        // The details toggle, then the two decisions.
        expect(geometry.buttons).toBe(3)
        expect(geometry.text).toContain(TOKENS)
        expect(geometry.scrolls).toBe(true)
        expect(geometry.detailsHeight).toBeLessThanOrEqual(180)
        expect(geometry.actionsTop).toBeGreaterThan(0)
        expect(geometry.actionsBottom).toBeLessThanOrEqual(geometry.viewport)
        expect(geometry.actionsBottom).toBeLessThanOrEqual(geometry.cardBottom)
      }
      await panel.getByRole('button', { name: 'Hide details', exact: true }).click()
      await page.setViewportSize(original)
    }

    if (method === 'button') await panel.getByRole('button', { name: 'Allow once' }).click()
    else {
      await scroll.focus()
      await page.keyboard.press('ControlOrMeta+Enter')
    }

    const sessionId = await settled
    expect(passiveFrames).toHaveLength(1)
    if (MODE === 'record') {
      await recordFixture(scaffold, sessionId, FIXTURE)
      await assertFinalWorkspaceSnapshot(SNAPSHOT_DIR, join(scaffold.workspaceCwd, 'workspace'))
      return
    }
    // Direct state and DOM assertions cover the answered outcome beyond the
    // pending panel's expected output.
    expect(JSON.stringify(sessionEvents.filter(e => e.type === 'approval/decided').at(-1)))
      .toContain('allowed-once')
    const written = await readFile(join(scaffold.workspaceCwd, 'workspace', 'notes.txt'), 'utf8')
    expect(written).toContain(TOKENS.slice(0, 64))
    await assertFinalWorkspaceSnapshot(SNAPSHOT_DIR, join(scaffold.workspaceCwd, 'workspace'))
    await expect.poll(() => page.getByText('DONE', { exact: true }).count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    expect(await page.locator('[data-approval-key]').count()).toBe(0)
    await expect.poll(() => page.locator('[data-composer-input]').first().isEnabled(), { timeout: 10_000 }).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 300_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, ['session.v3.jsonl', 'ui.expected.md', 'workspace.expected'])
  })
})
