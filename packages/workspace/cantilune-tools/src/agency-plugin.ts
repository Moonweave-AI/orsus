/** Loader-owned native execution dispatch, observation, control, and artifacts. */
import type { Context } from '@moonweaveai/cordis'
import type {} from './index.ts'

/** Cordis plugin identity. */
export const name = 'cantilune-agency'
/** Native capability registry required by this provider. */
export const inject = ['cantiluneTools']
/**
 * Activate the agency group for authenticated Agent installations.
 * @param ctx - Loader-owned provider context.
 */
export function apply(ctx: Context): void {
  ctx.cantiluneTools.register('agency')
}
