/**
 * Required `PF-2` latency gate for Tier-0 embedded memory recall at turn start (50,000 synthetic
 * active facts in `node:sqlite`, `<= 300 ms` at p95) and non-blocking asynchronous retain on the
 * reply path (`0 ms` flush wait added vs memory off).
 */

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runBuiltBenchmarkWorker } from '../support/built-worker.ts'
import { CI_TIME_SCALE, PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { recordPeakMemory, recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import {
  deriveMemoryRecallTurnBudgets,
  median,
  MEMORY_RECALL_FACT_COUNT,
  MEMORY_RECALL_QUERIES,
  MEMORY_RECALL_SAMPLES,
  MEMORY_RECALL_TURN_BUDGETS,
  MEMORY_RECALL_TURN_EXPECTATIONS,
  MEMORY_REPLY_TURNS,
  MemoryRecallTurnBenchmarkError,
  requireAtMost,
  type MemoryRecallTurnExpectations,
} from './budgets.ts'
import type { MemoryRecallTurnWorkerReport } from './memory-recall-turn.worker.ts'

const WORKER = join(import.meta.dirname, '..', '.orsus-build', 'memory-recall-turn', 'memory-recall-turn.worker.js')
const WORKER_TIMEOUT_MS = 120_000

const CASE: BenchmarkCase = {
  id: 'memory-recall-turn/tier0-50k-and-async-retain',
  measures: `Tier-0 embedded MemoryPipeline.search over ${String(MEMORY_RECALL_FACT_COUNT)} active SQLite facts (${String(MEMORY_RECALL_QUERIES)} queries per sample) and ${String(MEMORY_REPLY_TURNS)} reply turns with SessionFlushLifecycleController off vs on.`,
  affects: 'How quickly turn-start memory recall answers from a large local store and whether background retain ever stalls assistant replies.',
}

async function sampleWorker(): Promise<MemoryRecallTurnWorkerReport> {
  const outcome = await runBuiltBenchmarkWorker<MemoryRecallTurnWorkerReport>({
    worker: WORKER,
    timeoutMs: WORKER_TIMEOUT_MS,
  })
  if (outcome.timedOut || outcome.signal !== null || outcome.exitCode !== 0 || outcome.report === undefined) {
    throw new MemoryRecallTurnBenchmarkError(
      'worker-failed',
      `memory-recall-turn worker failed: exit=${String(outcome.exitCode)} signal=${String(outcome.signal)} timedOut=${String(outcome.timedOut)}\n${outcome.stderr}`,
    )
  }
  return outcome.report
}

function rejectWithCode(action: () => unknown, code: MemoryRecallTurnBenchmarkError['code']): void {
  try {
    action()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MemoryRecallTurnBenchmarkError)
    expect((error as MemoryRecallTurnBenchmarkError).code).toBe(code)
    return
  }
  throw new Error(`Expected MemoryRecallTurnBenchmarkError("${code}")`)
}

describe('memory recall turn latency and non-blocking retain (PF-2)', () => {
  it('answers Tier-0 embedded recall over 50k facts within 300 ms p95 and never blocks reply turns on retain', async () => {
    const reports: MemoryRecallTurnWorkerReport[] = []
    for (let index = 0; index < MEMORY_RECALL_SAMPLES; index += 1) {
      reports.push(await sampleWorker())
    }

    for (const report of reports) {
      expect(report).toMatchObject({
        factCount: MEMORY_RECALL_FACT_COUNT,
        recallQueries: MEMORY_RECALL_QUERIES,
        needleHits: MEMORY_RECALL_QUERIES,
        syncFlushBlocks: 0,
      })
      expect(report.asyncFlushesScheduled).toBeGreaterThanOrEqual(MEMORY_REPLY_TURNS)
    }

    const recallP50Values = reports.map(report => report.recallLatencyMs.p50)
    const recallP95Values = reports.map(report => report.recallLatencyMs.p95)
    const recallMaxValues = reports.map(report => report.recallLatencyMs.max)
    const recallWallValues = reports.map(report => report.totalRecallWallMs)
    const recallCpuValues = reports.map(report => report.totalRecallCpuMs)
    const replyOffP95Values = reports.map(report => report.replyOffLatencyMs.p95)
    const replyOnP95Values = reports.map(report => report.replyOnLatencyMs.p95)
    const retainDeltaValues = reports.map(report => report.retainReplyDeltaP95Ms)

    const recallP50MedianMs = median(recallP50Values)
    const recallP95MedianMs = median(recallP95Values)
    const recallMaxMedianMs = median(recallMaxValues)
    const recallWallMedianMs = median(recallWallValues)
    const recallCpuMedianMs = median(recallCpuValues)
    const replyOffP95MedianMs = median(replyOffP95Values)
    const replyOnP95MedianMs = median(replyOnP95Values)
    const retainDeltaMedianMs = median(retainDeltaValues)
    const peakRssMb = Math.max(...reports.map(report => report.peakRssMb))

    console.log(JSON.stringify({
      benchmark: CASE.id,
      samples: MEMORY_RECALL_SAMPLES,
      factCount: MEMORY_RECALL_FACT_COUNT,
      queriesPerSample: MEMORY_RECALL_QUERIES,
      seedMs: reports.map(report => report.seedMs),
      recallP50: { median: recallP50MedianMs, values: recallP50Values },
      recallP95: { median: recallP95MedianMs, values: recallP95Values },
      recallMax: { median: recallMaxMedianMs, values: recallMaxValues },
      recallWallMs: { median: recallWallMedianMs, values: recallWallValues },
      recallCpuMs: { median: recallCpuMedianMs, values: recallCpuValues },
      replyOffP95: { median: replyOffP95MedianMs, values: replyOffP95Values },
      replyOnP95: { median: replyOnP95MedianMs, values: replyOnP95Values },
      retainReplyDeltaP95: { median: retainDeltaMedianMs, values: retainDeltaValues },
      peakRssMb,
      expectations: MEMORY_RECALL_TURN_EXPECTATIONS,
      budgets: MEMORY_RECALL_TURN_BUDGETS,
    }))

    recordTimings(CASE, {
      'Tier-0 recall p50 (50k facts)': { ms: recallP50MedianMs, ioShare: 0 },
      'Tier-0 recall p95 (50k facts)': { ms: recallP95MedianMs, ioShare: 0 },
      '30 recalls total': { ms: recallWallMedianMs, cpuMs: recallCpuMedianMs },
      'reply p95 delta (retain on vs off)': { ms: retainDeltaMedianMs, ioShare: 0 },
    }, {
      'Tier-0 recall p50 (50k facts)': MEMORY_RECALL_TURN_BUDGETS.recallP50Ms,
      'Tier-0 recall p95 (50k facts)': MEMORY_RECALL_TURN_BUDGETS.recallP95Ms,
      'reply p95 delta (retain on vs off)': MEMORY_RECALL_TURN_BUDGETS.retainReplyDeltaP95Ms,
    })
    recordPeakMemory(CASE, { peakRssMb })

    requireAtMost('memory-recall-turn p50 (ms)', recallP50MedianMs, MEMORY_RECALL_TURN_BUDGETS.recallP50Ms)
    requireAtMost('memory-recall-turn p95 (ms)', recallP95MedianMs, MEMORY_RECALL_TURN_BUDGETS.recallP95Ms)
    requireAtMost(
      'memory-recall-turn reply delta p95 (ms)',
      retainDeltaMedianMs,
      MEMORY_RECALL_TURN_BUDGETS.retainReplyDeltaP95Ms,
    )
  }, 180_000)
})

describe('memory-recall-turn benchmark budgets', () => {
  it('derives the 300 ms PF-2 CI p95 ceiling and rejects malformed or regressed metrics', () => {
    expect(MEMORY_RECALL_TURN_BUDGETS.recallP95Ms).toBe(300)
    expect(MEMORY_RECALL_TURN_BUDGETS.recallP50Ms).toBe(
      Math.ceil(MEMORY_RECALL_TURN_EXPECTATIONS.recallP50Ms * CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM),
    )
    expect(MEMORY_RECALL_TURN_BUDGETS.retainReplyDeltaP95Ms).toBe(
      Math.ceil(MEMORY_RECALL_TURN_EXPECTATIONS.retainReplyDeltaP95Ms * CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM),
    )

    const patch = (next: Partial<MemoryRecallTurnExpectations>): MemoryRecallTurnExpectations => ({
      ...MEMORY_RECALL_TURN_EXPECTATIONS,
      ...next,
    })
    rejectWithCode(() => deriveMemoryRecallTurnBudgets(patch({ recallP50Ms: 0 })), 'invalid-budget')
    rejectWithCode(() => deriveMemoryRecallTurnBudgets(patch({ recallP95Ms: Number.NaN })), 'invalid-budget')
    rejectWithCode(() => deriveMemoryRecallTurnBudgets(patch({ recallP50Ms: 150, recallP95Ms: 120 })), 'invalid-budget')
    rejectWithCode(() => deriveMemoryRecallTurnBudgets(patch({ retainReplyDeltaP95Ms: 0 })), 'invalid-budget')
    rejectWithCode(() => deriveMemoryRecallTurnBudgets(patch({ retainReplyDeltaP95Ms: 15 })), 'invalid-budget')

    requireAtMost('recallP95', 300, MEMORY_RECALL_TURN_BUDGETS.recallP95Ms)
    rejectWithCode(() => requireAtMost('recallP95', 300.1, MEMORY_RECALL_TURN_BUDGETS.recallP95Ms), 'budget-exceeded')
    rejectWithCode(
      () => requireAtMost('replyDelta', MEMORY_RECALL_TURN_BUDGETS.retainReplyDeltaP95Ms + 1, MEMORY_RECALL_TURN_BUDGETS.retainReplyDeltaP95Ms),
      'budget-exceeded',
    )
  })
})
