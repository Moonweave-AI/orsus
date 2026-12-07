/**
 * Suite `proactive-internal`: the labelled scenario set decided by a model that acts as the resident. Paid; the run
 * is estimated and capped by `ctx.bench`. Loaded through the bench plugin's `suites` list.
 * @module @moonweaveai/cantilune-experimental-bench/suites/proactive-internal
 */

import { DecisionLedger } from './proactive.ts'
import { createProactiveSuite, PROACTIVE_COST_PER_TASK_USD, PROACTIVE_IMAGE } from './proactive-suite.ts'

/** Decisions this module's suite graded, by run id; `ledger.score(runId)` builds the X7 report of a run in this process. */
export const ledger = new DecisionLedger()

/** The model-in-the-loop suite over the committed scenario set. */
export default createProactiveSuite({ mode: 'model', image: PROACTIVE_IMAGE, costPerTaskUsd: PROACTIVE_COST_PER_TASK_USD, ledger })
