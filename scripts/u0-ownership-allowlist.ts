/**
 * Shrinking typed baseline allowlist for {@link scripts/verify-u0-ownership.ts}.
 * Every entry records the exact downstream PLAN.csv / B07 task ID that removes
 * it. Stale entries fail the gate; new unexempted duplicates fail immediately.
 *
 * @module scripts/u0-ownership-allowlist
 */

import type { U0AllowlistEntry } from './verify-u0-ownership.ts'

/** Legacy U0 findings awaiting removal (cleared to zero; new unexempted duplicates fail immediately). */
export const U0_LEGACY_ALLOWLIST: readonly U0AllowlistEntry[] = []
