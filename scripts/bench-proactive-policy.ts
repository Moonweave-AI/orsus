/**
 * Keyless X7 measurement: `pnpm exec tsx scripts/bench-proactive-policy.ts` runs the internal labelled scenario set
 * against the intervention policy with its default configuration and prints precision and recall of `notify-now`,
 * the confusion matrix, and whether X7 holds. No model is called and nothing is spent.
 *
 * @module scripts/bench-proactive-policy
 */

import { policyReport } from '../packages/experimental/bench/src/suites/policy-run.ts'

process.stdout.write(`${await policyReport()}\n`)
