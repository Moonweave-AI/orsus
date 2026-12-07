/**
 * Suite `paperbench`: research papers the agent re-implements; a task scores the weighted share of its leaf
 * requirement checks. Reads `paperbench.jsonl` from the directory `datasets.paperbench` names, one JSON object
 * per line (`id`, `paper`, `brief`, `leaves`, `passScore`). Each leaf is a shell command that exits 0 when one
 * rubric requirement holds in the submission; only the code-development part is graded. License: MIT for the
 * benchmark code; papers keep their own licenses and are not redistributable. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/paperbench
 */

import { z } from 'zod'
import { benchmarkFactory, gradeLeafTask, leafData, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  paper: z.string().min(1),
  brief: z.string().min(1),
  leaves: z.array(z.strictObject({ command: z.string().min(1), weight: z.number().positive() })).min(1),
  passScore: z.number().min(0).max(1),
})

/** One normalized PaperBench Code-Dev row. */
export type PaperBenchRow = z.infer<typeof row>

/** Loader and grader of the PaperBench Code-Dev suite. */
export const paperBenchFormat: BenchmarkFormat<PaperBenchRow> = {
  suite: 'paperbench',
  version: '1',
  file: 'paperbench.jsonl',
  row,
  dataset: { name: 'PaperBench Code-Dev', license: 'MIT for the benchmark code; papers keep their own licenses and are not redistributable', licenseVerified: false },
  requirements: [{ kind: 'image', reason: 'the paper files and requirement check tools' }],
  defaultSubsetSize: 2,
  defaultCostPerTaskUsd: 1.5,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [`Implement the method of the paper "${item.paper}" in the workspace.`, item.brief].join('\n\n'),
    data: leafData(item.leaves, item.passScore),
  }),
  grade: gradeLeafTask,
}

/** The PaperBench Code-Dev suite factory; the plugin builds it from `datasets.paperbench` and `suiteOptions.paperbench`. */
export default benchmarkFactory(paperBenchFormat)
