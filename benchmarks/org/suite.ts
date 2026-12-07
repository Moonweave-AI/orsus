/** Orchestration helpers shared by the organization benchmark cases: sampling fresh workers and judging budgets. */

import { join } from 'node:path'
import { runBuiltBenchmarkWorker, type BuiltBenchmarkWorkerRun } from '../support/built-worker.ts'
import { median, tenths } from './stats.ts'

/** Fresh worker processes per scenario; the median of their per-sample statistic decides each budget. */
export const SAMPLES = 5
/** A stuck child is reaped well before the outer test deadline. */
const WORKER_TIMEOUT_MS = 120_000

/** A worker did not produce a report. */
export class OrgBenchmarkError extends Error {
  /** Stable discriminant. */
  readonly code: 'worker-failed' | 'budget-exceeded' | 'invalid-budget'

  /**
   * @param code - stable discriminant.
   * @param message - what failed and how to reproduce it.
   */
  constructor(code: OrgBenchmarkError['code'], message: string) {
    super(message)
    this.name = 'OrgBenchmarkError'
    this.code = code
  }
}

/**
 * Run a compiled worker once in a fresh process.
 * @param name - worker basename without extension, built under `.orsus-build/org`.
 * @returns the worker's JSON report.
 * @throws OrgBenchmarkError `worker-failed` with the exit status and the stderr tail when no report came back.
 */
export async function runOrgWorker<Report>(name: string): Promise<Report> {
  const run: BuiltBenchmarkWorkerRun<Report> = await runBuiltBenchmarkWorker({
    worker: join(import.meta.dirname, '..', '.orsus-build', 'org', `${name}.worker.js`),
    timeoutMs: WORKER_TIMEOUT_MS,
  })
  if (run.report !== undefined) return run.report
  const tail = run.stderr.trim().split('\n').slice(-12).join('\n')
  throw new OrgBenchmarkError(
    'worker-failed',
    `${name} worker failed: exit=${String(run.exitCode)}, signal=${String(run.signal)}, timedOut=${String(run.timedOut)}\n${tail}`,
  )
}

/**
 * Run a worker in {@link SAMPLES} fresh processes, one after another.
 * @param name - worker basename.
 * @returns every report, in run order.
 */
export async function sampleOrgWorker<Report>(name: string): Promise<Report[]> {
  const reports: Report[] = []
  for (let sample = 0; sample < SAMPLES; sample += 1) reports.push(await runOrgWorker<Report>(name))
  return reports
}

/** Raw samples and their median for one statistic. */
export interface Aggregate {
  readonly median: number
  readonly samples: readonly number[]
}

/**
 * Aggregate one statistic over samples.
 * @param reports - worker reports.
 * @param read - statistic of one report.
 * @returns the median and every rounded sample.
 */
export function aggregate<Report>(reports: readonly Report[], read: (report: Report) => number): Aggregate {
  const samples = reports.map(read)
  return { median: tenths(median(samples)), samples: samples.map(tenths) }
}

/**
 * Require a median at or below its budget.
 * @param name - statistic name for the message.
 * @param value - measured median.
 * @param budget - inclusive upper bound.
 * @throws OrgBenchmarkError `budget-exceeded` naming both numbers.
 */
export function requireAtMost(name: string, value: number, budget: number): void {
  if (!(value <= budget)) throw new OrgBenchmarkError('budget-exceeded', `${name} is ${String(value)}, above its budget of ${String(budget)}`)
}

/**
 * Require a median at or above its floor.
 * @param name - statistic name for the message.
 * @param value - measured median.
 * @param floor - inclusive lower bound.
 * @throws OrgBenchmarkError `budget-exceeded` naming both numbers.
 */
export function requireAtLeast(name: string, value: number, floor: number): void {
  if (!(value >= floor)) throw new OrgBenchmarkError('budget-exceeded', `${name} is ${String(value)}, below its floor of ${String(floor)}`)
}
