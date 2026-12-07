/** Registration of the `list` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { en, LIST_NS, zh, type SpaceListKey } from './locales.ts'
import { ListView } from './ListView.tsx'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space list view copy. */
    'space-list': SpaceListKey
  }
}

/** The kind the list renderer registers under in `space.view`. */
export const LIST_VIEW_KIND = 'list'

/**
 * Register the list dictionaries and the `list` renderer of the `space.view` slot.
 * Needs the `slots` and `locale` services, which the package's `inject` already declares, and the `space.view`
 * declaration made by the `space.database.view` occupant.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerListView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(LIST_NS, { zh, en }), 'client-ui-space-views: list dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({ name: 'space.view', key: LIST_VIEW_KIND, locale: LIST_NS }, ListView))
}
