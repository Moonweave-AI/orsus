/** Browser plugin for the Goals main panel. */
import type { Context } from '@moonweaveai/cordis'
import { registerGoals } from '../goals/mount.ts'
export { inject } from '../goals/mount.ts'

/**
 * Mount the Goals browser contributions.
 * @param ctx - browser context with slots, locale, and the Goals Remote port.
 */
export function apply(ctx: Context): void {
  registerGoals(ctx)
}
