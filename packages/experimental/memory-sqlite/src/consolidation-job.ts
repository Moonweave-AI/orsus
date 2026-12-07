/** Background-job ownership for one resident's nightly consolidation. */

import type { Context } from '@moonweaveai/cordis'
import type { ConsolidationReport, ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import type { JobOutcome } from '@moonweaveai/cantilune-jobs'

declare module '@moonweaveai/cantilune-jobs' {
  interface JobKindMap {
    memoryConsolidation: 'memory-consolidation'
  }
}

/**
 * Register one unowned, cancellable job, retaining its terminal report in the job registry.
 * @param ctx - provider scope with the optional jobs service.
 * @param resident - resident named by the job label.
 * @param signal - provider cancellation.
 * @param run - consolidation operation honoring the combined cancellation signal.
 * @returns the report, or the original failure after the job records its terminal outcome.
 */
export async function consolidationJob(
  ctx: Context, resident: ResidentId, signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<ConsolidationReport>,
): Promise<ConsolidationReport> {
  const jobs = ctx.get('jobs')
  if (jobs === undefined) return await run(signal)
  const cancel = new AbortController()
  const combined = AbortSignal.any([signal, cancel.signal])
  let result!: Promise<ConsolidationReport>
  jobs.start({
    kind: 'memory-consolidation', label: `Consolidate memory for ${resident}`,
    run: () => {
      result = Promise.resolve().then(() => run(combined))
      const done: Promise<JobOutcome> = result.then(
        report => ({ status: 'completed', result: JSON.stringify(report) }),
        (error: unknown) => ({ status: combined.aborted ? 'killed' : 'failed', detail: String(error) }),
      )
      return { cancel: () => { cancel.abort() }, done }
    },
  })
  return await result
}
