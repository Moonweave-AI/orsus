/** Source-safe Home page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Home } from './Home.tsx'
import { bindHomeCapture } from './capture.ts'
import { memberPanel } from '../client/member-panel.ts'
import { HomeIcon } from './HomeIcon.tsx'
import { en, NS, zh, type HomeKey } from './locales.ts'
import type { HomeAutomationsPort, HomeGoalsPort } from './supplements.ts'
import { INBOX_ITEM_PEEK, PLANNER_TASK_PEEK, peekId, registerPagePath } from '../client/paths.ts'
import type { HomeInjected } from './Home.tsx'
import { formatLocaleSource } from '../client/format-locale.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Home page copy. */
    'home': HomeKey
  }
}

interface HomeSessionSummary {
  readonly id: string
  readonly blank: boolean
  readonly retainedBy: { readonly mainView?: number }
}

interface HomeSessionList {
  readonly byId: Readonly<Record<string, HomeSessionSummary | undefined>>
}

/** Main panel id of the Home page. */
export const PANEL_ID = 'home' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `home` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.home', 'breadcrumbs', 'sidePeek']

const MemberPanel = memberPanel(Home, true)

/**
 * Register the dictionary, the Home main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 * @param changes - local invalidation target for Inbox changes made by Home, Inbox or a side peek.
 */
export function registerHome(ctx: ClientContext, changes?: EventTarget): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: home dictionaries')
  const t = ctx.locale.bind(NS)
  const formatLocale = formatLocaleSource(ctx.locale)
  registerPagePath(ctx, PANEL_ID, () => ({ group: t('crumb.group'), panel: t('panel') }))
  const onInboxChanged = changes === undefined ? undefined : () => { changes.dispatchEvent(new Event('change')) }
  const watchInbox = changes === undefined ? undefined : (listener: () => void) => {
    changes.addEventListener('change', listener)
    return () => { changes.removeEventListener('change', listener) }
  }
  // One object per mounted source set, so Home rereads only when the sources change.
  let sources: HomeAutomationsPort = {}
  const automationSources = (): HomeAutomationsPort => {
    const rules = ctx.get('remote.automationsPage') as HomeAutomationsPort['rules']
    const schedules = ctx.get('remote.schedule') as HomeAutomationsPort['schedules']
    if (rules !== sources.rules || schedules !== sources.schedules) sources = { rules, schedules }
    return sources
  }
  const capture = bindHomeCapture(ctx.remote.home, t)
  if (capture !== undefined) ctx.effect(() => ctx.provide('uiHomeCaptureTask', async (request, signal) => {
    const member = ctx.uiSpaceMemberAccess.getSnapshot().signal
    if (member === undefined || member.aborted || signal?.aborted === true) return undefined
    const scope = signal === undefined ? member : AbortSignal.any([member, signal])
    const result = await capture(request, scope)
    return scope.aborted ? undefined : result
  }), 'home: capture action')
  const injected = () => {
    const layout = ctx.get('layout')
    const navigateSetup = ctx.get('uiSpaceNavigateSetup')
    const knowledge: unknown = ctx.get('remote.knowledgePage')
    const palette = ctx.get('commandPalette') as { open(options: { query: string }): void } | undefined
    const hasPanel = (id: string): boolean => ctx.slots.entries('main').some(entry => entry.options.key === id)
    const setupActions = (shell: NonNullable<typeof layout>, navigate: NonNullable<typeof navigateSetup>) => {
      const setup = (destination: () => void) => () => {
        ctx.get('navigationTrail')?.visit({ id: 'home', label: t('panel'), restore: () => { shell.selectPanel(PANEL_ID) } })
        destination()
      }
      return {
        invite: setup(() => { navigate('members') }),
        folder: setup(() => { navigate('settings') }),
        ...(hasPanel('teams') ? { project: setup(() => { navigate('project') }) } : {}),
        agent: setup(() => {
          if (hasPanel('org-chart')) shell.selectPanel('org-chart' as MainPanelId)
          else navigate('members')
        }),
      }
    }
    return {
      formatLocale, port: ctx.remote.home, memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
      onInboxChanged, watchInbox, inbox: ctx.get('remote')?.inbox, newTask: ctx.get('uiSpaceNewTask'),
      openInboxItem: (id: string) => { ctx.sidePeek.open({ kind: INBOX_ITEM_PEEK, id: peekId(id) }) },
      openTaskPeek: (id: string) => { ctx.sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId(id) }) },
      automations: automationSources(),
      planner: ctx.remote.planner,
      goals: ctx.get('remote.goalsPage') as HomeGoalsPort | undefined,
      ask: palette === undefined || knowledge === undefined ? undefined : () => { palette.open({ query: '@' }) },
      openPanel: layout === undefined ? undefined : (id: Parameters<NonNullable<HomeInjected['openPanel']>>[0]) => {
        if (hasPanel(id)) layout.selectPanel(id as MainPanelId)
      },
      setupActions: layout === undefined || navigateSetup === undefined ? undefined : setupActions(layout, navigateSetup),
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel'),
  }, HomeIcon))
  ctx.inject(['layout', 'sessions'], (navigation) => {
    const panels = navigation.layout.panelInfo
    const sessions = (navigation.get('sessions') as { readonly list: HostObservable<HomeSessionList> }).list
    let pending = true
    let disposed = false
    const land = (): void => {
      if (!pending) return
      if (panels.getSnapshot().activePanelId !== null) { pending = false; return }
      const current = Object.values(sessions.getSnapshot().byId)
        .find(session => session !== undefined && (session.retainedBy.mainView ?? 0) > 0)
      if (current === undefined) return
      pending = false
      if (!current.blank) return
      // Retaining mainView fires before the Workspace commits its restored selection.
      queueMicrotask(() => {
        if (disposed || panels.getSnapshot().activePanelId !== null) return
        const candidate = sessions.getSnapshot().byId[current.id]
        if (candidate?.blank && (candidate.retainedBy.mainView ?? 0) > 0) navigation.layout.selectPanel(PANEL_ID)
      })
    }
    navigation.effect(() => {
      const stopPanel = panels.subscribe(land)
      const stopSessions = sessions.subscribe(land)
      land()
      return () => { disposed = true; stopPanel(); stopSessions() }
    }, 'home: initial panel after Session restoration')
  })
}
