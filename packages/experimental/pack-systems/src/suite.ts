/**
 * Evaluation suite of the systems pack, loaded synchronously from `eval/manifest.json` (zero module-scope await)
 * with deterministic keyless grading covering SWE-bench Verified style patch checks, IaC plan correctness checks,
 * and OTel trace incident analysis.
 * @module @moonweaveai/cantilune-experimental-pack-systems/suite
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { BenchTask, PackSuite } from '@moonweaveai/cantilune-experimental-bench'
import { PackSystemsError } from './errors.ts'
import { gradeSystemsTask } from './eval/grader.ts'

export { applyUnifiedDiff, gradeSystemsTask, type PatchApplyResult, type SystemsEvalTaskKind } from './eval/grader.ts'

const MANIFEST_SCHEMA = z.strictObject({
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

const MANIFEST_URL = new URL('../eval/manifest.json', import.meta.url)
const EVAL_DIR_URL = new URL('../eval/', import.meta.url)

function loadSuiteSync(manifestUrl: URL, evalDirUrl: URL): PackSuite {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(fileURLToPath(manifestUrl), 'utf8'))
  } catch (error: unknown) {
    throw new PackSystemsError('Systems pack eval/manifest.json cannot be read or parsed.', 'SYSTEMS_EVAL_INVALID', { cause: error })
  }
  const parsed = MANIFEST_SCHEMA.safeParse(parsedJson)
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.map(String).join('.') ?? 'root'
    throw new PackSystemsError(`Systems pack eval/manifest.json is invalid at "${where}".`, 'SYSTEMS_EVAL_INVALID')
  }
  const manifest = parsed.data
  const tasksUrl = new URL(manifest.tasks, manifestUrl)
  if (!tasksUrl.href.startsWith(evalDirUrl.href)) {
    throw new PackSystemsError('Systems pack eval/manifest.json tasks path escapes eval directory.', 'SYSTEMS_EVAL_INVALID')
  }
  return {
    id: manifest.suite,
    version: manifest.version,
    image: manifest.image,
    setup: manifest.setup,
    preset: manifest.preset,
    thresholds: manifest.thresholds,
    loadTasks: async ({ limit }): Promise<readonly BenchTask[]> => {
      const raw: unknown = JSON.parse(await readFile(fileURLToPath(tasksUrl), 'utf8'))
      if (!Array.isArray(raw)) {
        throw new PackSystemsError('Systems pack eval tasks file must hold a JSON array.', 'SYSTEMS_EVAL_INVALID')
      }
      const typed = raw as BenchTask[]
      return limit === undefined ? typed : typed.slice(0, limit)
    },
    grade: input => gradeSystemsTask(input, evalDirUrl),
    estimateCostUsd: tasks => tasks.length * manifest.costPerTaskUsd,
  }
}

/** The systems pack evaluation suite: tasks and thresholds from `eval/`, graded deterministically without API keys. */
const suite: PackSuite = loadSuiteSync(MANIFEST_URL, EVAL_DIR_URL)

export default suite
