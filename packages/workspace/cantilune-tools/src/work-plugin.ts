/** Loader-owned business tasks, plans, transitions, and independent review. */
import type { Context } from '@moonweaveai/cordis'
import type {} from './index.ts'

/** Cordis plugin identity. */
export const name = 'cantilune-work'
/** Native capability registry required by this provider. */
export const inject = ['cantiluneTools']
/**
 * Activate the work group for authenticated Agent installations.
 * @param ctx - Loader-owned provider context.
 */
export function apply(ctx: Context): void {
  ctx.cantiluneTools.register('work')
}
