/**
 * Reviewed expectations, derived CI budgets, and latency statistics for the host screen takeover
 * benchmark (`PF-1`: person-input arrival to session pause, host `InputLease` handoff, active
 * Tier-3 sequence gate cancellation, and `releaseHeldInputs()` completion in `<= 50 ms` at p95).
 */

import { ciTimeBudget } from '../support/calibration.ts'

/** Warm-up takeover cycles run before timing begins so JIT compilation does not skew early samples. */
export const SCREEN_TAKEOVER_WARMUP_ITERATIONS = 10

/** Measured deterministic takeover cycles executed per isolated worker process. */
export const SCREEN_TAKEOVER_ITERATIONS = 200

/** Head and tail sample window used to detect super-linear per-takeover latency growth. */
export const SCREEN_TAKEOVER_GROWTH_WINDOW = 40

/** Fresh child worker processes sampled per benchmark run. */
export const SCREEN_TAKEOVER_SAMPLES = 5

/** Machine-readable failure codes raised by the screen-takeover benchmark suite. */
export type ScreenTakeoverBenchmarkErrorCode = 'invalid-budget' | 'budget-exceeded' | 'worker-failed'

/** Typed failure raised on invalid budget definitions, exceeded budgets, or worker crashes. */
export class ScreenTakeoverBenchmarkError extends Error {
  override readonly name = 'ScreenTakeoverBenchmarkError'

  /**
   * @param code - machine-readable error class.
   * @param message - actionable diagnostic message.
   */
  constructor(readonly code: ScreenTakeoverBenchmarkErrorCode, message: string) {
    super(message)
  }
}

/** Reference-machine expectations before shared CI scaling and variance headroom. */
export interface ScreenTakeoverExpectations {
  /** Median person-input-to-pause+release latency in milliseconds. */
  readonly p50Ms: number
  /** 95th-percentile person-input-to-pause+release latency in milliseconds (`ciTimeBudget(20) === 50 ms`). */
  readonly p95Ms: number
  /** Dimensionless ceiling on tail-window median divided by head-window median. */
  readonly maxGrowthRatio: number
}

/** CI budgets derived from {@link ScreenTakeoverExpectations}. */
export interface ScreenTakeoverBudgets {
  readonly p50Ms: number
  readonly p95Ms: number
  readonly maxGrowthRatio: number
}

/** Percentile summary over one series of millisecond latencies. */
export interface LatencySummary {
  readonly count: number
  readonly p50: number
  readonly p95: number
  readonly max: number
}

/** Reviewed reference-machine expectations (`ciTimeBudget(20) === 50 ms`, matching PF-1). */
export const SCREEN_TAKEOVER_EXPECTATIONS: ScreenTakeoverExpectations = {
  p50Ms: 2,
  p95Ms: 20,
  maxGrowthRatio: 5,
}

function assertPositiveFinite(path: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ScreenTakeoverBenchmarkError(
      'invalid-budget',
      `${path} must be a positive finite number, got ${String(value)}`,
    )
  }
}

/**
 * Validate reference expectations and derive CI wall-clock budgets and dimensionless growth bounds.
 * @param expectations - reference-machine values.
 * @returns CI budgets with durations scaled by {@link ciTimeBudget} and ratios unscaled.
 * @throws ScreenTakeoverBenchmarkError `invalid-budget` when any value is invalid or inconsistent.
 */
export function deriveScreenTakeoverBudgets(
  expectations: ScreenTakeoverExpectations,
): ScreenTakeoverBudgets {
  assertPositiveFinite('p50Ms', expectations.p50Ms)
  assertPositiveFinite('p95Ms', expectations.p95Ms)
  if (expectations.p95Ms < expectations.p50Ms) {
    throw new ScreenTakeoverBenchmarkError('invalid-budget', 'p95Ms must not be below p50Ms')
  }
  assertPositiveFinite('maxGrowthRatio', expectations.maxGrowthRatio)
  if (expectations.maxGrowthRatio < 1) {
    throw new ScreenTakeoverBenchmarkError(
      'invalid-budget',
      `maxGrowthRatio must be at least 1, got ${String(expectations.maxGrowthRatio)}`,
    )
  }
  return {
    p50Ms: ciTimeBudget(expectations.p50Ms),
    p95Ms: ciTimeBudget(expectations.p95Ms),
    maxGrowthRatio: expectations.maxGrowthRatio,
  }
}

/** Active CI budgets validated when the module loads. */
export const SCREEN_TAKEOVER_BUDGETS: ScreenTakeoverBudgets = deriveScreenTakeoverBudgets(
  SCREEN_TAKEOVER_EXPECTATIONS,
)

/**
 * Round a numeric measurement to three decimal places for readable sub-millisecond reporting.
 * @param value - raw floating-point number.
 * @returns value rounded to 0.001 precision.
 */
export function thousandths(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Nearest-rank percentile on a non-empty ascending numeric array.
 * @param sorted - non-empty array sorted in ascending order.
 * @param fraction - percentile rank in `(0, 1]`.
 * @returns element at the nearest rank.
 */
export function nearestRank(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) throw new RangeError('nearestRank requires a non-empty series')
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index] as number
}

/**
 * Compute median (50th nearest-rank percentile) of a non-empty numeric series.
 * @param values - non-empty numeric series.
 * @returns median value.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('median requires a non-empty series')
  const sorted = [...values].sort((a, b) => a - b)
  return nearestRank(sorted, 0.5)
}

/**
 * Summarize a non-empty series of latency measurements into `count`, `p50`, `p95`, and `max`.
 * @param values - non-empty millisecond latency series.
 * @returns rounded {@link LatencySummary}.
 */
export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) throw new RangeError('summarizeLatencies requires a non-empty series')
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: sorted.length,
    p50: thousandths(nearestRank(sorted, 0.5)),
    p95: thousandths(nearestRank(sorted, 0.95)),
    max: thousandths(sorted[sorted.length - 1] as number),
  }
}

/**
 * Assert that a measured value is finite and at most `limit`.
 * @param label - human-readable metric label.
 * @param actual - measured value.
 * @param limit - upper bound.
 * @throws ScreenTakeoverBenchmarkError `budget-exceeded` when `actual` is non-finite or exceeds `limit`.
 */
export function requireAtMost(label: string, actual: number, limit: number): void {
  if (!Number.isFinite(actual) || actual > limit) {
    throw new ScreenTakeoverBenchmarkError(
      'budget-exceeded',
      `${label}: measured ${String(actual)} exceeds budget ${String(limit)}`,
    )
  }
}
