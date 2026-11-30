/** Source-safe Planner calendar browser registration: the Calendar main panel and the calendar the Projects page embeds. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { createElement, useSyncExternalStore, type ReactElement } from 'react'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { CalendarIcon } from './CalendarIcon.tsx'
import { Planner } from './Planner.tsx'
import { memberPanel } from '../client/member-panel.ts'
import type { WeekStart } from './schedule.ts'
import type { PlannerMode } from './model.ts'
import { PlannerMilestonePeek, PlannerTaskPeek } from './PlannerPeek.tsx'
import { PLANNER_MILESTONE_PEEK, PLANNER_TASK_PEEK, peekId, peekPaths, registerPagePath } from '../client/paths.ts'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { en, NS, zh, type PlannerKey } from './locales.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Planner page copy. */
    'planner': PlannerKey
  }
}

/** Props of the embeddable calendar. */
export interface PlannerCalendarProps {
  /** Calendar mode shown first: `month`, `week`, or `day`. Defaults to `week`, or `day` on a narrow window. */
  readonly initialMode?: PlannerMode | undefined
}

/** Component the Projects page renders to show the member's tasks, due dates, milestones and time blocks. */
export type PlannerCalendar = (props: PlannerCalendarProps) => ReactElement

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Month, week and day calendar of the signed-in member's tasks, project milestones and time blocks.
     * It has no page chrome, keeps its own data load under the current Space access, opens task and milestone
     * previews in the side peek, and follows the product locale and first-weekday setting.
     */
    uiPlannerCalendar: (props: PlannerCalendarProps) => ReactElement
  }
}

/** Main panel id of the Calendar page. */
export const CALENDAR_PANEL = 'calendar' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `planner` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.planner', 'breadcrumbs', 'sidePeek']

const MemberCalendar = memberPanel(Planner)
const MemberTaskPeek = memberPanel(PlannerTaskPeek)
const MemberMilestonePeek = memberPanel(PlannerMilestonePeek)

/**
 * Register the dictionary, the task and milestone side peeks, and the embeddable `uiPlannerCalendar` component.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerPlanner(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: planner dictionaries')
  const t = ctx.locale.bind(NS)
  const formatLocale = formatLocaleSource(ctx.locale)
  const labels = () => ({ group: t('crumb.group'), panel: t('panel') })
  registerPagePath(ctx, CALENDAR_PANEL, labels)
  const tasks = peekPaths(ctx, labels, () => t('peek.task'))
  const milestones = peekPaths(ctx, labels, () => t('peek.milestone'))
  const openTaskPeek = (pageId: string): void => { ctx.sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId(pageId) }) }
  const openMilestonePeek = (key: string): void => { ctx.sidePeek.open({ kind: PLANNER_MILESTONE_PEEK, id: peekId(key) }) }
  ctx.effect(() => ctx.sidePeek.register(PLANNER_TASK_PEEK, {
    crumbs: tasks.source,
    expand: async (id) => {
      const openPage = ctx.get('uiSpaceOpenPage')
      if (openPage === undefined) return
      const result = await ctx.remote.planner.getTask(id)
      if (!result.ok) throw result.error
      await openPage(result.value.spaceId, id)
    },
  }), 'client-ui-home-inbox: planner task peek')
  ctx.effect(() => ctx.sidePeek.register(PLANNER_MILESTONE_PEEK, { crumbs: milestones.source, expand: () => {} }),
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
  let weekSource: HostObservable<WeekStart> | undefined
  const weekStart = (): HostObservable<WeekStart> | undefined => {
    const configForms = ctx.get('configForms') as {
      get(namespace: string): HostObservable<{ readonly value: { readonly weekStartsOn?: WeekStart } | undefined }>
    } | undefined
    const general = configForms?.get('ui-settings-general')
    if (general === undefined) return undefined
    weekSource ??= {
      getSnapshot: () => general.getSnapshot().value?.weekStartsOn === 'sunday' ? 'sunday' : 'monday',
      subscribe: listener => general.subscribe(listener),
    }
    return weekSource
  }
  const calendar: PlannerCalendar = ({ initialMode }) => {
    useSyncExternalStore(listener => ctx.locale.subscribe(listener), () => ctx.locale.getLocale().active)
    return createElement(MemberCalendar, {
      formatLocale, newTask: ctx.get('uiSpaceNewTask'), port: ctx.remote.planner, weekStart: weekStart(), openTaskPeek, openMilestonePeek,
      memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'), t, embedded: true, initialMode,
    })
  }
  ctx.effect(() => ctx.provide('uiPlannerCalendar', calendar), 'planner: embeddable calendar')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: CALENDAR_PANEL, locale: NS,
    inject: () => ({
      formatLocale, newTask: ctx.get('uiSpaceNewTask'), port: ctx.remote.planner, weekStart: weekStart(), openTaskPeek, openMilestonePeek,
      memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
    }),
  }, MemberCalendar))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: CALENDAR_PANEL, order: 25, locale: NS, label: () => t('panel'),
  }, CalendarIcon))
}
