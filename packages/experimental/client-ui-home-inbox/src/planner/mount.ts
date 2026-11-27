/** Source-safe Planner page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Planner } from './Planner.tsx'
import { memberPanel } from '../client/member-panel.ts'
import type { WeekStart } from './schedule.ts'
import { PlannerMilestonePeek, PlannerTaskPeek } from './PlannerPeek.tsx'
import { PLANNER_MILESTONE_PEEK, PLANNER_TASK_PEEK, peekId, peekPaths, registerPagePath } from '../client/paths.ts'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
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
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.planner', 'breadcrumbs', 'sidePeek']

const MemberPanel = memberPanel(Planner)
const MemberTaskPeek = memberPanel(PlannerTaskPeek)
const MemberMilestonePeek = memberPanel(PlannerMilestonePeek)

/**
 * Register the dictionary, the Planner main panel, its sidebar entry, and the task and milestone side peeks.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerPlanner(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: planner dictionaries')
  const t = ctx.locale.bind(NS)
  const formatLocale = formatLocaleSource(ctx.locale)
  const labels = () => ({ group: t('crumb.group'), panel: t('panel') })
  registerPagePath(ctx, PANEL_ID, labels)
  const tasks = peekPaths(ctx, labels, () => t('peek.task'))
  const milestones = peekPaths(ctx, labels, () => t('peek.milestone'))
  const openTaskPeek = (pageId: string): void => { ctx.sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId(pageId) }) }
  const openMilestonePeek = (key: string): void => { ctx.sidePeek.open({ kind: PLANNER_MILESTONE_PEEK, id: peekId(key) }) }
  const openPlanner = (): void => { ctx.get('layout')?.selectPanel(PANEL_ID) }
  ctx.effect(() => ctx.sidePeek.register(PLANNER_TASK_PEEK, {
    crumbs: tasks.source,
    expand: async (id) => {
      const openPage = ctx.get('uiSpaceOpenPage')
      if (openPage === undefined) { openPlanner(); return }
      const result = await ctx.remote.planner.getTask(id)
      if (!result.ok) throw result.error
      await openPage(result.value.spaceId, id)
    },
  }), 'client-ui-home-inbox: planner task peek')
  ctx.effect(() => ctx.sidePeek.register(PLANNER_MILESTONE_PEEK, { crumbs: milestones.source, expand: openPlanner }),
    'client-ui-home-inbox: planner milestone peek')
  const peekInjected = (rename: typeof tasks.rename) => () => ({
    formatLocale, port: ctx.remote.planner, renamePeek: rename, openTaskPeek,
    memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
  })
  ctx.slots.inject('shell.peek', () => ctx.slots.register(
    { name: 'shell.peek', key: PLANNER_TASK_PEEK, locale: NS, inject: peekInjected(tasks.rename) }, MemberTaskPeek,
  ))
  ctx.slots.inject('shell.peek', () => ctx.slots.register(
    { name: 'shell.peek', key: PLANNER_MILESTONE_PEEK, locale: NS, inject: peekInjected(milestones.rename) }, MemberMilestonePeek,
  ))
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
      formatLocale, newTask: ctx.get('uiSpaceNewTask'), port: ctx.remote.planner, weekStart, openTaskPeek, openMilestonePeek,
      memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 7, locale: NS, label: () => t('panel'),
  }, PlannerIcon))
}
