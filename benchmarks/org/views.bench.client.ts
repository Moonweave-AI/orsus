/** Frame-time and main-thread measurements of the Inbox page (500 items) and the organization page (120 circles); budgets are enforced only on a calibrated runner. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type CDPSession, type Page } from 'playwright'
import { build } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import { median, nearestRank } from './view-support.client.ts'
import { deriveViewBudgets, overBudget, ViewBudgetError, VIEW_BASELINES_MS, VIEW_BUDGETS_ENFORCED, VIEW_BUDGETS_MS, VIEW_METRICS, type ViewMetricName } from './view-budgets.client.ts'
import { INBOX_KIND_KEYS, rowKindKey } from '../../packages/experimental/client-ui-home-inbox/src/inbox/model.ts'
import { applicableIds } from '../../packages/experimental/client-ui-home-inbox/src/inbox/sections.ts'
import { CIRCLE_COUNT, INBOX_IMPORTANT_COUNT, MEMBERS_PER_CIRCLE, syntheticInbox } from './synthetic-views.client.ts'
import type { InboxRow } from '../../packages/experimental/client-ui-home-inbox/src/inbox/types.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const INBOX = join(ROOT, 'packages', 'experimental', 'client-ui-home-inbox')
/** Fresh Chromium processes per scenario; every verdict is the median over these samples. */
const SAMPLES = 3
const VIEWPORT = { width: 1280, height: 900 }
/** `j` presses down the list, then the same number of `k` presses back. */
const NAVIGATION_STEPS = 150
/** Circle rows clicked in order. */
const CIRCLE_CLICKS = 60
/** Unrecorded input steps that let the JavaScript engine tier up before sampling. */
const WARMUP_STEPS = 10

const CASE: BenchmarkCase = {
  id: 'org-views',
  measures: 'Chromium on the shipped Inbox page over 500 synthetic items and the organization page role list over 120 circles of 12 roles: animation-frame intervals and main-thread task time while the reading cursor moves with trusted key presses, circles are opened in the team drawer with trusted clicks, and a 400-item batch decision settles and reloads the list.',
  affects: 'Working through a large human inbox from the keyboard, deciding it in bulk, and browsing circles of a large organization.',
}

/** Frame statistics of one scenario; one 60 Hz interval (16.7 ms) is the floor of `p95`. */
export interface FrameStats { readonly p95: number; readonly max: number; readonly count: number }

/**
 * Summarize animation-frame intervals.
 * @param frames - frame intervals in milliseconds, in order.
 * @returns nearest-rank 95th percentile, maximum, and the number of frames.
 */
export function frameStats(frames: readonly number[]): FrameStats {
  const sorted = [...frames].sort((left, right) => left - right)
  return { p95: sorted.length === 0 ? 0 : nearestRank(sorted, 0.95), max: sorted.at(-1) ?? 0, count: sorted.length }
}

/** What one scenario reports. */
interface Sample {
  readonly frames: FrameStats
  /** Main-thread task time per trusted input step in milliseconds. */
  readonly taskPerStep: number
  /** Slowest commit of a batch decision in milliseconds; zero for navigation. */
  readonly commitMs: number
}

/**
 * Take the per-metric medians of the three scenario groups and name the metrics over budget.
 * @param inbox - key navigation samples.
 * @param decision - batch decision samples.
 * @param chart - circle selection samples.
 * @returns medians keyed like the budgets, and the names above their budget.
 */
export function verdict(
  inbox: readonly Sample[],
  decision: readonly Sample[],
  chart: readonly Sample[],
): { readonly medians: Record<ViewMetricName, number>; readonly exceeded: ViewMetricName[] } {
  const medians: Record<ViewMetricName, number> = {
    inboxFrameP95: median(inbox.map(sample => sample.frames.p95)),
    inboxFrameMax: median(inbox.map(sample => sample.frames.max)),
    inboxTaskPerStep: median(inbox.map(sample => sample.taskPerStep)),
    inboxDecisionCommit: median(decision.map(sample => sample.commitMs)),
    chartFrameP95: median(chart.map(sample => sample.frames.p95)),
    chartFrameMax: median(chart.map(sample => sample.frames.max)),
    chartTaskPerStep: median(chart.map(sample => sample.taskPerStep)),
  }
  return { medians, exceeded: overBudget(medians) }
}

interface Harness {
  mount(kind: 'inbox' | 'org-chart'): void
  startFrames(): void
  decisionCount(): number
  stopFrames(): { frames: number[]; decisions: { commitMs: number; ids: string[] }[] }
}
declare global { interface Window { orgViewsHarness: Harness } }

let bundle: { readonly dir: string; readonly script: string; readonly style: string } | undefined

/** Main-thread busy time of the page, from the browser's own task accounting. */
async function taskMs(session: CDPSession): Promise<number> {
  const { metrics } = await session.send('Performance.getMetrics')
  const task = metrics.find(metric => metric.name === 'TaskDuration')
  if (task === undefined) throw new Error('Chromium did not report TaskDuration')
  return task.value * 1000
}

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) }) }))
}

async function openHarness(page: Page, kind: 'inbox' | 'org-chart'): Promise<void> {
  if (bundle === undefined) throw new Error('harness bundle is not built')
  await page.setContent('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}</style><div id="root"></div>')
  await page.addStyleTag({ content: bundle.style })
  await page.addScriptTag({ content: bundle.script })
  await page.evaluate((mounted) => { window.orgViewsHarness.mount(mounted) }, kind)
}

/** The default section's rows in the order the page lists them: grouped by kind, newest first within a group. */
function queueRows(): InboxRow[] {
  const important = syntheticInbox().filter(row => row.section === 'important')
  return INBOX_KIND_KEYS.flatMap(kind => important.filter(row => rowKindKey(row) === kind))
}

/** Move the Inbox reading cursor down the section and back with trusted key presses. */
async function navigateInbox(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'inbox')
  await page.getByRole('tab', { name: /^Needs you/ }).waitFor()
  expect(await page.getByRole('group', { name: 'Inbox items' }).getByRole('listitem').count()).toBe(INBOX_IMPORTANT_COUNT)
  await page.locator('article').focus()
  const queue = queueRows()
  const title = page.locator('#inbox-detail-title')
  // The first `j` opens the first row.
  await page.keyboard.press('j')
  await expect.poll(() => title.textContent()).toBe(queue[0]?.title)
  // The reading cursor starts on row 0: `j` press n shows row n and the matching `k` presses return to row 0.
  const sweep = async (steps: number): Promise<number> => {
    let count = 0
    for (const key of ['j', 'k']) {
      for (let step = 0; step < steps; step += 1) {
        await page.keyboard.press(key)
        await nextFrames(page)
        count += 1
      }
      const expected = key === 'j' ? queue[steps] : queue[0]
      expect(expected).toBeDefined()
      expect(await title.textContent()).toBe(expected?.title)
    }
    return count
  }
  await sweep(WARMUP_STEPS)
  await page.evaluate(() => { window.orgViewsHarness.startFrames() })
  const before = await taskMs(session)
  const count = await sweep(NAVIGATION_STEPS)
  const busy = await taskMs(session) - before
  const { frames } = await page.evaluate(() => window.orgViewsHarness.stopFrames())
  return { frames: frameStats(frames), taskPerStep: busy / count, commitMs: 0 }
}

/**
 * Select every visible Inbox item and approve the batch. The approval is sent after the page's undo window, then the
 * port settles the applicable items and the page reloads. Only the commit time after the send is judged.
 */
async function decideInbox(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'inbox')
  await page.getByRole('tab', { name: /^Needs you/ }).waitFor()
  await nextFrames(page)
  await page.evaluate(() => { window.orgViewsHarness.startFrames() })
  const before = await taskMs(session)
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.getByLabel('Select all').check()
  await nextFrames(page)
  await page.getByRole('button', { name: 'Approve selected' }).click()
  await page.waitForFunction(() => window.orgViewsHarness.decisionCount() === 1)
  const busy = await taskMs(session) - before
  const result = await page.evaluate(() => window.orgViewsHarness.stopFrames())
  // Only items that accept approval are sent; the page then shows exactly the items that remain.
  const important = queueRows()
  const approvable = applicableIds(important, important.map(row => row.id), 'approved')
  const remaining = important.filter(row => !approvable.includes(row.id))
  expect(approvable.length).toBeGreaterThan(0)
  expect(remaining.length).toBeGreaterThan(0)
  expect(result.decisions).toHaveLength(1)
  expect(new Set(result.decisions[0]?.ids)).toEqual(new Set(approvable))
  await expect.poll(() => page.getByRole('checkbox').count()).toBe(remaining.length + 1)
  await page.getByRole('button', { name: `${remaining[0]?.title ?? ''}, from ${remaining[0]?.from ?? ''}`, exact: true }).waitFor()
  return { frames: frameStats(result.frames), taskPerStep: busy / 3, commitMs: result.decisions[0]?.commitMs ?? 0 }
}

/** Open circles of the organization role list in the team drawer, in order, with trusted clicks. */
async function browseChart(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'org-chart')
  const rows = page.locator('table tbody tr')
  await rows.first().waitFor()
  expect(await rows.count()).toBe(CIRCLE_COUNT * MEMBERS_PER_CIRCLE)
  const click = async (first: number, count: number): Promise<number> => {
    for (let index = first; index < first + count; index += 1) {
      // The team link under the circle's first role. A positional selector keeps the lookup out of the task time.
      const team = page.locator(`table tbody tr:nth-child(${index * MEMBERS_PER_CIRCLE + 1}) td:first-child button:nth-of-type(2)`)
      await team.click()
      await nextFrames(page)
      expect(await team.textContent()).toBe(`Circle ${index}`)
      expect(await page.locator('aside h2').textContent()).toBe(`Circle ${index}`)
    }
    return count
  }
  await click(1, WARMUP_STEPS)
  await page.evaluate(() => { window.orgViewsHarness.startFrames() })
  const before = await taskMs(session)
  const count = await click(WARMUP_STEPS + 1, CIRCLE_CLICKS)
  const busy = await taskMs(session) - before
  const { frames } = await page.evaluate(() => window.orgViewsHarness.stopFrames())
  return { frames: frameStats(frames), taskPerStep: busy / count, commitMs: 0 }
}

async function inFreshBrowser(scenario: (page: Page, session: CDPSession) => Promise<Sample>): Promise<Sample> {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 })
    const session = await page.context().newCDPSession(page)
    await session.send('Performance.enable')
    return await scenario(page, session)
  } finally {
    await browser.close()
  }
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-org-views-'))
  const inboxRequire = createRequire(join(INBOX, 'package.json'))
  try {
    await build({
      configFile: false,
      mode: 'production',
      root: import.meta.dirname,
      logLevel: 'silent',
      plugins: [tsconfigPaths({ projects: [join(ROOT, 'tsconfig.base.json')] })],
      resolve: {
        alias: [
          { find: /^react-dom\/client$/, replacement: inboxRequire.resolve('react-dom/client') },
          { find: /^react\/jsx-(dev-)?runtime$/, replacement: inboxRequire.resolve('react/jsx-runtime') },
          { find: /^react$/, replacement: inboxRequire.resolve('react') },
        ],
      },
      oxc: { jsx: { runtime: 'automatic', development: false } },
      define: { 'process.env.NODE_ENV': '"production"' },
      build: {
        outDir: dir,
        emptyOutDir: true,
        minify: true,
        cssCodeSplit: false,
        lib: { entry: join(import.meta.dirname, 'harness.client.tsx'), formats: ['iife'], name: 'OrgViewsHarness', fileName: () => 'harness.js', cssFileName: 'harness' },
      },
    })
    bundle = { dir, script: await readFile(join(dir, 'harness.js'), 'utf8'), style: await readFile(join(dir, 'harness.css'), 'utf8') }
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
})

afterAll(async () => {
  if (bundle !== undefined) await rm(bundle.dir, { recursive: true, force: true })
})

describe('organization views frame time', () => {
  it('completes the measured interactions and reports timings against the candidate budgets', async () => {
    const inbox: Sample[] = []
    const decision: Sample[] = []
    const chart: Sample[] = []
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      inbox.push(await inFreshBrowser(navigateInbox))
      decision.push(await inFreshBrowser(decideInbox))
      chart.push(await inFreshBrowser(browseChart))
    }
    console.log(JSON.stringify({ inbox, decision, chart }))
    const { medians, exceeded } = verdict(inbox, decision, chart)
    // Frame intervals are paced by the display, so no CPU share is declared for them; task time is main-thread CPU.
    recordTimings(CASE, {
      inboxFrameP95: { ms: medians.inboxFrameP95, ioShare: 0 },
      inboxFrameMax: { ms: medians.inboxFrameMax, ioShare: 0 },
      inboxTaskPerStep: { ms: medians.inboxTaskPerStep, cpuMs: medians.inboxTaskPerStep },
      inboxDecisionCommit: { ms: medians.inboxDecisionCommit, ioShare: 0 },
      chartFrameP95: { ms: medians.chartFrameP95, ioShare: 0 },
      chartFrameMax: { ms: medians.chartFrameMax, ioShare: 0 },
      chartTaskPerStep: { ms: medians.chartTaskPerStep, cpuMs: medians.chartTaskPerStep },
    }, VIEW_BUDGETS_ENFORCED ? VIEW_BUDGETS_MS : {})
    // Unenforced runs still print the metrics over budget so a calibration run can read them.
    if (exceeded.length > 0) console.log(`view metrics over candidate budget: ${exceeded.join(', ')}`)
    if (VIEW_BUDGETS_ENFORCED) expect(exceeded).toEqual([])
  })

  it('summarizes frame intervals by nearest rank', () => {
    expect(frameStats([])).toEqual({ p95: 0, max: 0, count: 0 })
    expect(frameStats(Array.from({ length: 100 }, (_, index) => index + 1))).toEqual({ p95: 95, max: 100, count: 100 })
  })

  it('rejects slow samples and accepts samples at the reference expectation', () => {
    const fast: Sample = { frames: { p95: 17.6, max: 17.8, count: 300 }, taskPerStep: 0.5, commitMs: 33 }
    const slow: Sample = { frames: { p95: 120, max: 400, count: 100 }, taskPerStep: 1000, commitMs: 900 }
    const group = (sample: Sample): Sample[] => [sample, sample, sample]
    expect(verdict(group(fast), group(fast), group(fast)).exceeded).toEqual([])
    expect(verdict(group(slow), group(slow), group(slow)).exceeded).toHaveLength(7)
    expect(verdict([slow, fast, fast], [slow, fast, fast], [slow, fast, fast]).exceeded).toEqual([])
    expect(verdict([slow, slow, fast], [slow, slow, fast], [slow, slow, fast]).exceeded).toHaveLength(7)
  })

  it('validates the budget table', () => {
    expect(overBudget(VIEW_BASELINES_MS)).toEqual([])
    expect(overBudget({ ...VIEW_BUDGETS_MS, chartFrameMax: VIEW_BUDGETS_MS.chartFrameMax + 1 })).toEqual(['chartFrameMax'])
    for (const name of VIEW_METRICS) expect(VIEW_BUDGETS_MS[name]).toBeGreaterThanOrEqual(VIEW_BASELINES_MS[name] * 4)
    expect(() => deriveViewBudgets({ ...VIEW_BASELINES_MS, inboxFrameP95: 0 })).toThrow(ViewBudgetError)
    expect(() => deriveViewBudgets({ ...VIEW_BASELINES_MS, chartTaskPerStep: Number.NaN })).toThrow(ViewBudgetError)
  })
})
