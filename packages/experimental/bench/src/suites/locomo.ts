/**
 * Suite `locomo`: questions about a long two-person conversation given in the prompt; a task passes at token F1
 * 0.5 against an accepted answer. Reads `locomo.jsonl` from the directory `datasets.locomo` names, one JSON
 * object per line (`id`, `turns`, `question`, `accept`). `turns` lists the conversation lines in order.
 * License: CC BY-NC 4.0 as stated by the maintainers (non-commercial use only). No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/locomo
 */

import { z } from 'zod'
import { answerData, benchmarkFactory, FINAL_ANSWER_INSTRUCTION, gradeAnswerTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  turns: z.array(z.string()).min(1),
  question: z.string().min(1),
  accept: z.array(z.string()).min(1),
})

/** One normalized LoCoMo row. */
export type LocomoRow = z.infer<typeof row>

/** Loader and grader of the LoCoMo suite. */
export const locomoFormat: BenchmarkFormat<LocomoRow> = {
  suite: 'locomo',
  version: '1',
  file: 'locomo.jsonl',
  row,
  dataset: { name: 'LoCoMo', license: 'CC BY-NC 4.0 as stated by the maintainers (non-commercial use only)', licenseVerified: false },
  requirements: [],
  defaultSubsetSize: 20,
  defaultCostPerTaskUsd: 0.1,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: ['Here is a conversation between two people.', item.turns.join('\n'), item.question, FINAL_ANSWER_INSTRUCTION].join('\n\n'),
    data: answerData(item.accept),
  }),
  grade: input => gradeAnswerTask(input, { minF1: 0.5 }),
}

/** The LoCoMo suite factory; the plugin builds it from `datasets.locomo` and `suiteOptions.locomo`. */
export default benchmarkFactory(locomoFormat)
