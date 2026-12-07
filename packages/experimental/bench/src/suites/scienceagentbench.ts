/**
 * Suite `scienceagentbench`: data-driven science tasks solved by a program; a task passes when its evaluation
 * script succeeds. Reads `scienceagentbench.jsonl` from the directory `datasets.scienceagentbench` names, one
 * JSON object per line (`id`, `discipline`, `instruction`, `evaluation`). `evaluation` checks the output of the
 * program of the agent against the success criteria of the task. License: CC-BY-4.0 for the tasks as stated by
 * the dataset card. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/scienceagentbench
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  discipline: z.string().min(1),
  instruction: z.string().min(1),
  evaluation: z.string().min(1),
})

/** One normalized ScienceAgentBench row. */
export type ScienceAgentBenchRow = z.infer<typeof row>

/** Loader and grader of the ScienceAgentBench suite. */
export const scienceAgentBenchFormat: BenchmarkFormat<ScienceAgentBenchRow> = {
  suite: 'scienceagentbench',
  version: '1',
  file: 'scienceagentbench.jsonl',
  row,
  dataset: { name: 'ScienceAgentBench', license: 'CC-BY-4.0 for the tasks as stated by the dataset card', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'the task datasets and evaluation scripts' }],
  defaultSubsetSize: 10,
  defaultCostPerTaskUsd: 0.4,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: `Discipline: ${item.discipline}. Write and run a program that does the following, leaving its output in the workspace. ${item.instruction}`,
    data: checkData([item.evaluation]),
  }),
  grade: gradeCheckTask,
}

/** The ScienceAgentBench suite factory; the plugin builds it from `datasets.scienceagentbench` and `suiteOptions.scienceagentbench`. */
export default benchmarkFactory(scienceAgentBenchFormat)
