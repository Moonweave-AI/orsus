/**
 * Suite `sciagentarena`: open scientific questions; a task passes when the final answer states every key point.
 * Reads `sciagentarena.jsonl` from the directory `datasets.sciagentarena` names, one JSON object per line
 * (`id`, `field`, `question`, `points`). The loader was written without a copy of the release, so the row
 * format is the normalized export the owner produces. License: not verified here; the owner records it before
 * the first download. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/sciagentarena
 */

import { z } from 'zod'
import { benchmarkFactory, gradeKeyPointTask, pointsData, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  field: z.string().min(1),
  question: z.string().min(1),
  points: z.array(z.string().min(1)).min(1),
})

/** One normalized SciAgentArena row. */
export type SciAgentArenaRow = z.infer<typeof row>

/** Loader and grader of the SciAgentArena suite. */
export const sciAgentArenaFormat: BenchmarkFormat<SciAgentArenaRow> = {
  suite: 'sciagentarena',
  version: '1',
  file: 'sciagentarena.jsonl',
  row,
  dataset: { name: 'SciAgentArena', license: 'not verified here; the owner records it before the first download', licenseVerified: false },
  requirements: [],
  defaultSubsetSize: 10,
  defaultCostPerTaskUsd: 0.2,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: `Field: ${item.field}. ${item.question}`,
    data: pointsData(item.points),
  }),
  grade: input => gradeKeyPointTask(input),
}

/** The SciAgentArena suite factory; the plugin builds it from `datasets.sciagentarena` and `suiteOptions.sciagentarena`. */
export default benchmarkFactory(sciAgentArenaFormat)
