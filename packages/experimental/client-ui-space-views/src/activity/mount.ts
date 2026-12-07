/** Registration of the saved activity view. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { ActivityView } from './ActivityView.tsx'
import { ACTIVITY_NS, en, zh, type SpaceActivityKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space activity view copy. */
    'space-activity': SpaceActivityKey
  }
}

/**
 * Register the activity dictionaries and renderer through the saved-view slot.
 * @param ctx - Client Context carrying the slot and locale services.
 */
export function registerActivityView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(ACTIVITY_NS, { zh, en }), 'client-ui-space-views: activity dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({
    name: 'space.view', key: 'activity', locale: ACTIVITY_NS,
    children: { 'space.activity.timeline': { kind: 'single', scope: 'root' } },
  }, ActivityView))
}
