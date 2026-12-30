/**
 * Required `PF-1` latency gate for host screen takeover: person-input arrival through
 * `HostScreenTakeoverCoordinator` forwarding, `ScreenSessionService` pause + host `InputLease`
 * handoff, in-flight `Tier3SequenceGate` cancellation, and `driver.releaseHeldInputs()` completion
 * must stay within `50 ms` at p95 across 200 deterministic cycles per isolated plain-Node worker.
 */

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { CI_TIME_SCALE, PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { recordPeakMemory, recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import {
  deriveScreenTakeoverBudgets,
  median,
  requireAtMost,
  SCREEN_ENGINE_SUBCASE_ITERATIONS,
  SCREEN_TAKEOVER_BUDGETS,
  SCREEN_TAKEOVER_EXPECTATIONS,
  SCREEN_TAKEOVER_ITERATIONS,
  SCREEN_TAKEOVER_SAMPLES,
  SCREEN_TAKEOVER_WARMUP_ITERATIONS,
  ScreenTakeoverBenchmarkError,
  thousandths,
  type ScreenTakeoverExpectations,
} from './budgets.ts'
import type { ScreenTakeoverWorkerReport } from './screen-takeover.worker.ts'

const WORKER = join(import.meta.dirname, '..', '.orsus-build', 'screen-takeover', 'screen-takeover.worker.js')
const WORKER_TIMEOUT_MS = 60_000

const CASE: BenchmarkCase = {
  id: 'screen-takeover/host-pause',
  measures: `${SCREEN_TAKEOVER_ITERATIONS} host person-input takeover cycles per sample (mouse crossing thresholdPx, button press, keyboard press) from monitor arrival to pause, host InputLease handoff, Tier-3 gate cancellation, and releaseHeldInputs() completion.`,
  affects: 'How quickly full-screen computer use yields the mouse and keyboard back to the person when they move or press a key.',
}

const STEER_CASE: BenchmarkCase = {
  id: 'screen-takeover/steer-to-block',
  measures: `${SCREEN_ENGINE_SUBCASE_ITERATIONS} user steer insertions into inbox.nextStep per sample while a display CUA input action is pending, measuring latency until the superseded action aborts with zero driver dispatches.`,
  affects: 'How quickly a new instruction from the person invalidates an in-flight computer-use action before any OS input is sent.',
}

const APPROVAL_CASE: BenchmarkCase = {
  id: 'screen-takeover/approval-to-first-input',
  measures: `${SCREEN_ENGINE_SUBCASE_ITERATIONS} approved CUA input cycles per sample from allowed-once settlement through target re-inspection and dispatch guard acquisition to first driver input completion.`,
  affects: 'How quickly the agent executes an approved screen action once the person clicks Allow while blocking swapped targets.',
}

const OBSERVATION_CASE: BenchmarkCase = {
  id: 'screen-takeover/observation-wait',
  measures: `${SCREEN_ENGINE_SUBCASE_ITERATIONS} Windows post-input region observation cycles per sample under virtual-clock [40, 80, 160, 400] ms checkpoints when a change settles by 80 ms.`,
  affects: 'Post-input observation overhead and early-exit responsiveness on Windows desktop actions.',
}

async function sampleWorker(): Promise<ScreenTakeoverWorkerReport> {
  const outcome = await runBuiltBenchmarkWorker<ScreenTakeoverWorkerReport>({
    worker: WORKER,
    timeoutMs: WORKER_TIMEOUT_MS,
  })
  if (outcome.timedOut || outcome.signal !== null || outcome.exitCode !== 0 || outcome.report === undefined) {
    throw new ScreenTakeoverBenchmarkError(
      'worker-failed',
      `screen-takeover worker failed: exit=${String(outcome.exitCode)} signal=${String(outcome.signal)} timedOut=${String(outcome.timedOut)}\n${outcome.stderr}`,
    )
  }
  return outcome.report
}

function rejectWithCode(action: () => unknown, code: ScreenTakeoverBenchmarkError['code']): void {
  try {
    action()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ScreenTakeoverBenchmarkError)
    expect((error as ScreenTakeoverBenchmarkError).code).toBe(code)
    return
  }
  throw new Error(`Expected ScreenTakeoverBenchmarkError("${code}")`)
}

describe('host screen takeover latency (PF-1)', () => {
  it('yields host input, cancels Tier-3 work, and releases held inputs within 50 ms at p95', async () => {
    const reports: ScreenTakeoverWorkerReport[] = []
    for (let index = 0; index < SCREEN_TAKEOVER_SAMPLES; index += 1) {
      reports.push(await sampleWorker())
    }

    const expectedTakeoverEvents = (SCREEN_TAKEOVER_WARMUP_ITERATIONS + SCREEN_TAKEOVER_ITERATIONS) * 2
    for (const report of reports) {
      expect(report).toMatchObject({
        iterations: SCREEN_TAKEOVER_ITERATIONS,
        syntheticIgnored: SCREEN_TAKEOVER_ITERATIONS,
        subThresholdIgnored: SCREEN_TAKEOVER_ITERATIONS,
        gatesCancelled: SCREEN_TAKEOVER_ITERATIONS,
        heldInputReleases: SCREEN_TAKEOVER_ITERATIONS,
        takeoverEventsLogged: expectedTakeoverEvents,
      })
      expect(report.mouseCrossings + report.buttonPresses + report.keyPresses).toBe(SCREEN_TAKEOVER_ITERATIONS)
      expect(report.steerToBlock).toMatchObject({
        iterations: SCREEN_ENGINE_SUBCASE_ITERATIONS,
        postSteerDispatches: 0,
      })
      expect(report.approvalToFirstInput).toMatchObject({
        iterations: SCREEN_ENGINE_SUBCASE_ITERATIONS,
        targetChangedBlocked: 1,
      })
      expect(report.observationWait).toMatchObject({
        iterations: SCREEN_ENGINE_SUBCASE_ITERATIONS,
        earlyExitVirtualMs: SCREEN_TAKEOVER_BUDGETS.earlySettleVirtualMs,
        fullCapVirtualMs: SCREEN_TAKEOVER_BUDGETS.fullCapVirtualMs,
        regionCapturesOnly: true,
      })
    }

    const p50Values = reports.map(report => report.latencyMs.p50)
    const p95Values = reports.map(report => report.latencyMs.p95)
    const maxValues = reports.map(report => report.latencyMs.max)
    const batchWallValues = reports.map(report => report.totalTakeoverWallMs)
    const batchCpuValues = reports.map(report => report.totalTakeoverCpuMs)
    const growthValues = reports.map(report => (
      report.headMedianMs > 0 ? thousandths(report.tailMedianMs / report.headMedianMs) : 1
    ))

    const p50MedianMs = median(p50Values)
    const p95MedianMs = median(p95Values)
    const maxMedianMs = median(maxValues)
    const batchWallMedianMs = median(batchWallValues)
    const batchCpuMedianMs = median(batchCpuValues)
    const growthMedian = median(growthValues)
    const peakRssMb = Math.max(...reports.map(report => report.peakRssMb))

    const steerP95Values = reports.map(report => report.steerToBlock.latencyMs.p95)
    const steerWallValues = reports.map(report => report.steerToBlock.totalWallMs)
    const steerCpuValues = reports.map(report => report.steerToBlock.totalCpuMs)
    const steerP95MedianMs = median(steerP95Values)

    const approvalP95Values = reports.map(report => report.approvalToFirstInput.latencyMs.p95)
    const approvalWallValues = reports.map(report => report.approvalToFirstInput.totalWallMs)
    const approvalCpuValues = reports.map(report => report.approvalToFirstInput.totalCpuMs)
    const approvalP95MedianMs = median(approvalP95Values)

    const observeP95Values = reports.map(report => report.observationWait.latencyMs.p95)
    const observeWallValues = reports.map(report => report.observationWait.totalWallMs)
    const observeCpuValues = reports.map(report => report.observationWait.totalCpuMs)
    const observeP95MedianMs = median(observeP95Values)

    console.log(JSON.stringify({
      benchmark: CASE.id,
      samples: SCREEN_TAKEOVER_SAMPLES,
      iterationsPerSample: SCREEN_TAKEOVER_ITERATIONS,
      p50: { median: p50MedianMs, values: p50Values },
      p95: { median: p95MedianMs, values: p95Values },
      max: { median: maxMedianMs, values: maxValues },
      batchWallMs: { median: batchWallMedianMs, values: batchWallValues },
      batchCpuMs: { median: batchCpuMedianMs, values: batchCpuValues },
      growthTailOverHead: { median: growthMedian, values: growthValues },
      steerToBlockP95: { median: steerP95MedianMs, values: steerP95Values },
      approvalToFirstInputP95: { median: approvalP95MedianMs, values: approvalP95Values },
      observationWaitP95: { median: observeP95MedianMs, values: observeP95Values },
      peakRssMb,
      expectations: SCREEN_TAKEOVER_EXPECTATIONS,
      budgets: SCREEN_TAKEOVER_BUDGETS,
    }))

    // Pure in-memory synchronous takeover dispatch + release; no storage wait occurs inside the timed window.
    recordTimings(CASE, {
      'p50 per takeover': { ms: p50MedianMs, ioShare: 0 },
      'p95 per takeover': { ms: p95MedianMs, ioShare: 0 },
      '200 takeovers total': { ms: batchWallMedianMs, cpuMs: batchCpuMedianMs },
    }, {
      'p50 per takeover': SCREEN_TAKEOVER_BUDGETS.p50Ms,
      'p95 per takeover': SCREEN_TAKEOVER_BUDGETS.p95Ms,
    })
    recordTimings(STEER_CASE, {
      'p95 steer to block': { ms: steerP95MedianMs, ioShare: 0 },
      '50 steers total': { ms: median(steerWallValues), cpuMs: median(steerCpuValues) },
    }, {
      'p95 steer to block': SCREEN_TAKEOVER_BUDGETS.steerToBlockP95Ms,
    })
    recordTimings(APPROVAL_CASE, {
      'p95 approval to first input': { ms: approvalP95MedianMs, ioShare: 0 },
      '50 approvals total': { ms: median(approvalWallValues), cpuMs: median(approvalCpuValues) },
    }, {
      'p95 approval to first input': SCREEN_TAKEOVER_BUDGETS.approvalToFirstInputP95Ms,
    })
    recordTimings(OBSERVATION_CASE, {
      'p95 observation check': { ms: observeP95MedianMs, ioShare: 0 },
      '50 observation checks total': { ms: median(observeWallValues), cpuMs: median(observeCpuValues) },
    }, {
      'p95 observation check': SCREEN_TAKEOVER_BUDGETS.observationWaitP95Ms,
    })
    recordPeakMemory(CASE, { peakRssMb })

    requireAtMost('screen-takeover p50 (ms)', p50MedianMs, SCREEN_TAKEOVER_BUDGETS.p50Ms)
    requireAtMost('screen-takeover p95 (ms)', p95MedianMs, SCREEN_TAKEOVER_BUDGETS.p95Ms)
    requireAtMost('screen-takeover tail/head median ratio', growthMedian, SCREEN_TAKEOVER_BUDGETS.maxGrowthRatio)
    requireAtMost('steer-to-block p95 (ms)', steerP95MedianMs, SCREEN_TAKEOVER_BUDGETS.steerToBlockP95Ms)
    requireAtMost('approval-to-first-input p95 (ms)', approvalP95MedianMs, SCREEN_TAKEOVER_BUDGETS.approvalToFirstInputP95Ms)
    requireAtMost('observation-wait p95 (ms)', observeP95MedianMs, SCREEN_TAKEOVER_BUDGETS.observationWaitP95Ms)
  })
})

describe('screen-takeover benchmark budgets', () => {
  it('derives the 50 ms PF-1 CI p95 ceiling and rejects malformed or regressed metrics', () => {
    expect(SCREEN_TAKEOVER_BUDGETS.p95Ms).toBe(50)
    expect(SCREEN_TAKEOVER_BUDGETS.p50Ms).toBe(Math.ceil(SCREEN_TAKEOVER_EXPECTATIONS.p50Ms * CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM))
    expect(SCREEN_TAKEOVER_BUDGETS.maxGrowthRatio).toBe(SCREEN_TAKEOVER_EXPECTATIONS.maxGrowthRatio)

    const patch = (next: Partial<ScreenTakeoverExpectations>): ScreenTakeoverExpectations => ({
      ...SCREEN_TAKEOVER_EXPECTATIONS,
      ...next,
    })
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ p50Ms: 0 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ p95Ms: Number.NaN })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ p50Ms: 30, p95Ms: 20 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ maxGrowthRatio: 0.5 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ steerToBlockP95Ms: 0 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ approvalToFirstInputP95Ms: -1 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ observationWaitP95Ms: 0 })), 'invalid-budget')
    rejectWithCode(() => deriveScreenTakeoverBudgets(patch({ earlySettleVirtualMs: 400, fullCapVirtualMs: 400 })), 'invalid-budget')

    requireAtMost('p95', 50, SCREEN_TAKEOVER_BUDGETS.p95Ms)
    rejectWithCode(() => requireAtMost('p95', 50.1, SCREEN_TAKEOVER_BUDGETS.p95Ms), 'budget-exceeded')
    rejectWithCode(() => requireAtMost('growth', SCREEN_TAKEOVER_BUDGETS.maxGrowthRatio + 1, SCREEN_TAKEOVER_BUDGETS.maxGrowthRatio), 'budget-exceeded')
  })
})
