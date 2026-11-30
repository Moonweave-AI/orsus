/** Browser entry of the work pages: registers the Projects and Calendar main panels and their sidebar entries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createElement } from 'react'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { KindName } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { IconCalendarOutlineRegular, IconFolderKanbanOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { CalendarContainer, ProjectsContainer } from './containers.tsx'
import { en, NS, zh, type WorkKey } from './locales.ts'

export type { BlockEntity, MilestoneEntity, ProjectEntity, TaskEntity } from './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Projects and Calendar page copy. */
    'work': WorkKey
  }
}

/** Main panel id of the Projects page. */
export const PROJECTS_PANEL = 'work-projects' as MainPanelId

/** Main panel id of the Calendar page. */
export const CALENDAR_PANEL = 'work-calendar' as MainPanelId

/** Required browser services: slots, localized copy, and the workspace store. */
export const inject = ['slots', 'locale', 'workspaceStore']

/**
 * Register the dictionary, both main panels, and their sidebar entries.
 * @param ctx - Client Context carrying the injected services.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-work: dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = () => {
    const store = ctx.workspaceStore
    return {
      hooks: { snapshot: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) } },
      load: (kind: KindName) => { void store.load(kind) },
      act: (name: string, input: JsonValue, options?: { readonly force?: boolean }) => (options === undefined ? store.act(name, input) :
        store.act(name, input, options)),
      activity: (filter: Parameters<typeof store.activity>[0]) => store.activity(filter),
      undo: (id: Parameters<typeof store.undo>[0]) => store.undo(id),
      refetch: () => { void store.refetch() },
      t, locale: ctx.locale.getLocale().active, now: () => Date.now(),
    }
  }
  const panels = [
    { id: PROJECTS_PANEL, order: 24, label: 'panel.projects', page: ProjectsContainer, icon: IconFolderKanbanOutlineRegular },
    { id: CALENDAR_PANEL, order: 26, label: 'panel.calendar', page: CalendarContainer, icon: IconCalendarOutlineRegular },
  ] as const
  for (const panel of panels) {
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel.id, locale: NS, inject: injected }, panel.page))
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: panel.id, order: panel.order, locale: NS, label: () => t(panel.label),
    }, ({ size }) => createElement(panel.icon, { size })))
  }
}
