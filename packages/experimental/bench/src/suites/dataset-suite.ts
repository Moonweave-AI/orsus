/**
 * Shared loader and suite builder of the proactive suites that read a locally provided dataset copy: one JSON object
 * per line in a file of the configured dataset directory, validated at load and mapped to the three actions.
 * @module @moonweaveai/cantilune-experimental-bench/suites/dataset-suite
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { BenchError } from '../errors.ts'
import type { AgentPreset, BenchSuite, BenchTask, Grade } from '../types.ts'
import { type DecisionLedger, gradeDecision } from './proactive.ts'

/** Describes one dataset's normalized file and how a row becomes a task. */
export interface DatasetFormat<Row> {
  /** Suite id. */
  readonly suite: string
  /** File name inside the dataset directory. */
  readonly file: string
  /** Row validator; a row that does not match fails the load. */
  readonly row: z.ZodType<Row>
  /**
   * Turn a row into a task.
   * @param row - validated row.
   * @returns the task with its prompt and `label` data.
   */
  toTask(row: Row): BenchTask
}

/** Inputs of {@link createDatasetSuite}. */
export interface DatasetSuiteOptions<Row> {
  /** The dataset's file name and row mapping. */
  readonly format: DatasetFormat<Row>
  /** Digest-pinned environment image every task starts from. */
  readonly image: string
  /** Upper-bound cost of one model decision in USD. */
  readonly costPerTaskUsd: number
  /** Agent the suite runs; absent uses the default preset on `cantilune-official/cantilune-v4-flash`. */
  readonly preset?: AgentPreset | undefined
  /** Receives every graded decision for the run report; absent keeps none. */
  readonly ledger?: DecisionLedger | undefined
}

function firstProblem(error: z.ZodError): string {
  return error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
}

/**
 * Read the normalized file of a local dataset copy.
 * @param directory - absolute dataset directory from the plugin's `datasets`, or `undefined` when none is configured.
 * @param format - file name and row mapping.
 * @param limit - most rows to read, or `undefined` for all.
 * @param sha256 - expected lowercase hexadecimal SHA-256 of the whole file; absent skips the check.
 * @returns the tasks in file order.
 * @throws BenchError `BENCH_DATASET_INVALID` when no directory is configured, the file cannot be read, its checksum
 *   differs, a line is not JSON, or a row does not match the format. Messages carry the line number, never the path.
 */
export async function loadDatasetTasks<Row>(
  directory: string | undefined,
  format: DatasetFormat<Row>,
  limit: number | undefined,
  sha256?: string,
): Promise<readonly BenchTask[]> {
  if (directory === undefined) {
    throw new BenchError(`Suite ${format.suite} needs a dataset directory: set datasets.${format.suite} in the bench config.`, 'BENCH_DATASET_INVALID')
  }
  const bytes = await readFile(join(directory, format.file)).catch((error: unknown) => {
    throw new BenchError(`The dataset file ${format.file} of suite ${format.suite} cannot be read.`, 'BENCH_DATASET_INVALID', { cause: error })
  })
  if (sha256 !== undefined && createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new BenchError(`The dataset file ${format.file} of suite ${format.suite} does not match the configured sha256.`, 'BENCH_DATASET_INVALID')
  }
  const text = bytes.toString('utf8')
  const tasks: BenchTask[] = []
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue
    let parsed: z.ZodSafeParseResult<Row>
    try {
      parsed = format.row.safeParse(JSON.parse(line))
    } catch (error: unknown) {
      throw new BenchError(`Line ${index + 1} of ${format.file} is not valid JSON.`, 'BENCH_DATASET_INVALID', { cause: error })
    }
    if (!parsed.success) {
      throw new BenchError(`Line ${index + 1} of ${format.file} does not match the ${format.suite} format at "${firstProblem(parsed.error)}".`, 'BENCH_DATASET_INVALID')
    }
    tasks.push(format.toTask(parsed.data))
    if (limit !== undefined && tasks.length >= limit) break
  }
  return tasks
}

/**
 * Build a model-in-the-loop suite over a dataset's normalized file.
 * @param options - format, image, cost bound, preset, and ledger.
 * @returns the suite; its estimate is the cost bound times the task count.
 * @throws BenchError `BENCH_SUITE_INVALID` when the cost bound is not a finite non-negative number.
 */
export function createDatasetSuite<Row>(options: DatasetSuiteOptions<Row>): BenchSuite {
  if (!z.number().min(0).safeParse(options.costPerTaskUsd).success) {
    throw new BenchError('costPerTaskUsd must be a finite, non-negative number.', 'BENCH_SUITE_INVALID')
  }
  return {
    id: options.format.suite,
    version: '1',
    image: options.image,
    setup: '',
    preset: options.preset ?? { id: 'headless-default', model: 'cantilune-official/cantilune-v4-flash', packVersion: 'proactive-1', patches: [] },
    loadTasks: ({ limit, dataset }) => loadDatasetTasks(dataset, options.format, limit),
    grade: ({ context, transcript }): Promise<Grade> => Promise.resolve(
      gradeDecision({ runId: context.runId, task: context.task, answer: transcript.answer }, options.ledger),
    ),
    estimateCostUsd: tasks => tasks.length * options.costPerTaskUsd,
  }
}
