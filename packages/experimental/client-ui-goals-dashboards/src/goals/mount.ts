/** Source-safe Goals panel registration, owned by the plugin fiber. */
import { createElement, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { IconGoalOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type { Source, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { memberPage } from '../client/member-page.ts'
import { GOAL_ACTIONS } from './entity.ts'
import type { GoalApprovalItem, GoalProjectInfo } from './GoalPeek.tsx'
import { Goals, type GoalsAux, type GoalsInjected, type GoalsView } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import { outcomeOf, viewOf } from './outcome.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Embedded Goals renderer mounted inside the unified 4-tab Projects workspace. */
    uiGoalsWorkspaceComponent?: (props: { readonly toolbarHost: HTMLElement | null }) => ReactNode
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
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

function isActiveTaskItem(task: Readonly<Record<string, unknown>>): boolean {
  if (task['trashed'] === true || task['archived'] === true) return false
  const status = task['status']
  return status !== 'canceled' && status !== 'cancelled'
}

function parsePeople(state: WorkspaceState): GoalPersonOption[] {
  const out: GoalPersonOption[] = []
  for (const row of readKindItems(state, 'person')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string') continue
    const kind = row['kind'] === 'agent' ? 'agent' : 'human'
    const rawAvatar = row['avatar']
    const avatar = typeof rawAvatar === 'string' && rawAvatar.trim() !== '' ? rawAvatar : undefined
    const personState = row['state']
    const online = personState === 'online' || personState === 'working' || personState === 'thinking'
      || (kind === 'human' && row['status'] === 'active' && personState !== 'none')
    out.push({
      id,
      name,
      kind,
      ...(avatar === undefined ? {} : { avatar }),
      ...(online ? { online: true } : {}),
    })
  }
  return out
}

function parseProjects(state: WorkspaceState): GoalProjectInfo[] {
  const kinds = state.kinds as Readonly<
    Record<string, { readonly status?: string; readonly items?: readonly Record<string, unknown>[] } | undefined>
  >
  const taskView = kinds['task']
  const tasksReady = taskView !== undefined && (taskView.status === 'ready' || (taskView.items?.length ?? 0) > 0)
  const tasks = (taskView?.items ?? []).filter(isActiveTaskItem)
  const out: GoalProjectInfo[] = []
  const seenIds = new Set<string>()
  for (const row of readKindItems(state, 'project')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string' || row['status'] === 'trashed') continue
    seenIds.add(id)
    const active = row['status'] === 'active'
    const owned = tasks.filter(task => task['project'] === id)
    const fallbackTotal = typeof row['taskCount'] === 'number' ? row['taskCount'] : 0
    const fallbackDone = typeof row['doneTaskCount'] === 'number' ? row['doneTaskCount'] : 0
    const done = tasksReady ? owned.filter(task => task['status'] === 'done').length : fallbackDone
    const total = tasksReady ? owned.length : fallbackTotal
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
  // Include Space `organization` project pages so goals linked to Space project pages render stats & names.
  for (const row of readKindItems(state, 'doc')) {
    const id = row['id']
    if (typeof id !== 'string' || seenIds.has(id)) continue
    if (row['trashed'] === true || row['lifecycle'] === 'trashed' || row['lifecycle'] === 'deleted') continue
    const orgRole = row['organizationRole']
    const pageKind = row['pageKind'] ?? row['kind']
    if (orgRole !== 'project' && !(pageKind === 'organization' && orgRole === 'project')) continue
    const title = typeof row['title'] === 'string' && row['title'].trim() !== ''
      ? row['title'].trim()
      : typeof row['name'] === 'string' && row['name'].trim() !== ''
        ? row['name'].trim()
        : id
    const active = row['archived'] !== true && row['lifecycle'] !== 'archived'
    const owned = tasks.filter(task => task['project'] === id)
    const done = owned.filter(task => task['status'] === 'done').length
    const total = owned.length
    const projectState: GoalProjectInfo['state'] = !active || (total > 0 && done === total) ? 'done' : 'running'
    const lead = typeof row['owner'] === 'string' ? row['owner'] : typeof row['lead'] === 'string' ? row['lead'] : undefined
    seenIds.add(id)
    out.push({
      id,
      name: title,
      active,
      ...(lead === undefined ? {} : { lead }),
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
    const actor = actorId === undefined ? undefined : peopleMap.get(actorId)
    const actorName = actorId === undefined ? '' : (actor?.name ?? actorId)
    out.push({
      id,
      title,
      goalId,
      actorName,
      actorId,
      ...(actor?.avatar === undefined ? {} : { actorAvatar: actor.avatar }),
    })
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
  kit.syncAgentLooks(people)
  const peopleMap = new Map(people.map(person => [person.id, person]))
  const viewerId = viewerIdOf(state)
  return {
    people,
    projects: parseProjects(state),
    approvals: parseApprovals(state, peopleMap),
    ...(viewerId === undefined ? {} : { viewerId }),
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
  const view: Source<GoalsView> = kit.deriveSource(store.select(state => state.kinds.goal), viewOf)
  const aux: Source<GoalsAux> = kit.deriveSource(store.select(state => state), auxOf)
  const openSignIn = kit.signInOpener(name => kit.optionalService(ctx, name))
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Goals, () => t('error.unauthenticated'), openSignIn)

  ctx.inject(['breadcrumbs'], (withCrumbs) => {
    const crumbs = kit.crumbSource(() => [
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
    const { agent } = request
    const opened = await kit.openSessionWithPrompt({
      get: name => kit.optionalService(ctx, name),
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      title: sessionTitle,
      prompt: buildGoalPrompt(),
      ...(agent === undefined ? {} : {
        bindAgent: async (sessionId: string): Promise<void> => {
          await store.act('bindSessionAgent', { sessionId, agent, title: sessionTitle })
        },
        createViaStore: async (cwd: string | undefined): Promise<unknown> => {
          const created = await store.act('createSession', { agent, title: sessionTitle, ...(cwd === undefined ? {} : { cwd }) })
          return created.ok ? created.value : undefined
        },
      }),
      closePanel: () => { ctx.get('layout')?.selectPanel(null) },
    })
    return opened?.id
  }

  const injected = (): GoalsInjected & { readonly hooks: { readonly view: typeof view; readonly aux: typeof aux } } => {
    const shell = ctx.get('layout')
    const router = ctx.get('entityRouter')
    const registry = ctx.get('entityRegistry')
    const hasProjects = ctx.slots.entries('main').some(entry => entry.options.key === PROJECTS_PANEL)
    const canOpenProject = router !== undefined || (shell !== undefined && hasProjects)
    return {
      hooks: { view, aux },
      run: async (action, input, options) => outcomeOf(await (
        options?.force === undefined ? store.act(action, input) : store.act(action, input, { force: options.force })
      )),
      reload: () => { void store.refetch('goal') },
      nameOf: (id) => {
        const people = new Map(aux.getSnapshot().people.map(person => [person.id, person]))
        return personName(id, people)
      },
      now: () => Date.now(),
      viewerId: aux.getSnapshot().viewerId,
      openProject: !canOpenProject
        ? undefined
        : (projectId: string) => {
          if (router !== undefined && (registry === undefined || registry.getAdapter('project') !== undefined)) {
            router.open({ kind: 'project', id: projectId }, 'main')
          } else {
            shell?.selectPanel(PROJECTS_PANEL)
          }
          const openProjectHost = ctx as { get(key: 'uiWorkOpenProject'): ((id: string) => boolean) | undefined }
          const openProject = openProjectHost.get('uiWorkOpenProject')
          if (typeof openProject === 'function') openProject(projectId)
        },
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
    name: 'sidebar.panellist', id: PANEL_ID, order: 24, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))
  ctx.effect(() => {
    const EmbeddedGoals = ({ toolbarHost }: { readonly toolbarHost: HTMLElement | null }): ReactNode => {
      const bound = useMemo(() => injected(), [])
      const useViewHook = <R>(selector: (value: GoalsView) => R): R => (
        selector(useSyncExternalStore(
          listener => view.subscribe(listener),
          () => view.getSnapshot(),
          () => view.getSnapshot(),
        ))
      )
      const useAuxHook = <R>(selector: (value: GoalsAux) => R): R => (
        selector(useSyncExternalStore(
          listener => aux.subscribe(listener),
          () => aux.getSnapshot(),
          () => aux.getSnapshot(),
        ))
      )
      return createElement(Authorized, {
        run: bound.run,
        reload: bound.reload,
        nameOf: bound.nameOf,
        now: bound.now,
        viewerId: bound.viewerId,
        openProject: bound.openProject,
        openGoalSession: bound.openGoalSession,
        loadActivity: bound.loadActivity,
        t,
        useView: useViewHook,
        useAux: useAuxHook,
        embedded: true,
        toolbarHost,
      })
    }
    return ctx.provide('uiGoalsWorkspaceComponent', EmbeddedGoals)
  }, 'client-ui-goals-dashboards: embedded workspace component')
}
