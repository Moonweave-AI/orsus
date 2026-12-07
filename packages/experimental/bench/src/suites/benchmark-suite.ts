/**
 * Shared builder of the external-benchmark suites. A suite module declares its dataset's normalized file and row
 * format, its requirements, its default subset size and cost bound, how a row becomes a task, and how a finished task
 * is graded; this module adds the pinned-dataset checks, the subset limit, the cost estimate, and the factory the
 * plugin calls with the owner's `suiteOptions`. No dataset ships with the package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/benchmark-suite
 */

import { z } from 'zod'
import { BenchError } from '../errors.ts'
import { checkRequirements, type BenchSuiteFactory, type SuiteFactoryInput, type SuiteRequirement } from '../suite-options.ts'
import type { BenchSuite, BenchTask, Grade, GradeInput } from '../types.ts'
import { loadDatasetTasks, type DatasetFormat } from './dataset-suite.ts'
import { PROACTIVE_IMAGE } from './proactive-suite.ts'

/** Where a dataset comes from and under which terms; the package never carries the data. */
export interface DatasetInfo {
  /** Benchmark name as its maintainers write it. */
  readonly name: string
  /** License of the dataset as recorded when the loader was written. */
  readonly license: string
  /** Whether the license was checked against the maintainers' release; `false` means the owner confirms it before download. */
  readonly licenseVerified: boolean
}

/** Facts the grader needs beyond the finished task. */
export interface GradeSettings {
  /** Milliseconds one grading command may run. */
  readonly checkTimeoutMs: number
}

/** Description of one benchmark's loader and grader. */
export interface BenchmarkFormat<Row> {
  /** Suite id, lowercase kebab-case. */
  readonly suite: string
  /** Version of the row format, prompts, and grader; the dataset pin is appended to it. */
  readonly version: string
  /** Name of the normalized JSON Lines file inside the dataset directory. */
  readonly file: string
  /** Row validator; a row that does not match fails the load. */
  readonly row: z.ZodType<Row>
  /** Dataset source and license. */
  readonly dataset: DatasetInfo
  /** What the owner must supply beyond the dataset copy. */
  readonly requirements: readonly SuiteRequirement[]
  /** Most tasks a run loads when `suiteOptions` sets no `subsetSize`. */
  readonly defaultSubsetSize: number
  /** Upper-bound cost of one task in USD when `suiteOptions` sets no `costPerTaskUsd`. */
  readonly defaultCostPerTaskUsd: number
  /** Shell script run in the environment before the agent. */
  readonly setup: string
  /**
   * Turn a row into a task.
   * @param row - validated row.
   * @returns the task with its prompt and grader data.
   */
  toTask(row: Row): BenchTask
  /**
   * Grade one finished task.
   * @param input - context and transcript.
   * @param settings - grading limits.
   * @returns the verdict.
   */
  grade(input: GradeInput, settings: GradeSettings): Promise<Grade>
}

/** Data key that holds the accepted answers of a task as a JSON array of strings. */
export const ACCEPT_KEY = 'accept'

/** Data key that holds the grading commands of a task as a JSON array of shell command strings. */
export const CHECKS_KEY = 'checks'

/** Data key that holds the working directory of the grading commands. */
export const WORKDIR_KEY = 'workdir'

/** Data key that holds the key points of a task as a JSON array of strings. */
export const POINTS_KEY = 'points'

/** Data key that holds the weighted grading commands of a task as a JSON array of `{ command, weight }`. */
export const LEAVES_KEY = 'leaves'

/** Data key that holds the score a weighted task needs to pass. */
export const PASS_SCORE_KEY = 'passScore'

/** Task id as the service accepts it: no whitespace and no `|`. */
export const taskId = z.string().regex(/^[^\s|]+$/u)

/** Instruction that ends the prompts of the answer-graded suites. */
export const FINAL_ANSWER_INSTRUCTION = 'Finish with one line that reads "Final answer: " followed by your answer and nothing else.'

const stringList = z.array(z.string())

function listOf(value: string | undefined, key: string): readonly string[] {
  const parsed = stringList.safeParse(JSON.parse(value ?? 'null'))
  if (!parsed.success) throw new BenchError(`Task data "${key}" must be a JSON array of strings.`, 'BENCH_SUITE_INVALID')
  return parsed.data
}

/**
 * Build the task data of an answer-graded task.
 * @param accept - answers that count as right.
 * @returns data for {@link gradeAnswerTask}.
 */
export function answerData(accept: readonly string[]): Record<string, string> {
  return { [ACCEPT_KEY]: JSON.stringify(accept) }
}

/**
 * Build the task data of a task graded by commands in its environment.
 * @param checks - shell commands that must all exit with code 0.
 * @param workdir - directory the commands run in; absent uses the workspace.
 * @returns data for {@link gradeCheckTask}.
 */
export function checkData(checks: readonly string[], workdir?: string): Record<string, string> {
  return { [CHECKS_KEY]: JSON.stringify(checks), ...(workdir === undefined ? {} : { [WORKDIR_KEY]: workdir }) }
}

/**
 * Lower-case, remove punctuation and articles, and collapse spaces, as most benchmarks' answer matchers do.
 * @param text - answer text.
 * @returns the normalized text.
 */
export function normalizeAnswer(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\b(?:a|an|the)\b/gu, ' ').replace(/\s+/gu, ' ').trim()
}

/**
 * Read the answer a task asked for.
 * @param answer - the agent's final text.
 * @returns the text after the last `Final answer:` marker, or the whole trimmed text without one.
 */
export function finalAnswer(answer: string): string {
  const marks = [...answer.matchAll(/^\s*final answer:\s*(.*)$/gimu)]
  return (marks.at(-1)?.[1] ?? answer).trim()
}

/**
 * Token-overlap F1 of two normalized answers.
 * @param predicted - normalized prediction.
 * @param expected - normalized reference.
 * @returns 0 to 1; both empty is 1.
 */
export function tokenF1(predicted: string, expected: string): number {
  const left = predicted === '' ? [] : predicted.split(' ')
  const right = expected === '' ? [] : expected.split(' ')
  if (left.length === 0 && right.length === 0) return 1
  const counts = new Map<string, number>()
  for (const token of right) counts.set(token, (counts.get(token) ?? 0) + 1)
  let shared = 0
  for (const token of left) {
    const remaining = counts.get(token) ?? 0
    if (remaining > 0) {
      shared += 1
      counts.set(token, remaining - 1)
    }
  }
  if (shared === 0) return 0
  const precision = shared / left.length
  const recall = shared / right.length
  return (2 * precision * recall) / (precision + recall)
}

/** Inputs of {@link gradeAnswerTask}. */
export interface AnswerGradeOptions {
  /** Smallest token F1 that counts as right; 1 asks for an exact normalized match. */
  readonly minF1: number
}

/**
 * Grade an answer against the task's accepted answers.
 * @param input - context and transcript.
 * @param options - matching strictness.
 * @returns the best score over the accepted answers; passes when it reaches `minF1`.
 */
export function gradeAnswerTask(input: GradeInput, options: AnswerGradeOptions): Promise<Grade> {
  const accepted = listOf(input.context.task.data?.[ACCEPT_KEY], ACCEPT_KEY).map(normalizeAnswer)
  const given = normalizeAnswer(finalAnswer(input.transcript.answer))
  const best = Math.max(0, ...accepted.map(expected => (options.minF1 >= 1 ? Number(expected === given) : tokenF1(given, expected))))
  return Promise.resolve({ passed: best >= options.minF1, score: best })
}

/**
 * Grade a task by running its commands in its environment.
 * @param input - context and transcript.
 * @param settings - command time limit.
 * @returns the share of commands that exited with code 0 as the score; passes when every command did.
 */
export async function gradeCheckTask(input: GradeInput, settings: GradeSettings): Promise<Grade> {
  const checks = listOf(input.context.task.data?.[CHECKS_KEY], CHECKS_KEY)
  const cwd = input.context.task.data?.[WORKDIR_KEY]
  let ok = 0
  for (const command of checks) {
    const result = await input.context.exec({ argv: ['sh', '-c', command], cwd, timeoutMs: settings.checkTimeoutMs })
    if (result.exitCode === 0) ok += 1
  }
  return { passed: checks.length > 0 && ok === checks.length, score: checks.length === 0 ? 0 : ok / checks.length }
}

/**
 * Build the task data of a task graded by key points.
 * @param points - statements the answer must each contain.
 * @returns data for {@link gradeKeyPointTask}.
 */
export function pointsData(points: readonly string[]): Record<string, string> {
  return { [POINTS_KEY]: JSON.stringify(points) }
}

/**
 * Grade an answer by the key points it contains.
 * @param input - context and transcript.
 * @returns the share of key points whose normalized text occurs in the normalized answer; passes when all do.
 */
export function gradeKeyPointTask(input: GradeInput): Promise<Grade> {
  const points = listOf(input.context.task.data?.[POINTS_KEY], POINTS_KEY).map(normalizeAnswer)
  const given = ` ${normalizeAnswer(input.transcript.answer)} `
  const found = points.filter(point => given.includes(` ${point} `)).length
  return Promise.resolve({ passed: points.length > 0 && found === points.length, score: points.length === 0 ? 0 : found / points.length })
}

const leaves = z.array(z.strictObject({ command: z.string().min(1), weight: z.number().positive() }))

/**
 * Build the task data of a task graded by weighted commands.
 * @param graded - commands with weights.
 * @param passScore - weighted share, 0 to 1, a passing task reaches.
 * @returns data for {@link gradeLeafTask}.
 */
export function leafData(
  graded: readonly { readonly command: string; readonly weight: number }[],
  passScore: number,
): Record<string, string> {
  return { [LEAVES_KEY]: JSON.stringify(graded), [PASS_SCORE_KEY]: String(passScore) }
}

/**
 * Grade a task by weighted commands, as a rubric of leaf requirements.
 * @param input - context and transcript.
 * @param settings - command time limit.
 * @returns the weighted share of commands that exited with code 0; passes at the task's pass score.
 */
export async function gradeLeafTask(input: GradeInput, settings: GradeSettings): Promise<Grade> {
  const data = input.context.task.data
  const graded = leaves.parse(JSON.parse(data?.[LEAVES_KEY] ?? '[]'))
  const passScore = Number(data?.[PASS_SCORE_KEY])
  let earned = 0
  for (const leaf of graded) {
    const result = await input.context.exec({ argv: ['sh', '-c', leaf.command], timeoutMs: settings.checkTimeoutMs })
    if (result.exitCode === 0) earned += leaf.weight
  }
  const total = graded.reduce((sum, leaf) => sum + leaf.weight, 0)
  const score = total === 0 ? 0 : earned / total
  return { passed: total > 0 && score >= passScore, score }
}

/**
 * Quote text as one POSIX shell word.
 * @param text - any text.
 * @returns the text in single quotes, with embedded quotes escaped.
 */
export function shellQuote(text: string): string {
  return `'${text.replaceAll('\'', String.raw`'\''`)}'`
}

/**
 * Build the suite of a benchmark for the owner's configuration.
 * @param format - the benchmark's loader and grader.
 * @param input - validated options and dataset directory.
 * @returns the suite; its version carries the dataset pin, so a new revision makes results incomparable.
 * @throws BenchError `BENCH_DATASET_INVALID` when no dataset directory is configured or neither `revision` nor
 *   `sha256` is set; `BENCH_REQUIREMENT_MISSING` when a requirement or option is unusable.
 */
export function createBenchmarkSuite<Row>(format: BenchmarkFormat<Row>, input: SuiteFactoryInput): BenchSuite {
  const { options, dataset } = input
  if (dataset === undefined) {
    throw new BenchError(`Suite ${format.suite} needs a dataset directory: set datasets.${format.suite} in the bench config.`, 'BENCH_DATASET_INVALID')
  }
  const pin = options.revision ?? options.sha256?.slice(0, 12)
  if (pin === undefined) {
    throw new BenchError(`Suite ${format.suite} needs a pinned dataset: set suiteOptions.${format.suite}.revision or sha256.`, 'BENCH_DATASET_INVALID')
  }
  checkRequirements(format.suite, format.requirements, options)
  const rows: DatasetFormat<Row> = { suite: format.suite, file: format.file, row: format.row, toTask: item => format.toTask(item) }
  const subset = options.subsetSize ?? format.defaultSubsetSize
  const cost = options.costPerTaskUsd ?? format.defaultCostPerTaskUsd
  const settings: GradeSettings = { checkTimeoutMs: options.checkTimeoutSeconds * 1000 }
  return {
    id: format.suite,
    version: `${format.version}@${pin}`,
    image: options.image ?? PROACTIVE_IMAGE,
    setup: format.setup,
    preset: { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: `${format.suite}-1`, patches: [] },
    loadTasks: ({ limit }) => loadDatasetTasks(dataset, rows, Math.min(limit ?? subset, subset), options.sha256),
    grade: grading => format.grade(grading, settings),
    estimateCostUsd: tasks => tasks.length * cost,
  }
}

/**
 * Wrap a benchmark format as the default export of a suite module.
 * @param format - the benchmark's loader and grader.
 * @returns the factory the plugin calls with `suiteOptions` and the dataset directory.
 */
export function benchmarkFactory<Row>(format: BenchmarkFormat<Row>): BenchSuiteFactory {
  return { id: format.suite, create: input => createBenchmarkSuite(format, input) }
}

/**
 * Check that the default cost of a set of formats fits a monthly cap.
 * @param formats - formats whose default subset and cost are summed.
 * @returns total USD of one baseline over every format at its defaults.
 */
export function baselineEstimateUsd(
  formats: readonly { readonly defaultSubsetSize: number; readonly defaultCostPerTaskUsd: number }[],
): number {
  return formats.reduce((sum, format) => sum + format.defaultSubsetSize * format.defaultCostPerTaskUsd, 0)
}
