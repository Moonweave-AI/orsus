/** Browser entry registering the Space saved-view renderer slot. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerSpaceViews } from './mount.ts'

export { inject } from './mount.ts'
export type { SpaceViewOwnerProps, SpaceViewRow } from './slots.ts'
export type { SpaceViewsKey } from './locales.ts'

/**
 * Register the Space views dictionaries and the saved-view dispatch slot on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerSpaceViews(ctx)
}
