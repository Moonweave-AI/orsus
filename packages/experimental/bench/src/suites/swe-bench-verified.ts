/**
 * Suite `swe-bench-verified`: repository issues the agent resolves by editing code; a task passes when its test
 * commands succeed. Reads `swe-bench-verified.jsonl` from the directory `datasets.swe-bench-verified` names,
 * one JSON object per line (`id`, `repo`, `workdir`, `issue`, `tests`). `workdir` is the repository checkout
 * inside the image at the base commit; `tests` are the shell commands that run the fail-to-pass and pass-to-
 * pass tests of the issue. License: MIT for the benchmark code; each source repository keeps its own license.
 * No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/swe-bench-verified
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  repo: z.string().min(1),
  workdir: z.string().startsWith('/'),
  issue: z.string().min(1),
  tests: z.array(z.string().min(1)).min(1),
})

/** One normalized SWE-bench Verified row. */
export type SweBenchVerifiedRow = z.infer<typeof row>

/** Loader and grader of the SWE-bench Verified suite. */
export const sweBenchVerifiedFormat: BenchmarkFormat<SweBenchVerifiedRow> = {
  suite: 'swe-bench-verified',
  version: '1',
  file: 'swe-bench-verified.jsonl',
  row,
  dataset: { name: 'SWE-bench Verified', license: 'MIT for the benchmark code; each source repository keeps its own license', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'a checkout of every task repository and its test dependencies' }],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.5,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [
      `Repository ${item.repo} is checked out in ${item.workdir}. Resolve this issue by editing the code there; do not edit the tests.`,
      item.issue,
    ].join('\n\n'),
    data: checkData(item.tests, item.workdir),
  }),
  grade: gradeCheckTask,
}

/** The SWE-bench Verified suite factory; the plugin builds it from `datasets.swe-bench-verified` and `suiteOptions.swe-bench-verified`. */
export default benchmarkFactory(sweBenchVerifiedFormat)
