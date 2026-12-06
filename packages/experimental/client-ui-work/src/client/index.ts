/** Browser entry of the work pages: registers the Projects and Calendar main panels and their sidebar entries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createElement } from 'react'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { KindName } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { createSnapshotStore, type SnapshotSelectorHook } from '@moonweaveai/dsh-client-store'
import { IconCalendarOutlineRegular, IconFolderKanbanOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { CalendarContainer, ProjectsContainer, type ContainerProps } from './containers.tsx'
import { en, NS, zh, type WorkKey } from './locales.ts'

export type {
  AttachmentEntity, AutomationEntity, BlockEntity, MilestoneEntity, ProjectEntity, RunEntity, RunLogEntry, ScheduleEntity, TaskEntity,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open the Projects page and launch the New Task dialog. */
    uiWorkNewTask?: () => boolean
    /** Open the Projects page and launch the New Project dialog. */
    uiWorkNewProject?: () => boolean
    /** Optional Inbox item opener provided by client-ui-comms. */
    uiCommsOpenInboxItem?: (id: string) => void
    /** Optional document opener provided by client-ui-docs. */
    uiSpaceDocsOpener?: (pageId: string) => boolean
  }
}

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
  ctx.effect(() => ctx.provide('uiWorkNewTask', () => { triggerCreate('task'); return true }), 'client-ui-work: new task trigger')
  ctx.effect(() => ctx.provide('uiWorkNewProject', () => { triggerCreate('project'); return true }), 'client-ui-work: new project trigger')
  let activeProject: string | null = null
  const resetEpoch = createSnapshotStore(0)
  const projectsCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: PROJECTS_PANEL, label: t('panel.projects') }])
  const calendarCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: CALENDAR_PANEL, label: t('panel.calendar') }])
  const resetProject = (): void => {
    activeProject = null
    syncCrumbs()
    resetEpoch.set(resetEpoch.getSnapshot() + 1)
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
  const injected = () => {
    const store = ctx.workspaceStore
    return {
      hooks: {
        snapshot: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) },
        resetEpoch,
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
      onProjectCrumb,
      openInboxItem: (id: string) => {
        const open = ctx.get('uiCommsOpenInboxItem')
        if (open !== undefined) open(id)
        else ctx.get('layout')?.selectPanel('comms-inbox' as MainPanelId)
      },
      openProjects: () => { ctx.get('layout')?.selectPanel(PROJECTS_PANEL) },
      openCalendar: () => { ctx.get('layout')?.selectPanel(CALENDAR_PANEL) },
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
      }) => {
        const buildTaskPrompt = (): string => {
          const snapshot = store.getSnapshot()
          const taskRow = snapshot.kinds.task?.items.find(item => item.id === request.task)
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
        const sessionTitle = request.task !== '' && !request.title.startsWith(`${request.task}: `)
          ? `${request.task}: ${request.title}`
          : request.title
        const { agent } = request
        const opened = await lab.openSessionWithPrompt({
          get: name => lab.optionalService(ctx, name),
          ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
          title: sessionTitle,
          prompt: buildTaskPrompt(),
          ...(agent === undefined ? {} : {
            bindAgent: async (sessionId: string): Promise<void> => {
              await store.act('bindSessionAgent', { sessionId, agent, title: request.title })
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
        if (opened?.created !== true) return
        const createdSessionId = opened.id

        if (request.runId !== undefined) {
          await store.act('updateRun', { id: request.runId, session: createdSessionId })
        } else if (request.task !== '') {
          await store.act('startRun', {
            task: request.task,
            ...(request.project === '' ? {} : { project: request.project }),
            ...(agent === undefined ? {} : { agent }),
            title: sessionTitle,
            session: createdSessionId,
          })
        }
        if (request.blockId !== undefined) {
          await store.act('updateBlock', { id: request.blockId, patch: { session: createdSessionId, state: 'running' } })
        }
      },
      t, locale: ctx.locale.getLocale().active, now: () => Date.now(),
    }
  }
  const panels = [
    { id: PROJECTS_PANEL, order: 24, label: 'panel.projects', page: ProjectsPanel, icon: IconFolderKanbanOutlineRegular },
    { id: CALENDAR_PANEL, order: 26, label: 'panel.calendar', page: CalendarContainer, icon: IconCalendarOutlineRegular },
  ] as const
  for (const panel of panels) {
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel.id, locale: NS, inject: injected }, panel.page))
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: panel.id, order: panel.order, locale: NS, label: () => t(panel.label),
    }, ({ size }) => createElement(panel.icon, { size })))
  }
}
