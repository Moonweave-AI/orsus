/**
 * Suite `sci-agent-exam`: multiple-choice science questions; a task passes when the chosen letter is right.
 * Reads `sci-agent-exam.jsonl` from the directory `datasets.sci-agent-exam` names, one JSON object per line
 * (`id`, `subject`, `question`, `choices`, `answer`). `choices` maps the letters A to D to their text. License:
 * not verified here; the owner records it before the first download. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/sci-agent-exam
 */

import { z } from 'zod'
import { answerData, benchmarkFactory, FINAL_ANSWER_INSTRUCTION, gradeAnswerTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  subject: z.string().min(1),
  question: z.string().min(1),
  choices: z.strictObject({ A: z.string(), B: z.string(), C: z.string(), D: z.string() }),
  answer: z.enum(['A', 'B', 'C', 'D']),
})

/** One normalized SCI-AGENT-EXAM row. */
export type SciAgentExamRow = z.infer<typeof row>

/** Loader and grader of the SCI-AGENT-EXAM suite. */
export const sciAgentExamFormat: BenchmarkFormat<SciAgentExamRow> = {
  suite: 'sci-agent-exam',
  version: '1',
  file: 'sci-agent-exam.jsonl',
  row,
  dataset: { name: 'SCI-AGENT-EXAM', license: 'not verified here; the owner records it before the first download', licenseVerified: false },
  requirements: [],
  defaultSubsetSize: 40,
  defaultCostPerTaskUsd: 0.02,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [
      `Subject: ${item.subject}. ${item.question}`,
      ...Object.entries(item.choices).map(([letter, text]) => `${letter}. ${text}`),
      FINAL_ANSWER_INSTRUCTION.replace('your answer', 'the letter of the right choice'),
    ].join('\n'),
    data: answerData([item.answer]),
  }),
  grade: input => gradeAnswerTask(input, { minF1: 1 }),
}

/** The SCI-AGENT-EXAM suite factory; the plugin builds it from `datasets.sci-agent-exam` and `suiteOptions.sci-agent-exam`. */
export default benchmarkFactory(sciAgentExamFormat)
