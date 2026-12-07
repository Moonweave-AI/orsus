/**
 * Pack verdicts from the stored runs of `ctx.bench`.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/evaluator
 */

import { checkThresholds, type BenchService } from '@moonweaveai/cantilune-experimental-bench'
import type { PackEvaluatorLookup } from './packs.ts'

/**
 * Build the verdict lookup over bench's stored runs.
 * @param bench - the `ctx.bench` service, or a lookup of it that answers `undefined` while bench is not mounted.
 * @returns the lookup; it takes the latest run of the suite and pack version that is no longer `running` and judges it
 *   against the pack's thresholds, so a capped or interrupted run reads as a failed verdict.
 */
export function benchEvaluator(bench: () => Pick<BenchService, 'listRuns'> | undefined): PackEvaluatorLookup {
  return (pack) => {
    const run = bench()?.listRuns({ suite: pack.suite, packVersion: pack.version }).filter(candidate => candidate.status !== 'running').at(-1)
    if (run === undefined) return undefined
    const verdict = checkThresholds(run, pack.thresholds)
    return {
      suite: run.suite,
      runId: run.id,
      packVersion: run.packVersion,
      passed: verdict.passed,
      passRate: run.passRate,
      failures: verdict.failures,
    }
  }
}
