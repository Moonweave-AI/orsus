/**
 * Id helpers of the work kinds.
 * @module @moonweaveai/cantilune-experimental-workspace-work/ids
 */

import { randomUUID } from 'node:crypto'

/**
 * Turn a name into an id fragment.
 * @param text - display name.
 * @returns lowercase letters, digits, and single dashes; `x` when nothing remains.
 */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'
}

/**
 * Pick an id that `taken` does not report.
 * @param base - preferred id.
 * @param taken - whether an id is already used.
 * @returns `base`, or `base` with the first free numeric suffix.
 */
export function freshId(base: string, taken: (id: string) => boolean): string {
  if (!taken(base)) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`
    if (!taken(candidate)) return candidate
  }
}

/**
 * Make an opaque id with a readable prefix.
 * @param prefix - short kind prefix such as `m` for a milestone.
 * @returns a new unique id.
 */
export function opaqueId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000

/**
 * Convert an instant to a UTC day number.
 * @param ms - epoch milliseconds.
 * @returns whole days since 1970-01-01.
 */
export function dayOf(ms: number): number {
  return Math.floor(ms / DAY_MS)
}
