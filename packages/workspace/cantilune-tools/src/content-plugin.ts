/** Loader-owned content discovery, reads, editing, and organization. */
import type { Context } from '@moonweaveai/cordis'
import type {} from './index.ts'

/** Cordis plugin identity. */
export const name = 'cantilune-content'
/** Native capability registry required by this provider. */
export const inject = ['cantiluneTools']
/**
 * Activate the content group for authenticated Agent installations.
 * @param ctx - Loader-owned provider context.
 */
export function apply(ctx: Context): void {
  ctx.cantiluneTools.register('content')
}
