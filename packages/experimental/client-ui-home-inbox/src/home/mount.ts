/** Source-safe Home page browser registration: the main panel, its sidebar entry, and the Getting started pill. */

import { createElement, useSyncExternalStore } from 'react'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { IconInboxOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import '../inbox/kinds.ts'
import type { InboxEntity } from '../inbox/kinds.ts'
import { InboxHost } from '../inbox/InboxHost.tsx'
import { InboxBadge, InboxNotifications } from '../inbox/Surfaces.tsx'
import { createInboxContainer } from '../inbox/container.ts'
import { en as inboxEn, NS as INBOX_NS, zh as inboxZh } from '../inbox/locales.ts'
import { isWorkspaceInboxItem } from '../inbox/model.ts'
import { memberPanel } from '../client/member-panel.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import { registerPagePath } from '../client/paths.ts'
import { GuidedTourOverlay } from './GuidedTourModal.tsx'
import { Home } from './Home.tsx'
import { HomeIcon } from './HomeIcon.tsx'
import { OnboardingPill } from './OnboardingPill.tsx'
import type { CaptureInput } from './entity.ts'
import { en, NS, zh, type HomeKey } from './locales.ts'
import { outcomeOf, viewOf, type HomeView, type HomeOutcome } from './outcome.ts'
import { shouldAutoOpenTour, type TourSpaceStatus, type TourState } from './tour.ts'
import type { HomeCaptureResult } from './types.ts'
import { AmbientStatusDot } from '../proactive/AmbientStatusDot.tsx'
import {
  AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL, AgentPresencePanel,
  type AgentComputerSurface, type AgentPresenceBridgeParams, type AgentPresenceBridgeRenderer,
} from '../proactive/AgentPresencePanel.tsx'
import type { ActivityJumpTarget } from '../proactive/ProactiveActivityPanel.tsx'
import { proactiveViewOf, type ProactiveView } from '../proactive/outcome.ts'
import { startPresenceReporter } from '../proactive/presence-reporter.ts'
import {
  PROACTIVE_KIND, type ProactiveAgentPresence, type ProactiveDeliverableEntry, type ProactiveSnapshot,
} from '../proactive/types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open the Inbox panel and select one item by id. */
    uiCommsOpenInboxItem?: (id: string) => void
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Home page copy. */
    'home': HomeKey
  }
}

/** The general settings form, which holds the Inbox notification preference. */
interface PreferenceForm {
  getSnapshot(): { readonly value?: { readonly inboxNotificationsEnabled?: boolean } | undefined }
  subscribe(listener: () => void): () => void
}

function InboxIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return createElement(IconInboxOutlineRegular, { size })
}

interface HomeSessionSummary {
  readonly id: string
  readonly blank: boolean
  readonly origin?: string
  readonly parentId?: string
  readonly parentSessionId?: string
  readonly retainedBy: { readonly mainView?: number }
}

interface HomeSessionList {
  readonly byId: Readonly<Record<string, HomeSessionSummary | undefined>>
}

interface HomeSubagentTarget {
  readonly parentSessionId: string
  readonly childSessionId: string
  readonly mode: 'continuable'
}

interface HomeWorkspaceNavigation {
  openSession(target: string | HomeSubagentTarget): void
}

interface HomeInboxRecord {
  readonly id?: string
  readonly channelId?: string
  readonly targetHref?: string
  readonly toolCall?: { readonly sessionId?: string }
}

interface HomeInboxKindCache {
  readonly byId?: ReadonlyMap<string, HomeInboxRecord>
  readonly items?: readonly HomeInboxRecord[]
}

/** Main panel id of the Home page. */
export const PANEL_ID = 'home' as MainPanelId

/** Main panel id of the workspace Inbox page, owned by this package. */
export const INBOX_PANEL = 'comms-inbox' as MainPanelId

/** Main panel id of the Projects page, which Home task menus open. */
const PROJECTS_PANEL = 'work-projects' as MainPanelId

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

interface SnapshotWithSpaceId {
  readonly getSnapshot?: () => unknown
  readonly spaceId?: unknown
}

function readSpaceIdFromService(service: unknown): string | undefined {
  if (typeof service !== 'object' || service === null) return undefined
  const candidate = service as SnapshotWithSpaceId
  if (typeof candidate.getSnapshot === 'function') {
    const snap = candidate.getSnapshot()
    if (typeof snap === 'object' && snap !== null && 'spaceId' in snap) {
      const id = (snap as { readonly spaceId?: unknown }).spaceId
      if (typeof id === 'string' && id !== '') return id
    }
  }
  if (typeof candidate.spaceId === 'string' && candidate.spaceId !== '') return candidate.spaceId
  return undefined
}

function optionalService(ctx: ClientContext, key: string): unknown {
  return (ctx as { get(name: string): unknown }).get(key)
}

function resolveSpaceId(ctx: ClientContext): string | undefined {
  return readSpaceIdFromService(optionalService(ctx, 'uiSpace'))
    ?? readSpaceIdFromService(optionalService(ctx, 'uiSpaceMembers'))
    ?? readSpaceIdFromService(ctx.get('uiSpaceMemberAccess'))
}

interface ModelCatalogResponse {
  readonly ok: boolean
  readonly value?: {
    readonly groups?: readonly { readonly models?: readonly unknown[] }[]
  }
}

interface SessionCatalogRemote {
  readonly modelCatalog?: () => Promise<ModelCatalogResponse>
}

async function fetchModelCount(ctx: ClientContext): Promise<number> {
  const remoteContainer = optionalService(ctx, 'remote')
  const raw = optionalService(ctx, 'remote.session')
    ?? (typeof remoteContainer === 'object' && remoteContainer !== null && 'session' in remoteContainer
      ? (remoteContainer as { readonly session?: unknown }).session
      : undefined)
  if (typeof raw !== 'object' || raw === null) return 0
  const session = raw as SessionCatalogRemote
  if (typeof session.modelCatalog !== 'function') return 0
  try {
    const response = await session.modelCatalog()
    if (!response.ok || response.value?.groups === undefined) return 0
    return response.value.groups.reduce((sum, group) => sum + (group.models?.length ?? 0), 0)
  } catch (_error) {
    // Model catalog lookup is optional enrichment for step 1 of the guided tour.
    return 0
  }
}

interface NarrowedKindView {
  readonly ready: boolean
  readonly items: readonly Record<string, unknown>[]
}

function narrowKindView(raw: unknown): NarrowedKindView {
  if (typeof raw !== 'object' || raw === null) return { ready: false, items: [] }
  const status = 'status' in raw ? (raw as { readonly status?: unknown }).status : undefined
  const items = 'items' in raw ? (raw as { readonly items?: unknown }).items : undefined
  if (!Array.isArray(items)) return { ready: status === 'ready', items: [] }
  const records = items.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
  return { ready: status === 'ready', items: records }
}

function sameTourStatus(left: TourSpaceStatus, right: TourSpaceStatus): boolean {
  return left.spaceId === right.spaceId
    && left.docsReady === right.docsReady
    && left.docsCount === right.docsCount
    && left.agentsCount === right.agentsCount
    && left.projectsCount === right.projectsCount
    && left.tasksCount === right.tasksCount
    && left.modelsConfigured === right.modelsConfigured
    && left.modelCount === right.modelCount
}

/**
 * Register the Home page, its locale dictionaries, and its workspace store bindings.
 * @param ctx - client Cordis context.
 * @param changes - optional event target that triggers a store refresh on change.
 */
export function registerHome(ctx: ClientContext, changes?: EventTarget): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: home dictionaries')
  ctx.effect(() => ctx.locale.register(INBOX_NS, { zh: inboxZh, en: inboxEn }), 'client-ui-home-inbox: inbox dictionary')
  const t = ctx.locale.bind(NS)
  const tInbox = ctx.locale.bind(INBOX_NS)
  const store = ctx.workspaceStore
  const inbox = createInboxContainer(store)
  const rawStore = store as { load(kind: string): Promise<void>; refetch(kind: string): Promise<void> }
  registerPagePath(ctx, PANEL_ID, () => ({ group: t('crumb.group'), panel: t('panel') }))
  registerPagePath(ctx, INBOX_PANEL, () => ({ group: '', panel: tInbox('inbox') }))
  const view: Source<HomeView> = kit.deriveSource(store.select(state => state.kinds.home), viewOf)
  const proactiveView: Source<ProactiveView> = kit.deriveSource(store.select(state => state.kinds.proactive), proactiveViewOf)
  const locale = formatLocaleSource(ctx.locale)
  const run = async (action: string, input: JsonValue) => outcomeOf(await store.act(action, input))
  const kinds = (state: { readonly kinds: Readonly<Record<string, unknown>> }, key: string): unknown => state.kinds[key]
  const inboxSource = store.select(state => kinds(state, 'inbox'))
  const docSource = store.select(state => kinds(state, 'doc'))
  const projectSource = store.select(state => kinds(state, 'project'))
  const taskSource = store.select(state => kinds(state, 'task'))
  const tourState = createSnapshotStore<TourState>({ open: false, step: 0 })
  const tourStatus = createSnapshotStore<TourSpaceStatus>({
    spaceId: resolveSpaceId(ctx),
    docsReady: false,
    docsCount: 0,
    agentsCount: 0,
    projectsCount: 0,
    tasksCount: 0,
    modelsConfigured: false,
    modelCount: 0,
  })
  const autoOpenedSpaces = new Set<string>()
  let liveModelCount = 0
  let disposed = false

  const syncTourStatus = (): void => {
    const currentView = view.getSnapshot()
    const currentHome = currentView.status === 'ready' ? currentView.home : undefined
    const docView = narrowKindView(docSource.getSnapshot())
    const projectView = narrowKindView(projectSource.getSnapshot())
    const taskView = narrowKindView(taskSource.getSnapshot())
    const docsCount = docView.items.filter(item => item['trashed'] !== true).length
    const workProjectsCount = projectView.items.filter(item => item['status'] === 'active').length
    const workTasksCount = taskView.items.filter(item => item['trashed'] !== true && item['archived'] !== true).length
    const homeTasksCount = currentHome === undefined
      ? 0
      : Math.max(currentHome.openTitles.length, currentHome.today.filter(row => row.type === 'task').length + currentHome.later.length)
    const next: TourSpaceStatus = {
      spaceId: resolveSpaceId(ctx),
      docsReady: docView.ready,
      docsCount,
      agentsCount: currentHome?.choices.agents.length ?? 0,
      projectsCount: Math.max(currentHome?.choices.projects.length ?? 0, workProjectsCount),
      tasksCount: Math.max(homeTasksCount, workTasksCount),
      modelsConfigured: liveModelCount > 0 || (currentHome?.onboarding.steps.some(step => step.id === 'model' && step.done) ?? false),
      modelCount: liveModelCount,
    }
    if (!sameTourStatus(tourStatus.getSnapshot(), next)) tourStatus.set(next)
    if (next.spaceId !== undefined && !autoOpenedSpaces.has(next.spaceId) && shouldAutoOpenTour(currentHome, next)) {
      autoOpenedSpaces.add(next.spaceId)
      tourState.set({ open: true, step: 0 })
    }
  }

  const refreshModels = (): void => {
    void fetchModelCount(ctx).then((count) => {
      if (disposed || count === liveModelCount) return
      liveModelCount = count
      syncTourStatus()
    })
  }

  const openTour = (): void => {
    refreshModels()
    syncTourStatus()
    tourState.set({ open: true, step: 0 })
  }

  const runTourAction = async (action: string, input: JsonValue) => {
    const result = await run(action, input)
    if (result.ok) {
      void store.refetch('home')
      if (action === 'createDoc' || action === 'writeDoc') void rawStore.refetch('doc')
    }
    return result
  }

  const runProactiveAction = async (action: string, input: JsonValue) => {
    const result = await run(action, input)
    if (result.ok) {
      void rawStore.refetch(PROACTIVE_KIND)
      if (action === 'promoteDigest' || action === 'dismissDigest'
        || action === 'promoteThought' || action === 'dismissThought') {
        void store.refetch('home')
      }
    }
    return result
  }

  ctx.effect(() => {
    disposed = false
    void store.load('home')
    void rawStore.load('doc')
    void rawStore.load(PROACTIVE_KIND)
    refreshModels()
    let flushedPresence = false
    const presence = startPresenceReporter({
      isEnabled: () => {
        if (disposed || proactiveView.getSnapshot().status !== 'ready') return false
        const member = ctx.uiSpaceMemberAccess.getSnapshot().signal
        return member !== undefined && !member.aborted
      },
      report: async (sample) => {
        await store.act('reportPresence', {
          state: sample.state,
          ...(sample.idleSeconds === undefined ? {} : { idleSeconds: sample.idleSeconds }),
          ...(sample.windowVisible === undefined ? {} : { windowVisible: sample.windowVisible }),
          ...(sample.windowFocused === undefined ? {} : { windowFocused: sample.windowFocused }),
          ...(sample.typing === undefined ? {} : { typing: sample.typing }),
          ...(sample.fullscreen === undefined ? {} : { fullscreen: sample.fullscreen }),
          ...(sample.activeApp === undefined ? {} : { activeApp: sample.activeApp }),
          ...(sample.source === undefined ? {} : { source: sample.source }),
        })
      },
    })
    const syncProactivePresence = (): void => {
      if (flushedPresence || proactiveView.getSnapshot().status !== 'ready') return
      flushedPresence = true
      void presence.flush()
    }
    const refresh = (): void => { void store.refetch('home') }
    const timer = setInterval(refresh, REFRESH_MS)
    const stopInbox = inboxSource.subscribe(refresh)
    const stopTasks = taskSource.subscribe(() => { refresh(); syncTourStatus() })
    const stopBlocks = store.select(state => kinds(state, 'block')).subscribe(refresh)
    const stopDocs = docSource.subscribe(syncTourStatus)
    const stopProjects = projectSource.subscribe(syncTourStatus)
    const stopView = view.subscribe(syncTourStatus)
    const stopProactive = proactiveView.subscribe(syncProactivePresence)
    const stopAccess = ctx.uiSpaceMemberAccess.subscribe(() => { refreshModels(); syncTourStatus() })
    changes?.addEventListener('change', refresh)
    syncTourStatus()
    syncProactivePresence()
    return () => {
      disposed = true
      clearInterval(timer)
      presence.dispose()
      stopInbox()
      stopTasks()
      stopBlocks()
      stopDocs()
      stopProjects()
      stopView()
      stopProactive()
      stopAccess()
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
  const openSignIn = kit.signInOpener(name => optionalService(ctx, name))
  const lookupInboxRecord = (id: string): HomeInboxRecord | undefined => {
    const storeWithView = store as { readonly view?: (kind: string) => HomeInboxKindCache | undefined }
    const direct = storeWithView.view?.('inbox')?.byId?.get(id)
    if (direct !== undefined) return direct
    const raw = inboxSource.getSnapshot()
    if (typeof raw !== 'object' || raw === null) return undefined
    const cache = raw as HomeInboxKindCache
    const fromMap = cache.byId?.get(id)
    if (fromMap !== undefined) return fromMap
    return cache.items?.find(entry => entry.id === id)
  }

  const hrefTargetOf = (href: string | undefined, prefix: string): string | undefined => {
    if (href === undefined || !href.startsWith(prefix)) return undefined
    const raw = href.slice(prefix.length).split('#', 1)[0]?.trim()
    if (raw === undefined || raw === '') return undefined
    try {
      return decodeURIComponent(raw)
    } catch (_error: unknown) {
      // Keep raw target segment when URI percent-encoding is malformed.
      return raw
    }
  }

  const openSessionDirect = (sessionId: string): void => {
    layout()?.selectPanel(null)
    const sessions = optionalService(ctx, 'sessions') as {
      readonly list?: { getSnapshot(): HomeSessionList }
    } | undefined
    const summary = sessions?.list?.getSnapshot().byId[sessionId]
    const parentSessionId = summary?.parentId ?? summary?.parentSessionId
    const uiWorkspace = optionalService(ctx, 'uiWorkspace') as HomeWorkspaceNavigation | undefined
    if (summary?.origin === 'subagent' && parentSessionId !== undefined) {
      uiWorkspace?.openSession({ parentSessionId, childSessionId: sessionId, mode: 'continuable' })
      return
    }
    uiWorkspace?.openSession(sessionId)
  }

  const lookupInboxEntity = (id: string): InboxEntity | undefined => {
    const storeWithCache = store as {
      readonly view?: (kind: 'inbox') => { readonly byId?: ReadonlyMap<string, InboxEntity> } | undefined
      readonly all?: (kind: 'inbox') => readonly InboxEntity[]
    }
    const found = storeWithCache.view?.('inbox')?.byId?.get(id)
    if (found !== undefined) return found
    return storeWithCache.all?.('inbox').find(entry => entry.id === id)
  }

  const inboxFocusListeners = new Set<(id: string) => void>()
  let pendingInboxFocus: string | undefined
  const onFocusItem = (listener: (id: string) => void): () => void => {
    inboxFocusListeners.add(listener)
    if (pendingInboxFocus !== undefined) {
      const id = pendingInboxFocus
      pendingInboxFocus = undefined
      listener(id)
    }
    return () => { inboxFocusListeners.delete(listener) }
  }
  const focusInboxPanel = (id: string): void => {
    layout()?.selectPanel(INBOX_PANEL)
    if (inboxFocusListeners.size === 0) pendingInboxFocus = id
    else for (const listener of inboxFocusListeners) listener(id)
  }
  const openApprovalSource = (item: InboxEntity): void => {
    const openChannel = optionalService(ctx, 'uiCommsOpenChannel') as ((targetChannelId: string) => void) | undefined
    if (item.channelId !== undefined && item.channelId.trim() !== '') {
      if (openChannel !== undefined) {
        openChannel(item.channelId.trim())
        return
      }
      focusInboxPanel(item.id)
      return
    }
    const sid = item.toolCall?.sessionId.trim()
    if (sid !== undefined && sid !== '') {
      if (sid.startsWith('chat:')) {
        if (openChannel !== undefined) {
          openChannel(sid.slice('chat:'.length))
          return
        }
        focusInboxPanel(item.id)
        return
      }
      openSessionDirect(sid)
      return
    }
    focusInboxPanel(item.id)
  }
  const openInboxItem = (id: string): void => {
    const item = lookupInboxEntity(id)
    if (item !== undefined && !isWorkspaceInboxItem(item)) {
      openApprovalSource(item)
      return
    }
    focusInboxPanel(id)
  }
  ctx.effect(() => ctx.provide('uiCommsOpenInboxItem', openInboxItem), 'client-ui-home-inbox: open inbox item')

  const openItem = (id: string): void => {
    const currentView = view.getSnapshot()
    const need = currentView.status === 'ready' ? currentView.home.needs.find(row => row.id === id) : undefined
    const inboxItem = lookupInboxRecord(id)
    const targetHref = need?.targetHref ?? inboxItem?.targetHref
    const rawSessionId = need?.sessionId ?? inboxItem?.toolCall?.sessionId
    const channelId = (need?.channelId !== undefined && need.channelId.trim() !== '' ? need.channelId.trim() : undefined)
      ?? (inboxItem?.channelId !== undefined && inboxItem.channelId.trim() !== '' ? inboxItem.channelId.trim() : undefined)
      ?? (rawSessionId?.startsWith('chat:') === true ? rawSessionId.slice('chat:'.length).trim() : undefined)
      ?? hrefTargetOf(targetHref, 'orsus://group/')
      ?? hrefTargetOf(targetHref, 'cantilune://group/')
      ?? hrefTargetOf(targetHref, 'dsh://group/')
    if (channelId !== undefined && channelId !== '') {
      const openChannel = optionalService(ctx, 'uiCommsOpenChannel') as ((targetChannelId: string) => void) | undefined
      if (openChannel !== undefined) {
        openChannel(channelId)
        return
      }
    }
    const sessionId = (rawSessionId !== undefined && rawSessionId.trim() !== '' && !rawSessionId.startsWith('chat:')
      ? rawSessionId.trim()
      : undefined)
      ?? hrefTargetOf(targetHref, 'orsus://session/')
      ?? hrefTargetOf(targetHref, 'cantilune://session/')
      ?? hrefTargetOf(targetHref, 'dsh://session/')
    if (sessionId !== undefined && sessionId !== '') {
      openSessionDirect(sessionId)
      return
    }
    const focus = optionalService(ctx, 'uiCommsOpenInboxItem') as ((itemId: string) => void) | undefined
    if (focus !== undefined) {
      focus(id)
      return
    }
    const shell = layout()
    if (shell !== undefined && hasPanel(INBOX_PANEL)) shell.selectPanel(INBOX_PANEL)
  }

  const injected = () => {
    const calendarPanel = (['work-calendar', 'calendar', 'work-projects', 'projects', 'teams'] as const).find(hasPanel) as MainPanelId | undefined
    const shell = layout()
    return {
      hooks: { view, locale, tourStatus },
      run,
      reload: () => { void store.refetch('home') },
      memberAccess: ctx.uiSpaceMemberAccess,
      signInMessage: t('error.unauthenticated'),
      onSignIn: openSignIn,
      onOpenTour: openTour,
      openItem,
      openInbox: shell === undefined || !hasPanel(INBOX_PANEL) ? undefined : () => { shell.selectPanel(INBOX_PANEL) },
      openCalendar: shell === undefined || calendarPanel === undefined ? undefined : () => { shell.selectPanel(calendarPanel) },
      openProjects: shell === undefined || !hasPanel(PROJECTS_PANEL) ? undefined : () => { shell.selectPanel(PROJECTS_PANEL) },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: INBOX_PANEL,
    locale: INBOX_NS,
    inject: () => ({
      ...inbox,
      t: tInbox,
      onFocusItem,
      onOpenNotifications: optionalService(ctx, 'settingsNavigation') === undefined ? undefined : () => {
        (optionalService(ctx, 'settingsNavigation') as { readonly openSection: (section: string) => void } | undefined)?.openSection('general')
      },
      onOpenSession: layout() === undefined ? undefined : () => { layout()?.selectPanel(null) },
    }),
  }, InboxHost))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel'),
  }, HomeIcon))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: INBOX_PANEL, order: 10, locale: INBOX_NS, label: () => tInbox('inbox'),
  }, InboxIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: INBOX_PANEL, locale: INBOX_NS,
    inject: () => ({ hooks: { items: inbox.hooks.items }, t: tInbox }),
  }, InboxBadge))
  ctx.inject(['configForms'], (scope) => {
    const forms = optionalService(scope, 'configForms') as { get(namespace: string): PreferenceForm } | undefined
    if (forms === undefined) return
    const form = forms.get('ui-settings-general')
    const enabled = {
      getSnapshot: (): boolean => form.getSnapshot().value?.inboxNotificationsEnabled !== false,
      subscribe: (listener: () => void) => form.subscribe(listener),
    }
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'comms-inbox-notifications', locale: INBOX_NS,
      inject: () => ({
        hooks: { items: inbox.hooks.items, enabled },
        t: tInbox,
        openInbox: () => { scope.get('layout')?.selectPanel(INBOX_PANEL) },
        openItem: openApprovalSource,
      }),
    }, InboxNotifications))
  })
  ctx.slots.inject('sidebar.onboarding', () => ctx.slots.register({
    name: 'sidebar.onboarding', locale: NS,
    inject: () => {
      const navigate = ctx.get('uiSpaceNavigateSetup')
      const shell = layout()
      const go = (destination: () => void) => () => {
        if (shell !== undefined) ctx.get('navigationTrail')?.visit({ id: 'home', label: t('panel'), restore: () => { shell.selectPanel(PANEL_ID) } })
        destination()
      }
      const settingsNavigation = optionalService(ctx, 'settingsNavigation') as { readonly openSection: (section: string) => void } | undefined
      return {
        hooks: { view }, run,
        onOpenTour: openTour,
        open: {
          ...settingsNavigation === undefined ? {} : { model: go(() => { settingsNavigation.openSection('models') }) },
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
  const openEnvironmentTarget = (target: { readonly sessionId?: string; readonly surface?: 'browser' | 'desktop' | undefined }): void => {
    const envOpener = optionalService(ctx, 'environmentViewTab') as {
      readonly open?: (options?: { readonly sessionId?: string; readonly surface?: 'browser' | 'desktop' }) => Promise<void>
    } | undefined
    if (envOpener?.open !== undefined) {
      void envOpener.open({
        ...(target.sessionId === undefined ? {} : { sessionId: target.sessionId }),
        ...(target.surface === undefined ? {} : { surface: target.surface }),
      })
      return
    }
    if (target.sessionId !== undefined) openSessionDirect(target.sessionId)
  }

  const openDeliverableTarget = (deliverable: ProactiveDeliverableEntry): void => {
    const docId = hrefTargetOf(deliverable.target, 'orsus://doc/')
    if (docId !== undefined) {
      const openDocsPage = optionalService(ctx, 'uiSpaceDocsOpener') as ((pageId: string) => boolean) | undefined
      if (openDocsPage !== undefined) {
        openDocsPage(docId)
        return
      }
      const shell = layout()
      if (shell !== undefined && hasPanel('docs')) {
        shell.selectPanel('docs' as MainPanelId)
        return
      }
    }
    const openLocal = optionalService(ctx, 'uiOpenLocalFile') as ((path: string) => void) | undefined
    if (openLocal !== undefined) {
      openLocal(deliverable.target)
      return
    }
    const shell = layout()
    if (shell !== undefined && hasPanel('docs')) shell.selectPanel('docs' as MainPanelId)
  }

  const openActivityTarget = (target: ActivityJumpTarget): void => {
    if (target.kind === 'session') {
      if (target.surface !== undefined) {
        openEnvironmentTarget({ sessionId: target.sessionId, surface: target.surface })
      } else {
        openSessionDirect(target.sessionId)
      }
      return
    }
    if (target.kind === 'inbox') {
      openItem(target.itemId)
      return
    }
    openDeliverableTarget({
      id: target.target,
      title: target.target,
      kind: 'file',
      target: target.target,
      updatedAt: Date.now(),
    })
  }

  const openAgentDm = (agent: ProactiveAgentPresence): void => {
    const openChannel = optionalService(ctx, 'uiCommsOpenChannel') as ((channelId: string) => void) | undefined
    if (agent.dmChannelId !== undefined && openChannel !== undefined) {
      openChannel(agent.dmChannelId)
      return
    }
    void store.act('createDM', { with: agent.id }).then((outcome) => {
      if (outcome.ok && typeof outcome.value === 'string' && openChannel !== undefined) {
        openChannel(outcome.value)
        return
      }
      const shell = layout()
      if (shell !== undefined && hasPanel('comms-messages')) shell.selectPanel('comms-messages' as MainPanelId)
    })
  }

  const startAgentCollab = (agent: ProactiveAgentPresence): void => {
    const shell = layout()
    if (agent.activeSessionId !== undefined) {
      openSessionDirect(agent.activeSessionId)
      return
    }
    if (shell !== undefined && hasPanel('comms-messages')) {
      shell.selectPanel('comms-messages' as MainPanelId)
      return
    }
    openAgentDm(agent)
  }

  const resolveResidentSession = async (agent: ProactiveAgentPresence): Promise<
    { readonly ok: true; readonly sessionId: string } | Extract<HomeOutcome, { ok: false }>
  > => {
    const existing = agent.residentSessionId ?? agent.browserSessionId ?? agent.activeSessionId
    if (existing !== undefined && agent.containerState === 'running') return { ok: true, sessionId: existing }
    const outcome = await runProactiveAction('ensureAgentSession', { agentId: agent.id, startContainer: true })
    if (!outcome.ok) return outcome
    if (outcome.value !== null && typeof outcome.value === 'object' && !Array.isArray(outcome.value)) {
      const sessionId = (outcome.value as { readonly sessionId?: unknown }).sessionId
      if (typeof sessionId === 'string' && sessionId.trim() !== '') return { ok: true, sessionId }
    }
    return { ok: false, key: 'reason.proactive.unavailable' }
  }

  const openAgentSurface = async (agent: ProactiveAgentPresence, surface: AgentComputerSurface): Promise<HomeOutcome> => {
    const result = await resolveResidentSession(agent)
    if (!result.ok) return result
    const { sessionId } = result
    if (surface === 'browser' || surface === 'desktop') {
      const envOpener = optionalService(ctx, 'environmentViewTab') as {
        readonly open?: (options: { readonly sessionId: string; readonly surface: 'browser' | 'desktop' }) => Promise<void>
      } | undefined
      if (envOpener?.open === undefined) return { ok: false, key: 'reason.proactive.unavailable' }
      await envOpener.open({ sessionId, surface })
    } else {
      const sidebarRight = optionalService(ctx, 'sidebarRight') as {
        readonly openSessionTab?: (targetSessionId: string, kind: string) => void
      } | undefined
      if (sidebarRight?.openSessionTab === undefined) return { ok: false, key: 'reason.proactive.unavailable' }
      sidebarRight.openSessionTab(sessionId, surface)
    }
    return { ok: true, value: null }
  }

  const EMPTY_PROACTIVE_SNAPSHOT: ProactiveSnapshot = {
    now: 0,
    phase: 'idle',
    paused: false,
    presence: {
      state: 'unknown',
      idleSeconds: 0,
      windowVisible: true,
      windowFocused: true,
      typing: false,
      withinActiveHours: true,
      environmentBusy: false,
      busyReasons: [],
      canInterrupt: true,
      gateReason: 'ready',
      idleOnly: false,
    },
    silentTickCount: 0,
    foldedTicks: [],
    digests: [],
    thoughts: [],
    dreamStatus: { dreaming: false, totalCycles: 0, unconsumedNotes: 0 },
    dreamNotes: [],
    asyncTasks: [],
    environments: [],
    circuitBreakers: [],
    agents: [],
    devices: [],
    deliverables: [],
  }

  function EmbeddedAgentPresence(params: AgentPresenceBridgeParams) {
    const current = useSyncExternalStore(
      listener => proactiveView.subscribe(listener),
      () => proactiveView.getSnapshot(),
      () => proactiveView.getSnapshot(),
    )
    const snap = current.status === 'ready' ? current.snapshot : EMPTY_PROACTIVE_SNAPSHOT
    return createElement(AgentPresencePanel, {
      t,
      snapshot: snap,
      agentId: params.agentId,
      agentName: params.agentName,
      ...(params.dmChannelId === undefined ? {} : { dmChannelId: params.dmChannelId }),
      run: runProactiveAction,
      embedded: true,
      onOpenDm: openAgentDm,
      onStartCollab: startAgentCollab,
      onOpenSurface: openAgentSurface,
      onOpenDeliverable: openDeliverableTarget,
    })
  }

  ctx.effect(() => {
    const bridgeHost = globalThis as Record<symbol, AgentPresenceBridgeRenderer | undefined>
    const renderer: AgentPresenceBridgeRenderer = params => createElement(EmbeddedAgentPresence, params)
    bridgeHost[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL] = renderer
    return () => {
      if (bridgeHost[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL] === renderer) {
        Reflect.deleteProperty(bridgeHost, AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL)
      }
    }
  }, 'client-ui-home-inbox: agent presence bridge')

  // Single unified top-right chrome status/activity & agent-presence button so the chrome never crowds.
  ctx.slots.inject('sidebar.right.chrome.leading', () => ctx.slots.register({
    name: 'sidebar.right.chrome.leading',
    id: 'home.proactive-activity',
    order: 20,
    locale: NS,
    inject: () => ({
      hooks: { proactive: proactiveView },
      run: runProactiveAction,
      onTakeControl: openEnvironmentTarget,
      onOpenTarget: openActivityTarget,
      onOpenDm: openAgentDm,
      onStartCollab: startAgentCollab,
      onOpenSurface: openAgentSurface,
      onOpenDeliverable: openDeliverableTarget,
    }),
  }, AmbientStatusDot))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'home.guided-tour',
    locale: NS,
    inject: () => {
      const shell = layout()
      const settingsNavigation = optionalService(ctx, 'settingsNavigation') as { readonly openSection: (section: string) => void } | undefined
      const openDocsPage = optionalService(ctx, 'uiSpaceDocsOpener') as ((pageId: string) => boolean) | undefined
      return {
        hooks: { tour: tourState, status: tourStatus },
        run: runTourAction,
        onStepChange: (step: number) => {
          const current = tourState.getSnapshot()
          tourState.set({ ...current, step })
        },
        onClose: () => {
          const current = tourState.getSnapshot()
          if (current.open) tourState.set({ ...current, open: false })
        },
        onFinish: () => {
          void run('dismissOnboarding', { dismissed: true })
        },
        onNavigatePanel: shell === undefined ? undefined : (panel: string) => {
          if (hasPanel(panel)) shell.selectPanel(panel as MainPanelId)
        },
        onOpenModels: settingsNavigation === undefined ? undefined : () => {
          settingsNavigation.openSection('models')
        },
        onOpenDoc: (docId: string) => {
          if (openDocsPage !== undefined) {
            openDocsPage(docId)
          } else if (shell !== undefined && hasPanel('docs')) {
            shell.selectPanel('docs' as MainPanelId)
          }
        },
        onOpenAutomations: shell === undefined || !hasPanel('automations') ? undefined : () => {
          shell.selectPanel('automations' as MainPanelId)
        },
      }
    },
  }, GuidedTourOverlay))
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
      if (typeof window !== 'undefined' && /^#\/session(?:\/|\?|$)/i.test(window.location.hash.trim())) return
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
