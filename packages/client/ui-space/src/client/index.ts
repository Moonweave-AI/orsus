/**
 * Sidebar entry and main page for a product space, plus the agent badge on a conversation.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-connection/client'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type {} from '@moonweaveai/dsh-api-space-controller/types'
import type {} from '@moonweaveai/dsh-api-space-controller/remote'
import type {} from '@moonweaveai/dsh-client-ui-chat/client'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { spaceSessionHierarchy } from './session-hierarchy.ts'
import { viewRendererKindsSource } from './view-renderer-kinds.ts'
import { TeamsIcon } from './SpaceTeams.tsx'
import { SpaceTeamWorkbench } from './SpaceTeamWorkbench.tsx'
import { SpaceTeamContext, type TeamAssistantSelection, type SpaceTeamContextInjected } from './SpaceTeamContext.tsx'
import { insertTeamCollaborationReference, selectSpaceConversationContext, conversationContextSurface } from './team-collaboration.ts'
import { createTeamConversation } from './team-conversation.ts'
import { teamMembers, type TeamMember } from '@moonweaveai/dsh-space/types'
import { teamResourceProvider } from './team-resource.ts'
import { projectGraphResourceProvider } from './project-graph-resource.ts'
import { projectGraphFileReference } from './project-graph-presentation.ts'
import type { DataReference } from '@moonweaveai/dsh-data-tree/types'
import type {} from '@moonweaveai/dsh-client-resources/client'
import { SpaceSidebar } from './SpaceSidebar.tsx'
import { ProjectFileOpenNotice } from './ProjectFileOpenNotice.tsx'
import { SpaceAgentConversation, SpaceAgentSession } from './SpaceAgentConversation.tsx'
import { SpaceActivityTimeline } from './SpaceTeamActivity.tsx'
import { SpacePage, TurnFiles } from './SpacePage.tsx'
import { AgentBadge, SidebarAgentIdentity, PlanMeter, TurnIdentity } from './SpaceConversationIdentity.tsx'
import { en, zh, type SpaceKey } from './locales.ts'
import { SpaceScreenStore } from './store.ts'
import { createSpacePaletteSearch, type UiSpaceSearch } from './palette-search.ts'
import type { SpaceMemberPeerBinding, UiSpaceMemberAccess } from './member-peer.ts'
import { createSpaceMemberAccess } from './member-access.ts'
import { createSpaceActions } from './space-actions.ts'
import type { InjectFace } from '@moonweaveai/dsh-client-ui-slots'
import type { ModelCatalog } from '@moonweaveai/dsh-api-remotes/client'
import { displayPermissionPreset, type PermissionCatalog } from '@moonweaveai/dsh-permission-presets/client'
import type {} from '@moonweaveai/dsh-client-ui-permission-presets/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type {} from '@moonweaveai/dsh-client-ui-input-trigger/client'
import { parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/dsh-space/references'
import type { SpaceReferenceCandidatesValue, SpaceResolvedContentReference } from '@moonweaveai/dsh-api-space-controller/types'
import { createSpaceReferenceSource, workspaceReferenceRule } from './conversation-references.ts'
import { SpaceConversationReference, SpaceReferenceFeedback } from './SpaceConversationReference.tsx'
import type { SessionId, SessionSeq } from '@moonweaveai/dsh-session/types'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/dsh-api-workspace-controller/client'

export type { SpaceMemberPeerBinding, SpaceMemberPeerLease } from './member-peer.ts'
export type { SpacePalettePage, UiSpaceSearch } from './palette-search.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Authorized page titles in the active Space. */
    uiSpaceSearch: UiSpaceSearch
    /** Current verified member access for protected Client content. */
    uiSpaceMemberAccess: UiSpaceMemberAccess
    /** Optional connection exchange for Space sign-in. */
    spaceMemberPeerBinding: SpaceMemberPeerBinding
  }
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space page copy. */
    space: SpaceKey
  }
}

const NS = 'space'
const PANEL_ID = 'spaces' as MainPanelId

/** Services required to open the space page. */
export const inject = ['slots', 'locale', 'remote', 'remote.space', 'remote.session', 'remote.permissionPresets',
  'resources', 'remote.teams', 'layout', 'uiWorkspace', 'sessions', 'workspaces', 'inputTriggers', 'uiConversation', 'conversation', 'chatNavigation', 'sidebarRight']

/**
 * Register the sidebar entry, the page, and the conversation badge.
 * @param ctx - browser context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-space: dictionaries')
  const t = ctx.locale.bind(NS)
  const permissionLabel = ctx.locale.bind('permission.access')
  const store = new SpaceScreenStore(ctx.remote.space, {
    binding: () => ctx.get('spaceMemberPeerBinding'),
    bindingFailureMessage: () => t('member.peerBindingFailed'),
  })
  ctx.effect(() => () => { store.clearMemberSignIn() }, 'ui-space: Space sign-in')
  ctx.effect(() => {
    const access = createSpaceMemberAccess(store)
    const unprovide = ctx.provide('uiSpaceMemberAccess', access)
    return () => { access.dispose(); unprovide() }
  }, 'ui-space: member access')
  const openPage = (pageId: string): void => {
    store.navigate('page')
    void store.selectPage(pageId)
    ctx.layout.selectPanel(PANEL_ID)
  }
  ctx.effect(() => {
    const search = createSpacePaletteSearch(store, openPage)
    const unprovide = ctx.provide('uiSpaceSearch', search.source)
    return () => { unprovide(); search.dispose() }
  }, 'ui-space: authorized page search')
  const teamAssistant = createSnapshotStore<TeamAssistantSelection | null>(null)
  const selectConversationContext = async (sessionId: SessionId, associate = false): Promise<void> => {
    const screen = store.getSnapshot()
    const panelId = ctx.layout.panelInfo.getSnapshot().activePanelId
    const associated = teamAssistant.getSnapshot()
    const surface = conversationContextSurface(panelId, associated, screen, sessionId)
    if (surface === null) return
    const binding = ctx.sessions.binding(sessionId)
    const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
    const selected = await selectSpaceConversationContext({ screen, sessionId,
      subagent: summary?.origin === 'subagent' || binding?.session.getSnapshot().subagent != null,
      surface,
      unavailable: t('workbench.unavailableFocus'), select: request => ctx.remote.space.selectConversationContext(request),
    })
    const latest = store.getSnapshot()
    if (selected && (associate || associated?.sessionId === sessionId) && latest.spaceId === screen.spaceId && (latest.actorId ?? 'owner') === (screen.actorId ?? 'owner')
      && screen.spaceId !== null) teamAssistant.set({ sessionId, spaceId: screen.spaceId, actorId: screen.actorId ?? 'owner', surface })
  }
  ctx.on('sidebar-right/assistant-selecting', sessionId => selectConversationContext(sessionId, true))
  ctx.on('conversation/before-send', (sessionId, next) => {
    const panelId = ctx.layout.panelInfo.getSnapshot().activePanelId
    if (panelId !== PANEL_ID && panelId !== 'teams' && teamAssistant.getSnapshot()?.sessionId !== sessionId) return next()
    return selectConversationContext(sessionId).then(next)
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'team-context', order: -10, locale: NS,
    inject: (sessionId): SpaceTeamContextInjected => ({
      hooks: { space: { getSnapshot: () => store.getSnapshot(), subscribe: listener => store.subscribe(listener) }, teamAssistant },
      addContext: (context) => {
        const current = store.getSnapshot()
        const selected = teamAssistant.getSnapshot()
        if (context.spaceId !== current.spaceId || context.actorId !== (current.actorId ?? 'owner')
          || selected?.sessionId !== sessionId || selected.spaceId !== context.spaceId || selected.actorId !== context.actorId) return false
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) return false
        const input = ctx.conversation.input.for(binding.ctx)
        const added = insertTeamCollaborationReference(input, context)
        if (added) input.focus()
        return added
      },
      dismiss: () => { teamAssistant.set(null) },
    }),
  }, SpaceTeamContext))
  ctx.effect(() => ctx.resources.register(teamResourceProvider({
    overview: request => ctx.remote.teams.overview(request), tasks: request => ctx.remote.teams.tasks(request),
    task: request => ctx.remote.teams.task(request), history: request => ctx.remote.teams.history(request),
    activity: request => ctx.remote.teams.activity(request),
    nativeReviewState: request => ctx.remote.space.nativeReviewState(request),
    nativeProjectState: request => ctx.remote.space.nativeProjectState(request),
    taskOutputHistory: request => ctx.remote.space.taskOutputHistory(request),
    referenceSources: request => ctx.remote.space.referenceSources(request),
    verificationTargets: request => ctx.remote.space.verificationTargets(request),
    verificationHistory: request => ctx.remote.space.verificationHistory(request),
  },
  listener => store.subscribe(listener), () => store.getSnapshot().actorId ?? 'owner')), 'ui-space: Teams resources')
  ctx.effect(() => ctx.resources.register(projectGraphResourceProvider({
    graphOverview: request => ctx.remote.space.graphOverview(request),
    graphExpand: request => ctx.remote.space.graphExpand(request),
    graphInspect: request => ctx.remote.space.graphInspect(request),
  }, (listener) => {
    let snapshot = store.getSnapshot().snapshot
    const stopStore = store.subscribe(() => {
      const next = store.getSnapshot().snapshot
      if (next !== snapshot) { snapshot = next; listener() }
    })
    const stopReset = ctx.on('connection/reset', listener)
    return () => { stopStore(); stopReset() }
  }, () => store.getSnapshot().actorId ?? 'owner')), 'ui-space: project graph resources')
  ctx.effect(() => {
    const projection = () => spaceSessionHierarchy(store.getSnapshot(), ctx.workspaces.list.getSnapshot().items, t)
    const source = createSnapshotStore(projection())
    const update = (): void => { source.set(projection()) }
    const dispose = ctx.uiWorkspace.sessionHierarchy.register('space', source, () => { void store.refresh() })
    const listeners = [store.subscribe(update), ctx.workspaces.list.subscribe(update), ctx.locale.subscribe(update)]
    return () => { for (const stop of listeners) stop(); dispose() }
  }, 'ui-space: authorized session visibility')
  void store.refresh()
  ctx.effect(() => {
    const refresh = (): void => {
      void store.refresh()
    }
    const disposers = [ctx.remote.$on('space/changed', ({ reason }) => {
      store.invalidateReferenceAccess(reason)
      refresh()
    }), ctx.on('connection/reset', () => {
      store.clearMemberSignIn()
      store.invalidateReferenceAccess(null)
      refresh()
    })]
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'ui-space: refresh')
  ctx.effect(() => {
    const retainUnsaved = (event: BeforeUnloadEvent): void => {
      if (!store.hasUnsavedChanges()) return
      event.preventDefault()
    }
    window.addEventListener('beforeunload', retainUnsaved)
    return () => { window.removeEventListener('beforeunload', retainUnsaved) }
  }, 'ui-space: unsaved document protection')
  const teams = createTeamConversation({
    current: () => {
      const screen = store.getSnapshot()
      return screen.spaceId === null || screen.snapshot === null ? null
        : { spaceId: screen.spaceId, actorId: screen.actorId ?? 'owner', members: teamMembers(screen.snapshot) }
    },
    send: async (request) => {
      const result = await ctx.remote.teams.sendMessage(request)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    journal: window.localStorage,
    section: t('teams.mention.section'), invalid: t('teams.mention.invalid'),
    sent: t('teams.mention.sent'), failed: t('teams.mention.failed'), onSent: () => { void store.refresh() },
  })
  ctx.effect(() => () => teams.dispose(), 'ui-space: pending team sends')
  ctx.effect(() => ctx.inputTriggers.registerSource(teams.source), 'ui-space: team member mentions')
  ctx.on('conversation/send-route', request => teams.route(request))
  const referenceError = createSnapshotStore<string | null>(null)
  const actor = (): string => store.getSnapshot().actorId ?? 'owner'
  let referenceActor = actor()
  let referenceGeneration = 0
  ctx.effect(() => store.subscribe(() => {
    const current = actor()
    if (current === referenceActor) return
    referenceActor = current
    referenceGeneration += 1
    referenceError.set(null)
  }), 'ui-space: reference reader')
  const loadContentReferences = async (query: string, parent?: SpaceContentReference, beforeSeq?: number):
  Promise<SpaceReferenceCandidatesValue> => {
    const reader = actor()
    const generation = referenceGeneration
    const result = await ctx.remote.space.referenceCandidates({ actorId: reader, query,
      ...(parent === undefined ? {} : { parent }), ...(beforeSeq === undefined ? {} : { beforeSeq }) })
    if (generation !== referenceGeneration) throw new Error(t('reference.invalid'))
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const resolveContentReference = async (reference: SpaceContentReference, signal?: AbortSignal):
  Promise<SpaceResolvedContentReference> => {
    const reader = actor()
    const generation = referenceGeneration
    signal?.throwIfAborted()
    const result = await ctx.remote.space.resolveContentReference({ actorId: reader, reference })
    signal?.throwIfAborted()
    if (generation !== referenceGeneration) throw new Error(t('reference.invalid'))
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const openSession = (sessionId: string, seq?: number): void => {
    if (seq === undefined) ctx.uiWorkspace.openSession(sessionId as SessionId)
    else ctx.chatNavigation.openMessage(sessionId as SessionId, seq as SessionSeq)
  }
  const openReference = async (reference: SpaceContentReference, navigation: number): Promise<void> => {
    const resolved = await resolveContentReference(reference)
    if (!store.isReferenceNavigationCurrent(navigation)) return
    if (resolved.kind === 'session') openSession(resolved.reference.sessionId, resolved.reference.seq)
    else {
      await store.navigateReference(resolved, navigation)
      if (store.isReferenceNavigationCurrent(navigation)) ctx.layout.selectPanel(PANEL_ID)
    }
  }
  const openContentReference = async (url: string): Promise<void> => {
    const reference = parseContentReferenceLink(url)
    if (reference === null) throw new Error(t('reference.invalid'))
    await openReference(reference, store.beginReferenceNavigation())
  }
  const openGraphDataReference = async (reference: DataReference): Promise<void> => {
    if (reference.target.sourceKind !== 'files') throw new Error(t('projectGraph.noDestination'))
    if (reference.selection.mode === 'pinned') throw new Error(t('projectGraph.versionUnavailable'))
    const navigation = store.beginReferenceNavigation()
    const spaceId = store.getSnapshot().spaceId
    if (spaceId === null) throw new Error(t('teams.chooseSpace'))
    const generation = referenceGeneration
    const result = await ctx.remote.space.dataResolve({ reference })
    if (!store.isReferenceNavigationCurrent(navigation) || generation !== referenceGeneration) return
    if (!result.ok || result.value.status !== 'resolved') throw new Error(t('projectGraph.evidenceFailed'))
    const destination = projectGraphFileReference(spaceId, reference, result.value.value)
    if (destination === null) throw new Error(t('projectGraph.noDestination'))
    await openReference(destination, navigation)
  }
  const reportReferenceError = (error: unknown): void => {
    referenceError.set(error instanceof Error ? error.message : t('reference.openFailed'))
  }
  ctx.effect(() => ctx.inputTriggers.registerSource(createSpaceReferenceSource({
    section: t('reference.section'), earlier: t('reference.earlier'), nonText: t('reference.nonText'), invalid: t('reference.invalid'),
    candidates: loadContentReferences, resolve: resolveContentReference, open: openContentReference, reportError: reportReferenceError,
  })), 'ui-space: conversation references')
  ctx.uiConversation.userText.register(workspaceReferenceRule)
  ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
    name: 'conversation.user.text.node', key: 'workspace-content', locale: NS,
    inject: () => ({ openContentReference }),
  }, SpaceConversationReference))
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay', id: 'workspace-reference-error', locale: NS,
    inject: () => ({ hooks: { referenceError }, dismiss: () => { referenceError.set(null) } }),
  }, SpaceReferenceFeedback))
  ctx.effect(() => ctx.chatNavigation.registerContentLinks((url) => {
    if (parseContentReferenceLink(url) === null) return false
    void openContentReference(url).catch(reportReferenceError)
    return true
  }), 'ui-space: content link navigation')
  const viewRendererKinds = viewRendererKindsSource(ctx.slots)
  const injection = {
    t,
    actions: createSpaceActions(store),
    hooks: {
      space: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) },
    },
    loadDirectories: () => {
      const state = ctx.workspaces.list.getSnapshot()
      if (state.phase !== 'ready') return Promise.reject(new Error(t('mount.unavailable')))
      return Promise.resolve(state.items.map(item => ({ id: item.workspaceId, title: item.title, path: item.path })))
    },
    pickDirectory: async () => {
      const path = await ctx.uiWorkspace.pickDirectory()
      if (path === null) return null
      const workspace = await ctx.workspaces.create({ path })
      return { id: workspace.workspaceId, title: workspace.title, path: workspace.path }
    },
    loadPermissionPresets: async (): Promise<PermissionCatalog> => {
      const result = await ctx.remote.permissionPresets.catalog()
      if (!result.ok) throw new Error(result.error.message)
      return { ...result.value,
        options: result.value.options.map(option => ({ ...option,
          name: displayPermissionPreset(option.value, option.name, permissionLabel) })),
        defaultOptions: result.value.defaultOptions.map(option => ({ ...option,
          name: displayPermissionPreset(option.value, option.name, permissionLabel) })),
      }
    },
    loadModels: async (): Promise<ModelCatalog> => {
      const result = await ctx.remote.session.modelCatalog()
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    openPage,
    openSession,
    openTeamCollaboration: (sessionId?: string): Promise<void> =>
      ctx.sidebarRight.openAssistant(sessionId as SessionId | undefined),
    openContentReference,
    openGraphDataReference,
    resolveContentReference,
    loadContentReferences,
    saveHumanResponsibility: async (principalId: string, responsibility: string, options?: { roleDescription?: string
      collaboratorIds?: readonly string[]
      displayName?: string
      avatar?: TeamMember['avatar'] }, scope?: { spaceId: string | null; actorId: string }): Promise<void> => {
      const screen = store.getSnapshot()
      if (screen.spaceId === null) throw new Error(t('teams.chooseSpace'))
      if (scope !== undefined && (scope.spaceId !== screen.spaceId || scope.actorId !== (screen.actorId ?? 'owner')))
        throw new Error(t('teams.editDenied'))
      const result = await ctx.remote.teams.saveHuman({ spaceId: screen.spaceId, actorId: screen.actorId ?? 'owner', principalId, responsibility, ...options })
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    humanTask: async (pageId: string, action: 'start' | 'submit' | 'accept', note?: string): Promise<void> => {
      const result = await ctx.remote.teams.humanTask({ pageId, action, actorId: store.getSnapshot().actorId ?? 'owner',
        ...(note === undefined ? {} : { note }) })
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    requestNativeReview: async (request: Parameters<ClientContext['remote']['space']['requestNativeReview']>[0]): Promise<void> => {
      const result = await ctx.remote.space.requestNativeReview(request)
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    controlNativeProject: async (request: Parameters<ClientContext['remote']['space']['controlNativeProject']>[0]): Promise<void> => {
      const result = await ctx.remote.space.controlNativeProject(request)
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    navigate: (destination: Parameters<SpaceScreenStore['navigate']>[0]) => {
      store.navigate(destination === 'tasks' ? 'home' : destination)
      ctx.layout.selectPanel(PANEL_ID)
    },
    startChat: () => {
      ctx.uiWorkspace.startSession()
    },
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'space.project-file-notice', locale: NS, inject: () => injection,
  }, ProjectFileOpenNotice))
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        children: {
          'space.agent.conversation': { kind: 'single', scope: 'root' },
          'space.database.view': { kind: 'single', scope: 'root' },
        },
        locale: NS,
        inject: () => ({ ...injection, hooks: { ...injection.hooks, viewRendererKinds } }),
      },
      SpacePage,
    ),
  )
  ctx.slots.inject('space.activity.timeline', () => ctx.slots.register({
    name: 'space.activity.timeline', locale: NS,
  }, SpaceActivityTimeline))
  ctx.slots.inject('space.agent.conversation', () => ctx.slots.register({
    name: 'space.agent.conversation', locale: NS,
    children: { 'space.agent.session': { kind: 'single', scope: 'session' } },
    inject: () => ({ t, retainConversation: (sessionId: string) =>
      ctx.sessions.retain(sessionId as SessionId, { source: 'spaceAgentConversation' }) }),
  }, SpaceAgentConversation))
  ctx.slots.inject('space.agent.session', () => ctx.slots.register({ name: 'space.agent.session' }, SpaceAgentSession))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'teams' as MainPanelId, locale: NS, inject: () => injection,
  }, SpaceTeamWorkbench))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'teams', order: 20, locale: NS, label: () => t('teams.panel'),
  }, TeamsIcon))
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: 'spaces', order: 10, locale: NS,
    inject: () => injection,
  }, SpaceSidebar))
  ctx.slots.inject('conversation.session.header.utilities', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.header.utilities',
        id: 'space-agent',
        order: 30,
        locale: NS,
        inject: () => injection,
      },
      AgentBadge,
    ),
  )
  ctx.slots.inject('sidebar.session.row.identity', () => ctx.slots.register({
    name: 'sidebar.session.row.identity', id: 'space-agent', order: 10, locale: NS, inject: () => injection,
  }, SidebarAgentIdentity))
  ctx.slots.inject('conversation.chat.assistant.identity', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.assistant.identity',
        id: 'space-agent-turn',
        order: 10,
        locale: NS,
        inject: () => injection,
      },
      TurnIdentity,
    ),
  )
  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.overlay',
        id: 'space-plan-meter',
        order: 40,
        locale: NS,
        inject: () => injection,
      },
      PlanMeter,
    ),
  )
  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.turnTail',
        id: 'space-turn-files',
        order: 40,
        locale: NS,
        inject: () => injection,
      },
      TurnFiles,
    ),
  )
}

/** Space values and bound hooks delivered by the renderer. */
export type SpaceInjected = InjectFace<{
  t: (key: SpaceKey, values?: Record<string, string | number>) => string
  actions: ReturnType<typeof createSpaceActions>
  hooks: { space: { getSnapshot: SpaceScreenStore['getSnapshot']; subscribe: SpaceScreenStore['subscribe'] } }
  openPage: (pageId: string) => void
  openSession: (sessionId: string, seq?: number) => void
  /** Open an existing task Session or the retained assistant through the right sidebar. */
  openTeamCollaboration: (sessionId?: string) => Promise<void>
  resolveContentReference: (reference: SpaceContentReference, signal?: AbortSignal) => Promise<SpaceResolvedContentReference>
  openContentReference: (url: string) => Promise<void>
  /** Resolve a current mounted-file identity before opening its existing workspace destination. */
  openGraphDataReference: (reference: DataReference) => Promise<void>
  loadContentReferences: (query: string, parent?: SpaceContentReference, beforeSeq?: number) => Promise<SpaceReferenceCandidatesValue>
  saveHumanResponsibility: (principalId: string, responsibility: string, options?: { roleDescription?: string
    collaboratorIds?: readonly string[]
    displayName?: string
    avatar?: TeamMember['avatar'] }, scope?: { spaceId: string | null; actorId: string }) => Promise<void>
  humanTask: (pageId: string, action: 'start' | 'submit' | 'accept', note?: string) => Promise<void>
  /** Admit an independent reviewer; its later decision updates the task resource. */
  requestNativeReview: (request: Parameters<ClientContext['remote']['space']['requestNativeReview']>[0]) => Promise<void>
  /** Explicitly admit or control durable project execution from the project view. */
  controlNativeProject: (request: Parameters<ClientContext['remote']['space']['controlNativeProject']>[0]) => Promise<void>
  navigate: (destination: Parameters<SpaceScreenStore['navigate']>[0]) => void
  startChat: () => void
  /** Read configured permission choices from the current Host. */
  loadPermissionPresets: () => Promise<PermissionCatalog>
  loadDirectories: () => Promise<readonly { id: string; title: string; path: string }[]>
  pickDirectory: () => Promise<{ id: string; title: string; path: string } | null>
  loadModels: () => Promise<ModelCatalog>
}>

export type { SpaceActivityContext, SpaceActivityTimelineOwnerProps, SpaceViewOwnerProps, SpaceViewRow } from './SpaceViewSlot.ts'
