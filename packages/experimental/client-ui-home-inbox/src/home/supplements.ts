/** Optional authorized Home projections supplied by the owning page plugins. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** The objective fields needed for the Home progress summary. */
export interface HomeGoal {
  readonly id: string
  readonly title: string
  readonly progress: number
}

/** Read the authorized Goals summary. */
export interface HomeGoalsPort {
  /**
   * Read root objectives and their measured progress.
   * @param signal - abort when Home reloads or the member loses access.
   * @returns the currently visible roots or a failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<{ readonly roots: readonly HomeGoal[] }>>
}
