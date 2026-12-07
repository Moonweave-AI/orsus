/**
 * Suite `browsecomp-plus`: hard browsing questions answered over a fixed document corpus through a retriever.
 * Reads `browsecomp-plus.jsonl` from the directory `datasets.browsecomp-plus` names, one JSON object per line
 * (`id`, `question`, `accept`). The retriever over the fixed corpus is a hosted service the owner supplies.
 * License: not verified here; the owner records it before the first download. No data ships in this package.
 * @module @moonweaveai/cantilune-experimental-bench/suites/browsecomp-plus
 */

import { z } from 'zod'
import { answerData, benchmarkFactory, FINAL_ANSWER_INSTRUCTION, gradeAnswerTask, taskId, type BenchmarkFormat } from './benchmark-suite.ts'

const row = z.strictObject({
  id: taskId,
  question: z.string().min(1),
  accept: z.array(z.string()).min(1),
})

/** One normalized BrowseComp-Plus row. */
export type BrowseCompPlusRow = z.infer<typeof row>

/** Loader and grader of the BrowseComp-Plus suite. */
export const browseCompPlusFormat: BenchmarkFormat<BrowseCompPlusRow> = {
  suite: 'browsecomp-plus',
  version: '1',
  file: 'browsecomp-plus.jsonl',
  row,
  dataset: { name: 'BrowseComp-Plus', license: 'not verified here; the owner records it before the first download', licenseVerified: false },
  requirements: [{ kind: 'service', name: 'retriever', reason: 'search over the fixed corpus' }],
  defaultSubsetSize: 15,
  defaultCostPerTaskUsd: 0.3,
  setup: '',
  toTask: item => ({
    id: item.id,
    prompt: [item.question, 'Search the document corpus with the retriever tool.', FINAL_ANSWER_INSTRUCTION].join('\n\n'),
    data: answerData(item.accept),
  }),
  grade: input => gradeAnswerTask(input, { minF1: 1 }),
}

/** The BrowseComp-Plus suite factory; the plugin builds it from `datasets.browsecomp-plus` and `suiteOptions.browsecomp-plus`. */
export default benchmarkFactory(browseCompPlusFormat)
