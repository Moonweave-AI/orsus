/** Last visit of one member to Home, kept in the browser so the page can say what changed since. */

const PREFIX = 'cantilune.home.visit:'

/**
 * Read when the member last left Home.
 * @param key - the Host's per-member key from the view.
 * @returns epoch milliseconds, or undefined on a first visit or when browser storage is unavailable.
 */
export function readLastVisit(key: string): number | undefined {
  try {
    const stored = window.localStorage.getItem(PREFIX + key)
    const value = stored === null ? NaN : Number(stored)
    return Number.isFinite(value) ? value : undefined
  } catch (_error: unknown) {
    // SecurityError: storage is blocked, so the page shows no since-you-left summary.
    return undefined
  }
}

/**
 * Record that the member is leaving Home.
 * @param key - the Host's per-member key from the view.
 * @param at - epoch milliseconds of the visit.
 */
export function writeLastVisit(key: string, at: number): void {
  try {
    window.localStorage.setItem(PREFIX + key, String(at))
  } catch (_error: unknown) {
    // QuotaExceededError or SecurityError: the next visit shows no summary.
  }
}
