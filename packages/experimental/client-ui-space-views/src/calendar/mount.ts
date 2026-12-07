/** Registration of the `calendar` view renderer and its dictionaries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { CalendarView } from './CalendarView.tsx'
import { en, CALENDAR_NS, zh, type SpaceCalendarKey } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space calendar view copy. */
    'space-calendar': SpaceCalendarKey
  }
}

interface DuckWeekStartPreference {
  readonly value: {
    getSnapshot(): 'monday' | 'sunday'
    subscribe(listener: () => void): () => void
  }
}

function dayToIsoWeekday(day: 'monday' | 'sunday'): 1 | 7 {
  return day === 'sunday' ? 7 : 1
}

/** The kind the calendar renderer registers under in `space.view`. */
export const CALENDAR_VIEW_KIND = 'calendar'

/**
 * Register the calendar dictionaries and the `calendar` renderer of the `space.view` slot,
 * subscribing reactively to `ctx.weekStartPreference` when mounted.
 * @param ctx - Client Context carrying the injected slot and locale services.
 */
export function registerCalendarView(ctx: ClientContext): void {
  let currentWeekStart: 1 | 7 | undefined
  const listeners = new Set<() => void>()
  const publishWeekStart = (next: 1 | 7 | undefined): void => {
    if (currentWeekStart === next) return
    currentWeekStart = next
    for (const listener of listeners) listener()
  }
  const preferredWeekStart: HostObservable<1 | 7 | undefined> = {
    getSnapshot: () => currentWeekStart,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  ctx.inject(['weekStartPreference' as never], (scope) => {
    const preference = (scope as { get?(name: string): DuckWeekStartPreference | undefined }).get?.('weekStartPreference')
    if (
      preference === undefined
      || typeof preference.value?.getSnapshot !== 'function'
      || typeof preference.value?.subscribe !== 'function'
    ) {
      return
    }
    scope.effect(() => {
      const sync = (): void => { publishWeekStart(dayToIsoWeekday(preference.value.getSnapshot())) }
      sync()
      const stop = preference.value.subscribe(sync)
      return () => {
        stop()
        publishWeekStart(undefined)
      }
    }, 'client-ui-space-views: weekStartPreference sync')
  })

  ctx.effect(() => ctx.locale.register(CALENDAR_NS, { zh, en }), 'client-ui-space-views: calendar dictionaries')
  ctx.slots.inject('space.view', () => ctx.slots.register({
    name: 'space.view',
    key: CALENDAR_VIEW_KIND,
    locale: CALENDAR_NS,
    inject: () => ({ hooks: { preferredWeekStart } }),
  }, CalendarView))
}
