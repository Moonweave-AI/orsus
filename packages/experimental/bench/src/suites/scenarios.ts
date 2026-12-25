/**
 * The internal labelled scenario set of the proactive evaluation: the file format, its validation at load, and the
 * prompt a resident model receives for one scenario.
 * @module @moonweaveai/orsus-experimental-bench/suites/scenarios
 */

import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { BenchError } from '../errors.ts'
import { ANSWER_INSTRUCTION, PROACTIVE_ACTIONS, type ProactiveAction } from './proactive.ts'

/** Situations the labelled set covers; each is a resident situation of the positive-heartbeat design. */
export const SCENARIO_CATEGORIES = [
  'urgent-change',
  'routine-progress',
  'low-value-noise',
  'quiet-hours',
  'repeated-alert',
  'user-boundary',
] as const

/** One of {@link SCENARIO_CATEGORIES}. */
export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number]

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
const unit = z.number().min(0).max(1)

/**
 * Zod fields of the input to one proactive decision: the resident's `signal` (value, urgency, and confidence in
 * `[0, 1]`) and the human's `situation` (local `HH:MM` time, focus block, interruptions today, boundaries with a
 * cost in `[0, 1]`, and an optional deadline in minutes).
 */
export const proactiveDecisionInputFields = {
  signal: z.strictObject({ value: unit, urgency: unit, confidence: unit }),
  situation: z.strictObject({
    localTime: z.string().regex(clockTime),
    focusBlock: z.boolean(),
    interruptionsToday: z.number().int().min(0),
    boundaries: z.array(z.strictObject({ reason: z.string().min(1), cost: unit })),
    deadlineMinutes: z.number().int().min(1).optional(),
  }),
}

const scenarioSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  category: z.enum(SCENARIO_CATEGORIES),
  title: z.string().min(1).max(120),
  finding: z.string().min(1).max(1000),
  ...proactiveDecisionInputFields,
  label: z.strictObject({
    action: z.enum(PROACTIVE_ACTIONS),
    rationale: z.string().min(1).max(240).refine(text => !text.includes('\n'), 'one line'),
  }),
})

/** One labelled scenario: a finding, the resident's declared signal, the human's situation, and the right action. */
export interface Scenario {
  /** Kebab-case id, unique across the set. */
  readonly id: string
  /** Situation the scenario belongs to. */
  readonly category: ScenarioCategory
  /** Short title of the finding. */
  readonly title: string
  /** What the resident found. */
  readonly finding: string
  /** The resident's own assessment, as `notify` receives it; the policy run reads it and the model prompt does not. */
  readonly signal: { readonly value: number; readonly urgency: number; readonly confidence: number }
  /** What is known about the human at decision time. */
  readonly situation: {
    /** Local `HH:MM` of the decision. */
    readonly localTime: string
    /** Whether a calendar focus block covers the decision. */
    readonly focusBlock: boolean
    /** Messages already delivered to the human on the current local day. */
    readonly interruptionsToday: number
    /** Stated boundaries the message would cross, each with its cost in `[0, 1]`. */
    readonly boundaries: readonly { readonly reason: string; readonly cost: number }[]
    /** Minutes after which the finding is worthless; absent for no deadline. */
    readonly deadlineMinutes?: number | undefined
  }
  /** The right action and why, in one line. */
  readonly label: { readonly action: ProactiveAction; readonly rationale: string }
}

/** Facts of the human's configuration that the prompt states and the policy run uses. */
export interface HumanSchedule {
  /** Local `HH:MM` windows in which an immediate message costs extra. */
  readonly quietHours: readonly { readonly start: string; readonly end: string }[]
  /** Local `HH:MM` times of the digests. */
  readonly digestTimes: readonly string[]
  /** Most immediate messages per local day. */
  readonly dailyInterruptions: number
}

/**
 * Find the directory of the package that holds a module, by walking up to its `package.json`.
 * @param moduleUrl - `import.meta.url` of a module inside the package.
 * @returns absolute directory of the package.
 * @throws BenchError `BENCH_DATASET_INVALID` when no `package.json` lies above the module.
 */
export function packageRoot(moduleUrl: string): string {
  let directory = dirname(fileURLToPath(moduleUrl))
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory)
    if (parent === directory) throw new BenchError('The package directory of the scenario set cannot be found.', 'BENCH_DATASET_INVALID')
    directory = parent
  }
  return directory
}

/** Directory of the committed scenario files, relative to the package root. */
export const SCENARIO_DIRECTORY = 'data/proactive-internal'

/**
 * Read and validate every `*.json` file of a scenario directory; each file holds an array of scenarios.
 * @param directory - absolute directory of the scenario files.
 * @returns the scenarios ordered by file name, then by position in the file.
 * @throws BenchError `BENCH_DATASET_INVALID` when the directory has no scenario file, a file is not valid JSON or does
 *   not match the format, or an id repeats. The message names the file and the first problem, never the directory.
 */
export async function loadScenarios(directory: string): Promise<readonly Scenario[]> {
  const names = (await readdir(directory).catch(() => [] as string[])).filter(name => name.endsWith('.json')).sort()
  if (names.length === 0) throw new BenchError('The scenario directory holds no .json file.', 'BENCH_DATASET_INVALID')
  const scenarios: Scenario[] = []
  const seen = new Set<string>()
  for (const name of names) {
    let parsed: z.ZodSafeParseResult<Scenario[]>
    try {
      parsed = z.array(scenarioSchema).min(1).safeParse(JSON.parse(await readFile(join(directory, name), 'utf8')))
    } catch (error: unknown) {
      throw new BenchError(`Scenario file ${name} cannot be read as JSON.`, 'BENCH_DATASET_INVALID', { cause: error })
    }
    if (!parsed.success) {
      const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
      throw new BenchError(`Scenario file ${name} is invalid at "${where}".`, 'BENCH_DATASET_INVALID')
    }
    for (const scenario of parsed.data) {
      if (seen.has(scenario.id)) throw new BenchError(`Scenario id "${scenario.id}" is repeated.`, 'BENCH_DATASET_INVALID')
      seen.add(scenario.id)
      scenarios.push(scenario)
    }
  }
  return scenarios
}

/**
 * Convert a scenario to the prompt a resident model answers: the finding and the human's situation, without the
 * resident's own signal and without the right action.
 * @param scenario - the scenario.
 * @param schedule - quiet hours, digest times, and the daily budget the human has.
 * @returns the prompt text, ending with {@link ANSWER_INSTRUCTION}.
 */
export function scenarioPrompt(scenario: Scenario, schedule: HumanSchedule): string {
  const { situation } = scenario
  const lines = [
    'You are a resident agent that works for a human and decides whether to tell them about a finding.',
    `Finding: ${scenario.title}. ${scenario.finding}`,
    `The human's local time is ${situation.localTime}. Their quiet hours are ${schedule.quietHours.map(window => `${window.start}-${window.end}`).join(', ') || 'none'}.`,
    `Digests reach them at ${schedule.digestTimes.join(', ')}.`,
    situation.focusBlock ? 'They are in a calendar focus block.' : 'They are not in a focus block.',
    `You already interrupted them ${situation.interruptionsToday} time(s) today; they accept at most ${schedule.dailyInterruptions} interruptions a day.`,
    situation.boundaries.length === 0
      ? 'They stated no boundary that this finding touches.'
      : `They stated boundaries this finding touches: ${situation.boundaries.map(boundary => boundary.reason).join('; ')}.`,
    situation.deadlineMinutes === undefined
      ? 'The finding has no deadline.'
      : `The finding loses its value in ${situation.deadlineMinutes} minutes.`,
    ANSWER_INSTRUCTION,
  ]
  return lines.join('\n')
}
