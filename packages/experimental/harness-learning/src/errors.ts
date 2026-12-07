/**
 * Typed structured errors raised by `ctx.harnessLearning`.
 * @module @moonweaveai/cantilune-experimental-harness-learning/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the harness-learning subsystem.
 *
 * - `HARNESS_LEARNING_INVALID_CONFIG`: plugin configuration violates schema, key ownership, or safety invariants.
 * - `HARNESS_LEARNING_INVALID_INPUT`: caller input to a learning stage is malformed.
 * - `HARNESS_LEARNING_FORBIDDEN_TARGET`: a proposal attempts to edit the agent loop, plugins, code, or any path
 *   outside allowed skill/charter prefixes.
 * - `HARNESS_LEARNING_LEARNER_FAILED`: the learner subagent or port failed to complete.
 * - `HARNESS_LEARNING_LEARNER_INVALID`: the learner returned output that violates the proposal schema.
 * - `HARNESS_LEARNING_EVALUATION_FAILED`: the evaluator failed while scoring an eval set or regression set.
 * - `HARNESS_LEARNING_GATE_REJECTED`: a caller tried to submit a non-passing proposal to human approval or publication.
 * - `HARNESS_LEARNING_APPROVAL_FAILED`: the human approval gate failed to settle a decision.
 * - `HARNESS_LEARNING_VERSION_CONFLICT`: publishing would overwrite an already-published skill or charter version.
 * - `HARNESS_LEARNING_SERVICE_UNAVAILABLE`: a required Cordis service is not mounted and no explicit port was supplied.
 * - `HARNESS_LEARNING_ABORTED`: the caller's signal or service disposal stopped the operation.
 * - `HARNESS_LEARNING_CLOSED`: the service has been disposed.
 */
export type HarnessLearningErrorCode =
  | 'HARNESS_LEARNING_INVALID_CONFIG'
  | 'HARNESS_LEARNING_INVALID_INPUT'
  | 'HARNESS_LEARNING_FORBIDDEN_TARGET'
  | 'HARNESS_LEARNING_LEARNER_FAILED'
  | 'HARNESS_LEARNING_LEARNER_INVALID'
  | 'HARNESS_LEARNING_EVALUATION_FAILED'
  | 'HARNESS_LEARNING_GATE_REJECTED'
  | 'HARNESS_LEARNING_APPROVAL_FAILED'
  | 'HARNESS_LEARNING_VERSION_CONFLICT'
  | 'HARNESS_LEARNING_SERVICE_UNAVAILABLE'
  | 'HARNESS_LEARNING_ABORTED'
  | 'HARNESS_LEARNING_CLOSED'

/** Structured failure raised by `ctx.harnessLearning`. Messages omit Host filesystem paths and credentials. */
export class HarnessLearningError extends HarnessError {
  declare readonly code: HarnessLearningErrorCode

  /**
   * @param message - actionable description containing no Host paths or credential values.
   * @param code - stable failure code.
   * @param options - causal error.
   */
  constructor(message: string, code: HarnessLearningErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'HarnessLearningError'
  }
}
