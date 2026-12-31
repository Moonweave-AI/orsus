/** Source-safe Home page browser registration: the main panel, its sidebar entry, and the Getting started pill. */

import { requestWords } from '../inbox/request.ts'
import type { InboxActivity, InboxRequest } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { activityTitle } from '../inbox/model.ts'
import { registerCaptureShortcut } from './capture-shortcut.ts'
import { createRecentPages } from './recents.ts'
import { RecentCleared, type ClearedRecents } from './RecentCleared.tsx'
import { createElement } from 'react'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { ModelCatalog } from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SpaceMemberEntry } from '@moonweaveai/orsus-client-ui-space/client'
import { IconInboxOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { isSpaceViewer, type Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import '../inbox/kinds.ts'
import type { InboxEntity } from '../inbox/kinds.ts'
import { InboxHost } from '../inbox/InboxHost.tsx'
import { InboxBadge, InboxNotifications } from '../inbox/Surfaces.tsx'
import { createInboxContainer } from '../inbox/container.ts'
import { en as inboxEn, NS as INBOX_NS, zh as inboxZh } from '../inbox/locales.ts'
import { memberPanel } from '../client/member-panel.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import { registerPagePath } from '../client/paths.ts'
import { GuidedTourOverlay } from './GuidedTourModal.tsx'
import type { HomeAskInput } from './Capture.tsx'
import { Home } from './Home.tsx'
import { HomeIcon } from './HomeIcon.tsx'
import { HomeTopbar } from './HomeTopbar.tsx'
import { OnboardingPill } from './OnboardingPill.tsx'
import type { CaptureInput } from './entity.ts'
import { en, NS, zh, type HomeKey } from './locales.ts'
import { outcomeOf, viewOf, type HomeView } from './outcome.ts'
import type { TourSpaceStatus, TourState } from './tour.ts'
import type { HomeCaptureResult } from './types.ts'
import { type HomeClientSession, type HomeWorkspaceSlices } from './workspace-data.ts'
import { decideInboxAction, type InboxDecisionAction } from '../inbox/ApprovalDialog.tsx'
import { startPresenceReporter } from './presence-reporter.ts'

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
  readonly title?: string
  readonly displayTitle?: string
  readonly running?: boolean
  readonly updatedAt?: number
  readonly blank: boolean
  readonly origin?: string
  readonly parentId?: string
  readonly parentSessionId?: string
  readonly retainedBy: { readonly mainView?: number }
  readonly projectionValues?: {
    readonly todos?: readonly { readonly content?: string; readonly status?: string }[] | null
  }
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

/** Main panel id of the Home page. */
export const PANEL_ID = 'home' as MainPanelId

/** Main panel id of the workspace Inbox page, owned by this package. */
export const INBOX_PANEL = 'comms-inbox' as MainPanelId

/** Main panel id of the Projects page, which Home task menus open. */
const PROJECTS_PANEL = 'work-projects' as MainPanelId

/** Browser services required before Home is mounted. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'workspaceStore', 'breadcrumbs', 'sidePeek']

const NO_MEMBERS: readonly SpaceMemberEntry[] = []

/**
 * How often a shown Home reads the aggregate again for what no push announces: the day turning over and what a
 * connected app or an agent working on its own left without a task or run. Everything else arrives by push.
 */
export const REFRESH_MS = 5 * 60_000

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

function optionalService(ctx: ClientContext, key: string): unknown {
  return (ctx as { get(name: string): unknown }).get(key)
}

interface SessionCatalogRemote {
  readonly modelCatalog?: () => Promise<{ readonly ok: true; readonly value: ModelCatalog } | { readonly ok: false }>
}

async function fetchModelCount(ctx: ClientContext): Promise<number | undefined> {
  const remoteContainer = optionalService(ctx, 'remote')
  const raw = optionalService(ctx, 'remote.session')
    ?? (typeof remoteContainer === 'object' && remoteContainer !== null && 'session' in remoteContainer
      ? (remoteContainer as { readonly session?: unknown }).session
      : undefined)
  if (typeof raw !== 'object' || raw === null) return undefined
  const session = raw as SessionCatalogRemote
  if (typeof session.modelCatalog !== 'function') return undefined
  try {
    const response = await session.modelCatalog()
    if (!response.ok) return undefined
    const count = response.value.groups.reduce((sum, group) => sum + group.models.length, 0)
    return count === 0 && response.value.failures.length > 0 ? undefined : count
  } catch (_error) {
    // A failed catalog read cannot establish that a provider needs setup.
    return undefined
  }
}

function kindItems(raw: unknown): readonly Record<string, unknown>[] {
  if (typeof raw !== 'object' || raw === null || !('items' in raw) || !Array.isArray(raw.items)) return []
  return raw.items.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
}

function sameTourStatus(left: TourSpaceStatus, right: TourSpaceStatus): boolean {
  return left.docsCount === right.docsCount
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
  registerPagePath(ctx, PANEL_ID, () => ({ panel: t('panel') }))
  registerPagePath(ctx, INBOX_PANEL, () => ({ panel: tInbox('inbox') }))
  const view: Source<HomeView> = kit.deriveSource(store.select(state => state.kinds.home), viewOf)
  const captureShortcut = registerCaptureShortcut(ctx, PANEL_ID, () => t('capture.label'))
  const recentPages = createRecentPages()
  const locale = formatLocaleSource(ctx.locale)
  const run = async (action: string, input: JsonValue) => outcomeOf(await store.act(action, input))
  const kinds = (state: { readonly kinds: Readonly<Record<string, unknown>> }, key: string): unknown => state.kinds[key]
  const viewer = store.select(state => isSpaceViewer(kindItems(kinds(state, 'person'))))
  const inboxSource = store.select(state => kinds(state, 'inbox'))
  const docSource = store.select(state => kinds(state, 'doc'))
  const projectSource = store.select(state => kinds(state, 'project'))
  const taskSource = store.select(state => kinds(state, 'task'))
  const tourState = createSnapshotStore<TourState>({ open: false, step: 0 })
  const tourStatus = createSnapshotStore<TourSpaceStatus>({
    docsCount: 0,
    agentsCount: 0,
    projectsCount: 0,
    tasksCount: 0,
    modelsConfigured: false,
    modelCount: undefined,
  })
  let liveModelCount: number | undefined
  let modelRead = 0
  let disposed = false
  let homeMountedCount = 0
  let homeRefreshTimer: ReturnType<typeof setInterval> | undefined
  let homeKindsLoaded = false
  let topbarActive = false
  const customizingState = createSnapshotStore(false)

  const sessionService = (): {
    readonly list?: { getSnapshot(): HomeSessionList; subscribe?: (listener: () => void) => () => void }
  } | undefined => optionalService(ctx, 'sessions') as {
    readonly list?: { getSnapshot(): HomeSessionList; subscribe?: (listener: () => void) => () => void }
  } | undefined

  const readClientSessions = (): readonly HomeClientSession[] => {
    const byId = sessionService()?.list?.getSnapshot().byId
    if (byId === undefined) return []
    const out: HomeClientSession[] = []
    for (const entry of Object.values(byId)) {
      if (entry === undefined) continue
      const activeTodo = entry.projectionValues?.todos?.find(item => item.status === 'in_progress')?.content
      out.push({
        id: entry.id,
        ...(entry.title === undefined ? {} : { title: entry.title }),
        displayTitle: entry.displayTitle ?? entry.title ?? '',
        blank: entry.blank,
        running: entry.running === true,
        updatedAt: entry.updatedAt ?? 0,
        ...(entry.origin === undefined ? {} : { origin: entry.origin }),
        ...(activeTodo === undefined ? {} : { stepHint: activeTodo }),
      })
    }
    return out
  }

  const allKindsSource = store.select(state => state.kinds)
  let cachedKindsRaw: unknown
  let cachedSessionsRef: unknown
  let cachedSlices: HomeWorkspaceSlices | undefined
  const readWorkspaceSlices = (): HomeWorkspaceSlices => {
    const kindsSnap = allKindsSource.getSnapshot()
    const sessSnap = sessionService()?.list?.getSnapshot()
    if (
      cachedSlices !== undefined
      && kindsSnap === cachedKindsRaw
      && sessSnap === cachedSessionsRef
    ) {
      return cachedSlices
    }
    cachedKindsRaw = kindsSnap
    cachedSessionsRef = sessSnap
    const allKinds = kindsSnap as Readonly<Record<string, unknown>>
    const nextSlices: HomeWorkspaceSlices = {
      projects: kindItems(allKinds['project']),
      tasks: kindItems(allKinds['task']),
      milestones: kindItems(allKinds['milestone']),
      blocks: kindItems(allKinds['block']),
      runs: kindItems(allKinds['run']),
      people: kindsSnap.person?.items ?? [],
      goals: kindItems(allKinds['goal']),
      docs: kindItems(allKinds['doc']),
      files: kindItems(allKinds['file']),
      inbox: kindsSnap.inbox?.items ?? [],
      groups: kindItems(allKinds['group']),
      workSessions: kindItems(allKinds['session']),
      sessions: readClientSessions(),
    }
    cachedSlices = nextSlices
    return nextSlices
  }

  const workspaceSlicesSource: Source<HomeWorkspaceSlices> = {
    getSnapshot: readWorkspaceSlices,
    subscribe: (listener) => {
      const stopStore = allKindsSource.subscribe(listener)
      const stopSess = sessionService()?.list?.subscribe?.(listener)
      return () => { stopStore(); stopSess?.() }
    },
  }

  const startHomeVisibilityTimer = (): void => {
    if (disposed || homeMountedCount <= 0 || homeRefreshTimer !== undefined) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    homeRefreshTimer = setInterval(() => {
      if (!disposed && homeMountedCount > 0) void store.refetch('home')
    }, REFRESH_MS)
  }

  const stopHomeVisibilityTimer = (): void => {
    if (homeRefreshTimer !== undefined) {
      clearInterval(homeRefreshTimer)
      homeRefreshTimer = undefined
    }
  }

  const onVisibleMount = (): (() => void) => {
    homeMountedCount += 1
    if (!homeKindsLoaded && !disposed) {
      homeKindsLoaded = true
      for (const extraKind of ['project', 'task', 'milestone', 'block', 'run', 'goal', 'file', 'group', 'session']) {
        void rawStore.load(extraKind)
      }
    }
    startHomeVisibilityTimer()
    const onVisibility = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') stopHomeVisibilityTimer()
      else {
        // A page that was hidden may be far behind on what the slow check covers.
        if (!disposed) void store.refetch('home')
        startHomeVisibilityTimer()
      }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      homeMountedCount = Math.max(0, homeMountedCount - 1)
      if (homeMountedCount === 0) stopHomeVisibilityTimer()
    }
  }

  const syncTourStatus = (): void => {
    const currentView = view.getSnapshot()
    const currentHome = currentView.status === 'ready' ? currentView.home : undefined
    const docsCount = kindItems(docSource.getSnapshot()).filter(item => item['trashed'] !== true).length
    const workProjectsCount = kindItems(projectSource.getSnapshot()).filter(item => item['status'] === 'active').length
    const workTasksCount = kindItems(taskSource.getSnapshot()).filter(item => item['trashed'] !== true && item['archived'] !== true).length
    const homeTasksCount = currentHome === undefined
      ? 0
      : Math.max(currentHome.openTitles.length, currentHome.today.filter(row => row.type === 'task').length + currentHome.later.length)
    const next: TourSpaceStatus = {
      docsCount,
      agentsCount: currentHome?.choices.agents.length ?? 0,
      projectsCount: Math.max(currentHome?.choices.projects.length ?? 0, workProjectsCount),
      tasksCount: Math.max(homeTasksCount, workTasksCount),
      modelsConfigured: (liveModelCount ?? 0) > 0 || currentHome?.onboarding.steps.some(step => step.id === 'model' && step.done) === true,
      modelCount: liveModelCount,
    }
    if (!sameTourStatus(tourStatus.getSnapshot(), next)) tourStatus.set(next)
  }

  const refreshModels = (): void => {
    const read = ++modelRead
    if (liveModelCount === 0) {
      liveModelCount = undefined
      syncTourStatus()
    }
    void fetchModelCount(ctx).then((count) => {
      if (disposed || read !== modelRead || count === liveModelCount) return
      liveModelCount = count
      syncTourStatus()
    })
  }

  const openTour = (): void => {
    refreshModels()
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

  ctx.effect(() => {
    disposed = false
    void store.load('home')
    // Person records register each agent's stored portrait with the avatar primitive.
    void rawStore.load('person')
    void rawStore.load('doc')
    refreshModels()
    const presence = startPresenceReporter({
      isEnabled: () => {
        if (disposed || view.getSnapshot().status !== 'ready') return false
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
    // The first report waits until the Host serves this member.
    let flushedPresence = false
    const flushPresence = (): void => {
      if (flushedPresence || view.getSnapshot().status !== 'ready') return
      flushedPresence = true
      void presence.flush()
    }
    const refresh = (): void => { void store.refetch('home') }
    const stopInbox = inboxSource.subscribe(refresh)
    const stopTasks = taskSource.subscribe(() => { refresh(); syncTourStatus() })
    const stopBlocks = store.select(state => kinds(state, 'block')).subscribe(refresh)
    const stopRuns = store.select(state => kinds(state, 'run')).subscribe(refresh)
    // A Session that starts or ends changes what Home counts and lists; its steps and tools do not.
    const runningSessions = (): string => (kit.getLiveWork()?.sessions ?? []).map(session => session.sessionId).sort().join()
    let shownRunning = runningSessions()
    const stopLive = kit.subscribeLiveWork(() => {
      const next = runningSessions()
      if (next === shownRunning) return
      shownRunning = next
      refresh()
    })
    const stopDocs = docSource.subscribe(syncTourStatus)
    const stopProjects = projectSource.subscribe(syncTourStatus)
    const stopView = view.subscribe(syncTourStatus)
    const stopPresence = view.subscribe(flushPresence)
    const stopAccess = ctx.uiSpaceMemberAccess.subscribe(() => { refreshModels(); syncTourStatus() })
    changes?.addEventListener('change', refresh)
    syncTourStatus()
    flushPresence()
    return () => {
      disposed = true
      stopHomeVisibilityTimer()
      presence.dispose()
      stopInbox()
      stopTasks()
      stopBlocks()
      stopRuns()
      stopLive()
      stopDocs()
      stopProjects()
      stopView()
      stopPresence()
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
  const help = kit.memberPageHelp(name => optionalService(ctx, name))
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
    if (item.workSession !== undefined) {
      // Looking at the work counts as having read the card; answering it closes it.
      void store.act('markInboxRead', { id: item.id })
      openSessionDirect(item.workSession)
      return
    }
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
  ctx.effect(() => ctx.provide('uiCommsOpenInboxItem', focusInboxPanel), 'client-ui-home-inbox: open inbox item')

  const openSettings = (section: string): (() => void) | undefined => {
    const navigation = (): { readonly openSection: (id: string) => void } | undefined =>
      optionalService(ctx, 'settingsNavigation') as { readonly openSection: (id: string) => void } | undefined
    return navigation() === undefined ? undefined : () => { navigation()?.openSection(section) }
  }

  // Each shown page is recorded once its path and address are both written.
  ctx.effect(() => {
    // `IBreadcrumbs` declares registration only; the layout's registry, the one provider, also publishes the shown path.
    const path = (ctx.breadcrumbs as ClientContext['breadcrumbs'] & {
      readonly current: { getSnapshot(): readonly { readonly label: string }[]; subscribe(listener: () => void): () => void }
    }).current
    const record = (): void => {
      queueMicrotask(() => {
        const home = view.getSnapshot()
        const label = path.getSnapshot().at(-1)?.label
        if (home.status !== 'ready' || label === undefined || label === '') return
        recentPages.track(home.home.id, { to: window.location.hash, label })
      })
    }
    window.addEventListener('hashchange', record)
    const stop = path.subscribe(record)
    return () => { stop(); window.removeEventListener('hashchange', record) }
  }, 'client-ui-home-inbox: record opened pages')

  const clearedRecents = createSnapshotStore<ClearedRecents | null>(null)
  ctx.inject(['commandPalette'], (scope) => {
    const palette = optionalService(scope, 'commandPalette') as {
      registerItem(item: {
        id: string
        title: string
        section: 'commands'
        keywords: readonly string[]
        onSelect: () => void
      }): () => void
    }
    scope.effect(() => palette.registerItem({
      id: 'home:clear-recent',
      title: t('recent.command'),
      section: 'commands',
      keywords: ['clear', 'recent'],
      onSelect: () => {
        const home = view.getSnapshot()
        if (home.status !== 'ready') return
        const member = home.home.id
        const pages = recentPages.source.getSnapshot()[member] ?? []
        if (pages.length === 0) return
        recentPages.set(member, [])
        clearedRecents.set({ member, pages })
      },
    }), 'client-ui-home-inbox: clear recent command')
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'home-recent-cleared', locale: NS,
      inject: () => ({
        hooks: { cleared: clearedRecents },
        onUndo: (cleared: ClearedRecents) => {
          recentPages.set(cleared.member, cleared.pages)
          clearedRecents.set(null)
        },
        onDone: () => { clearedRecents.set(null) },
      }),
    }, RecentCleared))
  })

  const workByMember = new WeakMap<AbortSignal, Map<string, string>>()
  const injected = () => {
    const calendarPanel = (['work-calendar', 'calendar', 'work-projects', 'projects', 'teams'] as const).find(hasPanel) as MainPanelId | undefined
    const agentsPanel = (['org-chart', 'swarm'] as const).find(hasPanel) as MainPanelId | undefined
    const goalsPanel = (['goals', 'work-projects'] as const).find(hasPanel) as MainPanelId | undefined
    const appsPanel = (['customize', 'plugins'] as const).find(hasPanel) as MainPanelId | undefined
    const shell = layout()
    const navigateSetup = ctx.get('uiSpaceNavigateSetup')
    const openDocsPage = optionalService(ctx, 'uiSpaceDocsOpener') as ((pageId: string) => boolean) | undefined
    const openChannelService = optionalService(ctx, 'uiCommsOpenChannel') as ((channelId: string) => void) | undefined
    return {
      hooks: {
        view,
        workspace: workspaceSlicesSource,
        customizing: customizingState,
        locale,
        recents: recentPages.source,
        viewer,
        captureShortcut,
      },
      setRecents: recentPages.set,
      openRecent: (to: string) => { window.location.hash = to },
      run,
      reload: () => { void store.refetch('home') },
      memberAccess: ctx.uiSpaceMemberAccess,
      signInMessage: t('error.unauthenticated'),
      help,
      openItem: focusInboxPanel,
      activityTitle: (activity: InboxActivity) => activityTitle(activity, tInbox),
      requestTitle: (request: InboxRequest) => requestWords(request, tInbox).title,
      requestDetail: (request: InboxRequest) => requestWords(request, tInbox).detail,
      tInbox,
      approvalCards: {
        t: ctx.locale.bind('approval'),
        resolveText: (text: { readonly en: string; readonly [locale: string]: string }) => ctx.locale.resolveText(text),
      },
      decideInbox: async (decision: InboxDecisionAction) => {
        const res = await decideInboxAction((name, input) => store.act(name, input), decision, tInbox)
        if (!res.ok) return res
        void store.refetch('home')
        void rawStore.refetch('inbox')
        const undoDecision = res.undo
        return {
          ok: true as const,
          ...(undoDecision === undefined ? {} : {
            undo: async () => {
              const undone = outcomeOf(await undoDecision())
              if (undone.ok) {
                void store.refetch('home')
                void rawStore.refetch('inbox')
              }
              return undone
            },
          }),
        }
      },
      onAsk: async ({ prompt, agentId, projectId }: HomeAskInput) => {
        const member = ctx.uiSpaceMemberAccess.getSnapshot().signal
        if (member === undefined || member.aborted) return false
        const sessions = workByMember.get(member) ?? new Map<string, string>()
        workByMember.set(member, sessions)
        const destination = JSON.stringify([projectId, agentId])
        const previous = sessions.get(destination)
        const title = prompt.slice(0, 60)
        const home = view.getSnapshot()
        if (home.status !== 'ready') return false
        const slices = workspaceSlicesSource.getSnapshot()
        const binding = previous === undefined ? undefined : slices.workSessions.find(row =>
          row['sessionId'] === previous || row['id'] === previous)
        const reusable = previous !== undefined && sessionService()?.list?.getSnapshot().byId[previous] !== undefined
          && binding?.['status'] !== 'closed' && binding?.['agent'] === agentId
        const project = projectId === undefined ? undefined : home.home.choices.projects.find(row => row.id === projectId)
        if (projectId !== undefined && project === undefined) return false
        const opened = await kit.openSessionWithPrompt({
          sessionId: reusable ? previous : undefined,
          continueExisting: true,
          signal: member,
          get: name => optionalService(ctx, name),
          title,
          prompt: project !== undefined ? `${prompt}\n\n${t('capture.askProject', { name: project.title })}` : prompt,
          ...(agentId === undefined ? {} : {
            bindAgent: async (sessionId: string): Promise<void> => {
              member.throwIfAborted()
              const bound = await store.act('bindSessionAgent', { sessionId, agent: agentId, title })
              member.throwIfAborted()
              if (!bound.ok) throw new Error(t('capture.askAgentFailed'))
            },
            createViaStore: async (cwd: string | undefined): Promise<unknown> => {
              member.throwIfAborted()
              const created = await store.act('createSession', { agent: agentId, title, ...(cwd === undefined ? {} : { cwd }) })
              return created.ok ? created.value : undefined
            },
          }),
          closePanel: () => { layout()?.selectPanel(null) },
        })
        if (opened === undefined || ctx.uiSpaceMemberAccess.getSnapshot().signal !== member) return false
        sessions.set(destination, opened.id)
        return true
      },
      openSession: openSessionDirect,
      startNewSession: shell === undefined ? undefined : () => { shell.selectPanel(null) },
      openDoc: (docId: string) => {
        if (openDocsPage !== undefined) { openDocsPage(docId); return }
        if (shell !== undefined && hasPanel('docs')) shell.selectPanel('docs' as MainPanelId)
      },
      openFile: (fileId: string) => {
        const router = optionalService(ctx, 'entityRouter') as
          { readonly open: (ref: { readonly kind: 'file'; readonly id: string }, mode: 'main') => void } | undefined
        if (router !== undefined) { router.open({ kind: 'file', id: fileId }, 'main'); return }
        if (shell !== undefined && hasPanel('files')) shell.selectPanel('files' as MainPanelId)
      },
      openChannel: openChannelService,
      openInbox: shell === undefined || !hasPanel(INBOX_PANEL) ? undefined : () => { shell.selectPanel(INBOX_PANEL) },
      openAutomations: shell === undefined || !hasPanel('automations') ? undefined : () => { shell.selectPanel('automations' as MainPanelId) },
      openCalendar: shell === undefined || calendarPanel === undefined ? undefined : () => { shell.selectPanel(calendarPanel) },
      openProjects: shell === undefined || !hasPanel(PROJECTS_PANEL) ? undefined : (id?: string) => {
        if (id === undefined) shell.selectPanel(PROJECTS_PANEL)
        else window.location.hash = `#/projects/project/${encodeURIComponent(id)}`
      },
      openTask: shell === undefined || !hasPanel(PROJECTS_PANEL) ? undefined : (id: string) => {
        window.location.hash = `#/projects/task/${encodeURIComponent(id)}`
      },
      openGoals: shell === undefined || goalsPanel === undefined ? undefined : (id?: string) => {
        if (id === undefined) shell.selectPanel(goalsPanel)
        else window.location.hash = `#/projects/goals/${encodeURIComponent(id)}`
      },
      openAgents: shell === undefined || agentsPanel === undefined ? undefined : () => { shell.selectPanel(agentsPanel) },
      openApps: shell !== undefined && appsPanel !== undefined
        ? () => { shell.selectPanel(appsPanel) }
        : () => { window.location.hash = '#/customize' },
      setupFolder: navigateSetup === undefined ? undefined : () => { navigateSetup('settings') },
      invitePeople: navigateSetup !== undefined
        ? () => { navigateSetup('members-invite') }
        : shell !== undefined && agentsPanel !== undefined
          ? () => { shell.selectPanel(agentsPanel) }
          : undefined,
      topbarMounted: topbarActive,
      setCustomizingOpen: (open: boolean) => { customizingState.set(open) },
      onVisibleMount,
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  const panelInfoSource: Source<{ readonly activePanelId: string | null }> = {
    getSnapshot: () => layout()?.panelInfo.getSnapshot() ?? { activePanelId: null },
    subscribe: listener => layout()?.panelInfo.subscribe(listener) ?? (() => {}),
  }
  ctx.slots.inject('shell.topbar', () => {
    topbarActive = true
    const unregister = ctx.slots.register({
      name: 'shell.topbar',
      id: 'home.actions',
      locale: NS,
      inject: () => ({
        panelId: PANEL_ID,
        hooks: { panelInfo: panelInfoSource, view, viewer },
        onOpenCustomize: () => { customizingState.set(true) },
      }),
    }, HomeTopbar)
    return () => {
      topbarActive = false
      unregister()
    }
  })
  const memberDirectory = (): ClientContext['uiSpaceMembers'] | undefined =>
    optionalService(ctx, 'uiSpaceMembers') as ClientContext['uiSpaceMembers'] | undefined
  const members: Source<readonly SpaceMemberEntry[]> = {
    getSnapshot: () => memberDirectory()?.getSnapshot().members ?? NO_MEMBERS,
    subscribe: listener => memberDirectory()?.subscribe(listener) ?? (() => {}),
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: INBOX_PANEL,
    locale: INBOX_NS,
    inject: () => ({
      ...inbox,
      hooks: { ...inbox.hooks, locale, members },
      t: tInbox,
      cards: { t: ctx.locale.bind('approval'), resolveText: (text: { readonly en: string; readonly [locale: string]: string }) => ctx.locale.resolveText(text) },
      onFocusItem,
      onOpenNotifications: openSettings('general'),
      onOpenAgentSettings: openSettings('agents'),
      onOpenSource: openApprovalSource,
    }),
  }, kit.memberGate(name => optionalService(ctx, name), InboxHost)))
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
        hooks: { inbox: inbox.hooks.inbox, items: inbox.hooks.items, enabled },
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
        hooks: { view, tour: tourState, status: tourStatus }, run,
        onOpenChecklist: refreshModels,
        onOpenTour: openTour,
        open: {
          ...settingsNavigation === undefined ? {} : { model: go(() => { settingsNavigation.openSection('models') }) },
          ...navigate === undefined ? {} : {
            invite: go(() => { navigate('members-invite') }),
            folder: go(() => { navigate('settings') }),
            ...(hasPanel('work-projects') || hasPanel('teams')) ? { project: go(() => { if (hasPanel('work-projects') && shell !== undefined) shell.selectPanel('work-projects' as MainPanelId); else navigate('project') }) } : {},
          },
          ...shell === undefined ? {} : { task: go(() => { shell.selectPanel(PANEL_ID) }), agent: go(() => { shell.selectPanel(hasPanel('org-chart') ? 'org-chart' as MainPanelId : PANEL_ID) }) },
        },
      }
    },
  }, OnboardingPill))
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
    const sessions = (navigation.get('sessions' as string) as { readonly list: { getSnapshot(): HomeSessionList; subscribe(listener: () => void): () => void } }).list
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
