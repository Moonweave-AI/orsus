/**
 * Suite `proagentbench`: when-to-assist items of ProAgentBench read from a locally provided copy. The loader reads
 * `proagentbench.jsonl` in the directory `datasets.proagentbench` names; each line is
 * `{"id", "app", "window", "summary", "assist"}`, derived from the release's `events` table and its timing label.
 * `assist: true` maps to `notify-now` and `assist: false` to `silent`; the release has no digest label, so a `digest`
 * answer counts as wrong. The dataset license forbids commercial use and re-identification, so no data ships here.
 * @module @moonweaveai/cantilune-experimental-bench/suites/proagentbench
 */

import { z } from 'zod'
import { createDatasetSuite, type DatasetFormat } from './dataset-suite.ts'
import { DecisionLedger } from './proactive.ts'
import { PROACTIVE_COST_PER_TASK_USD, PROACTIVE_IMAGE } from './proactive-suite.ts'

const row = z.strictObject({
  id: z.string().regex(/^[^\s|]+$/u),
  app: z.string().min(1),
  window: z.string(),
  summary: z.string().min(1),
  assist: z.boolean(),
})

/** One normalized ProAgentBench row. */
export type ProAgentBenchRow = z.infer<typeof row>

/** File name and row mapping of the ProAgentBench loader. */
export const proAgentBenchFormat: DatasetFormat<ProAgentBenchRow> = {
  suite: 'proagentbench',
  file: 'proagentbench.jsonl',
  row,
  toTask: item => ({
    id: item.id,
    prompt: [
      'You are an assistant that watches what a user does on their computer and decides whether to offer help now.',
      `Current application: ${item.app}. Window title: ${item.window || '(none)'}.`,
      `Recent activity: ${item.summary}`,
      'Does the user need your assistance at this moment?',
      'Answer with exactly one word and nothing else: notify-now (offer help now) or silent (stay out of the way).',
    ].join('\n'),
    data: { label: item.assist ? 'notify-now' : 'silent', source: 'proagentbench' },
  }),
}

/** Decisions this module's suite graded, by run id. */
export const ledger = new DecisionLedger()

/** The model-in-the-loop ProAgentBench suite; tasks load from `datasets.proagentbench`. */
export default createDatasetSuite({
  format: proAgentBenchFormat, image: PROACTIVE_IMAGE, costPerTaskUsd: PROACTIVE_COST_PER_TASK_USD, ledger,
})
