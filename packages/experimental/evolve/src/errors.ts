/**
 * Typed structured errors raised by `ctx.evolve`.
 * @module @moonweaveai/cantilune-experimental-evolve/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the evolution engine.
 *
 * - `EVOLVE_OPTIONS_INVALID`: call options, evaluator spec, or budget overrides are malformed.
 * - `EVOLVE_SERVICE_UNAVAILABLE`: a required Cordis service (`subprocess`, `fs`, or `subagents`) is not mounted.
 * - `EVOLVE_TOOL_UNAVAILABLE`: an external measurement or test program is missing from the Session's environment.
 * - `EVOLVE_MEASUREMENT_UNPARSEABLE`: `perf stat` instruction counts or cgroup/time peak RSS could not be parsed.
 * - `EVOLVE_MEASUREMENT_INVALID`: measurement attempted without deterministic instruction-count and RSS metrics.
 * - `EVOLVE_STORE_CORRUPT`: the persisted population store in the environment failed schema validation.
 * - `EVOLVE_STORE_IO`: reading or writing a file in the environment failed.
 * - `EVOLVE_PATCH_FAILED`: a proposed patch exceeded size limits or did not match the parent candidate.
 * - `EVOLVE_MODEL_NOT_CONFIGURED`: no proposer model route is configured and no custom proposer port was supplied.
 * - `EVOLVE_PROPOSER_FAILED`: the proposer subagent or port failed to produce a candidate.
 * - `EVOLVE_PROPOSER_INVALID`: the proposer returned an answer that violates the proposal schema.
 * - `EVOLVE_ABORTED`: the caller's signal or service disposal stopped the evolution run.
 * - `EVOLVE_CLOSED`: the service was disposed.
 */
export type EvolveErrorCode =
  | 'EVOLVE_OPTIONS_INVALID'
  | 'EVOLVE_SERVICE_UNAVAILABLE'
  | 'EVOLVE_TOOL_UNAVAILABLE'
  | 'EVOLVE_MEASUREMENT_UNPARSEABLE'
  | 'EVOLVE_MEASUREMENT_INVALID'
  | 'EVOLVE_STORE_CORRUPT'
  | 'EVOLVE_STORE_IO'
  | 'EVOLVE_PATCH_FAILED'
  | 'EVOLVE_MODEL_NOT_CONFIGURED'
  | 'EVOLVE_PROPOSER_FAILED'
  | 'EVOLVE_PROPOSER_INVALID'
  | 'EVOLVE_ABORTED'
  | 'EVOLVE_CLOSED'

/** Structured failure raised by `ctx.evolve`. Messages name stages, fields, and relative paths, never Host paths or credentials. */
export class EvolveError extends HarnessError {
  declare readonly code: EvolveErrorCode

  /**
   * @param message - actionable description containing no Host paths or credential values.
   * @param code - stable failure code.
   * @param options - causal error.
   */
  constructor(message: string, code: EvolveErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'EvolveError'
  }
}
