/** Registration of the `workload` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { WorkloadView } from './WorkloadView.tsx'
import { en, WORKLOAD_NS, zh, type SpaceWorkloadKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space workload view copy. */
    'space-workload': SpaceWorkloadKey
  }
}

/** The kind the workload renderer registers under in `space.view`. */
export const WORKLOAD_VIEW_KIND = 'workload'

/**
 * Register the workload dictionaries and the `workload` renderer of the `space.view` slot.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerWorkloadView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(WORKLOAD_NS, { zh, en }), 'client-ui-space-views: workload dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({ name: 'space.view', key: WORKLOAD_VIEW_KIND, locale: WORKLOAD_NS }, WorkloadView))
}
