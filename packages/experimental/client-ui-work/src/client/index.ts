/** Browser entry of the work pages: registers the Projects and Calendar main panels and their sidebar entries. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createElement } from 'react'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { KindName } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { IconCalendarOutlineRegular, IconFolderKanbanOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { CalendarContainer, ProjectsContainer } from './containers.tsx'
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
  const projectsCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: PROJECTS_PANEL, label: t('panel.projects') }])
  const calendarCrumbs = createSnapshotStore<readonly Crumb[]>([{ id: CALENDAR_PANEL, label: t('panel.calendar') }])
  const syncCrumbs = (): void => {
    projectsCrumbs.set(activeProject === null
      ? [{ id: PROJECTS_PANEL, label: t('panel.projects') }]
      : [{ id: PROJECTS_PANEL, label: t('panel.projects') }, { id: PROJECTS_PANEL, label: activeProject }])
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
      hooks: { snapshot: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) } },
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
        interface ClientWorkspaceItem {
          readonly workspaceId?: string
          readonly id?: string
          readonly path?: string
          readonly cwd?: string
          readonly sessionIds?: readonly string[]
        }
        interface ClientSessionFace {
          readonly prompt?: (
            content: readonly { readonly type: 'text'; readonly text: string }[],
            mode: 'queue' | 'steer',
          ) => Promise<{ readonly ok?: boolean } | undefined>
          readonly send?: (text: string) => Promise<unknown>
          readonly rename?: (title: string) => Promise<unknown>
          readonly getSnapshot?: () => { readonly running?: boolean; readonly blank?: boolean }
        }
        const uiWorkspace = ctx.get('uiWorkspace') as {
          openSession?: (id: string) => void
          openWorkspace?: (workspaceId: string, beforeOpen?: (sessionId: string) => void) => Promise<void>
        } | undefined
        const workspaces = ctx.get('workspaces') as {
          readonly list?: { getSnapshot?: () => { readonly items: readonly ClientWorkspaceItem[] } }
          getSnapshot?: () => { readonly items: readonly ClientWorkspaceItem[] }
          initializeDefault?: () => Promise<ClientWorkspaceItem | undefined>
        } | undefined
        const workspaceRegistry = ctx.get('workspaceRegistry' as never) as {
          list?: () => readonly ClientWorkspaceItem[]
        } | undefined
        interface ClientSessionListEntry {
          readonly id: string
          readonly cwd?: string
          readonly blank?: boolean
          readonly running?: boolean
        }
        const sessions = ctx.get('sessions') as {
          create?: (options?: { readonly workspaceId?: string; readonly cwd?: string }) => Promise<string>
          selectSession?: (id: string) => void
          refresh?: () => Promise<void>
          binding?: (id: string) => { readonly session?: ClientSessionFace } | undefined
          list?: {
            getSnapshot?: () => {
              readonly phase?: string
              readonly byId: Readonly<Record<string, ClientSessionListEntry>>
            }
          }
        } | undefined
        const remote = ctx.get('remote' as never) as {
          readonly session?: {
            prompt?: (payload: {
              readonly requestId: string
              readonly sessionId: string
              readonly mode: 'queue' | 'steer'
              readonly content: readonly { readonly type: 'text'; readonly text: string }[]
            }) => Promise<{ readonly ok?: boolean } | undefined>
            sendMessage?: (payload: {
              readonly sessionId: string
              readonly content: string
            }) => Promise<{ readonly ok?: boolean } | undefined>
            rename?: (payload: { readonly sessionId: string; readonly title: string }) => Promise<unknown>
          }
        } | undefined
        const sessionController = ctx.get('sessionController' as never) as {
          createSession?: (
            options?: { readonly cwd?: string; readonly workspaceId?: string },
          ) => Promise<string | { readonly id?: string; readonly sessionId?: string }>
        } | undefined
        const conversation = ctx.get('conversation') as {
          readonly input?: {
            shell?: (id: string) => {
              readonly draftSnapshot?: { readonly text?: string }
              setDraft?: (text: string) => void
            }
          }
        } | undefined
        const makeRequestId = (): string => (
          typeof globalThis.crypto?.randomUUID === 'function'
            ? globalThis.crypto.randomUUID()
            : `work-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
        )
        const readWorkspaceField = (value: string | undefined): string | undefined => {
          const trimmed = value?.trim()
          return trimmed !== undefined && trimmed !== '' ? trimmed : undefined
        }
        const resolveClientWorkspace = async (): Promise<{ readonly workspaceId?: string; readonly cwd?: string } | undefined> => {
          let items: readonly ClientWorkspaceItem[] = workspaces?.list?.getSnapshot?.()?.items ?? []
          if (items.length === 0) items = workspaces?.getSnapshot?.()?.items ?? []
          if (items.length === 0) items = workspaceRegistry?.list?.() ?? []
          if (items.length === 0 && typeof workspaces?.initializeDefault === 'function') {
            try {
              const prepared = await workspaces.initializeDefault()
              if (prepared !== undefined) items = [prepared]
            } catch (_error: unknown) {
              // Default workspace initialization may be ineligible or fail offline.
            }
          }
          if (items.length === 0) return undefined
          const picked = items.find(item => readWorkspaceField(item.path ?? item.cwd) !== undefined) ?? items[0]
          if (picked === undefined) return undefined
          const workspaceId = readWorkspaceField(picked.workspaceId ?? picked.id)
          const cwd = readWorkspaceField(picked.path ?? picked.cwd)
          return {
            ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(cwd === undefined ? {} : { cwd }),
          }
        }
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
          if (Array.isArray(taskRow?.subs) && taskRow.subs.length > 0) {
            lines.push('', 'Subtasks:')
            for (const [idx, sub] of taskRow.subs.entries()) {
              lines.push(`${idx + 1}. [${sub.done ? 'x' : ' '}] ${sub.title}`)
            }
          }
          return lines.join('\n')
        }
        const seedDraft = (targetSessionId: string): void => {
          if (conversation?.input?.shell === undefined) return
          const prompt = buildTaskPrompt().trim()
          if (prompt === '') return
          try {
            const shell = conversation.input.shell(targetSessionId)
            if ((shell.draftSnapshot?.text ?? '').trim() === '') {
              shell.setDraft?.(prompt)
            }
          } catch (_error: unknown) {
            // The session input shell may not be materialized yet in headless or mock environments.
          }
        }
        const renameSession = async (targetSessionId: string, title: string): Promise<void> => {
          const clean = title.trim()
          if (clean === '') return
          try {
            const boundSession = sessions?.binding?.(targetSessionId)?.session
            if (typeof boundSession?.rename === 'function') {
              await boundSession.rename(clean)
              return
            }
            if (typeof remote?.session?.rename === 'function') {
              await remote.session.rename({ sessionId: targetSessionId, title: clean })
            }
          } catch (_error: unknown) {
            // Renaming is best-effort and must not block session open or prompt dispatch.
          }
        }
        const dispatchTaskPrompt = async (targetSessionId: string, prompt: string): Promise<boolean> => {
          if (prompt === '') return false
          try {
            const boundSession = sessions?.binding?.(targetSessionId)?.session
            if (typeof boundSession?.prompt === 'function') {
              const result = await boundSession.prompt([{ type: 'text', text: prompt }], 'queue')
              return result === undefined || result.ok !== false
            }
            if (typeof boundSession?.send === 'function') {
              await boundSession.send(prompt)
              return true
            }
            if (typeof remote?.session?.prompt === 'function') {
              const result = await remote.session.prompt({
                requestId: makeRequestId(),
                sessionId: targetSessionId,
                mode: 'queue',
                content: [{ type: 'text', text: prompt }],
              })
              return result === undefined || result.ok !== false
            }
            if (typeof remote?.session?.sendMessage === 'function') {
              const result = await remote.session.sendMessage({ sessionId: targetSessionId, content: prompt })
              return result === undefined || result.ok !== false
            }
          } catch (_error: unknown) {
            // Fall back to seeding the composer draft if immediate prompt submission fails.
          }
          return false
        }
        const selectAndNavigate = (targetSessionId: string): void => {
          sessions?.selectSession?.(targetSessionId)
          uiWorkspace?.openSession?.(targetSessionId)
          ctx.get('layout')?.selectPanel(null)
        }
        const extractSessionId = (raw: unknown): string | undefined => {
          if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
          if (raw !== null && typeof raw === 'object') {
            const rec = raw as { readonly sessionId?: unknown; readonly id?: unknown }
            if (typeof rec.sessionId === 'string' && rec.sessionId.trim() !== '') return rec.sessionId.trim()
            if (typeof rec.id === 'string' && rec.id.trim() !== '') return rec.id.trim()
          }
          return undefined
        }

        const existingSessionId = request.sessionId?.trim()
        if (existingSessionId !== undefined && existingSessionId !== '') {
          let listSnap = sessions?.list?.getSnapshot?.()
          if (listSnap !== undefined && listSnap.byId[existingSessionId] === undefined && typeof sessions?.refresh === 'function') {
            try {
              await sessions.refresh()
            } catch (_error: unknown) {
              // Refresh may fail offline or in mock environments; use the latest snapshot.
            }
            listSnap = sessions.list?.getSnapshot?.()
          }
          const catalogMissing = listSnap !== undefined && listSnap.phase === 'ready' && listSnap.byId[existingSessionId] === undefined
          if (!catalogMissing) {
            if (request.agent !== undefined) {
              await store.act('bindSessionAgent', { sessionId: existingSessionId, agent: request.agent, title: request.title })
            }
            selectAndNavigate(existingSessionId)
            return
          }
        }

        const activeWorkspace = await resolveClientWorkspace()
        let createdSessionId: string | undefined

        if (typeof sessionController?.createSession === 'function') {
          const created = await sessionController.createSession({
            ...(activeWorkspace?.cwd === undefined ? {} : { cwd: activeWorkspace.cwd }),
            ...(activeWorkspace?.workspaceId === undefined ? {} : { workspaceId: activeWorkspace.workspaceId }),
          })
          createdSessionId = extractSessionId(created)
        } else if (typeof sessions?.create === 'function') {
          // Host SessionCommandController.create accepts workspaceId or cwd, never both.
          const createOptions = activeWorkspace?.workspaceId !== undefined
            ? { workspaceId: activeWorkspace.workspaceId }
            : activeWorkspace?.cwd !== undefined
              ? { cwd: activeWorkspace.cwd }
              : undefined
          const created = await sessions.create(createOptions)
          createdSessionId = extractSessionId(created)
        } else if (activeWorkspace?.workspaceId !== undefined && uiWorkspace?.openWorkspace !== undefined) {
          await uiWorkspace.openWorkspace(activeWorkspace.workspaceId, (nextId) => { createdSessionId = nextId })
        } else if (request.agent !== undefined) {
          const created = await store.act('createSession', {
            agent: request.agent,
            title: request.title,
            ...(request.task === '' ? {} : { task: request.task }),
            ...(request.project === '' ? {} : { project: request.project }),
            ...(activeWorkspace?.cwd === undefined ? {} : { cwd: activeWorkspace.cwd }),
          })
          if (created.ok) createdSessionId = extractSessionId(created.value)
        }

        if (createdSessionId === undefined) {
          ctx.get('layout')?.selectPanel(null)
          return
        }

        if (request.agent !== undefined) {
          await store.act('bindSessionAgent', { sessionId: createdSessionId, agent: request.agent, title: request.title })
        }
        selectAndNavigate(createdSessionId)

        const sessionTitle = request.task !== '' && !request.title.startsWith(`${request.task}: `)
          ? `${request.task}: ${request.title}`
          : request.title
        await renameSession(createdSessionId, sessionTitle)

        const listEntry = sessions?.list?.getSnapshot?.()?.byId[createdSessionId]
        const bindingSnap = sessions?.binding?.(createdSessionId)?.session?.getSnapshot?.()
        const alreadyActive = listEntry?.running === true
          || listEntry?.blank === false
          || bindingSnap?.running === true
          || bindingSnap?.blank === false
        if (!alreadyActive) {
          const dispatched = await dispatchTaskPrompt(createdSessionId, buildTaskPrompt().trim())
          if (!dispatched) {
            seedDraft(createdSessionId)
          }
        }

        if (request.runId !== undefined) {
          await store.act('updateRun', { id: request.runId, session: createdSessionId })
        } else if (request.task !== '') {
          await store.act('startRun', {
            task: request.task,
            ...(request.project === '' ? {} : { project: request.project }),
            ...(request.agent === undefined ? {} : { agent: request.agent }),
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
