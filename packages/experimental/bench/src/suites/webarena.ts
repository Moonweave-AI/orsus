/**
 * Suite `webarena`: information-seeking questions answered by browsing self-hosted web applications. Reads
 * `webarena.jsonl` from the directory `datasets.webarena` names, one JSON object per line (`id`, `site`,
 * `intent`, `accept`). Answers are compared after normalization; the self-hosted sites are a hosted service the
 * owner supplies. License: Apache-2.0 for the benchmark code. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/webarena
 */

import { z } from 'zod'
import { answerData, benchmarkFactory, FINAL_ANSWER_INSTRUCTION, gradeAnswerTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  site: z.string().min(1),
  intent: z.string().min(1),
  accept: z.array(z.string()).min(1),
})

/** One normalized WebArena row. */
export type WebArenaRow = z.infer<typeof row>

/** Loader and grader of the WebArena suite. */
export const webArenaFormat: BenchmarkFormat<WebArenaRow> = {
  suite: 'webarena',
  version: '1',
  file: 'webarena.jsonl',
  row,
  dataset: { name: 'WebArena', license: 'Apache-2.0 for the benchmark code', licenseVerified: false },
  requirements: [
    { kind: 'service', name: 'webarena-sites', reason: 'the self-hosted shopping, forum, code, and map sites' },
    { kind: 'image', reason: 'a browser the agent drives' },
  ],
  defaultSubsetSize: 10,
  defaultCostPerTaskUsd: 0.3,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [`Use the ${item.site} website to answer this question.`, item.intent, FINAL_ANSWER_INSTRUCTION].join('\n\n'),
    data: answerData(item.accept),
  }),
  grade: input => gradeAnswerTask(input, { minF1: 1 }),
}

/** The WebArena suite factory; the plugin builds it from `datasets.webarena` and `suiteOptions.webarena`. */
export default benchmarkFactory(webArenaFormat)
