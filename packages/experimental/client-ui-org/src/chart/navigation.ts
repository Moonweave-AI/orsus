/** Keyboard navigation of the circle picker. */

/**
 * Pick the index a vertical roving-tabindex list moves to.
 * @param key - `KeyboardEvent.key`.
 * @param index - current index.
 * @param count - number of items.
 * @returns the target index, or undefined when the key does not navigate or the list is empty.
 */
export function pickerTarget(key: string, index: number, count: number): number | undefined {
  if (count === 0) return undefined
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1)
  if (key === 'ArrowUp') return Math.max(0, index - 1)
  return undefined
}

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
