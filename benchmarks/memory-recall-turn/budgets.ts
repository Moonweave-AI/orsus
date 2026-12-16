/**
 * Reviewed expectations, derived CI budgets, and latency statistics for the Tier-0 embedded
 * memory recall and non-blocking reply-path retain benchmark (`PF-2`):
 * - Tier-0 embedded `recall` at turn start over 50,000 active facts in `<= 300 ms` at p95;
 * - Asynchronous reply-path retain adds `0 ms` of flush wait (reply completion never awaits
 *   the background retain flush, keeping reply-turn p95 delta within tight sub-flush bounds).
 */

import { ciTimeBudget } from '../support/calibration.ts'
export {
  median,
  nearestRank,
  summarizeLatencies,
  thousandths,
  type LatencySummary,
} from '../support/latency.ts'

/** Synthetic active facts seeded into `fact_versions` and `memory_fts` per isolated worker. */
export const MEMORY_RECALL_FACT_COUNT = 50_000

/** Warm-up Tier-0 recall queries run before timing begins. */
export const MEMORY_RECALL_WARMUP_QUERIES = 5

/** Measured Tier-0 recall queries executed per isolated worker process. */
export const MEMORY_RECALL_QUERIES = 30

/** Measured reply turns executed per mode (memory off vs memory on) in each worker. */
export const MEMORY_REPLY_TURNS = 40

/** Simulated background retain flush delay proving the reply path never awaits retain. */
export const MEMORY_SIMULATED_FLUSH_MS = 25

/** Fresh child worker processes sampled per benchmark run. */
export const MEMORY_RECALL_SAMPLES = 3

/** Machine-readable failure codes raised by the memory-recall-turn benchmark suite. */
export type MemoryRecallTurnBenchmarkErrorCode = 'invalid-budget' | 'budget-exceeded' | 'worker-failed'

/** Typed failure raised on invalid budget definitions, exceeded budgets, or worker crashes. */
export class MemoryRecallTurnBenchmarkError extends Error {
  override readonly name = 'MemoryRecallTurnBenchmarkError'

  /**
   * @param code - machine-readable error class.
   * @param message - actionable diagnostic message.
   */
  constructor(readonly code: MemoryRecallTurnBenchmarkErrorCode, message: string) {
    super(message)
  }
}

/** Reference-machine expectations before shared CI scaling and variance headroom. */
export interface MemoryRecallTurnExpectations {
  /** Median Tier-0 embedded recall latency over 50k facts in milliseconds. */
  readonly recallP50Ms: number
  /** 95th-percentile Tier-0 embedded recall latency over 50k facts (`ciTimeBudget(120) === 300 ms`). */
  readonly recallP95Ms: number
  /** Maximum added reply-path p95 overhead with asynchronous retain enabled vs disabled (`ciTimeBudget(2) === 5 ms`). */
  readonly retainReplyDeltaP95Ms: number
}

/** CI budgets derived from {@link MemoryRecallTurnExpectations}. */
export interface MemoryRecallTurnBudgets {
  readonly recallP50Ms: number
  readonly recallP95Ms: number
  readonly retainReplyDeltaP95Ms: number
}

/** Reviewed reference-machine expectations (`ciTimeBudget(120) === 300 ms`, matching PF-2). */
export const MEMORY_RECALL_TURN_EXPECTATIONS: MemoryRecallTurnExpectations = {
  recallP50Ms: 40,
  recallP95Ms: 120,
  retainReplyDeltaP95Ms: 2,
}

function assertPositiveFinite(path: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new MemoryRecallTurnBenchmarkError(
      'invalid-budget',
      `${path} must be a positive finite number, got ${String(value)}`,
    )
  }
}

/**
 * Validate reference expectations and derive CI wall-clock budgets.
 * @param expectations - reference-machine values.
 * @returns CI budgets scaled by {@link ciTimeBudget}.
 * @throws MemoryRecallTurnBenchmarkError `invalid-budget` when any value is invalid or inconsistent.
 */
export function deriveMemoryRecallTurnBudgets(
  expectations: MemoryRecallTurnExpectations,
): MemoryRecallTurnBudgets {
  assertPositiveFinite('recallP50Ms', expectations.recallP50Ms)
  assertPositiveFinite('recallP95Ms', expectations.recallP95Ms)
  if (expectations.recallP95Ms < expectations.recallP50Ms) {
    throw new MemoryRecallTurnBenchmarkError('invalid-budget', 'recallP95Ms must not be below recallP50Ms')
  }
  assertPositiveFinite('retainReplyDeltaP95Ms', expectations.retainReplyDeltaP95Ms)
  const retainReplyDeltaP95Ms = ciTimeBudget(expectations.retainReplyDeltaP95Ms)
  if (retainReplyDeltaP95Ms >= MEMORY_SIMULATED_FLUSH_MS) {
    throw new MemoryRecallTurnBenchmarkError(
      'invalid-budget',
      `retainReplyDeltaP95Ms (${String(retainReplyDeltaP95Ms)} ms) must stay below simulated flush (${String(MEMORY_SIMULATED_FLUSH_MS)} ms)`,
    )
  }
  return {
    recallP50Ms: ciTimeBudget(expectations.recallP50Ms),
    recallP95Ms: ciTimeBudget(expectations.recallP95Ms),
    retainReplyDeltaP95Ms,
  }
}

/** Active CI budgets validated when the module loads. */
export const MEMORY_RECALL_TURN_BUDGETS: MemoryRecallTurnBudgets = deriveMemoryRecallTurnBudgets(
  MEMORY_RECALL_TURN_EXPECTATIONS,
)

/**
 * Assert that a measured value is finite and at most `limit`.
 * @param label - human-readable metric label.
 * @param actual - measured value.
 * @param limit - upper bound.
 * @throws MemoryRecallTurnBenchmarkError `budget-exceeded` when `actual` is non-finite or exceeds `limit`.
 */
export function requireAtMost(label: string, actual: number, limit: number): void {
  if (!Number.isFinite(actual) || actual > limit) {
    throw new MemoryRecallTurnBenchmarkError(
      'budget-exceeded',
      `${label}: measured ${String(actual)} exceeds budget ${String(limit)}`,
    )
  }
}
