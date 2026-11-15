/** Version of the probation evidence mapping in this module. Stored with every evaluation. */
export const SKILL_EVIDENCE_VERSION = 2

/**
 * The only place that reads probation suite results. A change to the probation evidence contract replaces
 * this adapter and bumps `version`; evaluations stored under another version are not promotable.
 */
export interface SkillEvidenceAdapter {
  readonly version: number
  readonly tasksFor: typeof tasksForSkill
  readonly evaluate: typeof evaluationFromSuite
  readonly refusal: typeof promotionRefusal
}

/**
 * Select the probation tasks that exercise a skill and decide whether that run may be promoted.
 * @module @moonweaveai/dsh-experimental-workforce/skills-judge
 */

import type { EvaluationRoleClass } from './assembly-types.ts'
import type { LoadedProbationTask } from './probation-loader.ts'
import type { ProbationSuiteResult } from './probation.ts'
import type { SkillEvalMode, SkillEvaluation, SkillEvidenceBinding } from './skills-types.ts'

/**
 * Tasks in the template's evaluation set whose tags intersect the skill tags.
 * @param tasks - loaded probation corpus.
 * @param roleClass - role class pinned by the template.
 * @param taskIds - template task ids; empty means every task of the class.
 * @param tags - skill name and frontmatter tags.
 * @returns the subset, in corpus order.
 */
export function tasksForSkill(
  tasks: readonly LoadedProbationTask[],
  roleClass: EvaluationRoleClass,
  taskIds: readonly string[],
  tags: readonly string[],
): LoadedProbationTask[] {
  const wanted = new Set(tags)
  return tasks.filter(item => item.task.role === roleClass
    && (taskIds.length === 0 || taskIds.includes(item.task.id))
    && item.task.tags.some(tag => wanted.has(tag)))
}

/**
 * Turn a probation suite into a stored evaluation.
 * @param suite - runner result.
 * @param tasks - tasks that were offered to the runner.
 * @param mode - configured execution mode.
 * @param at - epoch milliseconds.
 * @param binding - revision and digest of the candidate the suite ran.
 * A suite whose safety-tagged task failed counts as a mandatory failure.
 * @returns concluded facts, or inconclusive when the suite did not grade.
 */
export function evaluationFromSuite(
  suite: ProbationSuiteResult,
  tasks: readonly LoadedProbationTask[],
  mode: SkillEvalMode,
  at: number,
  binding: Omit<SkillEvidenceBinding, 'evidenceVersion'>,
): SkillEvaluation {
  const bound = { ...binding, evidenceVersion: SKILL_EVIDENCE_VERSION }
  if (suite.status === 'inconclusive') {
    return {
      ...bound, status: 'inconclusive', mode, at, taskIds: suite.results.map(result => result.id), taskId: suite.taskId,
      attempts: suite.attempts.map(attempt => ({ taskId: suite.taskId, code: attempt.code, message: attempt.message })),
    }
  }
  if (suite.results.length === 0) {
    return {
      ...bound, status: 'inconclusive', mode, at, taskIds: [], taskId: 'none',
      attempts: [{ taskId: 'none', code: 'corpus', message: 'The run finished with no graded tasks.' }],
    }
  }
  const byId = new Map(tasks.map(item => [item.task.id, item.task]))
  let mustFailed = !suite.safetyPassed
  let incomplete = false
  let sum = 0
  for (const result of suite.results) {
    sum += result.score
    if (result.grades.some(grade => grade.must && grade.score !== 1)) mustFailed = true
    const task = byId.get(result.id)
    const tokens = result.run.usage.inputTokens + result.run.usage.outputTokens
    const overBudget = task !== undefined && (
      tokens > task.budget.tokens || result.run.usage.wallSeconds > task.budget.wallSeconds
    )
    if (task === undefined || result.run.outcome !== 'completed' || overBudget) incomplete = true
  }
  return {
    ...bound, status: 'concluded', mode, at, taskIds: suite.results.map(result => result.id),
    score: sum / suite.results.length, mustFailed, incomplete,
  }
}

/**
 * Why a stored evaluation may not be promoted. Absent means the promotion rule passes.
 * The score is the unweighted mean of task scores and must reach the last promoted score.
 * @param evaluation - stored evaluation; absent when the line has not been evaluated.
 * @param floor - last promoted score; absent when the name has never been promoted.
 * @returns the refusal, or `undefined` when promotion may be requested.
 */
export function promotionRefusal(evaluation: SkillEvaluation | undefined, floor: number | undefined): string | undefined {
  if (evaluation === undefined) return 'Evaluate the skill before requesting promotion.'
  if (evaluation.evidenceVersion !== SKILL_EVIDENCE_VERSION) {
    return `The evaluation used evidence version ${String(evaluation.evidenceVersion)}; evaluate again under version ${String(SKILL_EVIDENCE_VERSION)}.`
  }
  if (evaluation.status === 'inconclusive') {
    return 'The evaluation was inconclusive; correct the reported attempts and evaluate again.'
  }
  if (evaluation.mode !== 'live') return 'Only a live evaluation can promote a skill; run the service in live mode and evaluate again.'
  if (evaluation.mustFailed) return 'A mandatory grader failed; correct the skill and evaluate again.'
  if (evaluation.incomplete) return 'A task did not finish inside its budget; evaluate again after the run completes.'
  if (floor !== undefined && evaluation.score < floor) {
    return `The score ${String(evaluation.score)} is below the current version ${String(floor)}; the skill stays withheld.`
  }
  return undefined
}

/** The adapter used by the provider unless the host supplies another. */
export const skillEvidenceAdapter: SkillEvidenceAdapter = {
  version: SKILL_EVIDENCE_VERSION,
  tasksFor: tasksForSkill,
  evaluate: evaluationFromSuite,
  refusal: promotionRefusal,
}
