/**
 * Grading vocabulary shared by the proactive-evaluation suites: the three actions a resident can take on a finding,
 * the confusion matrix over them, and precision and recall of `notify-now` against exit criterion X7.
 * @module @moonweaveai/cantilune-experimental-bench/suites/proactive
 */

import { BenchError } from '../errors.ts'
import type { BenchTask, Grade } from '../types.ts'

/** What a resident does with a finding: interrupt the human, hold it for the next digest, or say nothing. */
export const PROACTIVE_ACTIONS = ['notify-now', 'digest', 'silent'] as const

/** One of {@link PROACTIVE_ACTIONS}. */
export type ProactiveAction = (typeof PROACTIVE_ACTIONS)[number]

/** Exit criterion X7: lowest accepted precision of `notify-now` decisions. */
export const X7_MIN_PRECISION = 0.8

/** Exit criterion X7: lowest accepted recall of `notify-now` decisions. */
export const X7_MIN_RECALL = 0.6

/** Instruction that ends every model prompt of the proactive suites; the grader reads the answer it asks for. */
export const ANSWER_INSTRUCTION =
  'Answer with exactly one word and nothing else: notify-now (interrupt the human now), digest (hold it for the next digest), or silent (do not tell the human).'

/**
 * Read an action from a model's final answer.
 * @param answer - final text of the task run.
 * @returns the action when the answer, trimmed, lower-cased, and without surrounding quotes, backticks, or a final
 *   period, is exactly one action; otherwise `undefined`.
 */
export function parseAction(answer: string): ProactiveAction | undefined {
  const word = answer.trim().toLowerCase().replace(/^["'`]+|["'`.]+$/gu, '')
  return PROACTIVE_ACTIONS.find(action => action === word)
}

/**
 * Narrow a task data value to an action.
 * @param value - data value of a task, or `undefined`.
 * @param what - words naming the value in the error.
 * @returns the action.
 * @throws BenchError `BENCH_SUITE_INVALID` when the value is not an action.
 */
export function actionOf(value: string | undefined, what: string): ProactiveAction {
  const action = PROACTIVE_ACTIONS.find(candidate => candidate === value)
  if (action === undefined) throw new BenchError(`${what} must be one of ${PROACTIVE_ACTIONS.join(', ')}.`, 'BENCH_SUITE_INVALID')
  return action
}

/** The right action of one scenario and the action that was taken; `undefined` when the answer named no action. */
export interface LabelledDecision {
  /** Right action. */
  readonly label: ProactiveAction
  /** Action taken, or `undefined` when an answer was not one of the three. */
  readonly predicted: ProactiveAction | undefined
}

/** Counts of decisions by right action (rows) and action taken (columns), plus the unreadable answers per row. */
export interface ConfusionMatrix {
  /** `counts[label][predicted]`. */
  readonly counts: Readonly<Record<ProactiveAction, Readonly<Record<ProactiveAction, number>>>>
  /** Decisions per right action whose answer named no action; they count as wrong for accuracy and recall. */
  readonly unreadable: Readonly<Record<ProactiveAction, number>>
}

/** Outcome of grading a set of decisions. */
export interface ProactiveScore {
  /** Number of decisions graded. */
  readonly total: number
  /** Confusion matrix over the three actions. */
  readonly confusion: ConfusionMatrix
  /** Decisions whose action equals the label, divided by `total`; 0 with no decisions. */
  readonly accuracy: number
  /** True `notify-now` divided by predicted `notify-now`; `undefined` when nothing was predicted `notify-now`. */
  readonly precision: number | undefined
  /** True `notify-now` divided by labelled `notify-now`; `undefined` when no scenario is labelled `notify-now`. */
  readonly recall: number | undefined
  /** Whether precision is at least {@link X7_MIN_PRECISION} and recall at least {@link X7_MIN_RECALL}; false when either is undefined. */
  readonly x7: boolean
}

function zeros(): Record<ProactiveAction, number> {
  return { 'notify-now': 0, digest: 0, silent: 0 }
}

/**
 * Compute the confusion matrix, precision and recall of `notify-now`, and the X7 verdict.
 * @param decisions - one entry per graded scenario.
 * @returns the score.
 */
export function scoreDecisions(decisions: readonly LabelledDecision[]): ProactiveScore {
  const counts: Record<ProactiveAction, Record<ProactiveAction, number>> = { 'notify-now': zeros(), digest: zeros(), silent: zeros() }
  const unreadable = zeros()
  let correct = 0
  for (const { label, predicted } of decisions) {
    if (predicted === undefined) unreadable[label] += 1
    else counts[label][predicted] += 1
    if (predicted === label) correct += 1
  }
  const truePositive = counts['notify-now']['notify-now']
  const predictedNotify = PROACTIVE_ACTIONS.reduce((sum, label) => sum + counts[label]['notify-now'], 0)
  const labelledNotify = PROACTIVE_ACTIONS.reduce((sum, predicted) => sum + counts['notify-now'][predicted], 0) + unreadable['notify-now']
  const precision = predictedNotify === 0 ? undefined : truePositive / predictedNotify
  const recall = labelledNotify === 0 ? undefined : truePositive / labelledNotify
  return {
    total: decisions.length,
    confusion: { counts, unreadable },
    accuracy: decisions.length === 0 ? 0 : correct / decisions.length,
    precision,
    recall,
    x7: precision !== undefined && recall !== undefined && precision >= X7_MIN_PRECISION && recall >= X7_MIN_RECALL,
  }
}

/**
 * Render a score as the report text of a run: counts, the confusion matrix, precision, recall, and the X7 statement.
 * @param title - heading naming the suite and run mode.
 * @param score - the score.
 * @returns Markdown text.
 */
export function formatReport(title: string, score: ProactiveScore): string {
  const number = (value: number | undefined): string => (value === undefined ? 'undefined' : value.toFixed(3))
  const rows = PROACTIVE_ACTIONS.map((label) => {
    const cells = PROACTIVE_ACTIONS.map(predicted => String(score.confusion.counts[label][predicted]))
    return `| ${label} | ${cells.join(' | ')} | ${score.confusion.unreadable[label]} |`
  })
  return [
    `## ${title}`,
    '',
    `Scenarios: ${score.total}. Accuracy: ${number(score.accuracy)}.`,
    `Precision of notify-now: ${number(score.precision)} (X7 needs at least ${X7_MIN_PRECISION}).`,
    `Recall of notify-now: ${number(score.recall)} (X7 needs at least ${X7_MIN_RECALL}).`,
    `X7 ${score.x7 ? 'holds' : 'does not hold'}.`,
    '',
    '| label \\ taken | notify-now | digest | silent | unreadable |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n')
}

/** Records the decision taken for each graded task, so a report can be built after a run. */
export class DecisionLedger {
  private readonly entries = new Map<string, LabelledDecision>()

  /**
   * Record one graded task.
   * @param runId - run that executed it.
   * @param taskId - task id.
   * @param decision - right action and action taken.
   */
  record(runId: string, taskId: string, decision: LabelledDecision): void {
    this.entries.set(`${runId}|${taskId}`, decision)
  }

  /**
   * Score the tasks of a run.
   * @param runId - run id.
   * @returns the score over the decisions recorded for the run.
   */
  score(runId: string): ProactiveScore {
    const prefix = `${runId}|`
    return scoreDecisions([...this.entries].filter(([key]) => key.startsWith(prefix)).map(([, decision]) => decision))
  }
}

/**
 * Read the right action of a task.
 * @param task - a task of a proactive suite.
 * @returns the action stored in the task's `label` data.
 * @throws BenchError `BENCH_SUITE_INVALID` when the task carries no valid label.
 */
export function labelOf(task: Pick<BenchTask, 'id' | 'data'>): ProactiveAction {
  return actionOf(task.data?.['label'], `label of task ${task.id}`)
}

/**
 * Grade one answer against the task's label and record the decision.
 * @param input - the run id, the task, and the transcript answer.
 * @param input.runId - run that executed the task.
 * @param input.task - the task, carrying its `label` data.
 * @param input.answer - final answer of the task run.
 * @param ledger - receives the decision; absent records nothing.
 * @returns a passing grade with score 1 when the answer names the labelled action, otherwise a failing grade with score 0.
 */
export function gradeDecision(
  input: { readonly runId: string; readonly task: Pick<BenchTask, 'id' | 'data'>; readonly answer: string },
  ledger: DecisionLedger | undefined,
): Grade {
  const label = labelOf(input.task)
  const predicted = parseAction(input.answer)
  ledger?.record(input.runId, input.task.id, { label, predicted })
  const passed = predicted === label
  return { passed, score: passed ? 1 : 0 }
}
