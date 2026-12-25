/** Required frame-time and main-thread budgets for scrolling the list view, dragging cards on the board view, and scrolling and dragging bars on the Gantt view with 2,000 records. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type CDPSession, type Page } from 'playwright'
import { build } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ciTimeBudget } from '../support/calibration.ts'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import { RECORD_COUNT } from './synthetic-records.client.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const VIEWS = join(ROOT, 'packages', 'experimental', 'client-ui-space-views')
/** Fresh Chromium processes per scenario; every verdict is the median over these samples. */
const SAMPLES = 3
const VIEWPORT = { width: 1680, height: 900 }
/** Vertical wheel distance per list step, sixteen rows; the sweep goes down the whole list and back. */
const WHEEL_STEP = 640
/** Card drags per sample, alternating between the first and the fourth board column. */
const DRAGS = 10
/** Intermediate pointer positions per drag, so the dragover handlers run many times per drop. */
const DRAG_STEPS = 24
/** Bar drags per Gantt sample; each moves a bar three days (84 px at the default zoom), alternating later and earlier. */
const BAR_DRAGS = 10
/** Horizontal pointer travel of one bar drag in pixels. */
const BAR_TRAVEL = 84
/** Unrecorded wheel steps (each way) and card drags that let the JavaScript engine tier up before sampling. */
const WARMUP_STEPS = 10
const WARMUP_DRAGS = 2

/**
 * Reference-machine expectations in milliseconds, measured as described in the README: 36 fresh-browser samples
 * per scenario on an arm64 laptop while other builds kept the load average above 8, and checked against a copy of
 * the renderers with windowing disabled. Frame intervals are quantized by the 60 Hz display (16.7 ms), so their
 * expectations are whole frames.
 */
const EXPECTED = {
  listFrameP95: 18,
  listFrameMax: 35,
  listTaskPerStep: 6,
  boardFrameP95: 18,
  boardFrameMax: 35,
  boardTaskPerStep: 1.6,
  boardDrop: 35,
  ganttScrollFrameP95: 18,
  ganttScrollFrameMax: 35,
  ganttScrollTaskPerStep: 6,
  ganttDragFrameP95: 18,
  ganttDragFrameMax: 35,
  ganttDragTaskPerStep: 3,
  ganttDrop: 35,
} as const
/** CI budgets: the shared 2× time scale and 1.25× variance headroom over each expectation. */
const BUDGETS_MS: Readonly<Record<keyof typeof EXPECTED, number>> = {
  listFrameP95: ciTimeBudget(EXPECTED.listFrameP95),
  listFrameMax: ciTimeBudget(EXPECTED.listFrameMax),
  listTaskPerStep: ciTimeBudget(EXPECTED.listTaskPerStep),
  boardFrameP95: ciTimeBudget(EXPECTED.boardFrameP95),
  boardFrameMax: ciTimeBudget(EXPECTED.boardFrameMax),
  boardTaskPerStep: ciTimeBudget(EXPECTED.boardTaskPerStep),
  boardDrop: ciTimeBudget(EXPECTED.boardDrop),
  ganttScrollFrameP95: ciTimeBudget(EXPECTED.ganttScrollFrameP95),
  ganttScrollFrameMax: ciTimeBudget(EXPECTED.ganttScrollFrameMax),
  ganttScrollTaskPerStep: ciTimeBudget(EXPECTED.ganttScrollTaskPerStep),
  ganttDragFrameP95: ciTimeBudget(EXPECTED.ganttDragFrameP95),
  ganttDragFrameMax: ciTimeBudget(EXPECTED.ganttDragFrameMax),
  ganttDragTaskPerStep: ciTimeBudget(EXPECTED.ganttDragTaskPerStep),
  ganttDrop: ciTimeBudget(EXPECTED.ganttDrop),
}

const CASE: BenchmarkCase = {
  id: 'space-views',
  measures: 'Chromium on the shipped list, board, and Gantt renderers over 2,000 synthetic records (Gantt with finish-to-start links): animation-frame intervals and main-thread task time while the list and the Gantt schedule scroll with trusted wheel input, and while cards are dragged between board columns and bars are dragged along the Gantt day scale with trusted pointer input.',
  affects: 'Scrolling a large Space database list or Gantt schedule, moving a card between board columns, and rescheduling a Gantt bar.',
}

/**
 * Frame statistics of one scenario.
 * `p95` and `max` are animation-frame intervals; one 60 Hz vsync interval (16.7 ms) is the floor.
 */
export interface FrameStats { readonly p95: number; readonly max: number; readonly count: number }

/**
 * Summarize animation-frame intervals.
 * @param frames - frame intervals in milliseconds, in order.
 * @returns nearest-rank 95th percentile, maximum, and the number of frames.
 */
export function frameStats(frames: readonly number[]): FrameStats {
  const sorted = [...frames].sort((left, right) => left - right)
  return { p95: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0, max: sorted.at(-1) ?? 0, count: sorted.length }
}

/**
 * Take the median of independent samples.
 * @param values - one value per sample.
 * @returns the middle value, or the mean of the two middle values.
 */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** What one scenario reports. */
interface Sample {
  readonly frames: FrameStats
  /** Main-thread task time per trusted input step, in milliseconds. */
  readonly taskPerStep: number
  /** Slowest drop commit in milliseconds; zero for scrolling. */
  readonly dropMs: number
}

/**
 * Compare per-scenario medians with the budgets.
 * @param list - list scrolling samples.
 * @param board - board dragging samples.
 * @param ganttScroll - Gantt scrolling samples.
 * @param ganttDrag - Gantt bar dragging samples.
 * @returns the medians keyed like the budgets, and the names that exceed their budget.
 */
export function verdict(
  list: readonly Sample[],
  board: readonly Sample[],
  ganttScroll: readonly Sample[],
  ganttDrag: readonly Sample[],
): { readonly medians: Record<keyof typeof EXPECTED, number>; readonly exceeded: string[] } {
  const medians = {
    listFrameP95: median(list.map(sample => sample.frames.p95)),
    listFrameMax: median(list.map(sample => sample.frames.max)),
    listTaskPerStep: median(list.map(sample => sample.taskPerStep)),
    boardFrameP95: median(board.map(sample => sample.frames.p95)),
    boardFrameMax: median(board.map(sample => sample.frames.max)),
    boardTaskPerStep: median(board.map(sample => sample.taskPerStep)),
    boardDrop: median(board.map(sample => sample.dropMs)),
    ganttScrollFrameP95: median(ganttScroll.map(sample => sample.frames.p95)),
    ganttScrollFrameMax: median(ganttScroll.map(sample => sample.frames.max)),
    ganttScrollTaskPerStep: median(ganttScroll.map(sample => sample.taskPerStep)),
    ganttDragFrameP95: median(ganttDrag.map(sample => sample.frames.p95)),
    ganttDragFrameMax: median(ganttDrag.map(sample => sample.frames.max)),
    ganttDragTaskPerStep: median(ganttDrag.map(sample => sample.taskPerStep)),
    ganttDrop: median(ganttDrag.map(sample => sample.dropMs)),
  }
  const exceeded = (Object.keys(medians) as (keyof typeof medians)[]).filter(name => medians[name] > BUDGETS_MS[name])
  return { medians, exceeded }
}

interface Harness {
  mount(kind: 'list' | 'board' | 'gantt'): void
  startFrames(): void
  stopFrames(): { frames: number[]; drops: { commitMs: number }[] }
}
declare global { interface Window { spaceViewsHarness: Harness } }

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

async function openHarness(page: Page, kind: 'list' | 'board' | 'gantt'): Promise<void> {
  if (bundle === undefined) throw new Error('harness bundle is not built')
  await page.setContent('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}</style><div id="root"></div>')
  await page.addStyleTag({ content: bundle.style })
  await page.addScriptTag({ content: bundle.script })
  await page.evaluate((mounted) => { window.spaceViewsHarness.mount(mounted) }, kind)
}

/** Scroll the list with wheel input over its whole height and back. */
async function scrollList(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'list')
  await page.getByRole('row').nth(1).waitFor()
  expect(await page.locator('[role=treegrid]').getAttribute('aria-rowcount')).toBe(String(RECORD_COUNT + 1))
  const scroller = page.locator('[role=treegrid]').locator('xpath=..')
  const box = await scroller.boundingBox()
  if (box === null) throw new Error('list scroller is not laid out')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const sweep = async (steps: number): Promise<number> => {
    let count = 0
    for (const direction of [1, -1]) {
      for (let step = 0; step < steps; step += 1) {
        await page.mouse.wheel(0, direction * WHEEL_STEP)
        await nextFrames(page)
        count += 1
      }
    }
    return count
  }
  await sweep(WARMUP_STEPS)
  const steps = Math.ceil(await scroller.evaluate(element => element.scrollHeight - element.clientHeight) / WHEEL_STEP)
  await page.evaluate(() => { window.spaceViewsHarness.startFrames() })
  const before = await taskMs(session)
  const count = await sweep(steps)
  const busy = await taskMs(session) - before
  const { frames } = await page.evaluate(() => window.spaceViewsHarness.stopFrames())
  return { frames: frameStats(frames), taskPerStep: busy / count, dropMs: 0 }
}

/** Drag the first card of one outer board column onto the other with trusted pointer input; returns the input steps used. */
async function dragOnce(page: Page, drag: number): Promise<number> {
  const columns = page.locator('[data-column-key]')
  const source = columns.nth(drag % 2 === 0 ? 0 : 3)
  const target = columns.nth(drag % 2 === 0 ? 3 : 0)
  const from = await source.getByRole('article').first().boundingBox()
  const to = await target.locator('[data-card-list]').boundingBox()
  if (from === null || to === null) throw new Error('board column is not laid out')
  const startX = from.x + from.width / 2
  await page.mouse.move(startX, from.y + from.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= DRAG_STEPS; step += 1) {
    const progress = step / DRAG_STEPS
    await page.mouse.move(startX + (to.x + to.width / 2 - startX) * progress, from.y + (to.y + 40 - from.y) * progress)
    await nextFrames(page)
  }
  await page.mouse.up()
  await nextFrames(page)
  return DRAG_STEPS + 1
}

/** Drag cards between the outer board columns. */
async function dragCards(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'board')
  await page.locator('[data-column-key]').first().waitFor()
  await nextFrames(page)
  for (let drag = 0; drag < WARMUP_DRAGS; drag += 1) await dragOnce(page, drag)
  await page.evaluate(() => { window.spaceViewsHarness.startFrames() })
  const before = await taskMs(session)
  let count = 0
  for (let drag = 0; drag < DRAGS; drag += 1) count += await dragOnce(page, drag)
  const busy = await taskMs(session) - before
  const result = await page.evaluate(() => window.spaceViewsHarness.stopFrames())
  expect(result.drops).toHaveLength(DRAGS)
  return { frames: frameStats(result.frames), taskPerStep: busy / count, dropMs: Math.max(...result.drops.map(drop => drop.commitMs)) }
}

/** Scroll the Gantt schedule vertically over its whole height and back. */
async function scrollGantt(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'gantt')
  await page.getByRole('row').nth(1).waitFor()
  expect(await page.locator('[role=grid]').getAttribute('aria-rowcount')).toBe(String(RECORD_COUNT))
  const scroller = page.locator('[data-today]')
  const box = await scroller.boundingBox()
  if (box === null) throw new Error('Gantt schedule is not laid out')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const sweep = async (steps: number): Promise<number> => {
    let count = 0
    for (const direction of [1, -1]) {
      for (let step = 0; step < steps; step += 1) {
        await page.mouse.wheel(0, direction * WHEEL_STEP)
        await nextFrames(page)
        count += 1
      }
    }
    return count
  }
  await sweep(WARMUP_STEPS)
  const steps = Math.ceil(await scroller.evaluate(element => element.scrollHeight - element.clientHeight) / WHEEL_STEP)
  await page.evaluate(() => { window.spaceViewsHarness.startFrames() })
  const before = await taskMs(session)
  const count = await sweep(steps)
  const busy = await taskMs(session) - before
  const { frames } = await page.evaluate(() => window.spaceViewsHarness.stopFrames())
  return { frames: frameStats(frames), taskPerStep: busy / count, dropMs: 0 }
}

/** Drag one Gantt bar three days later (even drags) or earlier (odd drags) with trusted pointer input; returns the input steps used. */
async function dragBar(page: Page, drag: number): Promise<number> {
  const bar = page.locator('[role=gridcell] button[aria-describedby]').nth(drag % 5)
  const box = await bar.boundingBox()
  if (box === null) throw new Error('Gantt bar is not laid out')
  const startX = box.x + box.width / 2
  const y = box.y + box.height / 2
  const direction = drag % 2 === 0 ? 1 : -1
  await page.mouse.move(startX, y)
  await page.mouse.down()
  for (let step = 1; step <= DRAG_STEPS; step += 1) {
    await page.mouse.move(startX + direction * BAR_TRAVEL * (step / DRAG_STEPS), y)
    await nextFrames(page)
  }
  await page.mouse.up()
  await nextFrames(page)
  return DRAG_STEPS + 1
}

/** Drag bars along the Gantt day scale; each drop saves both dates and re-derives the 2,000-row schedule. */
async function dragBars(page: Page, session: CDPSession): Promise<Sample> {
  await openHarness(page, 'gantt')
  await page.getByRole('row').nth(1).waitFor()
  await nextFrames(page)
  for (let drag = 0; drag < WARMUP_DRAGS; drag += 1) await dragBar(page, drag)
  await page.evaluate(() => { window.spaceViewsHarness.startFrames() })
  const before = await taskMs(session)
  let count = 0
  for (let drag = 0; drag < BAR_DRAGS; drag += 1) count += await dragBar(page, drag)
  const busy = await taskMs(session) - before
  const result = await page.evaluate(() => window.spaceViewsHarness.stopFrames())
  expect(result.drops).toHaveLength(BAR_DRAGS)
  return { frames: frameStats(result.frames), taskPerStep: busy / count, dropMs: Math.max(...result.drops.map(drop => drop.commitMs)) }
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
  const dir = await mkdtemp(join(tmpdir(), 'orsus-space-views-'))
  const viewsRequire = createRequire(join(VIEWS, 'package.json'))
  try {
    await build({
      configFile: false,
      mode: 'production',
      root: import.meta.dirname,
      logLevel: 'silent',
      plugins: [tsconfigPaths({ projects: [join(ROOT, 'tsconfig.base.json')] })],
      resolve: {
        alias: [
          { find: /^react-dom\/client$/, replacement: viewsRequire.resolve('react-dom/client') },
          { find: /^react\/jsx-(dev-)?runtime$/, replacement: viewsRequire.resolve('react/jsx-runtime') },
          { find: /^react$/, replacement: viewsRequire.resolve('react') },
        ],
      },
      oxc: { jsx: { runtime: 'automatic', development: false } },
      define: { 'process.env.NODE_ENV': '"production"' },
      build: {
        outDir: dir,
        emptyOutDir: true,
        minify: true,
        cssCodeSplit: false,
        lib: { entry: join(import.meta.dirname, 'harness.client.tsx'), formats: ['iife'], name: 'SpaceViewsHarness', fileName: () => 'harness.js', cssFileName: 'harness' },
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

describe('space views frame time', () => {
  it('stays within the frame and main-thread budgets with 2,000 records', async () => {
    const list: Sample[] = []
    const board: Sample[] = []
    const ganttScroll: Sample[] = []
    const ganttDrag: Sample[] = []
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      list.push(await inFreshBrowser(scrollList))
      board.push(await inFreshBrowser(dragCards))
      ganttScroll.push(await inFreshBrowser(scrollGantt))
      ganttDrag.push(await inFreshBrowser(dragBars))
    }
    console.log(JSON.stringify({ list, board, ganttScroll, ganttDrag }))
    const { medians, exceeded } = verdict(list, board, ganttScroll, ganttDrag)
    // Frame intervals are paced by the display, so no CPU share is declared for them; task time is main-thread CPU.
    recordTimings(CASE, {
      listFrameP95: { ms: medians.listFrameP95, ioShare: 0 },
      listFrameMax: { ms: medians.listFrameMax, ioShare: 0 },
      listTaskPerStep: { ms: medians.listTaskPerStep, cpuMs: medians.listTaskPerStep },
      boardFrameP95: { ms: medians.boardFrameP95, ioShare: 0 },
      boardFrameMax: { ms: medians.boardFrameMax, ioShare: 0 },
      boardTaskPerStep: { ms: medians.boardTaskPerStep, cpuMs: medians.boardTaskPerStep },
      boardDrop: { ms: medians.boardDrop, ioShare: 0 },
      ganttScrollFrameP95: { ms: medians.ganttScrollFrameP95, ioShare: 0 },
      ganttScrollFrameMax: { ms: medians.ganttScrollFrameMax, ioShare: 0 },
      ganttScrollTaskPerStep: { ms: medians.ganttScrollTaskPerStep, cpuMs: medians.ganttScrollTaskPerStep },
      ganttDragFrameP95: { ms: medians.ganttDragFrameP95, ioShare: 0 },
      ganttDragFrameMax: { ms: medians.ganttDragFrameMax, ioShare: 0 },
      ganttDragTaskPerStep: { ms: medians.ganttDragTaskPerStep, cpuMs: medians.ganttDragTaskPerStep },
      ganttDrop: { ms: medians.ganttDrop, ioShare: 0 },
    }, BUDGETS_MS)
    expect(exceeded).toEqual([])
  })

  it('summarizes frame intervals by nearest rank', () => {
    expect(frameStats([])).toEqual({ p95: 0, max: 0, count: 0 })
    expect(frameStats(Array.from({ length: 100 }, (_, index) => index + 1))).toEqual({ p95: 95, max: 100, count: 100 })
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
  })

  it('rejects slow samples and accepts the reference measurements', () => {
    const fast: Sample = { frames: { p95: 17.6, max: 17.8, count: 750 }, taskPerStep: 0.5, dropMs: 33 }
    const all = (sample: Sample): Parameters<typeof verdict> => [[sample, sample, sample], [sample, sample, sample], [sample, sample, sample], [sample, sample, sample]]
    expect(verdict(...all(fast)).exceeded).toEqual([])
    const slow: Sample = { frames: { p95: 120, max: 400, count: 300 }, taskPerStep: 1000, dropMs: 900 }
    const mostlySlow = [slow, slow, fast]
    const mostlyFast = [slow, fast, fast]
    expect(verdict(mostlySlow, mostlySlow, mostlySlow, mostlySlow).exceeded).toHaveLength(14)
    expect(verdict(mostlyFast, mostlyFast, mostlyFast, mostlyFast).exceeded).toEqual([])
  })
})
