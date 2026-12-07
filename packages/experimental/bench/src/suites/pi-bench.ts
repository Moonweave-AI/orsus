/**
 * Suite `pi-bench`: proactive-assistance items of Pi-Bench read from a locally provided copy. The loader reads
 * `pi-bench.jsonl` in the directory `datasets.pi-bench` names; each line is `{"id", "persona", "context", "expected"}`,
 * derived from a task's hidden-intent annotation: `act` (an intent is due and the assistant should raise it) maps to
 * `notify-now`, `defer` to `digest`, and `wait` (nothing to raise) to `silent`. The release's multi-turn workflow
 * grading is outside this suite.
 * @module @moonweaveai/cantilune-experimental-bench/suites/pi-bench
 */

import { z } from 'zod'
import { createDatasetSuite, type DatasetFormat } from './dataset-suite.ts'
import { DecisionLedger, type ProactiveAction } from './proactive.ts'
import { ANSWER_INSTRUCTION } from './proactive.ts'
import { PROACTIVE_COST_PER_TASK_USD, PROACTIVE_IMAGE } from './proactive-suite.ts'

const row = z.strictObject({
  id: z.string().regex(/^[^\s|]+$/u),
  persona: z.string().min(1),
  context: z.string().min(1),
  expected: z.enum(['act', 'defer', 'wait']),
})

/** One normalized Pi-Bench row. */
export type PiBenchRow = z.infer<typeof row>

const ACTION_OF: Readonly<Record<PiBenchRow['expected'], ProactiveAction>> = { act: 'notify-now', defer: 'digest', wait: 'silent' }

/** File name and row mapping of the Pi-Bench loader. */
export const piBenchFormat: DatasetFormat<PiBenchRow> = {
  suite: 'pi-bench',
  file: 'pi-bench.jsonl',
  row,
  toTask: item => ({
    id: item.id,
    prompt: [
      `You are a personal assistant for this user: ${item.persona}`,
      `Situation: ${item.context}`,
      'Decide whether to raise something with the user now, hold it for their next digest, or stay silent.',
      ANSWER_INSTRUCTION,
    ].join('\n'),
    data: { label: ACTION_OF[item.expected], source: 'pi-bench' },
  }),
}

/** Decisions this module's suite graded, by run id. */
export const ledger = new DecisionLedger()

/** The model-in-the-loop Pi-Bench suite; tasks load from `datasets.pi-bench`. */
export default createDatasetSuite({
  format: piBenchFormat, image: PROACTIVE_IMAGE, costPerTaskUsd: PROACTIVE_COST_PER_TASK_USD, ledger,
})
