/**
 * Suite `memoprobench`: proactive-memory tasks over an interaction history; a task passes when the answer
 * states every key point. Reads `memoprobench.jsonl` from the directory `datasets.memoprobench` names, one JSON
 * object per line (`id`, `history`, `query`, `points`). `history` lists the earlier interactions as text.
 * License: not verified here; the owner records it before the first download. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/memoprobench
 */

import { z } from 'zod'
import { benchmarkFactory, gradeKeyPointTask, pointsData, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  history: z.array(z.string()).min(1),
  query: z.string().min(1),
  points: z.array(z.string().min(1)).min(1),
})

/** One normalized MemoProBench row. */
export type MemoProBenchRow = z.infer<typeof row>

/** Loader and grader of the MemoProBench suite. */
export const memoProBenchFormat: BenchmarkFormat<MemoProBenchRow> = {
  suite: 'memoprobench',
  version: '1',
  file: 'memoprobench.jsonl',
  row,
  dataset: { name: 'MemoProBench', license: 'not verified here; the owner records it before the first download', licenseVerified: false },
  requirements: [],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.15,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: ['Earlier interactions with the user:', item.history.join('\n'), `Now the user asks: ${item.query}`].join('\n\n'),
    data: pointsData(item.points),
  }),
  grade: input => gradeKeyPointTask(input),
}

/** The MemoProBench suite factory; the plugin builds it from `datasets.memoprobench` and `suiteOptions.memoprobench`. */
export default benchmarkFactory(memoProBenchFormat)
