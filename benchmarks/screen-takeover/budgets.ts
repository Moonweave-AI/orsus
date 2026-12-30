/**
 * Reviewed expectations, derived CI budgets, and latency statistics for the host screen takeover
 * benchmark (`PF-1`: person-input arrival to session pause, host `InputLease` handoff, active
 * Tier-3 sequence gate cancellation, and `releaseHeldInputs()` completion in `<= 50 ms` at p95).
 */

import { ciTimeBudget } from '../support/calibration.ts'
export {
  median,
  nearestRank,
  summarizeLatencies,
  thousandths,
  type LatencySummary,
} from '../support/latency.ts'

/** Warm-up takeover cycles run before timing begins so JIT compilation does not skew early samples. */
export const SCREEN_TAKEOVER_WARMUP_ITERATIONS = 10

/** Measured deterministic takeover cycles executed per isolated worker process. */
export const SCREEN_TAKEOVER_ITERATIONS = 200

/** Head and tail sample window used to detect super-linear per-takeover latency growth. */
export const SCREEN_TAKEOVER_GROWTH_WINDOW = 40

/** Measured deterministic cycles executed per engine sub-benchmark (`steer to block`, `approval to first input`, `observation wait`). */
export const SCREEN_ENGINE_SUBCASE_ITERATIONS = 50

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
  /** 95th-percentile steer-insertion-to-blocked-dispatch latency in milliseconds. */
  readonly steerToBlockP95Ms: number
  /** 95th-percentile approval-settlement-to-first-input-dispatch latency in milliseconds. */
  readonly approvalToFirstInputP95Ms: number
  /** 95th-percentile wall-clock cost of one early-settled Windows region observation check in milliseconds. */
  readonly observationWaitP95Ms: number
  /** Exact settled virtual-clock wait in milliseconds when a change appears at 40 ms and stabilizes at 80 ms. */
  readonly earlySettleVirtualMs: number
  /** Configured Windows observation upper bound in milliseconds. */
  readonly fullCapVirtualMs: number
}

/** CI budgets derived from {@link ScreenTakeoverExpectations}. */
export interface ScreenTakeoverBudgets {
  readonly p50Ms: number
  readonly p95Ms: number
  readonly maxGrowthRatio: number
  readonly steerToBlockP95Ms: number
  readonly approvalToFirstInputP95Ms: number
  readonly observationWaitP95Ms: number
  readonly earlySettleVirtualMs: number
  readonly fullCapVirtualMs: number
}

/** Reviewed reference-machine expectations (`ciTimeBudget(20) === 50 ms`, matching PF-1). */
export const SCREEN_TAKEOVER_EXPECTATIONS: ScreenTakeoverExpectations = {
  p50Ms: 2,
  p95Ms: 20,
  maxGrowthRatio: 5,
  steerToBlockP95Ms: 10,
  approvalToFirstInputP95Ms: 10,
  observationWaitP95Ms: 10,
  earlySettleVirtualMs: 80,
  fullCapVirtualMs: 400,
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
  assertPositiveFinite('steerToBlockP95Ms', expectations.steerToBlockP95Ms)
  assertPositiveFinite('approvalToFirstInputP95Ms', expectations.approvalToFirstInputP95Ms)
  assertPositiveFinite('observationWaitP95Ms', expectations.observationWaitP95Ms)
  assertPositiveFinite('earlySettleVirtualMs', expectations.earlySettleVirtualMs)
  assertPositiveFinite('fullCapVirtualMs', expectations.fullCapVirtualMs)
  if (expectations.earlySettleVirtualMs >= expectations.fullCapVirtualMs) {
    throw new ScreenTakeoverBenchmarkError(
      'invalid-budget',
      'earlySettleVirtualMs must be strictly below fullCapVirtualMs',
    )
  }
  return {
    p50Ms: ciTimeBudget(expectations.p50Ms),
    p95Ms: ciTimeBudget(expectations.p95Ms),
    maxGrowthRatio: expectations.maxGrowthRatio,
    steerToBlockP95Ms: ciTimeBudget(expectations.steerToBlockP95Ms),
    approvalToFirstInputP95Ms: ciTimeBudget(expectations.approvalToFirstInputP95Ms),
    observationWaitP95Ms: ciTimeBudget(expectations.observationWaitP95Ms),
    earlySettleVirtualMs: expectations.earlySettleVirtualMs,
    fullCapVirtualMs: expectations.fullCapVirtualMs,
  }
}

/** Active CI budgets validated when the module loads. */
export const SCREEN_TAKEOVER_BUDGETS: ScreenTakeoverBudgets = deriveScreenTakeoverBudgets(
  SCREEN_TAKEOVER_EXPECTATIONS,
)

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
