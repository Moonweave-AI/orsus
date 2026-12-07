/** Registration of the `gantt` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { GanttView } from './GanttView.tsx'
import { en, GANTT_NS, zh, type SpaceGanttKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space Gantt view copy. */
    'space-gantt': SpaceGanttKey
  }
}

/** The kind the Gantt renderer registers under in `space.view`. */
export const GANTT_VIEW_KIND = 'gantt'

/**
 * Register the Gantt dictionaries and the `gantt` renderer of the `space.view` slot.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerGanttView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(GANTT_NS, { zh, en }), 'client-ui-space-views: gantt dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({ name: 'space.view', key: GANTT_VIEW_KIND, locale: GANTT_NS }, GanttView))
}
