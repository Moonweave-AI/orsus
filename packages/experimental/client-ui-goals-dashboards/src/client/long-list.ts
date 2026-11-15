/** Validated long-list threshold shared by the Dashboards, Goals, and Automations pages. */

/** Items above which off-screen items skip layout. */
export const DEFAULT_LONG_LIST_THRESHOLD = 100

/** Thrown when a configured page tunable is not usable. */
export class GoalsDashboardsConfigError extends Error {
  /** @param message - which tunable is invalid and the accepted range. */
  constructor(message: string) {
    super(message)
    this.name = 'GoalsDashboardsConfigError'
  }
}

/**
 * Validate the long-list threshold.
 * @param input - configured threshold; undefined selects the default.
 * @returns a positive integer item count.
 * @throws {GoalsDashboardsConfigError} when the value is not a positive integer.
 */
export function resolveLongListThreshold(input: number | undefined): number {
  if (input === undefined) return DEFAULT_LONG_LIST_THRESHOLD
  if (!Number.isInteger(input) || input < 1) {
    throw new GoalsDashboardsConfigError(`longListThreshold must be a positive integer, received ${String(input)}`)
  }
  return input
}

/**
 * Mark a list as long so its stylesheet can skip layout of off-screen items.
 * @param count - number of items in the list.
 * @param threshold - validated threshold.
 * @returns `'true'` above the threshold, otherwise undefined.
 */
export function longAttribute(count: number, threshold: number): 'true' | undefined {
  return count > threshold ? 'true' : undefined
}
