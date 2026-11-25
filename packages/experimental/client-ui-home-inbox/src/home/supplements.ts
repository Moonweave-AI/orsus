/** Optional authorized Home projections supplied by the owning page plugins. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** A scored story the current viewer can read. */
export interface HomeStory {
  readonly id: string
  readonly title: string
  readonly sources: readonly string[]
  readonly firstSeen: number
  readonly score: { readonly relevance: number }
}

/** Radar fields rendered on Home. */
export interface HomeRadar {
  readonly newToday?: number
  readonly stories?: readonly HomeStory[]
  readonly truncated?: boolean
  readonly since?: number
}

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
