/**
 * Suite `longmemeval-s`: questions about a long chat history given in the prompt; a task passes at token F1 0.7
 * against an accepted answer. Reads `longmemeval-s.jsonl` from the directory `datasets.longmemeval-s` names,
 * one JSON object per line (`id`, `history`, `date`, `question`, `accept`). `history` lists the sessions as
 * text, oldest first. License: MIT for the benchmark code and data as stated by the maintainers. No data ships
 * in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/longmemeval-s
 */

import { z } from 'zod'
import { answerData, benchmarkFactory, FINAL_ANSWER_INSTRUCTION, gradeAnswerTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  history: z.array(z.string()).min(1),
  date: z.string().min(1),
  question: z.string().min(1),
  accept: z.array(z.string()).min(1),
})

/** One normalized LongMemEval-S row. */
export type LongMemEvalSRow = z.infer<typeof row>

/** Loader and grader of the LongMemEval-S suite. */
export const longMemEvalSFormat: BenchmarkFormat<LongMemEvalSRow> = {
  suite: 'longmemeval-s',
  version: '1',
  file: 'longmemeval-s.jsonl',
  row,
  dataset: { name: 'LongMemEval-S', license: 'MIT for the benchmark code and data as stated by the maintainers', licenseVerified: false },
  requirements: [],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.2,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [
      'Below are your past chat sessions with a user, oldest first.',
      ...item.history.map((session, index) => `Session ${index + 1}:\n${session}`),
      `Today is ${item.date}. ${item.question}`,
      FINAL_ANSWER_INSTRUCTION,
    ].join('\n\n'),
    data: answerData(item.accept),
  }),
  grade: input => gradeAnswerTask(input, { minF1: 0.7 }),
}

/** The LongMemEval-S suite factory; the plugin builds it from `datasets.longmemeval-s` and `suiteOptions.longmemeval-s`. */
export default benchmarkFactory(longMemEvalSFormat)
