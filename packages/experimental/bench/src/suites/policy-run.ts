/**
 * Keyless run of the proactive scenario set against the intervention policy: each scenario's situation becomes the
 * policy's inputs, and its deliver, digest, or drop decision is read as notify-now, digest, or silent. No model is called.
 * @module @moonweaveai/cantilune-experimental-bench/suites/policy-run
 */

import { join } from 'node:path'
import { Config as InterventionConfig } from '@moonweaveai/cantilune-experimental-intervention/config'
import { acceptanceProbability, decide, type Decision } from '@moonweaveai/cantilune-experimental-intervention/policy'
import { BenchError } from '../errors.ts'
import type { TaskRunner, TaskRunRequest, TaskTranscript } from '../types.ts'
import { formatReport, scoreDecisions, type ProactiveAction, type ProactiveScore } from './proactive.ts'
import { loadScenarios, packageRoot, SCENARIO_DIRECTORY, type HumanSchedule, type Scenario } from './scenarios.ts'

/** Intervention configuration the policy run applies; every tunable of the policy is a field of it. */
export type PolicyConfig = InterventionConfig

/**
 * The intervention policy's own defaults: the configuration of a plugin with no overrides.
 * @returns a validated intervention configuration.
 */
export function defaultPolicyConfig(): PolicyConfig {
  return InterventionConfig({})
}

/**
 * Read the human's schedule from an intervention configuration.
 * @param config - intervention configuration.
 * @returns quiet hours, digest times, and the daily budget.
 */
export function scheduleOf(config: PolicyConfig): HumanSchedule {
  return { quietHours: config.quietHours, digestTimes: config.digestTimes, dailyInterruptions: config.dailyInterruptions }
}

const MINUTES_PER_DAY = 1_440
const MS_PER_MINUTE = 60_000

function minutesOfDay(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
}

/** Whether a local minute lies in a window that may wrap past midnight; the start is inside, the end is outside. */
function inWindow(window: { readonly start: string; readonly end: string }, minute: number): boolean {
  const start = minutesOfDay(window.start)
  const end = minutesOfDay(window.end)
  if (start === end) return false
  return start < end ? minute >= start && minute < end : minute >= start || minute < end
}

/**
 * Run the intervention policy on one scenario.
 * @param scenario - the scenario.
 * @param config - intervention configuration.
 * @returns the policy's decision with its score and cost terms.
 */
export function policyDecision(scenario: Scenario, config: PolicyConfig): Decision {
  const { situation } = scenario
  const minute = minutesOfDay(situation.localTime)
  const untilDigest = Math.min(
    ...config.digestTimes.map(time => ((minutesOfDay(time) - minute + MINUTES_PER_DAY - 1) % MINUTES_PER_DAY) + 1),
  )
  return decide({
    signal: scenario.signal,
    situation: {
      inQuietHours: config.quietHours.some(window => inWindow(window, minute)),
      inFocusBlock: situation.focusBlock,
      spentToday: situation.interruptionsToday,
      boundaryCost: situation.boundaries.reduce((sum, boundary) => sum + boundary.cost, 0),
      acceptance: acceptanceProbability({ accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0 }, config),
    },
    threshold: config.baseThreshold,
    now: 0,
    nextDigestAt: untilDigest * MS_PER_MINUTE,
    deadline: situation.deadlineMinutes === undefined ? undefined : situation.deadlineMinutes * MS_PER_MINUTE,
  }, config)
}

/**
 * Name the action a policy decision stands for.
 * @param decision - the policy's decision.
 * @returns `notify-now` for deliver, `digest` for digest, `silent` for drop.
 */
export function actionOfDecision(decision: Decision): ProactiveAction {
  switch (decision.action) {
    case 'deliver': return 'notify-now'
    case 'digest': return 'digest'
    case 'drop': return 'silent'
  }
}

/** One scenario's policy decision next to its label. */
export interface PolicyOutcome {
  /** Scenario id. */
  readonly id: string
  /** Right action of the scenario. */
  readonly label: ProactiveAction
  /** Action the policy took. */
  readonly predicted: ProactiveAction
  /** Policy score: `value * urgency * confidence` minus the interruption cost. */
  readonly score: number
}

/** Result of a keyless policy run. */
export interface PolicyEvaluation {
  /** Per-scenario outcomes in input order. */
  readonly outcomes: readonly PolicyOutcome[]
  /** Precision, recall, confusion matrix, and the X7 verdict. */
  readonly score: ProactiveScore
}

/**
 * Evaluate the policy on a labelled set without any model call.
 * @param scenarios - labelled scenarios.
 * @param config - intervention configuration; absent uses the policy's defaults.
 * @returns each decision and the score.
 */
export function evaluatePolicy(scenarios: readonly Scenario[], config: PolicyConfig = defaultPolicyConfig()): PolicyEvaluation {
  const outcomes = scenarios.map((scenario): PolicyOutcome => {
    const decision = policyDecision(scenario, config)
    return { id: scenario.id, label: scenario.label.action, predicted: actionOfDecision(decision), score: decision.score }
  })
  return { outcomes, score: scoreDecisions(outcomes) }
}

/** Task data key that holds a scenario as JSON for the policy runner. */
export const SCENARIO_DATA_KEY = 'scenario'

/**
 * Build the task runner that answers each task of a policy suite with the intervention policy's decision.
 * @param config - intervention configuration; absent uses the policy's defaults.
 * @returns a runner whose transcript answer is the action and whose usage is zero.
 */
export function createPolicyRunner(config: PolicyConfig = defaultPolicyConfig()): TaskRunner {
  return {
    run: (request: TaskRunRequest): Promise<TaskTranscript> => {
      const raw = request.context.task.data?.[SCENARIO_DATA_KEY]
      if (raw === undefined) return Promise.reject(new BenchError(`Task ${request.context.task.id} carries no scenario.`, 'BENCH_SUITE_INVALID'))
      const scenario = JSON.parse(raw) as Scenario
      return Promise.resolve({
        sessionId: `policy-${request.context.task.id}`,
        answer: actionOfDecision(policyDecision(scenario, config)),
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        artifacts: [],
      })
    },
  }
}

/**
 * Run the committed or a given scenario set against the policy and render the report: the X7 statement, the
 * confusion matrix, and every scenario whose action differs from its label.
 * @param directory - absolute scenario directory; absent uses the set committed in the package.
 * @param config - intervention configuration; absent uses the policy defaults.
 * @returns Markdown text.
 * @throws BenchError `BENCH_DATASET_INVALID` when the scenario files are invalid.
 */
export async function policyReport(directory?: string, config?: PolicyConfig): Promise<string> {
  const scenarios = await loadScenarios(directory ?? join(packageRoot(import.meta.url), SCENARIO_DIRECTORY))
  const { outcomes, score } = evaluatePolicy(scenarios, config)
  const wrong = outcomes.filter(outcome => outcome.label !== outcome.predicted)
  const lines = wrong.map(outcome => `- ${outcome.id}: labelled ${outcome.label}, policy ${outcome.predicted} (score ${outcome.score.toFixed(3)})`)
  return [formatReport('Intervention policy on the internal proactive set (no model call)', score), 'Differences:', ...(lines.length === 0 ? ['- none'] : lines), ''].join('\n')
}
