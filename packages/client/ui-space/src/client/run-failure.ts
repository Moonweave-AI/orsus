/** Localized explanations of the run failures a directory agent's runtime causes. @module */

import type { SpaceScreen } from './store.ts'

type Run = NonNullable<SpaceScreen['snapshot']>['runs'][number]

/** Copy for one explained failure. */
export type RunFailureKey = 'run.failure.admission' | 'run.failure.interrupted' | 'run.failure.budget'

/**
 * Select the explanation of a directory agent's run failure. The Host's own message stays available as detail.
 * @param run - stored run.
 * @returns the copy key, or undefined for a run or failure shown with its own message.
 */
export function runFailureKey(run: Run): RunFailureKey | undefined {
  if (run.assigneeSource !== 'directory') return undefined
  const code = run.failure?.code
  if (code === 'directory-run-admission') return 'run.failure.admission'
  if (code === 'directory-run-interrupted') return 'run.failure.interrupted'
  return code === 'BUDGET_LIMIT_EXCEEDED' || code === 'BUDGET_ACCOUNT_REQUIRED' || code === 'BUDGET_ACCOUNT_CLOSED'
    ? 'run.failure.budget' : undefined
}
