/**
 * Evaluation suite of the design pack, loaded by `bench` from `eval/manifest.json` and graded deterministically
 * against the anchored design rubric, W3C DTCG token validity, WCAG/APCA contrast, and SVG hygiene checks.
 * @module @moonweaveai/cantilune-experimental-pack-design/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  BenchError,
  loadPackSuite,
  type BenchTask,
  type Grade,
  type GradeInput,
  type PackSuite,
} from '@moonweaveai/cantilune-experimental-bench'
import { z } from 'zod'
import { gradeDesignAnswer } from './rubric.ts'

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)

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

/**
 * Deterministic keyless grader for one finished design pack evaluation task.
 * @param input - task context and agent transcript.
 * @returns passing verdict and score in `[0, 1]`.
 */
export function gradeDesignTask(input: Pick<GradeInput, 'context' | 'transcript'>): Promise<Grade> {
  const report = gradeDesignAnswer(input.context.task, input.transcript.answer)
  return Promise.resolve({ passed: report.passed, score: report.score })
}

/**
 * Load the design pack suite asynchronously via `bench`'s {@link loadPackSuite}.
 * @param manifest - optional override URL for `eval/manifest.json`.
 * @returns the loaded {@link PackSuite}.
 */
export function loadDesignPackSuite(manifest: URL = MANIFEST_URL): Promise<PackSuite> {
  return loadPackSuite({ manifest, grade: gradeDesignTask })
}

function loadDesignPackSuiteSync(manifestUrl: URL): PackSuite {
  let rawText: string
  try {
    rawText = readFileSync(fileURLToPath(manifestUrl), 'utf8')
  } catch (error: unknown) {
    throw new BenchError('Pack evaluation is invalid: the manifest cannot be read.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  let rawJson: unknown
  try {
    rawJson = JSON.parse(rawText)
  } catch (error: unknown) {
    throw new BenchError('Pack evaluation is invalid: the manifest is not valid JSON.', 'BENCH_SUITE_INVALID', { cause: error })
  }
  const parsed = manifestSchema.safeParse(rawJson)
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    throw new BenchError(`Pack evaluation is invalid: manifest field "${where}" is missing or has the wrong type or range.`, 'BENCH_SUITE_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, manifestUrl)
  if (!tasksUrl.href.startsWith(new URL('.', manifestUrl).href)) {
    throw new BenchError('Pack evaluation is invalid: tasks must name a file inside the manifest directory.', 'BENCH_SUITE_INVALID')
  }
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      let text: string
      try {
        text = await readFile(fileURLToPath(tasksUrl), 'utf8')
      } catch (error: unknown) {
        throw new BenchError('Pack evaluation is invalid: the tasks file cannot be read.', 'BENCH_SUITE_INVALID', { cause: error })
      }
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch (error: unknown) {
        throw new BenchError('Pack evaluation is invalid: the tasks file is not valid JSON.', 'BENCH_SUITE_INVALID', { cause: error })
      }
      if (!Array.isArray(data)) {
        throw new BenchError('Pack evaluation is invalid: the tasks file must hold a JSON array of tasks.', 'BENCH_SUITE_INVALID')
      }
      const typed = data as BenchTask[]
      return limit === undefined ? typed : typed.slice(0, limit)
    },
    grade: gradeDesignTask,
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The design pack evaluation suite: tasks and thresholds from `eval/`, graded deterministically without an LLM key. */
const suite: PackSuite = loadDesignPackSuiteSync(MANIFEST_URL)

export default suite
