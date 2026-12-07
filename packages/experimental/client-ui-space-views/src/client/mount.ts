/** Source-safe Space views browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { en, NS, zh, type SpaceViewsKey } from './locales.ts'
import { SpaceViewHost } from './SpaceViewHost.tsx'
import './slots.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space views install notice copy. */
    'space-views': SpaceViewsKey
  }
}

/** Required browser services for slots and localized copy. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess']

/**
 * Register the dictionaries and the occupant that dispatches a saved view to its kind's renderer.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerSpaceViews(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-space-views: dictionaries')
  ctx.slots.inject('space.database.view', () => ctx.slots.register({
    name: 'space.database.view',
    locale: NS,
    children: { 'space.view': { kind: 'keyed', scope: 'root' } },
  }, SpaceViewHost))
}
