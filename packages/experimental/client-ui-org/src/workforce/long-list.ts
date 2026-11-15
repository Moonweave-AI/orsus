/** Validated long-list threshold of the Workforce page. */

/** Rows above which off-screen Workforce rows skip layout. */
export const DEFAULT_LONG_LIST_THRESHOLD = 100

/** Thrown when a configured organization page tunable is not usable. */
export class OrgConfigError extends Error {
  /** @param message - which tunable is invalid and the accepted range. */
  constructor(message: string) {
    super(message)
    this.name = 'OrgConfigError'
  }
}

/**
 * Validate the long-list threshold.
 * @param input - configured threshold; undefined selects the default.
 * @returns a positive integer row count.
 * @throws {OrgConfigError} when the value is not a positive integer.
 */
export function resolveLongListThreshold(input: number | undefined): number {
  if (input === undefined) return DEFAULT_LONG_LIST_THRESHOLD
  if (!Number.isInteger(input) || input < 1) {
    throw new OrgConfigError(`longListThreshold must be a positive integer, received ${String(input)}`)
  }
  return input
}
