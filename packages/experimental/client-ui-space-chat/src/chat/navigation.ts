/** Channel-list keyboard navigation and the long-timeline threshold. */

/** Messages above which off-screen messages skip layout. */
export const DEFAULT_LONG_LIST_THRESHOLD = 100

/** Thrown when a configured chat tunable is not usable. */
export class SpaceChatConfigError extends Error {
  /** @param message - which tunable is invalid and the accepted range. */
  constructor(message: string) {
    super(message)
    this.name = 'SpaceChatConfigError'
  }
}

/**
 * Validate the long-timeline threshold.
 * @param input - configured threshold; undefined selects the default.
 * @returns a positive integer message count.
 * @throws {SpaceChatConfigError} when the value is not a positive integer.
 */
export function resolveLongListThreshold(input: number | undefined): number {
  if (input === undefined) return DEFAULT_LONG_LIST_THRESHOLD
  if (!Number.isInteger(input) || input < 1) {
    throw new SpaceChatConfigError(`longListThreshold must be a positive integer, received ${String(input)}`)
  }
  return input
}

/**
 * Pick the channel the keyboard cursor moves to.
 * @param key - `KeyboardEvent.key`.
 * @param index - current index.
 * @param count - number of channels.
 * @returns the target index, or undefined when the key does not navigate or there are no channels.
 */
export function channelTarget(key: string, index: number, count: number): number | undefined {
  if (count === 0) return undefined
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1)
  if (key === 'ArrowUp') return Math.max(0, index - 1)
  return undefined
}
