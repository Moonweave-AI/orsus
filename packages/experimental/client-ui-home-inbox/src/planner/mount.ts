/** Source-safe Planner page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Planner } from './Planner.tsx'
import { memberPanel } from '../client/member-panel.ts'
import type { WeekStart } from './schedule.ts'
import { PlannerIcon } from './PlannerIcon.tsx'
import { en, NS, zh, type PlannerKey } from './locales.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Planner page copy. */
    'planner': PlannerKey
  }
}

/** Main panel id of the Planner page. */
export const PANEL_ID = 'planner' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `planner` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.planner']

const MemberPanel = memberPanel(Planner)

/**
 * Register the dictionary, the Planner main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerPlanner(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: planner dictionaries')
  const t = ctx.locale.bind(NS)
  const formatLocale = formatLocaleSource(ctx.locale)
  const injected = () => {
    const configForms = ctx.get('configForms') as {
      get(namespace: string): HostObservable<{ readonly value: { readonly weekStartsOn?: WeekStart } | undefined }>
    } | undefined
    const general = configForms?.get('ui-settings-general')
    const weekStart: HostObservable<WeekStart> | undefined = general === undefined ? undefined : {
      getSnapshot: () => general.getSnapshot().value?.weekStartsOn === 'sunday' ? 'sunday' : 'monday',
      subscribe: listener => general.subscribe(listener),
    }
    return {
      formatLocale, newTask: ctx.get('uiSpaceNewTask'), port: ctx.remote.planner, weekStart,
      memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 7, locale: NS, label: () => t('panel'),
  }, PlannerIcon))
}
