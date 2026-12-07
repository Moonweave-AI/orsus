/**
 * Suite `osworld-verified`: Linux desktop tasks the agent completes through the desktop; a task passes when its
 * checker commands succeed. Reads `osworld-verified.jsonl` from the directory `datasets.osworld-verified`
 * names, one JSON object per line (`id`, `app`, `instruction`, `checks`). Only the Linux tasks are read;
 * `checks` run in the same environment after the agent finishes. License: Apache-2.0 for the benchmark code and
 * task files. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/osworld-verified
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  app: z.string().min(1),
  instruction: z.string().min(1),
  checks: z.array(z.string().min(1)).min(1),
})

/** One normalized OSWorld-Verified row. */
export type OsworldVerifiedRow = z.infer<typeof row>

/** Loader and grader of the OSWorld-Verified suite. */
export const osworldVerifiedFormat: BenchmarkFormat<OsworldVerifiedRow> = {
  suite: 'osworld-verified',
  version: '1',
  file: 'osworld-verified.jsonl',
  row,
  dataset: { name: 'OSWorld-Verified', license: 'Apache-2.0 for the benchmark code and task files', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'a Linux desktop with the benchmark applications and checker tools' }],
  defaultSubsetSize: 8,
  defaultCostPerTaskUsd: 0.4,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: `Using the desktop application ${item.app}, do this: ${item.instruction}`,
    data: checkData(item.checks),
  }),
  grade: gradeCheckTask,
}

/** The OSWorld-Verified suite factory; the plugin builds it from `datasets.osworld-verified` and `suiteOptions.osworld-verified`. */
export default benchmarkFactory(osworldVerifiedFormat)
