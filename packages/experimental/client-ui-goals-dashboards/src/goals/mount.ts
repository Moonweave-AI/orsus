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
import type { Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { Goals, type GoalsAux, type GoalsInjected, type GoalsView } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import { auxOf, formatActivityText, withAuxExtras } from './mount-parsers.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import { outcomeOf, viewOf } from './outcome.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Embedded Goals renderer mounted inside the unified 4-tab Projects workspace. */
    uiGoalsWorkspaceComponent?: (props: { readonly toolbarHost: HTMLElement | null; readonly peekHost: HTMLElement | null }) => ReactNode
    /** Optional Goals deep-link opener registered alongside the panel. */
    uiGoalsOpenGoal?: (goalId: string) => void
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Goals page copy. */
    goals: GoalsKey
  }
}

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

/**
 * Register Goals, its dictionaries, breadcrumb path, and sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerGoals(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = ctx.workspaceStore

  let requestedGoal: string | undefined
  const reqListeners = new Set<() => void>()
  const requestedSource: Source<string | undefined> = {
    getSnapshot: () => requestedGoal,
    subscribe: (listener) => { reqListeners.add(listener); return () => { reqListeners.delete(listener) } },
  }
  const setRequestedGoal = (next: string | undefined): void => {
    if (requestedGoal === next) return
    requestedGoal = next
    for (const listener of reqListeners) listener()
  }

  const view: Source<GoalsView> = kit.deriveSource(store.select(state => state.kinds.goal), viewOf)
  const aux: Source<GoalsAux> = withAuxExtras(
    kit.deriveSource(store.select(state => state), auxOf),
    (kit.optionalService(ctx, 'connection') as { readonly state?: Source<string | undefined> } | undefined)?.state,
    requestedSource,
  )
  const openSignIn = kit.signInOpener(name => kit.optionalService(ctx, name))
  const Authorized = kit.memberPage(ctx.uiSpaceMemberAccess, Goals, () => t('error.unauthenticated'), { onSignIn: openSignIn })

  ctx.effect(() => ctx.provide('uiGoalsOpenGoal', (goalId: string) => { setRequestedGoal(goalId) }), 'client-ui-goals-dashboards: goal opener')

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

  const launchGoalSession = async (request: {
    readonly goalId: string
    readonly title: string
    readonly desc?: string | undefined
    readonly agent?: string | undefined
    readonly sessionId?: string | undefined
    readonly continueWork?: boolean | undefined
    readonly krs: readonly { readonly name: string; readonly current: number; readonly target: number; readonly unit: string }[]
    readonly projects: readonly string[]
  }): Promise<string | undefined> => {
    const cleanGoalTitle = request.title.trim()
    const sessionTitle = cleanGoalTitle === '' ? t('panel') : cleanGoalTitle
    const buildGoalPrompt = (): string => {
      const lines: string[] = [`Goal (${request.goalId}): ${request.title}`]
      if (request.desc !== undefined && request.desc.trim() !== '') lines.push('', request.desc.trim())
      if (request.krs.length > 0) {
        lines.push('', 'Key Results:')
        for (const [index, kr] of request.krs.entries()) lines.push(`${index + 1}. ${kr.name}: ${kr.current} / ${kr.target}${kr.unit}`)
      }
      if (request.projects.length > 0) lines.push('', `Linked Projects: ${request.projects.join(', ')}`)
      lines.push('', 'Review this goal and its key results, advance the work, and update progress using `workspace_act` (`updateKeyResult`, `checkIn`).')
      return lines.join('\n')
    }
    const { agent } = request
    const access = ctx.uiSpaceMemberAccess.getSnapshot()
    if (agent !== undefined) await store.load('session' as never)
    if (access.signal?.aborted === true) return undefined
    const kinds = store.getSnapshot().kinds as Readonly<Record<string, {
      readonly status: string
      readonly items: readonly Record<string, unknown>[]
    } | undefined>>
    const catalog = kinds['session']
    if (agent !== undefined && catalog !== undefined && catalog.status !== 'ready') throw new Error(t('agentSession.failed'))
    const linked = catalog?.items.find(row => row['goal'] === request.goalId
      && (agent === undefined || row['agent'] === agent)
      && row['status'] !== 'closed' && typeof row['sessionId'] === 'string')
      ?? catalog?.items.find(row => row['goal'] === request.goalId
        && row['status'] !== 'closed' && typeof row['sessionId'] === 'string')
    const sessionId = typeof linked?.['sessionId'] === 'string' ? linked['sessionId']
      : agent === undefined || catalog === undefined ? request.sessionId : undefined
    const clientSessions = kit.optionalService(ctx, 'sessions') as {
      readonly list?: { getSnapshot?: () => { readonly byId?: Readonly<Record<string, { readonly running?: boolean }>> } }
      readonly binding?: (id: string) => { readonly session?: { getSnapshot?: () => { readonly running?: boolean } } } | undefined
    } | undefined
    const isSessionRunning = sessionId !== undefined && (
      linked?.['status'] === 'running'
      || clientSessions?.list?.getSnapshot?.().byId?.[sessionId]?.running === true
      || clientSessions?.binding?.(sessionId)?.session?.getSnapshot?.().running === true
    )
    if (sessionId !== undefined && agent !== undefined && linked !== undefined && linked['agent'] !== agent) {
      await store.act('bindSessionAgent', { sessionId, agent, title: sessionTitle, goal: request.goalId })
    }
    const shouldContinue = request.continueWork === true && !isSessionRunning
    const opened = await kit.openSessionWithPrompt({
      get: name => kit.optionalService(ctx, name),
      work: { kind: 'goal', ref: request.goalId },
      ...(sessionId === undefined ? {} : { sessionId, ...(shouldContinue ? { continueExisting: true } : {}) }),
      title: sessionTitle,
      signal: access.signal,
      prompt: buildGoalPrompt(),
      ...(agent === undefined ? {} : {
        bindAgent: async (sessionId: string): Promise<void> => {
          access.signal?.throwIfAborted()
          const result = await store.act('bindSessionAgent', { sessionId, agent, title: sessionTitle, goal: request.goalId })
          if (!result.ok) throw new Error(t('agentSession.failed'))
          access.signal?.throwIfAborted()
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

  const launches = new Map<string, Promise<string | undefined>>()
  const openGoalSession = (request: Parameters<typeof launchGoalSession>[0]): Promise<string | undefined> => {
    const key = JSON.stringify([ctx.uiSpaceMemberAccess.getSnapshot().revision, request.goalId, request.agent])
    const pending = launches.get(key)
    if (pending !== undefined) return pending
    const launch = launchGoalSession(request).finally(() => { launches.delete(key) })
    launches.set(key, launch)
    return launch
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
      clearRequestedGoal: () => { setRequestedGoal(undefined) },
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
          if (!result.ok) throw new Error(result.error.message || result.error.code)
          const agents = new Set(aux.getSnapshot().people.filter(person => person.kind === 'agent').map(person => person.id))
          return result.value.items.map(entry => ({
            id: entry.id,
            actorId: entry.actor.id,
            ...(entry.actor.kind === 'agent' && !agents.has(entry.actor.id)
              ? { agentAuthored: true as const } : {}),
            ...(entry.actor.forMember === undefined ? {} : { forMember: entry.actor.forMember }),
            text: formatActivityText(t, entry.text),
            at: entry.at,
            pending: entry.result === 'pending',
          }))
        },
    }
  }

  ctx.effect(() => {
    void store.load('goal')
    for (const kind of ['person', 'project', 'task', 'inbox', 'session'] as const) void store.load(kind as never)
    return () => undefined
  }, 'client-ui-goals-dashboards: load goals')

  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 24, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))

  ctx.effect(() => {
    const EmbeddedGoals = ({ toolbarHost, peekHost }: {
      readonly toolbarHost: HTMLElement | null
      readonly peekHost: HTMLElement | null
    }): ReactNode => {
      const bound = useMemo(() => injected(), [])
      const useViewHook = <R>(selector: (value: GoalsView) => R): R => (
        selector(useSyncExternalStore(listener => view.subscribe(listener), () => view.getSnapshot(), () => view.getSnapshot()))
      )
      const useAuxHook = <R>(selector: (value: GoalsAux) => R): R => (
        selector(useSyncExternalStore(listener => aux.subscribe(listener), () => aux.getSnapshot(), () => aux.getSnapshot()))
      )
      return createElement(Authorized, {
        run: bound.run, reload: bound.reload, nameOf: bound.nameOf, now: bound.now, viewerId: bound.viewerId,
        clearRequestedGoal: bound.clearRequestedGoal, openProject: bound.openProject,
        openGoalSession: bound.openGoalSession, loadActivity: bound.loadActivity,
        t, useView: useViewHook, useAux: useAuxHook, embedded: true, toolbarHost, peekHost,
      })
    }
    return ctx.provide('uiGoalsWorkspaceComponent', EmbeddedGoals)
  }, 'client-ui-goals-dashboards: embedded workspace component')
}
