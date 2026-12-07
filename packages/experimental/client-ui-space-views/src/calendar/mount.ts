/** Registration of the `calendar` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import { CalendarView } from './CalendarView.tsx'
import { en, CALENDAR_NS, zh, type SpaceCalendarKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space calendar view copy. */
    'space-calendar': SpaceCalendarKey
  }
}

/** The kind the calendar renderer registers under in `space.view`. */
export const CALENDAR_VIEW_KIND = 'calendar'

/**
 * Register the calendar dictionaries and the `calendar` renderer of the `space.view` slot.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerCalendarView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(CALENDAR_NS, { zh, en }), 'client-ui-space-views: calendar dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({ name: 'space.view', key: CALENDAR_VIEW_KIND, locale: CALENDAR_NS }, CalendarView))
}
