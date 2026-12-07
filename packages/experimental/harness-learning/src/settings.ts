/**
 * Deployment settings of `@moonweaveai/cantilune-experimental-harness-learning` resolved from loader configuration.
 * @module @moonweaveai/cantilune-experimental-harness-learning/settings
 */

import { resolveTraceSettings, type TraceConfig } from '@moonweaveai/cantilune-experimental-bench'
import { HarnessLearningError } from './errors.ts'
import { assertAllowedTargetPrefixes } from './guard.ts'

/** Model route of the learner subagent. */
export interface LearnerModelRoute {
  /** Registered model provider route. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
}

/** Validated configuration input passed to {@link resolveSettings}. */
export interface SettingsInput {
  /** Thresholds used when mining Session logs with the bench deterministic trace graders. */
  readonly traceThresholds: TraceConfig
  /** Largest accepted pass-rate drop on the regression set, in `[0, 1]`. */
  readonly regressionTolerance: number
  /** Smallest required pass-rate gain on the extracted eval set, in `(0, 1]`. */
  readonly minEvalImprovement: number
  /** Maximum incidents returned by one mining pass. */
  readonly maxMinedIncidents: number
  /** Maximum eval cases returned by one extraction pass. */
  readonly maxEvalCases: number
  /** Allowed relative POSIX path prefixes for proposed skill or charter prompt edits. */
  readonly allowedTargetPrefixes: readonly string[]
  /** Registered subagent provider that runs the learner in this process. */
  readonly subagentProvider: string
  /** Model provider route of the learner subagent; empty with an empty `learnerModel` leaves it unconfigured. */
  readonly learnerProvider: string
  /** Model id of the learner subagent. */
  readonly learnerModel: string
  /** Optional default `ctx.bench` suite id used for regression evaluation. */
  readonly regressionSuite: string
  /** Milliseconds an inbox approval request may wait before expiring. */
  readonly approvalTimeoutMs: number
  /** Maximum stored notifications read when mining negative intervention feedback. */
  readonly feedbackLookupLimit: number
}

/** Resolved immutable settings read by the harness-learning service and ports. */
export interface HarnessLearningSettings {
  /** Validated trace grader thresholds. */
  readonly traceThresholds: TraceConfig
  /** Largest accepted pass-rate drop on the regression set, in `[0, 1]`. */
  readonly regressionTolerance: number
  /** Smallest required pass-rate gain on the extracted eval set, in `(0, 1]`. */
  readonly minEvalImprovement: number
  /** Maximum incidents returned by one mining pass. */
  readonly maxMinedIncidents: number
  /** Maximum eval cases returned by one extraction pass. */
  readonly maxEvalCases: number
  /** Normalized allowed relative POSIX path prefixes for skill/charter prompt edits. */
  readonly allowedTargetPrefixes: readonly string[]
  /** Registered subagent provider name. */
  readonly subagentProvider: string
  /** Configured learner model route, or `undefined` when not configured. */
  readonly learnerRoute: LearnerModelRoute | undefined
  /** Default bench regression suite id, or `undefined` when empty. */
  readonly regressionSuite: string | undefined
  /** Milliseconds an inbox approval request waits before expiring. */
  readonly approvalTimeoutMs: number
  /** Maximum stored notifications inspected when mining negative intervention feedback. */
  readonly feedbackLookupLimit: number
}

/**
 * Validate cross-field configuration invariants and produce immutable {@link HarnessLearningSettings}.
 * @param input - schema-validated plugin configuration.
 * @returns resolved settings.
 * @throws HarnessLearningError `HARNESS_LEARNING_INVALID_CONFIG` or `HARNESS_LEARNING_FORBIDDEN_TARGET` when invalid.
 */
export function resolveSettings(input: SettingsInput): HarnessLearningSettings {
  let traceThresholds: TraceConfig
  try {
    traceThresholds = resolveTraceSettings(input.traceThresholds)
  } catch (cause: unknown) {
    throw new HarnessLearningError(
      cause instanceof Error ? cause.message : 'harness-learning: invalid traceThresholds',
      'HARNESS_LEARNING_INVALID_CONFIG',
      { cause },
    )
  }

  if (!Number.isFinite(input.regressionTolerance) || input.regressionTolerance < 0 || input.regressionTolerance > 1) {
    throw new HarnessLearningError('harness-learning: regressionTolerance must be between 0 and 1', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (!Number.isFinite(input.minEvalImprovement) || input.minEvalImprovement <= 0 || input.minEvalImprovement > 1) {
    throw new HarnessLearningError('harness-learning: minEvalImprovement must be in (0, 1]', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (!Number.isSafeInteger(input.maxMinedIncidents) || input.maxMinedIncidents < 1) {
    throw new HarnessLearningError('harness-learning: maxMinedIncidents must be a positive integer', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (!Number.isSafeInteger(input.maxEvalCases) || input.maxEvalCases < 1) {
    throw new HarnessLearningError('harness-learning: maxEvalCases must be a positive integer', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (!Number.isSafeInteger(input.approvalTimeoutMs) || input.approvalTimeoutMs < 1) {
    throw new HarnessLearningError('harness-learning: approvalTimeoutMs must be a positive integer', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (!Number.isSafeInteger(input.feedbackLookupLimit) || input.feedbackLookupLimit < 1) {
    throw new HarnessLearningError('harness-learning: feedbackLookupLimit must be a positive integer', 'HARNESS_LEARNING_INVALID_CONFIG')
  }
  if (input.subagentProvider.trim().length === 0) {
    throw new HarnessLearningError('harness-learning: subagentProvider must be non-empty', 'HARNESS_LEARNING_INVALID_CONFIG')
  }

  const provider = input.learnerProvider.trim()
  const model = input.learnerModel.trim()
  if ((provider.length === 0) !== (model.length === 0)) {
    throw new HarnessLearningError(
      'harness-learning: learnerProvider and learnerModel must be set together',
      'HARNESS_LEARNING_INVALID_CONFIG',
    )
  }

  const allowedTargetPrefixes = assertAllowedTargetPrefixes(input.allowedTargetPrefixes)
  const regressionSuite = input.regressionSuite.trim()

  return {
    traceThresholds,
    regressionTolerance: input.regressionTolerance,
    minEvalImprovement: input.minEvalImprovement,
    maxMinedIncidents: input.maxMinedIncidents,
    maxEvalCases: input.maxEvalCases,
    allowedTargetPrefixes,
    subagentProvider: input.subagentProvider.trim(),
    learnerRoute: provider.length === 0 ? undefined : { provider, model },
    regressionSuite: regressionSuite.length === 0 ? undefined : regressionSuite,
    approvalTimeoutMs: input.approvalTimeoutMs,
    feedbackLookupLimit: input.feedbackLookupLimit,
  }
}
