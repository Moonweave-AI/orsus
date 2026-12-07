/**
 * Suite `proactive-internal-policy`: the labelled scenario set decided by the intervention policy. Free; it needs
 * the dispatching runner of `createProactiveRunner` and makes no model call.
 * @module @moonweaveai/cantilune-experimental-bench/suites/proactive-internal-policy
 */

import { DecisionLedger } from './proactive.ts'
import { createProactiveSuite, PROACTIVE_IMAGE } from './proactive-suite.ts'

/** Decisions this module's suite graded, by run id; `ledger.score(runId)` builds the X7 report of a run in this process. */
export const ledger = new DecisionLedger()

/** The keyless suite over the committed scenario set. */
export default createProactiveSuite({ mode: 'policy', image: PROACTIVE_IMAGE, costPerTaskUsd: 0, ledger })
