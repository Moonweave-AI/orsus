/**
 * Pack evaluator contract: a domain pack declares its evaluation in `eval/manifest.json` (suite id, tasks file,
 * thresholds, cost estimate) and a grader in code; {@link loadPackSuite} turns that into a {@link BenchSuite}, and
 * {@link evaluatePack} runs it through `ctx.bench` and checks the thresholds.
 * @module @moonweaveai/cantilune-experimental-bench/pack
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { BenchError } from './errors.ts'
import type { AgentPreset, BenchRunRecord, BenchService, BenchSuite, BenchTask, Grade, GradeInput } from './types.ts'

/** Limits a pack's run must satisfy to count as a passing evaluation. */
export interface PackThresholds {
  /** Smallest accepted pass rate of the run, between 0 and 1. */
  readonly minPassRate: number
  /** Largest accepted cost of the run in USD. */
  readonly maxCostUsd: number
}

/** Content of a pack's `eval/manifest.json`. */
export interface PackEvalManifest {
  /** Suite id, lowercase kebab-case. */
  readonly suite: string
  /** Version of the task set and grader; a change makes results incomparable with earlier ones. */
  readonly version: string
  /** Digest-pinned environment image every task starts from. */
  readonly image: string
  /** Shell script run in the environment before the agent; empty for none. */
  readonly setup: string
  /** Agent the evaluation runs its tasks with. */
  readonly preset: AgentPreset
  /** Tasks file, a relative path inside the directory of the manifest. */
  readonly tasks: string
  /** Limits the run must satisfy. */
  readonly thresholds: PackThresholds
  /** Upper-bound cost of one task in USD; the cost estimate is this value times the task count. */
  readonly costPerTaskUsd: number
}

/** A suite that also carries the thresholds its pack declares. */
export interface PackSuite extends BenchSuite {
  /** Limits the run must satisfy. */
  readonly thresholds: PackThresholds
}

/** Verdict of {@link checkThresholds}. */
export interface PackVerdict {
  /** Whether every threshold holds. */
  readonly passed: boolean
  /** One sentence per violated threshold; empty when `passed`. */
  readonly failures: readonly string[]
}

/** A finished evaluation: the stored run and its verdict. */
export interface PackEvaluation {
  /** Stored run record. */
  readonly run: BenchRunRecord
  /** Threshold verdict of the run. */
  readonly verdict: PackVerdict
}

const manifestSchema = z.strictObject({
  suite: z.string().min(1),
  version: z.string().min(1),
  image: z.string().min(1),
  setup: z.string(),
  preset: z.strictObject({
    id: z.string().min(1),
    model: z.string().min(1),
    packVersion: z.string().min(1),
    patches: z.array(z.string().min(1)),
  }),
  tasks: z.string().min(1),
  thresholds: z.strictObject({
    minPassRate: z.number().min(0).max(1),
    maxCostUsd: z.number().min(0),
  }),
  costPerTaskUsd: z.number().min(0),
})

function invalidPack(message: string, cause?: unknown): BenchError {
  return new BenchError(`Pack evaluation is invalid: ${message}`, 'BENCH_SUITE_INVALID', cause === undefined ? undefined : { cause })
}

/**
 * Grader that passes a task when the trimmed answer equals the task's `expected` data value.
 * @param input - the task context and the transcript.
 * @returns a passing grade with score 1 on a match, a failing grade with score 0 otherwise.
 */
export function exactAnswerGrade(input: {
  readonly context: { readonly task: Pick<BenchTask, 'data'> }
  readonly transcript: Pick<GradeInput['transcript'], 'answer'>
}): Promise<Grade> {
  const passed = input.transcript.answer.trim() === input.context.task.data?.['expected']
  return Promise.resolve({ passed, score: passed ? 1 : 0 })
}

/**
 * Build a suite from a pack's evaluation manifest.
 * @param options - manifest location and the grader code.
 * @param options.manifest - `file:` URL of `eval/manifest.json`; its tasks file resolves inside the same directory.
 * @param options.grade - grader of one finished task.
 * @returns the suite with the manifest's thresholds; tasks load from the tasks file when a run starts.
 * @throws BenchError `BENCH_SUITE_INVALID` when the manifest cannot be read, is not valid JSON, has unknown or
 *   misshaped fields, or names a tasks file outside its directory.
 */
export async function loadPackSuite(options: {
  readonly manifest: URL
  readonly grade: BenchSuite['grade']
}): Promise<PackSuite> {
  const parsed = manifestSchema.safeParse(await readJson(options.manifest, 'manifest'))
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    throw invalidPack(`manifest field "${where}" is missing or has the wrong type or range.`)
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, options.manifest)
  if (!tasksUrl.href.startsWith(new URL('.', options.manifest).href)) {
    throw invalidPack('tasks must name a file inside the manifest directory.')
  }
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      const tasks = await readJson(tasksUrl, 'tasks file')
      if (!Array.isArray(tasks)) throw invalidPack('the tasks file must hold a JSON array of tasks.')
      const typed = tasks as BenchTask[]
      return limit === undefined ? typed : typed.slice(0, limit)
    },
    grade: options.grade,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

async function readJson(url: URL, label: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(fileURLToPath(url), 'utf8')
  } catch (error: unknown) {
    throw invalidPack(`the ${label} cannot be read.`, error)
  }
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    throw invalidPack(`the ${label} is not valid JSON.`, error)
  }
}

/**
 * Compare a finished run with a pack's thresholds.
 * @param run - stored run record.
 * @param thresholds - limits the run must satisfy.
 * @returns the verdict; a run that did not end `complete` always fails, because its pass rate covers fewer tasks.
 */
export function checkThresholds(run: BenchRunRecord, thresholds: PackThresholds): PackVerdict {
  const failures: string[] = []
  if (run.status !== 'complete') failures.push(`run ended ${run.status}, not complete.`)
  if (run.passRate < thresholds.minPassRate) {
    failures.push(`pass rate ${run.passRate} is below the minimum ${thresholds.minPassRate}.`)
  }
  if (run.costUsd > thresholds.maxCostUsd) {
    failures.push(`cost ${run.costUsd} USD exceeds the maximum ${thresholds.maxCostUsd} USD.`)
  }
  return { passed: failures.length === 0, failures }
}

/**
 * Run a registered pack suite and check its thresholds.
 * @param bench - the `ctx.bench` service that holds the suite and a task runner.
 * @param suite - the pack suite, already registered under its id.
 * @param options - model, pack version, task limit, and cancellation, as in `BenchService.run`.
 * @returns the stored run and the threshold verdict.
 * @throws BenchError every failure of `BenchService.run`, including `BENCH_CAP_EXCEEDED`.
 */
export async function evaluatePack(
  bench: BenchService,
  suite: PackSuite,
  options: Omit<Parameters<BenchService['run']>[0], 'suite'> = {},
): Promise<PackEvaluation> {
  const run = await bench.run({ ...options, suite: suite.id })
  return { run, verdict: checkThresholds(run, suite.thresholds) }
}
