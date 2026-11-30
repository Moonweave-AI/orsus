/** Source-safe Home page browser registration: the main panel, its sidebar entry, and the Getting started pill. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { Source } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { memberPanel } from '../client/member-panel.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import { registerPagePath } from '../client/paths.ts'
import { Home } from './Home.tsx'
import { HomeIcon } from './HomeIcon.tsx'
import { OnboardingPill } from './OnboardingPill.tsx'
import type { CaptureInput } from './entity.ts'
import { en, NS, zh, type HomeKey } from './locales.ts'
import { outcomeOf, viewOf, type HomeView } from './outcome.ts'
import type { HomeCaptureResult } from './types.ts'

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

/** Main panel id of the workspace Inbox page, which Home opens. */
const INBOX_PANEL = 'comms-inbox' as MainPanelId

/** Browser services required before Home is mounted. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'workspaceStore', 'breadcrumbs', 'sidePeek']

/** How often Home reads the aggregate again, because inbox, task, and calendar changes arrive from other owners. */
export const REFRESH_MS = 20_000

const MemberPanel = memberPanel(Home, true)

/**
 * Register the dictionary, the Home main panel, its sidebar entry, and the Getting started pill.
 * @param ctx - Client Context carrying the injected services.
 * @param changes - local invalidation target for Inbox changes made by Inbox or a side peek.
 */
/** Narrow the `capture` action value to the stored-task identity; undefined when the Host answered with another value. */
function captureResult(value: JsonValue): HomeCaptureResult | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { id, projectId, spaceId, revision } = value
  if (typeof id !== 'string' || typeof projectId !== 'string') return undefined
  return {
    id,
    projectId,
    ...typeof spaceId === 'string' ? { spaceId } : {},
    ...typeof revision === 'string' ? { revision } : {},
  }
}

export function registerHome(ctx: ClientContext, changes?: EventTarget): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: home dictionaries')
  const t = ctx.locale.bind(NS)
  const store = ctx.workspaceStore
  registerPagePath(ctx, PANEL_ID, () => ({ group: t('crumb.group'), panel: t('panel') }))
  const cache = store.select(state => state.kinds.home)
  const memo = { of: cache.getSnapshot(), view: viewOf(cache.getSnapshot()) }
  const view: Source<HomeView> = {
    getSnapshot: () => {
      const current = cache.getSnapshot()
      if (current !== memo.of) { memo.of = current; memo.view = viewOf(current) }
      return memo.view
    },
    subscribe: listener => cache.subscribe(listener),
  }
  const locale = formatLocaleSource(ctx.locale)
  const run = async (action: string, input: JsonValue) => outcomeOf(await store.act(action, input))
  ctx.effect(() => {
    void store.load('home')
    const refresh = (): void => { void store.refetch('home') }
    const timer = setInterval(refresh, REFRESH_MS)
    const kinds = (state: { readonly kinds: Readonly<Record<string, unknown>> }, key: string): unknown => state.kinds[key]
    const stopInbox = store.select(state => kinds(state, 'inbox')).subscribe(refresh)
    const stopTasks = store.select(state => kinds(state, 'task')).subscribe(refresh)
    const stopBlocks = store.select(state => kinds(state, 'block')).subscribe(refresh)
    changes?.addEventListener('change', refresh)
    return () => {
      clearInterval(timer)
      stopInbox()
      stopTasks()
      stopBlocks()
      changes?.removeEventListener('change', refresh)
    }
  }, 'client-ui-home-inbox: load home')
  ctx.effect(() => ctx.provide('uiHomeCaptureTask', async (request, signal) => {
    const member = ctx.uiSpaceMemberAccess.getSnapshot().signal
    if (member === undefined || member.aborted || signal?.aborted === true) return undefined
    const input: CaptureInput = {
      title: request.title,
      ...request.projectId === undefined ? {} : { projectId: request.projectId },
      ...request.assignee === undefined ? {} : { assignee: request.assignee },
      ...request.due === undefined ? {} : { due: request.due },
    }
    const result = await store.act('capture', input)
    return result.ok ? captureResult(result.value) : undefined
  }), 'home: capture action')

  const layout = () => ctx.get('layout')
  const hasPanel = (id: string): boolean => ctx.slots.entries('main').some(entry => entry.options.key === id)
  const injected = () => {
    const calendarPanel = (['work-calendar', 'calendar', 'work-projects', 'projects', 'teams'] as const).find(hasPanel) as MainPanelId | undefined
    const shell = layout()
    return {
      hooks: { view, locale },
      run,
      reload: () => { void store.refetch('home') },
      memberAccess: ctx.uiSpaceMemberAccess,
      signInMessage: t('error.unauthenticated'),
      openItem: (id: string) => {
        const focus = ctx.get('uiCommsOpenInboxItem') as ((itemId: string) => void) | undefined
        if (focus !== undefined) focus(id)
        else if (shell !== undefined && hasPanel(INBOX_PANEL)) shell.selectPanel(INBOX_PANEL)
      },
      openInbox: shell === undefined || !hasPanel(INBOX_PANEL) ? undefined : () => { shell.selectPanel(INBOX_PANEL) },
      openCalendar: shell === undefined || calendarPanel === undefined ? undefined : () => { shell.selectPanel(calendarPanel) },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel'),
  }, HomeIcon))
  ctx.slots.inject('sidebar.onboarding', () => ctx.slots.register({
    name: 'sidebar.onboarding', locale: NS,
    inject: () => {
      const navigate = ctx.get('uiSpaceNavigateSetup')
      const shell = layout()
      const go = (destination: () => void) => () => {
        if (shell !== undefined) ctx.get('navigationTrail')?.visit({ id: 'home', label: t('panel'), restore: () => { shell.selectPanel(PANEL_ID) } })
        destination()
      }
      return {
        hooks: { view }, run,
        open: {
          ...navigate === undefined ? {} : {
            invite: go(() => { navigate('members') }),
            folder: go(() => { navigate('settings') }),
            ...(hasPanel('work-projects') || hasPanel('teams')) ? { project: go(() => { if (hasPanel('work-projects') && shell !== undefined) shell.selectPanel('work-projects' as MainPanelId); else navigate('project') }) } : {},
          },
          ...shell === undefined ? {} : { task: go(() => { shell.selectPanel(PANEL_ID) }), agent: go(() => { shell.selectPanel(hasPanel('org-chart') ? 'org-chart' as MainPanelId : PANEL_ID) }) },
        },
      }
    },
  }, OnboardingPill))
  ctx.inject(['layout', 'sessions'], (navigation) => {
    const panels = navigation.layout.panelInfo
    const sessions = (navigation.get('sessions') as { readonly list: { getSnapshot(): HomeSessionList; subscribe(listener: () => void): () => void } }).list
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
