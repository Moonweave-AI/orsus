/** Browser entry of the work pages: registers the Projects and Calendar main panels and their sidebar entries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createElement, type ReactNode } from 'react'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { KindName } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { createSnapshotStore, type SnapshotSelectorHook, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { IconCalendarOutlineRegular, IconFolderKanbanOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'
import { CalendarContainer, ProjectsContainer, WorkTaskPeekContainer, type ContainerProps } from './containers.tsx'
import type { WorkTab } from './projects/Workspace.tsx'
import { registerWorkEntityAdapters } from './entity-adapters.tsx'
import { en, NS, zh, type WorkKey } from './locales.ts'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { memberGate } from './member-gate.ts'

import type {
  AttachmentEntity, AutomationEntity, BlockEntity, BoardPager, MilestoneEntity,
  ProjectEntity, RunEntity, RunLogEntry, ScheduleEntity, TaskEntity,
} from './types.ts'

export type {
  AttachmentEntity, AutomationEntity, BlockEntity, MilestoneEntity, ProjectEntity, RunEntity, RunLogEntry, ScheduleEntity, TaskEntity,
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open the Projects page and launch the New Task dialog. */
    uiWorkNewTask?: () => boolean
    /** Open the Projects page and launch the New Project dialog. */
    uiWorkNewProject?: () => boolean
    /** Open the Projects page and focus one project in ProjectPeek. */
    uiWorkOpenProject?: (projectId: string) => boolean
    /** Open the unified workspace directly on the Goals tab. */
    uiWorkOpenGoals?: () => boolean
    /** Open the unified workspace directly on the Calendar tab. */
    uiWorkOpenCalendar?: () => boolean
    /** Embedded Goals renderer provided by client-ui-goals-dashboards for the unified 4-tab workspace. */
    uiGoalsWorkspaceComponent?: (props: { readonly toolbarHost: HTMLElement | null; readonly peekHost: HTMLElement | null }) => ReactNode
    /** Optional Inbox item opener provided by client-ui-comms. */
    uiCommsOpenInboxItem?: (id: string) => void
    /** Optional Comms channel opener provided by client-ui-comms, with optional message anchor. */
    uiCommsOpenChannel?: (channelId: string, options?: { readonly messageId?: string | undefined }) => void
    /** Optional document opener provided by client-ui-docs. */
    uiSpaceDocsOpener: (pageId: string) => boolean
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Projects and Calendar page copy. */
    'work': WorkKey
  }
}

/** Main panel id of the Projects page. */
export const PROJECTS_PANEL = 'work-projects' as MainPanelId

/** Main panel id of the Calendar page. */
export const CALENDAR_PANEL = 'work-calendar' as MainPanelId

const TAB_HASH: Readonly<Record<WorkTab, string>> = {
  tasks: '#/projects',
  projects: '#/projects/overview',
  goals: '#/projects/goals',
  calendar: '#/projects/calendar',
}

/** Side-peek kind id of a work task preview (`shell.peek` key). */
export const WORK_TASK_PEEK = 'work-task' as PeekKind

/** Required browser services: slots, localized copy, breadcrumbs, and the workspace store. */
export const inject = ['slots', 'locale', 'breadcrumbs', 'workspaceStore']

/** Projects panel wrapper that remounts {@link ProjectsContainer} when returning to the Projects root breadcrumb. */
function ProjectsPanel({ useResetEpoch, ...props }: ContainerProps & { readonly useResetEpoch: SnapshotSelectorHook<number> }) {
  const epoch = useResetEpoch(value => value)
  return createElement(ProjectsContainer, { ...props, key: epoch })
}

/**
 * Register the dictionary, both main panels, breadcrumbs, and their sidebar entries.
 * @param ctx - Client Context carrying the injected services.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-work: dictionaries')
  const t = ctx.locale.bind(NS)
  const createListeners = new Set<(kind: 'task' | 'project') => void>()
  let pendingCreate: 'task' | 'project' | undefined
  const onCreateRequest = (listener: (kind: 'task' | 'project') => void): () => void => {
    createListeners.add(listener)
    if (pendingCreate !== undefined) {
      const kind = pendingCreate
      pendingCreate = undefined
      listener(kind)
    }
    return () => { createListeners.delete(listener) }
  }
  const triggerCreate = (kind: 'task' | 'project'): void => {
    ctx.get('layout')?.selectPanel(PROJECTS_PANEL)
    if (createListeners.size === 0) pendingCreate = kind
    else for (const listener of createListeners) listener(kind)
  }
  const taskFocusListeners = new Set<(taskId: string) => void>()
  let pendingTaskFocus: string | undefined
  const onFocusTask = (listener: (taskId: string) => void): () => void => {
    taskFocusListeners.add(listener)
    if (pendingTaskFocus !== undefined) {
      const taskId = pendingTaskFocus
      pendingTaskFocus = undefined
      listener(taskId)
    }
    return () => { taskFocusListeners.delete(listener) }
  }
  const showTask = (taskId: string): void => {
    pendingProjectFocus = undefined
    pendingClearPeek = false
    if (taskFocusListeners.size === 0) pendingTaskFocus = taskId
    else for (const listener of taskFocusListeners) listener(taskId)
  }
  const projectFocusListeners = new Set<(projectId: string) => void>()
  let pendingProjectFocus: string | undefined
  const onFocusProject = (listener: (projectId: string) => void): () => void => {
    projectFocusListeners.add(listener)
    if (pendingProjectFocus !== undefined) {
      const projectId = pendingProjectFocus
      pendingProjectFocus = undefined
      listener(projectId)
    }
    return () => { projectFocusListeners.delete(listener) }
  }
  const showProject = (projectId: string): void => {
    pendingTaskFocus = undefined
    pendingClearPeek = false
    if (projectFocusListeners.size === 0) pendingProjectFocus = projectId
    else for (const listener of projectFocusListeners) listener(projectId)
  }
  let taskPeekRegistered = false
  const openTaskPeek = (taskId: string): boolean => {
    const sidePeek = ctx.get('sidePeek')
    if (!taskPeekRegistered || sidePeek === undefined) return false
    return sidePeek.open({ kind: WORK_TASK_PEEK, id: taskId as PeekId })
  }
  const closePeek = (): void => {
    ctx.get('sidePeek')?.close()
  }
  const clearPeekListeners = new Set<() => void>()
  let pendingClearPeek = false
  const onClearPeek = (listener: () => void): () => void => {
    clearPeekListeners.add(listener)
    if (pendingClearPeek) {
      pendingClearPeek = false
      listener()
    }
    return () => { clearPeekListeners.delete(listener) }
  }
  const clearPeek = (): void => {
    pendingTaskFocus = undefined
    pendingProjectFocus = undefined
    closePeek()
    if (clearPeekListeners.size === 0) pendingClearPeek = true
    else for (const listener of clearPeekListeners) listener()
  }
  const workTab = createSnapshotStore<WorkTab>('tasks')
  let lastHash: string | undefined
  const firstSegment = (value: string): string => value.replace(/\/.*/su, '').trim()
  const safeDecodeHashSegment = (value: string): string => {
    try {
      return decodeURIComponent(value)
    } catch (_error) {
      // Malformed percent-encoding falls back to the raw segment rather than throwing on navigation.
      return value
    }
  }
  const syncWorkRouteFromHash = (hash: string, reopen = false): void => {
    if (hash === lastHash && !reopen) return
    lastHash = hash
    const rawHash = hash.replace(/\?.*/su, '').trim()
    const lower = rawHash.toLowerCase().replace(/^#\/(goals|calendar)(?=\/|$)/, '#/projects/$1')
    const path = lower.replace(/\/+$/, '')
    if (path === TAB_HASH.tasks || path === TAB_HASH.projects) {
      clearPeek()
      workTab.set(path === TAB_HASH.tasks ? 'tasks' : 'projects')
      return
    }
    if (path === TAB_HASH.tasks + '/tasks') {
      workTab.set('tasks')
      return
    }
    if (lower === TAB_HASH.goals || lower.startsWith(TAB_HASH.goals + '/')) {
      workTab.set('goals')
      return
    }
    if (lower === TAB_HASH.calendar || lower.startsWith(TAB_HASH.calendar + '/')) {
      workTab.set('calendar')
      return
    }
    if (lower.startsWith('#/projects/project/')) {
      const rawProjectId = firstSegment(rawHash.slice('#/projects/project/'.length))
      if (rawProjectId !== '') {
        workTab.set('projects')
        showProject(safeDecodeHashSegment(rawProjectId))
      }
      return
    }
    if (lower.startsWith('#/projects/')) {
      const prefix = lower.startsWith('#/projects/task/') ? '#/projects/task/' : '#/projects/'
      const rawTaskId = firstSegment(rawHash.slice(prefix.length))
      if (rawTaskId !== '') {
        workTab.set('tasks')
        showTask(safeDecodeHashSegment(rawTaskId))
      }
    }
  }
  ctx.inject(['layout'], (scope) => {
    const hash = scope.layout.hash
    if (hash === undefined) return
    const sync = (): void => { syncWorkRouteFromHash(hash.getSnapshot()) }
    sync()
    scope.effect(() => hash.subscribe(sync), 'client-ui-work: workspace route')
  })
  const navigate = (hash: string): void => {
    if (typeof window !== 'undefined' && window.location.hash !== hash) window.location.hash = hash
  }
  const selectWorkTab = (tab: WorkTab): void => { navigate(TAB_HASH[tab]) }
  const focusEntity = (hash: string): void => {
    navigate(hash)
    syncWorkRouteFromHash(hash, true)
    ctx.get('layout')?.selectPanel(PROJECTS_PANEL)
  }
  const focusTask = (taskId: string): void => { focusEntity(`#/projects/${encodeURIComponent(taskId)}`) }
  const focusProject = (projectId: string): void => { focusEntity(`#/projects/project/${encodeURIComponent(projectId)}`) }
  const goalsEmbedStore = createSnapshotStore<{
    readonly component: ((props: { readonly toolbarHost: HTMLElement | null; readonly peekHost: HTMLElement | null }) => ReactNode) | null
  }>({ component: null })
  ctx.inject(['uiGoalsWorkspaceComponent'], (scope) => {
    const component = scope.get('uiGoalsWorkspaceComponent')
    goalsEmbedStore.set({ component: component ?? null })
    scope.effect(() => () => { goalsEmbedStore.set({ component: null }) }, 'client-ui-work: goals embed component')
  })
  ctx.effect(() => ctx.provide('uiWorkNewTask', () => { triggerCreate('task'); return true }), 'client-ui-work: new task trigger')
  ctx.effect(() => ctx.provide('uiWorkNewProject', () => { triggerCreate('project'); return true }), 'client-ui-work: new project trigger')
  ctx.effect(() => ctx.provide('uiWorkOpenProject', (projectId: string) => { focusProject(projectId); return true }), 'client-ui-work: open project trigger')
  ctx.effect(() => ctx.provide('uiWorkOpenGoals', () => { selectWorkTab('goals'); return true }), 'client-ui-work: open goals tab trigger')
  ctx.effect(() => ctx.provide('uiWorkOpenCalendar', () => { selectWorkTab('calendar'); return true }), 'client-ui-work: open calendar tab trigger')
  let activeProject: string | null = null
  const resetEpoch = createSnapshotStore(0)
  const readDocWeekStartsSunday = (): boolean => (
    typeof document !== 'undefined' && document.documentElement.dataset['weekStart'] === 'sunday'
  )
  const weekStartsOnSunday = createSnapshotStore<boolean>(readDocWeekStartsSunday())
  ctx.inject(['weekStartPreference'], (scope) => {
    const pref = kit.optionalService(scope, 'weekStartPreference') as {
      readonly value?: {
        readonly getSnapshot: () => string
        readonly subscribe: (listener: () => void) => () => void
      }
      readonly startsOnSunday?: () => boolean
    } | undefined
    if (pref === undefined) return
    const syncWeekStart = (): void => {
      const sunday = typeof pref.startsOnSunday === 'function'
        ? pref.startsOnSunday()
        : pref.value?.getSnapshot() === 'sunday'
      weekStartsOnSunday.set(sunday)
    }
    syncWeekStart()
    scope.effect(() => pref.value?.subscribe(syncWeekStart) ?? (() => {}), 'client-ui-work: week start preference')
  })
  // The shell shows its connection bar while the Host state is known and not `connected`.
  const hostBanner = createSnapshotStore(false)
  ctx.inject(['connection'], (scope) => {
    const state = (kit.optionalService(scope, 'connection') as {
      readonly state?: { getSnapshot: () => string | undefined; subscribe: (listener: () => void) => () => void }
    } | undefined)?.state
    if (state === undefined) return
    const sync = (): void => {
      const current = state.getSnapshot()
      hostBanner.set(current !== undefined && current !== 'connected')
    }
    sync()
    scope.effect(() => state.subscribe(sync), 'client-ui-work: host connection bar')
  })
  const projectsCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: PROJECTS_PANEL, label: t('panel.projects') }])
  const calendarCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: CALENDAR_PANEL, label: t('panel.calendar') }])
  const resetProject = (): void => {
    activeProject = null
    syncCrumbs()
    resetEpoch.set(resetEpoch.getSnapshot() + 1)
    selectWorkTab('tasks')
    ctx.get('layout')?.selectPanel(PROJECTS_PANEL)
  }
  const syncCrumbs = (): void => {
    projectsCrumbs.set(activeProject === null
      ? [{ id: PROJECTS_PANEL, label: t('panel.projects') }]
      : [
        { id: `${PROJECTS_PANEL}:root`, label: t('panel.projects'), select: resetProject },
        { id: `${PROJECTS_PANEL}:project`, label: activeProject },
      ])
    calendarCrumbs.set([{ id: CALENDAR_PANEL, label: t('panel.calendar') }])
  }
  const onProjectCrumb = (projectName: string | null): void => {
    if (activeProject === projectName) return
    activeProject = projectName
    syncCrumbs()
  }
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(syncCrumbs)
    const unregisterProjects = ctx.breadcrumbs.register(PROJECTS_PANEL, projectsCrumbs)
    const unregisterCalendar = ctx.breadcrumbs.register(CALENDAR_PANEL, calendarCrumbs)
    return () => { stop(); unregisterProjects(); unregisterCalendar() }
  }, 'client-ui-work: breadcrumbs')
  const settingsNavigation = (): { readonly openSection: (id: string) => void } | undefined =>
    kit.optionalService(ctx, 'settingsNavigation') as { readonly openSection: (id: string) => void } | undefined
  const injected = () => {
    const store = ctx.workspaceStore
    const remoteWorkspace = (kit.optionalService(ctx, 'remote') as { readonly workspace?: BoardPager } | undefined)?.workspace
    let countsSubscribed = false
    const boardPager: BoardPager | undefined = remoteWorkspace === undefined ? undefined : {
      query: (request, signal) => {
        if (!countsSubscribed && request.kind === 'work_task_board') {
          countsSubscribed = true
          void store.load('work_task_board')
        }
        return remoteWorkspace.query(request, signal)
      },
    }
    return {
      ...(boardPager === undefined ? {} : { boardPager }),
      hooks: {
        snapshot: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) },
        resetEpoch,
        weekStartsOnSunday,
        hostBanner,
        goalsEmbed: goalsEmbedStore,
        workTab,
      },
      load: (kind: KindName) => {
        void store.load(kind)
        if (kind === 'run') void store.load('session' as KindName)
      },
      act: (name: string, input: JsonValue, options?: { readonly force?: boolean }) => (options === undefined ? store.act(name, input) :
        store.act(name, input, options)),
      activity: (filter: Parameters<typeof store.activity>[0]) => store.activity(filter),
      undo: (id: Parameters<typeof store.undo>[0]) => store.undo(id),
      refetch: () => { void store.refetch() },
      onCreateRequest,
      onFocusTask,
      onFocusProject,
      openTask: focusTask,
      onTabChange: selectWorkTab,
      onClearPeek,
      openTaskPeek,
      closePeek,
      onProjectCrumb,
      openInboxItem: (id: string) => {
        const open = ctx.get('uiCommsOpenInboxItem')
        if (open !== undefined) open(id)
        else ctx.get('layout')?.selectPanel('comms-inbox' as MainPanelId)
      },
      openProjects: () => { ctx.get('layout')?.selectPanel(PROJECTS_PANEL) },
      openCalendar: () => { selectWorkTab('calendar') },
      ...settingsNavigation() === undefined ? {} : { openAgentSettings: () => { settingsNavigation()?.openSection('agents') } },
      openDoc: (ref: string) => {
        const opener = ctx.get('uiSpaceDocsOpener')
        if (opener === undefined) return
        const kindsRecord = store.getSnapshot().kinds as Readonly<
          Record<string, { readonly items: readonly Record<string, unknown>[] } | undefined>
        >
        const docs = kindsRecord['doc']?.items ?? []
        const byId = docs.find(doc => doc['id'] === ref)
        if (byId !== undefined && typeof byId['id'] === 'string') { opener(byId['id']); return }
        const lower = ref.trim().toLowerCase()
        const byTitle = docs.find(doc => typeof doc['title'] === 'string' && doc['title'].trim().toLowerCase() === lower)
        if (byTitle !== undefined && typeof byTitle['id'] === 'string') { opener(byTitle['id']); return }
        opener(ref)
      },
      openTaskSession: async (request: {
        readonly agent?: string | undefined
        readonly task: string
        readonly project: string
        readonly title: string
        readonly runId?: string | undefined
        readonly blockId?: string | undefined
        readonly sessionId?: string | undefined
        readonly turnSeq?: number | undefined
        readonly originChannelId?: string | undefined
        readonly originMessageId?: string | undefined
        readonly createIfMissing?: boolean | undefined
      }) => {
        // Always dismiss shell SidePeek when navigating to a conversation session or Comms channel.
        ctx.get('sidePeek')?.close()

        const snapshot = store.getSnapshot()
        const taskRow = request.task === '' ? undefined : snapshot.kinds.task?.items.find(item => item.id === request.task)
        const kindsRecord = snapshot.kinds as Readonly<
          Record<string, { readonly items: readonly Record<string, unknown>[] } | undefined>
        >
        const linkedRun = request.runId === undefined ? undefined : kindsRecord['run']?.items.find(row => row['id'] === request.runId)
        const recorded = linkedRun?.['session']
        const rawSessionId = request.sessionId?.trim()
          || (typeof recorded === 'string' ? recorded.trim() : '')
          || (request.createIfMissing === false ? taskRow?.sessionId?.trim() : undefined)
          || undefined
        const explicitChannel = request.originChannelId?.trim() || undefined
        const chatPrefixedChannel = rawSessionId?.startsWith('chat:') ? rawSessionId.slice('chat:'.length).trim() || undefined : undefined
        const taskOriginChannel = taskRow?.originChannelId?.trim() || undefined
        const groups = kindsRecord['group']?.items ?? []
        const messages = kindsRecord['message']?.items ?? []
        const matchedChannel = rawSessionId !== undefined
          && groups.some(row => row['id'] === rawSessionId)
          ? rawSessionId
          : undefined
        const matchedMessage = rawSessionId === undefined
          ? undefined
          : messages.find(row => row['id'] === rawSessionId)
        const messageConvOf = (row: Record<string, unknown> | undefined): string | undefined => {
          if (row === undefined) return undefined
          const conv = typeof row['conv'] === 'string' ? row['conv'].trim() : ''
          return conv !== '' ? conv : undefined
        }
        const messageChannel = messageConvOf(matchedMessage)

        const isResidentThread = rawSessionId?.startsWith('resident-') === true
        const residentThreadId = isResidentThread ? rawSessionId.slice('resident-'.length).trim() : undefined

        // Find a Comms message referencing this task (`orsus://task/<id>` or task key like `CAN-5`) or resident thread.
        const taskKeyPattern = request.task === ''
          ? undefined
          : new RegExp(`(?:(?:orsus|cantilune|dsh):\\/\\/task\\/${request.task.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}|\\b${request.task.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\b)`, 'u')
        const residentMatchedMessage = isResidentThread
          ? messages.find((row) => {
            if (row['sessionId'] === rawSessionId || row['threadId'] === rawSessionId || (residentThreadId !== undefined && row['threadId'] === residentThreadId)) {
              return messageConvOf(row) !== undefined
            }
            return false
          })
          : undefined
        const residentMatchedGroup = isResidentThread
          ? groups.find(row => row['sessionId'] === rawSessionId || row['threadId'] === rawSessionId || (residentThreadId !== undefined && (row['id'] === residentThreadId || row['threadId'] === residentThreadId)))
          : undefined
        const taskRefMessage = taskKeyPattern === undefined
          ? undefined
          : messages.find((row) => {
            if (messageConvOf(row) === undefined) return false
            const text = typeof row['text'] === 'string'
              ? row['text']
              : typeof row['body'] === 'string'
                ? row['body']
                : ''
            return text !== '' && taskKeyPattern.test(text)
          })

        const messageAnchor = request.originMessageId?.trim()
          || (matchedMessage !== undefined && typeof matchedMessage['id'] === 'string' ? matchedMessage['id'].trim() : undefined)
          || (residentMatchedMessage !== undefined && typeof residentMatchedMessage['id'] === 'string' ? residentMatchedMessage['id'].trim() : undefined)
          || taskRow?.originMessageId?.trim()
          || (taskRefMessage !== undefined && typeof taskRefMessage['id'] === 'string' ? taskRefMessage['id'].trim() : undefined)
          || undefined

        // Resolve workspace-comms work session entity id -> real productSessionId.
        const resolveWorkSessionId = (candidate: string | undefined): string | undefined => {
          if (candidate === undefined) return undefined
          const workSession = (kindsRecord['session']?.items ?? []).find(row => row['id'] === candidate)
          if (workSession !== undefined && typeof workSession['sessionId'] === 'string' && workSession['sessionId'].trim() !== '') {
            return workSession['sessionId'].trim()
          }
          return candidate
        }

        // Route to Comms channel/message when explicitly linked (or chat:-prefixed / resident-* / group/message ref / task mention)
        // and not explicitly starting a new agent run.
        const residentChannelId = messageConvOf(residentMatchedMessage)
          ?? (residentMatchedGroup !== undefined && typeof residentMatchedGroup['id'] === 'string' ? residentMatchedGroup['id'].trim() || undefined : undefined)
        const commsChannelId = chatPrefixedChannel
          ?? matchedChannel
          ?? messageChannel
          ?? (isResidentThread ? (explicitChannel ?? taskOriginChannel ?? residentChannelId ?? messageConvOf(taskRefMessage)) : undefined)
          ?? (rawSessionId === undefined ? (explicitChannel ?? taskOriginChannel ?? messageConvOf(taskRefMessage)) : undefined)
        if (commsChannelId !== undefined && request.createIfMissing !== true) {
          const openChannel = ctx.get('uiCommsOpenChannel')
          if (openChannel !== undefined) {
            openChannel(commsChannelId, messageAnchor === undefined ? undefined : { messageId: messageAnchor })
          } else {
            ctx.get('layout')?.selectPanel('comms-messages' as MainPanelId)
          }
          return
        }

        const resolvedSessionId = resolveWorkSessionId(rawSessionId)
        const { agent } = request

        const signal = access()?.getSnapshot().signal
        if (resolvedSessionId !== undefined) {
          const turnSeq = request.turnSeq ?? (typeof taskRow?.sessionTurnSeq === 'number' ? taskRow.sessionTurnSeq : undefined)
          const anchor = {
            ...(turnSeq === undefined ? {} : { turnSeq }),
            ...(request.task === '' ? {} : { highlightText: request.task }),
          }
          await kit.openSessionWithPrompt({
            get: name => kit.optionalService(ctx, name),
            sessionId: resolvedSessionId,
            signal,
            ...(Object.keys(anchor).length === 0 ? {} : { anchor }),
            title: request.title,
            prompt: '',
            closePanel: () => { ctx.get('layout')?.selectPanel(null) },
          })
          return
        }

        if (request.createIfMissing === false) {
          // The click always shows something: here, that there is no Session to open.
          const workspaceUi = kit.optionalService(ctx, 'uiWorkspace') as
            { readonly beginSessionOpening?: () => { unavailable(): void } } | undefined
          workspaceUi?.beginSessionOpening?.().unavailable()
          ctx.get('layout')?.selectPanel(null)
          return
        }

        const buildTaskPrompt = (): string => {
          const projectRow = snapshot.kinds.project?.items.find(item => item.id === request.project)
          const lines: string[] = [
            request.task !== '' ? `Task ${request.task}: ${request.title}` : request.title,
          ]
          if (projectRow !== undefined && projectRow.name.trim() !== '') {
            lines.push(`Project: ${projectRow.name}`)
          }
          if (typeof taskRow?.desc === 'string' && taskRow.desc.trim() !== '') {
            lines.push('', taskRow.desc.trim())
          }
          const subs = taskRow?.subs ?? []
          if (subs.length > 0) {
            lines.push('', 'Subtasks:')
            for (const [idx, sub] of subs.entries()) {
              lines.push(`${idx + 1}. [${sub.done ? 'x' : ' '}] ${sub.title}`)
            }
          }
          return lines.join('\n')
        }
        const sessionTitle = request.title.trim() !== '' ? request.title.trim() : request.task
        const item = request.task !== '' ? { kind: 'task' as const, ref: request.task }
          : request.project !== '' ? { kind: 'project' as const, ref: request.project }
            : request.blockId !== undefined ? { kind: 'task' as const, ref: `block:${request.blockId}` }
              : undefined
        const itemSpace = (request.task !== '' ? kindsRecord['task'] : kindsRecord['project'])?.items
          .find(row => row['id'] === (request.task !== '' ? request.task : request.project))?.['spaceId']
        // A Session another agent answers in is not continued for the agent chosen here.
        const work = item === undefined ? undefined : {
          ...item,
          ...(typeof itemSpace === 'string' ? { spaceId: itemSpace } : {}),
          ...(agent === undefined ? {} : {
            variant: agent,
            accepts: (sessionId: string): boolean => (kindsRecord['session']?.items ?? [])
              .every(row => row['sessionId'] !== sessionId || typeof row['agent'] !== 'string' || row['agent'] === agent),
          }),
        }
        const opened = await kit.openSessionWithPrompt({
          get: name => kit.optionalService(ctx, name),
          work,
          title: sessionTitle,
          signal,
          prompt: buildTaskPrompt(),
          ...(agent === undefined ? {} : {
            bindAgent: async (sessionId: string): Promise<void> => {
              await store.act('bindSessionAgent', {
                sessionId,
                agent,
                title: request.title,
                ...(request.task === '' && request.project !== '' ? { project: request.project } : {}),
              })
            },
            createViaStore: async (cwd: string | undefined): Promise<unknown> => {
              const created = await store.act('createSession', {
                agent,
                title: request.title,
                ...(request.task === '' ? {} : { task: request.task }),
                ...(request.project === '' ? {} : { project: request.project }),
                ...(cwd === undefined ? {} : { cwd }),
              })
              return created.ok ? created.value : undefined
            },
          }),
          closePanel: () => { ctx.get('layout')?.selectPanel(null) },
        })
        // Nothing was linked before, so the item records the Session even when it already existed.
        if (opened === undefined) return
        const createdSessionId = opened.id

        if (request.runId !== undefined) {
          await store.act('updateRun', { id: request.runId, session: createdSessionId })
        } else if (request.task !== '' || request.blockId !== undefined) {
          await store.act('startRun', {
            ...(request.blockId === undefined ? {} : { block: request.blockId }),
            ...(request.task === '' ? {} : { task: request.task }),
            ...(request.project === '' ? {} : { project: request.project }),
            ...(agent === undefined ? {} : { agent }),
            title: sessionTitle,
            session: createdSessionId,
          })
        }
      },
      t, locale: ctx.locale.getLocale().active, now: () => Date.now(),
    }
  }
  const noAccess = {
    title: () => t('noAccess.title'),
    body: () => t('noAccess.body'),
    signIn: () => t('noAccess.signIn'),
    onSignIn: kit.signInOpener(name => kit.optionalService(ctx, name)),
  }
  const access = (): ClientContext['uiSpaceMemberAccess'] | undefined => kit.optionalService(ctx, 'uiSpaceMemberAccess') as ClientContext['uiSpaceMemberAccess'] | undefined
  const panels = [
    { id: PROJECTS_PANEL, order: 20, label: 'panel.projects', page: memberGate(access, ProjectsPanel, noAccess), icon: IconFolderKanbanOutlineRegular },
    { id: CALENDAR_PANEL, order: 26, label: 'panel.calendar', page: memberGate(access, CalendarContainer, noAccess), icon: IconCalendarOutlineRegular },
  ] as const
  for (const panel of panels) {
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel.id, locale: NS, inject: injected }, panel.page))
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: panel.id, order: panel.order, locale: NS, label: () => t(panel.label),
    }, ({ size }) => createElement(panel.icon, { size })))
  }

  ctx.inject(['sidePeek'], (scope) => {
    const sidePeek = scope.get('sidePeek')
    if (sidePeek === undefined) return
    const headings = new Map<string, SnapshotStore<readonly Crumb[]>>()
    const taskHeadingOf = (taskId: string): string => {
      const task = ctx.workspaceStore.getSnapshot().kinds.task?.items.find(item => item.id === taskId)
      if (task === undefined) return t('entity.task')
      const title = task.title.trim()
      return title === '' ? task.id : `${task.id} · ${title}`
    }
    scope.effect(() => {
      taskPeekRegistered = true
      const disposeDef = sidePeek.register(WORK_TASK_PEEK, {
        crumbs: (id) => {
          const key = String(id)
          const crumbs: readonly Crumb[] = [
            { id: PROJECTS_PANEL, label: t('panel.projects') },
            { id: `${PROJECTS_PANEL}:${key}`, label: taskHeadingOf(key) },
          ]
          const existing = headings.get(key)
          if (existing !== undefined) {
            existing.set(crumbs)
            return existing
          }
          const created = createSnapshotStore<readonly Crumb[]>(crumbs)
          headings.set(key, created)
          return created
        },
        expand: (id) => { focusTask(String(id)) },
      })
      return () => {
        taskPeekRegistered = false
        disposeDef()
      }
    }, 'client-ui-work: task side peek definition')
    scope.slots.inject('shell.peek', () => scope.slots.register(
      { name: 'shell.peek', key: WORK_TASK_PEEK, locale: NS, inject: injected },
      WorkTaskPeekContainer,
    ))
  })

  ctx.inject(['entityRegistry'], (scope) => {
    const entityRegistry = scope.get('entityRegistry')
    if (entityRegistry === undefined) return
    scope.effect(() => registerWorkEntityAdapters({
      store: ctx.workspaceStore,
      entityRegistry,
      t,
      getLocale: () => ctx.locale.getLocale().active,
      openTaskPeek,
      focusTask,
      focusProject,
      openProjects: () => { ctx.get('layout')?.selectPanel(PROJECTS_PANEL) },
      openCalendar: () => { ctx.get('layout')?.selectPanel(CALENDAR_PANEL) },
      openAutomations: () => {
        const hasAutomations = typeof ctx.slots.entries === 'function'
          && ctx.slots.entries('main').some(entry => entry.options.key === 'automations')
        ctx.get('layout')?.selectPanel((hasAutomations ? 'automations' : CALENDAR_PANEL) as MainPanelId)
      },
      openSession: (sessionId, mode) => {
        const router = ctx.get('entityRouter')
        if (router !== undefined) {
          router.open({ kind: 'session', id: sessionId }, mode)
          return
        }
        ctx.get('layout')?.selectPanel(null)
        const uiWorkspace = kit.optionalService(ctx, 'uiWorkspace') as { readonly openSession?: (id: string) => void } | undefined
        uiWorkspace?.openSession?.(sessionId)
      },
    }), 'client-ui-work: entity adapters')
  })
}
