/** Source-safe Goals panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { Crumb, MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconGoalOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type { Source, WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { memberPage } from '../client/member-page.ts'
import { GOAL_ACTIONS } from './entity.ts'
import type { GoalApprovalItem, GoalProjectInfo } from './GoalPeek.tsx'
import { Goals, type GoalsAux, type GoalsInjected, type GoalsView } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import { outcomeOf, viewOf } from './outcome.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Goals page copy. */
    goals: GoalsKey
  }
}

const GOAL_OPS: ReadonlySet<string> = new Set(GOAL_ACTIONS)
const PROJECTS_PANEL = 'work-projects' as MainPanelId

/**
 * Display name of a person id, resolved from the loaded `person` kind when available.
 * @param person - person id.
 * @param people - optional lookup of loaded person options.
 * @returns the resolved display name, or the id when the person kind has no entry.
 */
export function personName(person: string, people?: ReadonlyMap<string, GoalPersonOption>): string {
  return people?.get(person)?.name ?? person
}

/** Goals main-panel identity. */
export const PANEL_ID = 'goals' as MainPanelId

/** Browser services required before Goals is mounted. */
export const inject = ['slots', 'locale', 'workspaceStore', 'uiSpaceMemberAccess']

function readKindItems(state: WorkspaceState, key: string): readonly Record<string, unknown>[] {
  const kinds = state.kinds as Readonly<Record<string, { readonly items?: readonly Record<string, unknown>[] } | undefined>>
  return kinds[key]?.items ?? []
}

function parsePeople(state: WorkspaceState): GoalPersonOption[] {
  const out: GoalPersonOption[] = []
  for (const row of readKindItems(state, 'person')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string') continue
    const kind = row['kind'] === 'agent' ? 'agent' : 'human'
    out.push({ id, name, kind })
  }
  return out
}

function parseProjects(state: WorkspaceState): GoalProjectInfo[] {
  const tasks = readKindItems(state, 'task').filter(task => task['trashed'] !== true)
  const out: GoalProjectInfo[] = []
  for (const row of readKindItems(state, 'project')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string' || row['status'] === 'trashed') continue
    const active = row['status'] === 'active'
    const owned = tasks.filter(task => task['project'] === id)
    const done = owned.filter(task => task['status'] === 'done').length
    const total = owned.length
    const health = row['health']
    const projectState: GoalProjectInfo['state'] = !active || (total > 0 && done === total)
      ? 'done'
      : health === 'off'
        ? 'blocked'
        : health === 'risk'
          ? 'waiting'
          : 'running'
    out.push({
      id,
      name,
      active,
      ...typeof row['lead'] === 'string' ? { lead: row['lead'] } : {},
      done,
      total,
      state: projectState,
    })
  }
  return out
}

function parseApprovals(state: WorkspaceState, peopleMap: ReadonlyMap<string, GoalPersonOption>): GoalApprovalItem[] {
  const out: GoalApprovalItem[] = []
  for (const row of readKindItems(state, 'inbox')) {
    if (row['status'] !== 'open') continue
    const op = row['op']
    if (op === null || typeof op !== 'object') continue
    const action = (op as { readonly action?: unknown }).action
    if (typeof action !== 'string' || !GOAL_OPS.has(action)) continue
    const id = row['id']
    const title = row['title']
    if (typeof id !== 'string' || typeof title !== 'string') continue
    const input = (op as { readonly input?: unknown }).input
    const goalId = input !== null && typeof input === 'object'
      ? (typeof (input as { id?: unknown }).id === 'string'
        ? (input as { id: string }).id
        : typeof (input as { goal?: unknown }).goal === 'string'
          ? (input as { goal: string }).goal
          : undefined)
      : undefined
    const actorId = typeof row['agent'] === 'string' ? row['agent'] : undefined
    const actorName = actorId === undefined ? '' : (peopleMap.get(actorId)?.name ?? actorId)
    out.push({ id, title, goalId, actorName, actorId })
  }
  return out
}

function viewerIdOf(state: WorkspaceState): string | undefined {
  for (const row of readKindItems(state, 'person')) {
    if (row['self'] === true && typeof row['id'] === 'string' && row['id'] !== '') return row['id']
  }
  return undefined
}

function auxOf(state: WorkspaceState): GoalsAux {
  const people = parsePeople(state)
  const peopleMap = new Map(people.map(person => [person.id, person]))
  const viewerId = viewerIdOf(state)
  return {
    people,
    projects: parseProjects(state),
    approvals: parseApprovals(state, peopleMap),
    ...(viewerId === undefined ? {} : { viewerId }),
  }
}

function crumbSource(read: () => readonly Crumb[]): {
  readonly getSnapshot: () => readonly Crumb[]
  readonly subscribe: (listener: () => void) => () => void
  readonly refresh: () => void
} {
  let current = read()
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh: () => {
      current = read()
      for (const listener of listeners) listener()
    },
  }
}

/**
 * Register Goals, its dictionaries, breadcrumb path, and sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerGoals(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = ctx.workspaceStore
  const view: Source<GoalsView> = lab.deriveSource(store.select(state => state.kinds.goal), viewOf)
  const aux: Source<GoalsAux> = lab.deriveSource(store.select(state => state), auxOf)
  const openSignIn = (): void => {
    const account = ctx.get('uiSettingsAccount' as never) as { readonly openSignIn?: () => void } | undefined
    if (account?.openSignIn !== undefined) {
      account.openSignIn()
      return
    }
    const members = ctx.get('uiSpaceMembers') as { readonly openSignIn?: () => void } | undefined
    members?.openSignIn?.()
  }
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Goals, () => t('error.unauthenticated'), openSignIn)

  ctx.inject(['breadcrumbs'], (withCrumbs) => {
    const crumbs = crumbSource(() => [
      { id: `${PANEL_ID}:group`, label: t('crumb.group') },
      { id: PANEL_ID, label: t('panel') },
    ])
    withCrumbs.effect(() => {
      const stop = withCrumbs.locale.subscribe(() => { crumbs.refresh() })
      const withdraw = withCrumbs.breadcrumbs.register(PANEL_ID, crumbs)
      return () => { stop(); withdraw() }
    }, 'client-ui-goals-dashboards: breadcrumbs')
  })

  const openGoalSession = async (request: {
    readonly goalId: string
    readonly title: string
    readonly desc?: string | undefined
    readonly agent?: string | undefined
    readonly sessionId?: string | undefined
    readonly krs: readonly { readonly name: string; readonly current: number; readonly target: number; readonly unit: string }[]
    readonly projects: readonly string[]
  }): Promise<string | undefined> => {
    interface ClientWorkspaceItem {
      readonly workspaceId?: string
      readonly id?: string
      readonly path?: string
      readonly cwd?: string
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
    interface ClientSessionListEntry {
      readonly id: string
      readonly cwd?: string
      readonly blank?: boolean
      readonly running?: boolean
    }
    const uiWorkspace = ctx.get('uiWorkspace' as never) as {
      openSession?: (id: string) => void
      openWorkspace?: (workspaceId: string, beforeOpen?: (sessionId: string) => void) => Promise<void>
    } | undefined
    const workspaces = ctx.get('workspaces' as never) as {
      readonly list?: { getSnapshot?: () => { readonly items: readonly ClientWorkspaceItem[] } }
      getSnapshot?: () => { readonly items: readonly ClientWorkspaceItem[] }
      initializeDefault?: () => Promise<ClientWorkspaceItem | undefined>
    } | undefined
    const workspaceRegistry = ctx.get('workspaceRegistry' as never) as {
      list?: () => readonly ClientWorkspaceItem[]
    } | undefined
    const sessions = ctx.get('sessions' as never) as {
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
    const conversation = ctx.get('conversation' as never) as {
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
        : `goal-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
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
    const extractId = (raw: unknown): string | undefined => {
      if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
      if (raw !== null && typeof raw === 'object') {
        const rec = raw as { readonly sessionId?: unknown; readonly id?: unknown }
        if (typeof rec.sessionId === 'string' && rec.sessionId.trim() !== '') return rec.sessionId.trim()
        if (typeof rec.id === 'string' && rec.id.trim() !== '') return rec.id.trim()
      }
      return undefined
    }
    const cleanGoalTitle = request.title.trim()
    const goalPrefix = t('panel')
    const sessionTitle = cleanGoalTitle === ''
      ? goalPrefix
      : cleanGoalTitle.startsWith(`${goalPrefix}: `)
        ? cleanGoalTitle
        : `${goalPrefix}: ${cleanGoalTitle}`
    const buildGoalPrompt = (): string => {
      const lines: string[] = [`Goal (${request.goalId}): ${request.title}`]
      if (request.desc !== undefined && request.desc.trim() !== '') {
        lines.push('', request.desc.trim())
      }
      if (request.krs.length > 0) {
        lines.push('', 'Key Results:')
        for (const [index, kr] of request.krs.entries()) {
          lines.push(`${index + 1}. ${kr.name}: ${kr.current} / ${kr.target}${kr.unit}`)
        }
      }
      if (request.projects.length > 0) {
        lines.push('', `Linked Projects: ${request.projects.join(', ')}`)
      }
      lines.push('', 'Review this goal and its key results, advance the work, and update progress using `workspace_act` (`updateKeyResult`, `checkIn`).')
      return lines.join('\n')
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
    const dispatchGoalPrompt = async (targetSessionId: string, prompt: string): Promise<boolean> => {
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
    const seedDraft = (targetSessionId: string): void => {
      if (conversation?.input?.shell === undefined) return
      try {
        const shell = conversation.input.shell(targetSessionId)
        if ((shell.draftSnapshot?.text ?? '').trim() === '') {
          shell.setDraft?.(buildGoalPrompt())
        }
      } catch (_error: unknown) {
        // The session input shell may not be materialized yet in headless or mock environments.
      }
    }
    const selectAndNavigate = (targetSessionId: string): void => {
      sessions?.selectSession?.(targetSessionId)
      uiWorkspace?.openSession?.(targetSessionId)
      ctx.get('layout')?.selectPanel(null)
    }

    const existing = request.sessionId?.trim()
    if (existing !== undefined && existing !== '') {
      let listSnap = sessions?.list?.getSnapshot?.()
      if (listSnap !== undefined && listSnap.byId[existing] === undefined && typeof sessions?.refresh === 'function') {
        try {
          await sessions.refresh()
        } catch (_error: unknown) {
          // Refresh may fail offline or in mock environments; use the latest snapshot.
        }
        listSnap = sessions.list?.getSnapshot?.()
      }
      const catalogMissing = listSnap !== undefined && listSnap.phase === 'ready' && listSnap.byId[existing] === undefined
      if (!catalogMissing) {
        if (request.agent !== undefined) {
          await store.act('bindSessionAgent', { sessionId: existing, agent: request.agent, title: sessionTitle })
        }
        selectAndNavigate(existing)
        return existing
      }
    }

    const activeWorkspace = await resolveClientWorkspace()
    let createdId: string | undefined
    if (typeof sessionController?.createSession === 'function') {
      createdId = extractId(await sessionController.createSession({
        ...(activeWorkspace?.cwd === undefined ? {} : { cwd: activeWorkspace.cwd }),
        ...(activeWorkspace?.workspaceId === undefined ? {} : { workspaceId: activeWorkspace.workspaceId }),
      }))
    } else if (typeof sessions?.create === 'function') {
      // Host SessionCommandController.create accepts workspaceId or cwd, never both.
      const createOptions = activeWorkspace?.workspaceId !== undefined
        ? { workspaceId: activeWorkspace.workspaceId }
        : activeWorkspace?.cwd !== undefined
          ? { cwd: activeWorkspace.cwd }
          : undefined
      createdId = extractId(await sessions.create(createOptions))
    } else if (activeWorkspace?.workspaceId !== undefined && uiWorkspace?.openWorkspace !== undefined) {
      await uiWorkspace.openWorkspace(activeWorkspace.workspaceId, (nextId) => { createdId = nextId })
    } else if (request.agent !== undefined) {
      const created = await store.act('createSession', {
        agent: request.agent,
        title: sessionTitle,
        ...(activeWorkspace?.cwd === undefined ? {} : { cwd: activeWorkspace.cwd }),
      })
      if (created.ok) createdId = extractId(created.value)
    }

    if (createdId === undefined) {
      ctx.get('layout')?.selectPanel(null)
      return undefined
    }
    if (request.agent !== undefined) {
      await store.act('bindSessionAgent', { sessionId: createdId, agent: request.agent, title: sessionTitle })
    }
    selectAndNavigate(createdId)
    await renameSession(createdId, sessionTitle)

    const listEntry = sessions?.list?.getSnapshot?.()?.byId[createdId]
    const bindingSnap = sessions?.binding?.(createdId)?.session?.getSnapshot?.()
    const alreadyActive = listEntry?.running === true
      || listEntry?.blank === false
      || bindingSnap?.running === true
      || bindingSnap?.blank === false
    if (!alreadyActive) {
      const dispatched = await dispatchGoalPrompt(createdId, buildGoalPrompt().trim())
      if (!dispatched) {
        seedDraft(createdId)
      }
    }
    return createdId
  }

  const injected = (): GoalsInjected & { readonly hooks: { readonly view: typeof view; readonly aux: typeof aux } } => {
    const shell = ctx.get('layout')
    const hasProjects = ctx.slots.entries('main').some(entry => entry.options.key === PROJECTS_PANEL)
    return {
      hooks: { view, aux },
      run: async (action, input) => outcomeOf(await store.act(action, input)),
      reload: () => { void store.refetch('goal') },
      nameOf: (id) => {
        const people = new Map(aux.getSnapshot().people.map(person => [person.id, person]))
        return personName(id, people)
      },
      now: () => Date.now(),
      viewerId: aux.getSnapshot().viewerId,
      openProject: shell === undefined || !hasProjects ? undefined : () => { shell.selectPanel(PROJECTS_PANEL) },
      openGoalSession,
      loadActivity: typeof store.activity !== 'function'
        ? undefined
        : async (goalId) => {
          const result = await store.activity({ entityKind: 'goal', entityId: goalId as never, limit: 50 })
          if (!result.ok) return []
          return result.value.items.map(entry => ({
            id: entry.id,
            actorId: entry.actor.id,
            text: entry.text.key,
            at: entry.at,
            pending: entry.result === 'pending',
          }))
        },
    }
  }

  ctx.effect(() => {
    void store.load('goal')
    for (const kind of ['person', 'project', 'task', 'inbox'] as const) {
      void store.load(kind as never)
    }
    return () => undefined
  }, 'client-ui-goals-dashboards: load goals')

  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 10, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))
}
