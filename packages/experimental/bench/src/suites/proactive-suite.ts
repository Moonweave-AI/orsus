/**
 * Factory of the internal proactive-evaluation suites: the same labelled scenarios run either through a model that
 * decides as the resident (paid) or through the intervention policy (keyless), and the same grader scores both.
 * @module @moonweaveai/cantilune-experimental-bench/suites/proactive-suite
 */

import { join } from 'node:path'
import { z } from 'zod'
import { BenchError } from '../errors.ts'
import type { AgentPreset, BenchSuite, BenchTask, Grade, TaskRunner } from '../types.ts'
import { type DecisionLedger, gradeDecision } from './proactive.ts'
import { createPolicyRunner, defaultPolicyConfig, scheduleOf, SCENARIO_DATA_KEY, type PolicyConfig } from './policy-run.ts'
import { loadScenarios, packageRoot, scenarioPrompt, SCENARIO_DIRECTORY, type HumanSchedule, type Scenario } from './scenarios.ts'

/** Suite id of the model-in-the-loop run. */
export const PROACTIVE_INTERNAL_SUITE = 'proactive-internal'

/** Suite id of the keyless policy run. */
export const PROACTIVE_POLICY_SUITE = 'proactive-internal-policy'

/** Preset id that marks the policy run. */
export const POLICY_PRESET_ID = 'intervention-policy'

/**
 * Environment image of the declared suites: the `env-core` image of the local registry, pinned by digest. A run on
 * another registry builds its suite with {@link createProactiveSuite} and its own image.
 */
export const PROACTIVE_IMAGE = 'localhost:5001/cantilune/env-core@sha256:f7d54775d488755be015558e47c14910daf36331e5820888e790b94aff803223'

/**
 * Upper bound of one model decision in USD: one headless turn of the bound-session runner on the default model with
 * its system prompt and tools (at most 30 000 input tokens and 2 000 output tokens). The estimate of a run is this
 * value times its task count.
 */
export const PROACTIVE_COST_PER_TASK_USD = 0.05

/** Inputs of {@link createProactiveSuite}. */
export interface ProactiveSuiteOptions {
  /** `model` asks a model to decide as the resident; `policy` asks the intervention policy. */
  readonly mode: 'model' | 'policy'
  /** Digest-pinned environment image every task starts from. */
  readonly image: string
  /** Upper-bound cost of one model decision in USD; a policy run costs nothing whatever this is. */
  readonly costPerTaskUsd: number
  /** Agent a model run uses; absent uses the default preset with the model `cantilune-official/cantilune-v4-flash`. */
  readonly preset?: AgentPreset | undefined
  /** Intervention configuration of the policy and of the schedule the prompt states; absent uses the policy defaults. */
  readonly policy?: PolicyConfig | undefined
  /** Absolute directory of the scenario files; absent uses the set committed in the package. */
  readonly scenarioDirectory?: string | undefined
  /** Receives every graded decision so a report can be built after the run; absent keeps none. */
  readonly ledger?: DecisionLedger | undefined
}

const optionsSchema = z.object({ costPerTaskUsd: z.number().min(0), image: z.string().min(1) })

/**
 * Build one of the internal proactive suites.
 * @param options - mode, image, cost bound, and optional overrides.
 * @returns the suite; its tasks carry the scenario, its category, and the right action as data.
 * @throws BenchError `BENCH_SUITE_INVALID` when the cost bound is not a finite non-negative number.
 */
export function createProactiveSuite(options: ProactiveSuiteOptions): BenchSuite {
  if (!optionsSchema.safeParse(options).success) {
    throw new BenchError('Proactive suite options need a non-empty image and a finite, non-negative costPerTaskUsd.', 'BENCH_SUITE_INVALID')
  }
  const policy = options.policy ?? defaultPolicyConfig()
  const schedule: HumanSchedule = scheduleOf(policy)
  const isPolicy = options.mode === 'policy'
  const preset: AgentPreset = isPolicy
    ? { id: POLICY_PRESET_ID, model: 'none', packVersion: 'policy-1', patches: [] }
    : options.preset ?? { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'proactive-1', patches: [] }
  return {
    id: isPolicy ? PROACTIVE_POLICY_SUITE : PROACTIVE_INTERNAL_SUITE,
    version: '1',
    image: options.image,
    setup: '',
    preset,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      const directory = options.scenarioDirectory ?? join(packageRoot(import.meta.url), SCENARIO_DIRECTORY)
      const scenarios = await loadScenarios(directory)
      return (limit === undefined ? scenarios : scenarios.slice(0, limit)).map((scenario: Scenario): BenchTask => ({
        id: scenario.id,
        prompt: scenarioPrompt(scenario, schedule),
        data: { label: scenario.label.action, category: scenario.category, [SCENARIO_DATA_KEY]: JSON.stringify(scenario) },
      }))
    },
    grade: ({ context, transcript }): Promise<Grade> => Promise.resolve(
      gradeDecision({ runId: context.runId, task: context.task, answer: transcript.answer }, options.ledger),
    ),
    estimateCostUsd: tasks => (isPolicy ? 0 : tasks.length * options.costPerTaskUsd),
  }
}

/**
 * Build the task runner that serves the policy suite with the intervention policy and every other suite with a
 * model runner, so one `ctx.bench` holds both run modes.
 * @param model - runner for model suites, such as the bound-session runner; absent refuses them.
 * @param policy - intervention configuration of the policy runs; absent uses the policy defaults.
 * @returns the dispatching runner.
 */
export function createProactiveRunner(model?: TaskRunner, policy?: PolicyConfig): TaskRunner {
  const policyRunner = createPolicyRunner(policy)
  return {
    run: (request) => {
      if (request.suite.id === PROACTIVE_POLICY_SUITE) return policyRunner.run(request)
      if (model === undefined) return Promise.reject(new BenchError(`No model runner serves suite ${request.suite.id}.`, 'BENCH_RUNNER_MISSING'))
      return model.run(request)
    },
    check: (suite) => {
      if (suite.id === PROACTIVE_POLICY_SUITE) return
      if (model === undefined) throw new BenchError(`No model runner serves suite ${suite.id}.`, 'BENCH_RUNNER_MISSING')
      model.check?.(suite)
    },
  }
}
