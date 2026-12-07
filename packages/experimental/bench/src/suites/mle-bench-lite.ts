/**
 * Suite `mle-bench-lite`: machine-learning competitions the agent enters; a task passes when its grading
 * command accepts the submission. Reads `mle-bench-lite.jsonl` from the directory `datasets.mle-bench-lite`
 * names, one JSON object per line (`id`, `competition`, `description`, `grading`). `grading` exits 0 when the
 * submission is valid and reaches the medal threshold the owner chose. License: MIT for the benchmark code;
 * competition data stays under the rules of each competition and is not redistributable. No data ships in this
 * package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/mle-bench-lite
 */

import { z } from 'zod'
import { benchmarkFactory, checkData, gradeCheckTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  competition: z.string().min(1),
  description: z.string().min(1),
  grading: z.string().min(1),
})

/** One normalized MLE-bench Lite row. */
export type MleBenchLiteRow = z.infer<typeof row>

/** Loader and grader of the MLE-bench Lite suite. */
export const mleBenchLiteFormat: BenchmarkFormat<MleBenchLiteRow> = {
  suite: 'mle-bench-lite',
  version: '1',
  file: 'mle-bench-lite.jsonl',
  row,
  dataset: { name: 'MLE-bench Lite', license: 'MIT for the benchmark code; competition data stays under the rules of each competition and is not redistributable', licenseVerified: false },
  requirements: [
    { kind: 'image', reason: 'the competition data and grading tools' },
    { kind: 'gpu', reason: 'model training' },
  ],
  defaultSubsetSize: 2,
  defaultCostPerTaskUsd: 1.5,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [`Enter the ${item.competition} competition. Train a model and write the predictions to submission.csv in the workspace.`, item.description].join('\n\n'),
    data: checkData([item.grading]),
  }),
  grade: gradeCheckTask,
}

/** The MLE-bench Lite suite factory; the plugin builds it from `datasets.mle-bench-lite` and `suiteOptions.mle-bench-lite`. */
export default benchmarkFactory(mleBenchLiteFormat)
