/**
 * Per-Space task keys such as `CAN-142`: prefix derivation and formatting.
 * A key is issued once, when the task page is created, and is never reissued.
 * @module @moonweaveai/cantilune-space/src/task-key
 */

/** Accepted task key prefix: an uppercase letter followed by one to seven uppercase letters or digits. */
export const TASK_KEY_PREFIX = /^[A-Z][A-Z0-9]{1,7}$/

const FALLBACK_PREFIX = 'TSK'

/**
 * Derive the prefix a Space uses until a member sets one.
 * @param title - Space title.
 * @returns the first three ASCII letters or digits of the title in uppercase, or `TSK` when the title has fewer than two.
 */
export function deriveTaskKeyPrefix(title: string): string {
  const letters = title.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3)
  return TASK_KEY_PREFIX.test(letters) ? letters : FALLBACK_PREFIX
}

/**
 * Format one task key.
 * @param prefix - Space task key prefix.
 * @param number - issued task number, at least 1.
 * @returns `PREFIX-number`.
 */
export function formatTaskKey(prefix: string, number: number): string {
  return `${prefix}-${number}`
}
