/**
 * Validated limits for charter and skill trials.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-config
 */

import { WorkforceInvalid } from './errors.ts'

/** Tunables copied from the workforce plugin config. */
export interface ExperimentLimits {
  /** Days a trial runs before it compares versions. */
  readonly experimentDays: number
  /** Minutes between ledger reads and settlement checks. */
  readonly experimentCheckMinutes: number
  /** Most duty-ledger rows read for one resident in one check. One more row means the page was full. */
  readonly experimentLedgerLimit: number
  /** Most triggers one trial records. */
  readonly experimentMaxAssignments: number
  /**
   * Fewest observations each version needs on a metric before that metric can decide the winner.
   * A smaller sample stays on the outcome and keeps the charter captured at the start when no metric qualifies.
   */
  readonly experimentMinSample: number
}

/**
 * Reject limits outside the plugin schema.
 * @param limits - candidate limits.
 * @throws WorkforceInvalid when a limit is out of range.
 */
export function assertExperimentLimits(limits: ExperimentLimits): void {
  whole('experimentDays', limits.experimentDays, 1, 366)
  whole('experimentCheckMinutes', limits.experimentCheckMinutes, 1, 10_080)
  whole('experimentLedgerLimit', limits.experimentLedgerLimit, 1, 10_000)
  whole('experimentMaxAssignments', limits.experimentMaxAssignments, 2, 100_000)
  whole('experimentMinSample', limits.experimentMinSample, 1, 1_000_000)
}

function whole(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new WorkforceInvalid(`${name} must be a whole number from ${String(min)} to ${String(max)}`)
  }
}
