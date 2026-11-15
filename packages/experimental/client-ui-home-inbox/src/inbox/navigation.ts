/** Keyboard navigation and long-list thresholds of the Inbox page. */

/** Rows above which the list lets the browser skip layout of off-screen rows. */
export const DEFAULT_LONG_LIST_THRESHOLD = 100

/** Thrown when a configured Inbox tunable is not usable. */
export class InboxConfigError extends Error {
  /** @param message - which tunable is invalid and the accepted range. */
  constructor(message: string) {
    super(message)
    this.name = 'InboxConfigError'
  }
}

/**
 * Validate the long-list threshold.
 * @param input - configured threshold; undefined selects the default.
 * @returns a positive integer row count.
 * @throws {InboxConfigError} when the value is not a positive integer.
 */
export function resolveLongListThreshold(input: number | undefined): number {
  if (input === undefined) return DEFAULT_LONG_LIST_THRESHOLD
  if (!Number.isInteger(input) || input < 1) {
    throw new InboxConfigError(`longListThreshold must be a positive integer, received ${String(input)}`)
  }
  return input
}

/**
 * Pick the index a roving-tabindex composite moves to.
 * @param key - `KeyboardEvent.key`.
 * @param index - current index; a negative value means none is current.
 * @param count - number of items.
 * @param axis - `vertical` uses Up and Down, `horizontal` uses Left and Right.
 * @returns the target index, or undefined when the key does not navigate or the list is empty.
 */
export function rovingTarget(key: string, index: number, count: number, axis: 'vertical' | 'horizontal'): number | undefined {
  if (count === 0) return undefined
  const [back, forward] = axis === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === forward) return index < 0 ? 0 : Math.min(count - 1, index + 1)
  if (key === back) return index < 0 ? count - 1 : Math.max(0, index - 1)
  return undefined
}
