/**
 * Regression gate: evaluates each candidate proposal against both the newly extracted evaluation case set and
 * the configured regression set, admitting only proposals that improve the eval set without regressing beyond
 * the configured tolerance.
 * @module @moonweaveai/cantilune-experimental-harness-learning/gate
 */

import { HarnessLearningError } from './errors.ts'
import type { HarnessLearningSettings } from './settings.ts'
import type {
  EvalCase,
  EvalCaseOutcome,
  EvaluateProposalOptions,
  EvaluationPort,
  EvaluationSetResult,
  LearningProposal,
  ProposalGateResult,
} from './types.ts'

/**
 * Aggregate per-case evaluation outcomes into a normalized {@link EvaluationSetResult}.
 * @param outcomes - per-case pass/fail verdicts and scores in `[0, 1]`.
 * @returns aggregated totals, pass rate, and mean score.
 * @throws HarnessLearningError `HARNESS_LEARNING_EVALUATION_FAILED` when any score is outside `[0, 1]`.
 */
export function aggregateEvaluationOutcomes(outcomes: readonly EvalCaseOutcome[]): EvaluationSetResult {
  let passed = 0
  let scoreSum = 0
  for (const outcome of outcomes) {
    if (!Number.isFinite(outcome.score) || outcome.score < 0 || outcome.score > 1) {
      throw new HarnessLearningError(
        `harness-learning: evaluation score for case "${outcome.caseId}" must lie in [0, 1]`,
        'HARNESS_LEARNING_EVALUATION_FAILED',
      )
    }
    if (outcome.passed) passed += 1
    scoreSum += outcome.score
  }
  const total = outcomes.length
  return {
    outcomes,
    total,
    passed,
    passRate: total === 0 ? 0 : passed / total,
    meanScore: total === 0 ? 0 : scoreSum / total,
  }
}

/**
 * Compare baseline and candidate evaluation results on both the extracted eval set and the regression set.
 * @param proposal - validated proposal under evaluation.
 * @param evalCases - extracted eval cases the proposal must improve.
 * @param options - regression cases or bench suite override and cancellation signal.
 * @param evaluator - evaluation port scoring both sets.
 * @param settings - gate thresholds (`minEvalImprovement`, `regressionTolerance`, default `regressionSuite`).
 * @param signal - combined cancellation signal.
 * @returns structured {@link ProposalGateResult}; only `passed === true` may advance to human approval.
 * @throws HarnessLearningError `HARNESS_LEARNING_INVALID_INPUT` when either the eval set or regression set is empty/unconfigured.
 * @throws HarnessLearningError `HARNESS_LEARNING_ABORTED` when cancelled.
 */
export async function evaluateProposalGate(
  proposal: LearningProposal,
  evalCases: readonly EvalCase[],
  options: EvaluateProposalOptions,
  evaluator: EvaluationPort,
  settings: Pick<HarnessLearningSettings, 'minEvalImprovement' | 'regressionTolerance' | 'regressionSuite'>,
  signal: AbortSignal,
): Promise<ProposalGateResult> {
  const checkAborted = (): void => {
    if (signal.aborted) throw new HarnessLearningError('harness-learning evaluation was aborted', 'HARNESS_LEARNING_ABORTED')
  }
  checkAborted()

  if (evalCases.length === 0) {
    throw new HarnessLearningError('harness-learning: evaluateProposal requires at least one extracted eval case', 'HARNESS_LEARNING_INVALID_INPUT')
  }
  const regressionCases = options.regressionCases ?? []
  const regressionSuite = options.regressionSuite ?? settings.regressionSuite
  if (regressionCases.length === 0 && (regressionSuite === undefined || regressionSuite.trim().length === 0)) {
    throw new HarnessLearningError(
      'harness-learning: evaluateProposal requires regressionCases or a configured regressionSuite',
      'HARNESS_LEARNING_INVALID_INPUT',
    )
  }

  const baselineEval = await evaluator.evaluate({
    setKind: 'eval',
    proposal: undefined,
    cases: evalCases,
    model: options.model,
    signal,
  })
  checkAborted()

  const candidateEval = await evaluator.evaluate({
    setKind: 'eval',
    proposal,
    cases: evalCases,
    model: options.model,
    signal,
  })
  checkAborted()

  const baselineRegression = await evaluator.evaluate({
    setKind: 'regression',
    proposal: undefined,
    cases: regressionCases,
    regressionSuite,
    model: options.model,
    signal,
  })
  checkAborted()

  const candidateRegression = await evaluator.evaluate({
    setKind: 'regression',
    proposal,
    cases: regressionCases,
    regressionSuite,
    model: options.model,
    signal,
  })
  checkAborted()

  const evalPassRateDelta = candidateEval.passRate - baselineEval.passRate
  const evalScoreDelta = candidateEval.meanScore - baselineEval.meanScore
  const regressionDrop = Math.max(0, baselineRegression.passRate - candidateRegression.passRate)

  const candidateRegressionById = new Map(candidateRegression.outcomes.map(outcome => [outcome.caseId, outcome]))
  const regressedCaseIds = baselineRegression.outcomes
    .filter(base => base.passed && candidateRegressionById.get(base.caseId)?.passed !== true)
    .map(base => base.caseId)
    .sort()

  const improved = evalPassRateDelta >= 0
    && (evalPassRateDelta >= settings.minEvalImprovement || evalScoreDelta >= settings.minEvalImprovement)
  const regressionFree = regressionDrop <= settings.regressionTolerance
    && (settings.regressionTolerance > 0 || regressedCaseIds.length === 0)
  const passed = improved && regressionFree

  let rejectionReason: string | undefined
  if (!regressionFree) {
    rejectionReason = regressedCaseIds.length > 0
      ? `Regression gate rejected proposal: drop ${regressionDrop.toFixed(4)} exceeds tolerance ${settings.regressionTolerance} or regressed cases (${regressedCaseIds.join(', ')}).`
      : `Regression gate rejected proposal: regression drop ${regressionDrop.toFixed(4)} exceeds tolerance ${settings.regressionTolerance}.`
  } else if (!improved) {
    rejectionReason = `Regression gate rejected proposal: eval improvement (pass-rate delta ${evalPassRateDelta.toFixed(4)}, score delta ${evalScoreDelta.toFixed(4)}) is below minimum ${settings.minEvalImprovement}.`
  }

  return {
    proposalId: proposal.id,
    baselineEval,
    candidateEval,
    baselineRegression,
    candidateRegression,
    evalPassRateDelta,
    evalScoreDelta,
    regressionDrop,
    regressedCaseIds,
    improved,
    regressionFree,
    passed,
    ...(rejectionReason === undefined ? {} : { rejectionReason }),
  }
}
