/**
 * Sidebar entry and main page for a product space, plus the agent badge on a conversation.
 */

import { spaceErrorText } from './SpaceErrorBanner.tsx'
import { singularKeys, withSingular } from './plural.ts'
import { bindFormatLocale } from './format-locale.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { ConnectionHandle } from '@moonweaveai/orsus-client-connection/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-api-space-controller/types'
import type {} from '@moonweaveai/orsus-api-space-controller/remote'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { spaceSessionHierarchy } from './session-hierarchy.ts'
import { deriveWorkspaceSpaceScope, sameWorkspaceSpaceScope } from './space-scope.ts'
import { viewRendererKindsSource } from './view-renderer-kinds.ts'
import { SpaceTeamContext, type TeamAssistantSelection, type SpaceTeamContextInjected } from './SpaceTeamContext.tsx'
import { insertTeamCollaborationReference, selectSpaceConversationContext, conversationContextSurface } from './team-collaboration.ts'
import { createTeamConversation } from './team-conversation.ts'
import { teamMembers } from '@moonweaveai/orsus-space/types'
import { teamResourceProvider } from './team-resource.ts'
import { projectGraphResourceProvider } from './project-graph-resource.ts'
import { projectGraphFileReference } from './project-graph-presentation.ts'
import type { DataReference } from '@moonweaveai/orsus-data-tree/types'
import type {} from '@moonweaveai/orsus-client-resources/client'
import { SpaceRootCrumb, SpaceSidebar, SpaceSwitcher } from './SpaceSidebar.tsx'
import { spaceBreadcrumbs } from './breadcrumbs.ts'
import { readSpaceCardPeekId, SPACE_CARD_PEEK, spaceCard, spaceCardCrumbs, spaceCardPeekId } from './card-peek.ts'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { SpaceCardPeek } from './SpaceCardPeek.tsx'
import type { SpaceDocsPort } from './SpaceDocsAccess.tsx'
import { readSpaceTaskPeekId, SPACE_TASK_PEEK, spaceTask, spaceTaskCrumbs, spaceTaskPeekId, type SpaceTaskPeekTab } from './task-peek.ts'
import { SpaceTaskPeekBody } from './SpaceTaskPeekBody.tsx'
import { createProjectLinkReader, goalTreeOf, type ProjectLinkReader } from './project-links.ts'
import { createSpaceTreeStore, type SpaceTreeState } from './tree-state.ts'
import { SpaceAgentConversation, SpaceAgentSession } from './SpaceAgentConversation.tsx'
import { SpaceActivityTimeline } from './SpaceTeamActivity.tsx'
import { SpacePage, TurnFiles } from './SpacePage.tsx'
import type { SaveMemberDescription } from './SpaceMembers.tsx'
import { createSpaceMemberDirectory, resolveSpaceViewer, type UiSpaceMembers } from './member-directory.ts'
import { SpaceSignInOverlay } from './SpaceSignInOverlay.tsx'
import { SpaceSessionAccess, SpaceSessionAccessAction, type SpaceSessionAccessInjected } from './SpaceSessionAccess.tsx'
import type { PublicLinkActions } from './SpacePublicLink.tsx'
import { AgentBadge, SidebarAgentIdentity, PlanMeter, TurnIdentity } from './SpaceConversationIdentity.tsx'
import { en, zh, type SpaceKey } from './locales.ts'
import { SpaceScreenStore } from './store.ts'
import { createSpacePaletteSearch, type UiSpaceSearch } from './palette-search.ts'
import type { SpaceLocalOwnerBinding, SpaceMemberPeerBinding, UiSpaceMemberAccess } from './member-peer.ts'
import { createLocalOwnerSwitch, createSpaceMemberAccess } from './member-access.ts'
import { watchMemberStart } from './member-start.ts'
import { createSpaceActions } from './space-actions.ts'
import { createSpaceSsoBrowser, spaceSsoResource, waitForSpaceSsoConnection } from './space-sso.ts'
import { FILES_PANEL_ID, type HostObservable, type InjectFace } from '@moonweaveai/orsus-client-ui-slots'
import type { ModelCatalog } from '@moonweaveai/orsus-api-remotes/client'
import { displayPermissionPreset, type PermissionCatalog } from '@moonweaveai/orsus-permission-presets/client'
import type {} from '@moonweaveai/orsus-client-ui-permission-presets/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-input-trigger/client'
import { parseContentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'
import type { SpaceReferenceCandidatesValue, SpaceResolvedContentReference } from '@moonweaveai/orsus-api-space-controller/types'
import { createSpaceReferenceSource, workspaceReferenceRule } from './conversation-references.ts'
import { SpaceConversationReference, SpaceReferenceFeedback } from './SpaceConversationReference.tsx'
import type { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { WorkspaceCreateError, WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'

export type { SpaceLocalOwnerBinding, SpaceMemberPeerBinding, SpaceMemberPeerLease } from './member-peer.ts'
export type { SpacePalettePage, UiSpaceSearch } from './palette-search.ts'
export type { SpaceInvitation, SpaceInvitationResult, SpaceMemberDirectory, SpaceMemberEntry, UiSpaceMembers } from './member-directory.ts'
export type { SpaceMemberRights, SpaceMemberRole } from './member-rights.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Authorized page titles in the active Space. */
    uiSpaceSearch: UiSpaceSearch
    /** Open a page revision after authorization on the Host.
     * @param spaceId - Space that owns the target page.
     * @param pageId - Durable page or task identity.
     * @param signal - Cancel a pending navigation when the invoking view or membership changes.
     * @param revisionId - Open this pinned revision when supplied.
     * @returns Resolves after the authorized page opens.
     */
    uiSpaceOpenPage: (spaceId: string, pageId: string, signal?: AbortSignal, revisionId?: string) => Promise<void>
    /** Open the authorized Session, optionally at a cited event.
     * @param sessionId - Session whose binding the Host verifies.
     * @param seq - Exact logged event, when available.
     * @param signal - Cancel the pending navigation.
     * @returns Resolves after selecting the authorized Session.
     */
    uiSpaceOpenSession: (sessionId: SessionId, seq?: SessionSeq, signal?: AbortSignal) => Promise<void>
    /**
     * Open a portable content link under the member's current source access.
     * @param url - Canonical content link selected by the user.
     * @param signal - Cancel navigation when the invoking view or membership changes.
     * @returns Resolves after opening the authorized content.
     */
    uiSpaceOpenReference: (url: string, signal?: AbortSignal) => Promise<void>
    /** Open the active Space's Work task creation sheet with its reserved Inbox preselected. */
    uiSpaceNewTask: (title?: string) => Promise<boolean>
    /** Open the active Space's Work project creation sheet without creating a record. */
    uiSpaceNewProject: () => Promise<boolean>
    /**
     * Open a page in the Docs panel when that panel is installed and the page is one of its docs.
     * @returns true when the Docs panel took the page; false leaves the Space panel to open it.
     */
    uiSpaceDocsOpener: (pageId: string) => boolean
    /**
     * Mark a page as the one the Space tree highlights without switching the main panel. The Docs panel calls it when
     * it shows a doc, so the sidebar highlight follows the open doc.
     */
    uiSpaceShowPage: (pageId: string) => void
    /** Open the owning setup page in the active Space; `home` is where a person creates or chooses a Space. */
    uiSpaceNavigateSetup: (destination: 'home' | 'members' | 'members-invite' | 'settings' | 'settings-folders' | 'project' | 'mounts') => void
    /**
     * Open the real Directory Picker (Desktop native or Web in-app browser) and link the chosen folder into the active Space.
     * Cancellation returns null. A Space or account switch prevents attachment. Host refusals raise a localized SpaceMountError.
     */
    uiSpaceMountDirectory: () => Promise<{ readonly id: string; readonly title: string; readonly path: string } | null>
    /** Members of the active Space and the membership commands offered to the viewer. */
    uiSpaceMembers: UiSpaceMembers
    /** Current verified member access for protected Client content. */
    uiSpaceMemberAccess: UiSpaceMemberAccess
    /** Display name of the verified member of the current Space, when known. */
    uiSpaceAccountName: HostObservable<string | null>
    /** Profile identity of the verified member of the current Space, when known. */
    uiSpaceAccountProfile: HostObservable<{
      readonly name: string
      readonly email: string
      readonly verified?: boolean
      readonly role: 'owner' | 'admin' | 'member'
    } | null>
    /** Optional connection exchange for Space sign-in. */
    spaceMemberPeerBinding: SpaceMemberPeerBinding
    /** Optional lease of the owner member that the Host binds to this Connection without a sign-in. */
    spaceLocalOwnerBinding: SpaceLocalOwnerBinding
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space page copy. */
    space: SpaceKey
  }
}

/** Run a synchronous command now and report its result or thrown failure through a Promise. */
function settle<T>(command: () => T): Promise<T> {
  return new Promise((resolve) => { resolve(command()) })
}

/** First parameter of one {@link SpaceDocsPort} method. */
type DocsReq<K extends keyof SpaceDocsPort> = Parameters<SpaceDocsPort[K]>[0]

/**
 * Read a Remote result.
 * @param call - the Remote call.
 * @returns the value of an accepted call.
 * @throws Error carrying the Host's message when the call was refused.
 */
async function unwrap<T>(call: Promise<RemoteResult<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const NS = 'space'
const PANEL_ID = 'spaces' as MainPanelId

/** Services required to open the space page. */
export const inject = ['slots', 'locale', 'remote', 'remote.space', 'remote.session', 'remote.permissionPresets',
  'resources', 'remote.teams', 'layout', 'breadcrumbs', 'sidePeek', 'rightPanel', 'navigationTrail', 'uiWorkspace', 'sessions', 'workspaces', 'inputTriggers', 'uiConversation', 'conversation', 'sidebarRight']

/**
 * Register the sidebar entry, the page, and the conversation badge.
 * @param ctx - browser context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-space: dictionaries')
  ctx.effect(() => bindFormatLocale(ctx.locale), 'ui-space: formatting locale')
  const t = withSingular(ctx.locale.bind(NS), singularKeys(en))
  const permissionLabel = ctx.locale.bind('permission.access')
  const localOwner = createLocalOwnerSwitch()
  const store = new SpaceScreenStore(ctx.remote.space, {
    binding: () => ctx.get('spaceMemberPeerBinding'),
    bindingFailureMessage: () => t('member.peerBindingFailed'),
    signInRefusedMessage: () => t('space.joinFailed'),
    parentUnavailableMessage: () => t('page.parentUnavailable'),
    onSelectSpace: spaceId => localOwner.selectSpace?.(spaceId) ?? Promise.resolve(),
    localOwner,
  })
  ctx.effect(() => localOwner.subscribe(() => { store.syncLocalOwner() }), 'ui-space: local owner screen sync')
  const signInLifetime = new AbortController()
  ctx.effect(() => () => { signInLifetime.abort(); store.clearMemberSignIn() }, 'ui-space: Space sign-in')
  const browserSso = createSpaceSsoBrowser(window)
  if (browserSso !== undefined) {
    let returning = browserSso.takeReturn()
    ctx.inject(['connection', 'spaceMemberPeerBinding'], (bindingCtx) => {
      bindingCtx.effect(() => bindingCtx.resources.register(spaceSsoResource(browserSso)), 'ui-space: single sign-on availability')
      const returned = returning
      if (returned === undefined) return
      returning = undefined
      const connection = bindingCtx.get('connection') as ConnectionHandle
      const lifetime = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, signInLifetime.signal])
      void (async () => {
        await waitForSpaceSsoConnection(connection.generation, signal)
        await store.selectSpace(returned.spaceId)
        signal.throwIfAborted()
        const accepted = await store.completeSso(returned.spaceId, (attempt) => {
          if (returned.state === 'failed') return Promise.reject(new Error('Space provider declined sign-in'))
          return browserSso.finish(returned, attempt)
        }, t('space.loginSsoFailed'), signal)
        if (signal.aborted || store.getSnapshot().spaceId !== returned.spaceId) return
        if (!accepted && store.openAdoptedMemberPage()) return
        store.navigate(accepted ? 'home' : 'members')
        ctx.layout.selectPanel(PANEL_ID)
      })().catch((error: unknown) => {
        if (!signal.aborted) ctx.logger.error('Space SSO return did not restore the selected Space.', error)
      })
      return () => { lifetime.abort() }
    })
  }
  const startSso = browserSso === undefined ? undefined : async (spaceId: string): Promise<void> => {
    if (ctx.get('spaceMemberPeerBinding') === undefined) throw new Error('Space member binding is unavailable')
    if (store.getSnapshot().spaceId !== spaceId) throw new Error('Space selection changed before sign-in')
    const selection = new AbortController()
    const stop = store.subscribe(() => {
      if (store.getSnapshot().spaceId !== spaceId) selection.abort()
    })
    try {
      await browserSso.start(spaceId, AbortSignal.any([selection.signal, signInLifetime.signal]))
    } finally {
      stop()
    }
  }
  ctx.inject(['spaceLocalOwnerBinding'], binding => localOwner.attach(binding.spaceLocalOwnerBinding))
  ctx.effect(() => {
    const access = createSpaceMemberAccess(store, localOwner)
    const unprovide = ctx.provide('uiSpaceMemberAccess', access)
    const accountName = createSnapshotStore<string | null>(null)
    const accountProfile = createSnapshotStore<{
      readonly name: string
      readonly email: string
      readonly verified: boolean
      readonly role: 'owner' | 'admin' | 'member' | 'guest'
    } | null>(null)
    let shownPresentation: number | undefined
    const syncAccountName = (): void => {
      const { signal, presentationRevision } = access.getSnapshot()
      // The local owner's name outlives a dropped connection; it grants no access.
      if (signal === undefined && presentationRevision !== undefined && presentationRevision === shownPresentation) return
      shownPresentation = undefined
      const { actorId, spaceId, snapshot, status } = store.getSnapshot()
      if (signal === undefined || signal.aborted || status !== 'ready' || spaceId === null || snapshot?.space.id !== spaceId) {
        accountName.set(null)
        accountProfile.set(null)
        return
      }
      const recordedMember = store.memberPeerSignal()
      const principalId = recordedMember === undefined || recordedMember.aborted
        ? localOwner.getPrincipalId?.(spaceId) : actorId
      const principal = snapshot.principals.find(item => item.id === principalId)
      const displayName = principal?.displayName ?? null
      accountName.set(displayName)
      shownPresentation = displayName === null ? undefined : presentationRevision
      if (displayName === null) {
        accountProfile.set(null)
        return
      }
      const credential = snapshot.credentials.find(item => item.principalId === principalId)
      const member = snapshot.members.find(item => item.principalId === principalId)
      const email = credential?.email?.trim() ?? ''
      if (email.length === 0 || member?.status !== 'active') {
        accountProfile.set(null)
        return
      }
      const role = member.role
      const prev = accountProfile.getSnapshot()
      if (prev?.name === displayName && prev.email === email && prev.role === role && !prev.verified) return
      accountProfile.set({ name: displayName, email, verified: false, role })
    }
    const stopNameAccess = access.subscribe(syncAccountName)
    const stopNameSpace = store.subscribe(syncAccountName)
    syncAccountName()
    const unprovideName = ctx.provide('uiSpaceAccountName', accountName)
    const unprovideProfile = ctx.provide('uiSpaceAccountProfile', accountProfile)
    return () => {
      stopNameAccess()
      stopNameSpace()
      accountName.set(null)
      accountProfile.set(null)
      unprovideProfile()
      unprovideName()
      access.dispose()
      unprovide()
    }
  }, 'ui-space: member access')
  let creationSerial = 0
  let creationLaunch: { readonly id: number; readonly returnPanel: MainPanelId | null } | null = null
  const workPanelId = 'work-projects' as MainPanelId
  const beginCreationLaunch = (): number => {
    const id = ++creationSerial
    creationLaunch = { id, returnPanel: ctx.layout.panelInfo.getSnapshot().activePanelId }
    return id
  }
  ctx.effect(() => ctx.provide('uiSpaceNewTask', (title?: string) => settle(() => {
    const { spaceId, snapshot } = store.getSnapshot()
    if (spaceId === null || snapshot?.space.id !== spaceId || (!snapshot.canCreateRoot && snapshot.creatableParentPageIds.length === 0)) {
      return false
    }
    const id = beginCreationLaunch()
    store.setTeamSelection({ taskCreationRequest: { id, title: title?.trim() ?? '' } })
    ctx.layout.selectPanel(workPanelId)
    return true
  })), 'ui-space: open Work task form')
  ctx.effect(() => ctx.provide('uiSpaceNewProject', () => settle(() => {
    const current = store.getSnapshot()
    const { spaceId, snapshot } = current
    if (spaceId === null || snapshot?.space.id !== spaceId || !snapshot.canCreateRoot) return false
    const member = store.memberPeerSignal()
    if (member !== undefined && !member.aborted) return false
    if (resolveSpaceViewer(current, localOwner).role !== 'owner') return false
    store.setTeamSelection({ projectCreationRequest: beginCreationLaunch() })
    ctx.layout.selectPanel(workPanelId)
    return true
  })), 'ui-space: open Work project form')
  ctx.effect(() => ctx.provide('uiSpaceNavigateSetup', (destination) => {
    if (destination === 'project') {
      store.setTeamSelection({ mode: 'projects', projectCreationRequest: ++creationSerial })
      ctx.layout.selectPanel(workPanelId)
      return
    }
    if ((destination === 'members' || destination === 'members-invite')
      && store.openAdoptedMemberPage(destination === 'members-invite')) return
    if (destination === 'mounts' || destination === 'settings-folders') {
      store.navigate('settings-folders')
      ctx.layout.selectPanel(PANEL_ID)
      return
    }
    store.navigate(destination)
    ctx.layout.selectPanel(PANEL_ID)
  }), 'ui-space: setup destinations')
  ctx.effect(() => ctx.provide('uiSpaceShowPage', (pageId: string) => {
    store.show('page')
    void store.selectPage(pageId)
  }), 'ui-space: highlight the page another panel shows')
  const openPage = (pageId: string): void => {
    if (ctx.get('uiSpaceDocsOpener')?.(pageId) === true) return
    store.navigate('page')
    void store.selectPage(pageId)
    ctx.layout.selectPanel(PANEL_ID)
  }
  ctx.effect(() => {
    const crumbs = spaceBreadcrumbs({
      screen: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) },
      t,
      subscribeLocale: listener => ctx.locale.subscribe(listener),
      open: (surface) => {
        store.navigate(surface)
        ctx.layout.selectPanel(PANEL_ID)
      },
      openPage,
    })
    const unregister = ctx.breadcrumbs.register(PANEL_ID, crumbs.source)
    return () => { unregister(); crumbs.dispose() }
  }, 'ui-space: breadcrumbs')
  ctx.effect(() => {
    const screen = { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) }
    return ctx.sidePeek.register(SPACE_CARD_PEEK, {
      crumbs: id => spaceCardCrumbs(screen, id),
      expand: id => settle(() => {
        const target = readSpaceCardPeekId(id)
        if (spaceCard(store.getSnapshot(), target) === undefined) throw new Error(t('space.cardUnavailable'))
        openPage(target.pageId)
      }),
    })
  }, 'ui-space: card side peek')
  const shownTaskPeeks = createSnapshotStore(0)
  ctx.effect(() => {
    const screen = { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) }
    return ctx.sidePeek.register(SPACE_TASK_PEEK, {
      crumbs: id => spaceTaskCrumbs(screen, id, t),
      expand: (id) => {
        const target = readSpaceTaskPeekId(id)
        if (spaceTask(store.getSnapshot(), target) === undefined) throw new Error(t('work.task.unavailable'))
        store.setTeamSelection({ taskId: target.taskId, trash: false })
        ctx.layout.selectPanel(workPanelId)
      },
    })
  }, 'ui-space: task side peek')
  const tree = createSpaceTreeStore()
  ctx.effect(() => {
    const search = createSpacePaletteSearch(store, openPage, t('page.new'))
    const unprovide = ctx.provide('uiSpaceSearch', search.source)
    return () => { unprovide(); search.dispose() }
  }, 'ui-space: authorized page search')
  // The palette's create section offers a root page; the Space tree and landing page share the same blank-title creation.
  ctx.inject(['commandPalette'], (scope) => {
    const palette = scope.get('commandPalette') as { registerProvider(provider: () => readonly { id: string; title: string; section: 'create'; keywords: readonly string[]; onSelect(): Promise<void> }[]): () => void }
    scope.effect(() => palette.registerProvider(() => store.getSnapshot().snapshot?.canCreateRoot !== true ? [] : [{
      id: 'create:space-page', title: t('page.new'), section: 'create', keywords: ['page', 'doc', 'document', '页面', '文档'],
      onSelect: async () => {
        if (!await store.createPage('content', '')) return
        const createdId = store.getSnapshot().pageId
        if (createdId !== null && ctx.get('uiSpaceDocsOpener')?.(createdId) === true) return
        store.navigate('page')
        ctx.layout.selectPanel(PANEL_ID)
      },
    }]), 'ui-space: palette New page')
  })
  const teamAssistant = createSnapshotStore<TeamAssistantSelection | null>(null)
  const accessChanges = createSnapshotStore(0)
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
    if (panelId !== PANEL_ID && panelId !== workPanelId && teamAssistant.getSnapshot()?.sessionId !== sessionId) return next()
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
  const sessionAccess = (): SpaceSessionAccessInjected => ({
    hooks: { space: { getSnapshot: () => store.getSnapshot(), subscribe: listener => store.subscribe(listener) }, accessChanges },
    accessState: async ({ spaceId, sessionId, actorId }) => {
      const result = await ctx.remote.space.accessState({ spaceId, kind: 'session', pageId: sessionId, actorId })
      return result.ok ? result.value : undefined
    },
    requestAccess: async ({ spaceId, sessionId, actorId }) =>
      (await ctx.remote.space.requestPageAccess({ spaceId, kind: 'session', pageId: sessionId, actorId, level: 'write' })).ok,
  })
  ctx.slots.inject('conversation.session.notice', () => ctx.slots.register({
    name: 'conversation.session.notice', id: 'session-view-only', order: 10, locale: NS, inject: sessionAccess,
  }, SpaceSessionAccess))
  ctx.slots.inject('conversation.session.viewerActions', () => ctx.slots.register({
    name: 'conversation.session.viewerActions', id: 'session-request-edit', locale: NS, inject: sessionAccess,
  }, SpaceSessionAccessAction))
  ctx.effect(() => ctx.resources.register(teamResourceProvider({
    overview: request => ctx.remote.teams.overview(request), tasks: request => ctx.remote.teams.tasks(request),
    task: request => ctx.remote.teams.task(request), history: request => ctx.remote.teams.history(request),
    activity: request => ctx.remote.teams.activity(request),
    nativeReviewState: request => ctx.remote.space.nativeReviewState(request),
    nativeProjectState: request => ctx.remote.space.nativeProjectState(request),
    taskOutputHistory: request => ctx.remote.space.taskOutputHistory(request),
    taskRunMetrics: (request, signal) => ctx.remote.space.taskRunMetrics(request, signal),
    referenceSources: request => ctx.remote.space.referenceSources(request),
    verificationTargets: request => ctx.remote.space.verificationTargets(request),
    verificationHistory: request => ctx.remote.space.verificationHistory(request),
  },
  listener => store.subscribe(listener), () => store.getSnapshot().actorId ?? 'owner')), 'ui-space: Teams resources')
  ctx.effect(() => ctx.resources.register(projectGraphResourceProvider({
    graphOverview: request => ctx.remote.space.graphOverview(request),
    graphExpand: request => ctx.remote.space.graphExpand(request),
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
  ctx.effect(() => {
    const projection = () => deriveWorkspaceSpaceScope(store.getSnapshot(), ctx.workspaces.list.getSnapshot().items)
    const source = createSnapshotStore(projection())
    const update = (): void => {
      const next = projection()
      if (!sameWorkspaceSpaceScope(source.getSnapshot(), next)) source.set(next)
    }
    const dispose = ctx.uiWorkspace.spaceScope.register('space', source)
    const listeners = [store.subscribe(update), ctx.workspaces.list.subscribe(update)]
    return () => { for (const stop of listeners) stop(); dispose() }
  }, 'ui-space: workspace space scope')
  void store.refresh()
  ctx.effect(() => {
    const refresh = (): void => {
      void store.refresh()
    }
    const disposers = [ctx.remote.$on('space/changed', ({ spaceId, reason, rename, accessKept }) => {
      // Open tabs follow a rename made from any device before the refreshed listing replaces their paths.
      if (rename !== undefined) store.projects.followProjectMove(spaceId, rename)
      store.invalidateReferenceAccess(reason, accessKept)
      if (reason.startsWith('access-')) accessChanges.set(accessChanges.getSnapshot() + 1)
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
        // A team message goes to a Space member, so directory agents are not mention targets.
        : { spaceId: screen.spaceId, actorId: screen.actorId ?? 'owner',
          members: teamMembers(screen.snapshot).filter(member => member.directory !== true) }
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
  const openSession = (sessionId: string, seq?: number, source?: import('@moonweaveai/orsus-client-ui-layout/client').NavigationDestination): void => {
    // Without the chat view there is no message to scroll to, so the Session opens as a whole.
    const chat = seq === undefined ? undefined : ctx.get('chatNavigation')
    if (chat !== undefined) chat.openMessage(sessionId as SessionId, seq as SessionSeq)
    else if (source === undefined) ctx.uiWorkspace.openSession(sessionId as SessionId)
    else ctx.uiWorkspace.openSession(sessionId as SessionId, { source })
  }
  const openReference = async (reference: SpaceContentReference, navigation: number, signal?: AbortSignal): Promise<void> => {
    const resolved = await resolveContentReference(reference, signal)
    if (!store.isReferenceNavigationCurrent(navigation)) return
    if (resolved.kind === 'session') openSession(resolved.reference.sessionId, resolved.reference.seq)
    else {
      await store.navigateReference(resolved, navigation)
      if (store.isReferenceNavigationCurrent(navigation)) {
        if (resolved.kind === 'page' && ctx.get('uiSpaceDocsOpener')?.(resolved.page.id) === true) return
        const files = store.getSnapshot().contentNavigation?.destination === 'mounts'
        const hasFilesPanel = ctx.slots.entries('main').some(entry => entry.options.key === FILES_PANEL_ID)
        ctx.layout.selectPanel(files && hasFilesPanel ? FILES_PANEL_ID : PANEL_ID)
      }
    }
  }
  ctx.effect(() => ctx.provide('uiSpaceOpenPage', async (spaceId, pageId, signal, revisionId) => {
    const token = store.beginReferenceNavigation()
    const cancel = (): void => {
      if (store.isReferenceNavigationCurrent(token)) store.cancelReferenceNavigation()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const resolved = await resolveContentReference({ type: 'page', spaceId, pageId, ...(revisionId === undefined ? {} : { revisionId }) }, signal)
      await store.navigateReference(resolved, token)
      signal?.throwIfAborted()
      const current = store.getSnapshot()
      const opened = revisionId !== undefined
        ? current.contentNavigation?.serial === token && current.contentReference === resolved
        : current.pageId === pageId && current.snapshot?.pages.some(page => page.id === pageId)
      if (!store.isReferenceNavigationCurrent(token) || current.status !== 'ready' || current.spaceId !== spaceId || !opened) {
        throw new Error(t('reference.openFailed'))
      }
      if (ctx.get('uiSpaceDocsOpener')?.(pageId) === true) return
      ctx.layout.selectPanel(PANEL_ID)
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }), 'ui-space: open authorized page')
  ctx.effect(() => ctx.provide('uiSpaceOpenSession', async (sessionId, seq, signal) => {
    const token = store.beginReferenceNavigation()
    const resolved = await resolveContentReference({ type: 'session', sessionId, ...(seq === undefined ? {} : { seq }) }, signal)
    if (resolved.kind !== 'session' || !store.isReferenceNavigationCurrent(token)) throw new Error(t('reference.openFailed'))
    openSession(resolved.reference.sessionId, resolved.reference.seq)
  }), 'ui-space: open authorized session')
  const openContentReference = async (url: string, signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted()
    const reference = parseContentReferenceLink(url)
    if (reference === null) throw new Error(t('reference.invalid'))
    const token = store.beginReferenceNavigation()
    const cancel = (): void => {
      if (store.isReferenceNavigationCurrent(token)) store.cancelReferenceNavigation()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await openReference(reference, token, signal)
      signal?.throwIfAborted()
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
  ctx.effect(() => ctx.provide('uiSpaceOpenReference', openContentReference), 'ui-space: open authorized content link')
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
    referenceError.set(error instanceof Error ? spaceErrorText(error.message, t) : t('reference.openFailed'))
  }
  ctx.effect(() => ctx.inputTriggers.registerSource(createSpaceReferenceSource({
    section: t('reference.section'), untitled: t('reference.untitledSession'), earlier: t('reference.earlier'),
    messages: t('reference.conversationMessages'),
    nonText: t('reference.nonText'), invalid: t('reference.invalid'),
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
  ctx.inject(['chatNavigation'], (scope) => {
    scope.effect(() => scope.chatNavigation.registerContentLinks((url) => {
      if (parseContentReferenceLink(url) === null) return false
      void openContentReference(url).catch(reportReferenceError)
      return true
    }), 'ui-space: content link navigation')
  })
  const viewRendererKinds = viewRendererKindsSource(ctx.slots)
  const publicLinks = (pageId: string): PublicLinkActions | undefined => {
    const namespace = ctx.get('remote.spacePublicLinks') as {
      getPublicLink(request: { pageId: string }): ReturnType<PublicLinkActions['get']>
      publishPageLink(request: { pageId: string; expectedRevisionId: string; expectedTitle: string; comments: boolean }): ReturnType<PublicLinkActions['publish']>
    } | undefined
    if (namespace === undefined) return
    return {
      get: () => namespace.getPublicLink({ pageId }),
      publish: (expectedRevisionId, expectedTitle, comments) =>
        namespace.publishPageLink({ pageId, expectedRevisionId, expectedTitle, comments }),
      scope: async (audience) => {
        const result = await ctx.remote.space.setAudience({ pageId, audience, actorId: store.getSnapshot().actorId })
        if (!result.ok) return result
        await store.refresh()
        return namespace.getPublicLink({ pageId })
      },
    }
  }
  const saveMemberDescription: SaveMemberDescription = async (principalId, roleDescription, expectedRoleDescription) => {
    const { spaceId, actorId } = store.getSnapshot()
    if (spaceId === null) return { status: 'failed' }
    const result = await ctx.remote.teams.saveHuman({ spaceId, actorId: actorId ?? 'owner', principalId, roleDescription, expectedRoleDescription })
    const current = store.getSnapshot()
    if (current.spaceId !== spaceId || current.actorId !== actorId) return { status: 'failed' }
    if (!result.ok && result.error.code !== 'teams/member-description-conflict') return { status: 'failed' }
    await store.refresh()
    return { status: result.ok ? 'saved' : 'conflict' }
  }
  const mountWorkspace = async (
    directoryWorkspaceId: string,
    label: string | null,
    makePrimary = false,
  ): Promise<boolean> => {
    const screen = store.getSnapshot()
    const spaceId = screen.spaceId
    if (spaceId === null) return false
    const actorId = screen.actorId ?? localOwner.getPrincipalId?.(spaceId) ?? 'owner'
    let mountId = screen.snapshot?.mounts.find(
      item => item.status === 'active' && item.directoryWorkspaceId === directoryWorkspaceId,
    )?.id
    if (mountId === undefined) {
      const attached = await store.mountDirectory(directoryWorkspaceId, label)
      if (!attached) return false
      mountId = store.getSnapshot().snapshot?.mounts.find(
        item => item.status === 'active' && item.directoryWorkspaceId === directoryWorkspaceId,
      )?.id
    }
    if (makePrimary && mountId !== undefined) {
      await ctx.remote.space.setPrimaryMount({ spaceId, mountId, actorId }).catch(() => undefined)
      await store.refresh()
    }
    return true
  }
  const signInOpen = createSnapshotStore(false)
  const memberStart = watchMemberStart(store, localOwner, (open) => { signInOpen.set(open) })
  ctx.effect(() => () => { memberStart.dispose() }, 'ui-space: member sign-in at the start')
  ctx.effect(() => ctx.provide('uiSpaceMembers', createSpaceMemberDirectory(store, {
    saveDescription: saveMemberDescription, mountWorkspace, askMember: () => { memberStart.again() },
  }, localOwner)), 'ui-space: member directory')
  const signInFace = {
    t, actions: createSpaceActions(store), startSso, close: () => { signInOpen.set(false) },
    hooks: { space: store, signInOpen },
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'space.member-sign-in', locale: NS, inject: () => signInFace,
  }, SpaceSignInOverlay))
  const pickFolderSelection = async (enteredPath?: string): Promise<{ path: string; location?: import('@moonweaveai/orsus-api-workspace-controller/client').WorkspaceLocation } | null> => {
    if (enteredPath !== undefined) return { path: enteredPath }
    const browserPicker = (ctx as {
      get?(name: string): { readonly pick: () => Promise<string | { readonly path: string; readonly location?: import('@moonweaveai/orsus-api-workspace-controller/client').WorkspaceLocation } | null> } | undefined
    }).get?.('directoryBrowserPicker')
    if (browserPicker !== undefined) {
      const picked = await browserPicker.pick()
      if (picked === null) return null
      return typeof picked === 'string' ? { path: picked } : { path: picked.path, ...(picked.location === undefined ? {} : { location: picked.location }) }
    }
    const desktopPicker = (globalThis as typeof globalThis & {
      readonly __ORSUS_DIRECTORY_PICKER__?: { readonly pick: () => Promise<string | null> }
    }).__ORSUS_DIRECTORY_PICKER__
    if (desktopPicker !== undefined) {
      const path = await desktopPicker.pick()
      return path === null ? null : { path }
    }
    const path = await ctx.uiWorkspace.pickDirectory()
    return path === null ? null : { path }
  }
  const pickDirectory = async (enteredPath?: string): Promise<{ id: string; title: string; path: string } | null> => {
    const selection = await pickFolderSelection(enteredPath)
    if (selection === null) return null
    const createInput = selection.location === undefined || selection.location.kind === 'host'
      ? { path: selection.path }
      : { path: selection.path, location: selection.location }
    const workspace = await ctx.workspaces.create(createInput).catch((error: unknown) => {
      // The workspace controller lives in a separate client bundle with its own error classes.
      if (error instanceof Error && error.name === 'WorkspaceCreateError'
        && (error as WorkspaceCreateError).rpcError.code === 'workspace/invalid-path') {
        throw new Error(t('mount.invalidPath'), { cause: error })
      }
      throw error
    })
    return { id: workspace.workspaceId, title: workspace.title, path: workspace.path }
  }
  ctx.effect(() => ctx.provide('uiSpaceMountDirectory', async () => {
    const { spaceId, actorId } = store.getSnapshot()
    if (spaceId === null) throw new Error(t('mount.noSpace'))
    const selected = await pickDirectory()
    if (selected === null) return null
    const current = store.getSnapshot()
    if (spaceId !== current.spaceId || actorId !== current.actorId) throw new Error(t('mount.unavailable'))
    if (await store.mountDirectory(selected.id, selected.title)) return selected
    const failed = store.getSnapshot()
    if (spaceId !== failed.spaceId || actorId !== failed.actorId || failed.error === null) throw new Error(t('mount.unavailable'))
    const refused = new Error(spaceErrorText(failed.error, t, failed), { cause: new Error(failed.error) })
    throw Object.assign(refused, { name: 'SpaceMountError' })
  }), 'ui-space: mount directory picker')
  const injection = {
    t,
    actions: createSpaceActions(store),
    startSso,
    saveMemberDescription,
    navigationTrail: ctx.navigationTrail,
    publicLinks,
    finishWorkCreation: (id: number, restore: boolean): void => {
      if (creationLaunch?.id !== id) return
      const { returnPanel } = creationLaunch
      creationLaunch = null
      if (restore && ctx.layout.panelInfo.getSnapshot().activePanelId === workPanelId) ctx.layout.selectPanel(returnPanel)
    },
    startProjectPlanning: async (request: Parameters<NonNullable<SpaceInjected['startProjectPlanning']>>[0]) => {
      const result = await ctx.remote.space.startProjectPlanning(request)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    startTaskPlanning: async (request: Parameters<NonNullable<SpaceInjected['startTaskPlanning']>>[0]) => {
      const result = await ctx.remote.space.startTaskPlanning(request)
      if (!result.ok) throw result.error
      return result.value
    },
    getProjectPlanningSession: async (projectId: string) => {
      const result = await ctx.remote.space.getProjectPlanningSession({ projectId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value.sessionId
    },
    adoptProjectPlan: async (request: Parameters<NonNullable<SpaceInjected['adoptProjectPlan']>>[0]) => {
      const result = await ctx.remote.space.adoptProjectPlan(request)
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    archiveProject: async (pageId: string, archived: boolean) => {
      const project = store.getSnapshot().snapshot?.projects.find(item => item.projectId === pageId)
      if (!project) throw new Error(t('workbench.unavailableFocus'))
      const result = await ctx.remote.space.archiveProject({
        pageId, archived, expectedRevision: project.revision, requestId: randomUUID(),
      })
      if (!result.ok) throw new Error(result.error.message)
      await store.refresh()
    },
    docs: {
      requestAccess: async (request: DocsReq<'requestAccess'>) => (await unwrap(ctx.remote.space.requestPageAccess(request))).request,
      listAccessRequests: async (request: DocsReq<'listAccessRequests'>) => (await unwrap(ctx.remote.space.listAccessRequests(request))).requests,
      decideAccessRequest: async (request: DocsReq<'decideAccessRequest'>) => (await unwrap(ctx.remote.space.decideAccessRequest(request))).request,
      withdrawAccessRequest: async (request: DocsReq<'withdrawAccessRequest'>) => (await unwrap(ctx.remote.space.withdrawAccessRequest(request))).request,
      listTemplates: async (request: DocsReq<'listTemplates'>) => (await unwrap(ctx.remote.space.listTemplates(request))).pages,
      blockAuthors: async (request: DocsReq<'blockAuthors'>) => (await unwrap(ctx.remote.space.pageBlockAuthors(request))).authors,
    },
    trashTask: (pageId: string) => store.updateTaskLifecycle(pageId, async () => {
      const result = await ctx.remote.space.trashTask({ pageId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value.page
    }),
    untrashTask: (pageId: string) => store.updateTaskLifecycle(pageId, async () => {
      const result = await ctx.remote.space.untrashTask({ pageId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value.page
    }),
    purgeTask: (pageId: string) => store.updateTaskLifecycle(pageId, async () => {
      const result = await ctx.remote.space.purgeTask({ pageId })
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.deleted) throw new Error(t('workbench.unavailableFocus'))
      return null
    }),
    hooks: {
      space: { getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener) },
      spaceTree: tree.source,
      taskPeeks: shownTaskPeeks,
    },
    setSpaceTreeOpen: tree.setOpen,
    setSpaceBranchOpen: tree.setBranchOpen,
    closePeek: (): void => { ctx.sidePeek.close() },
    claimDock: (requestClose: () => boolean): (() => void) | undefined => ctx.rightPanel.claim('dock', requestClose),
    peekTask: (taskId: string, tab: SpaceTaskPeekTab = 'overview'): void => {
      const { spaceId, actorId } = store.getSnapshot()
      if (spaceId !== null) ctx.sidePeek.open({ kind: SPACE_TASK_PEEK, id: spaceTaskPeekId({ spaceId, actorId, taskId, tab }) })
    },
    reportTaskPeek: (): (() => void) => {
      shownTaskPeeks.set(shownTaskPeeks.getSnapshot() + 1)
      return () => { shownTaskPeeks.set(shownTaskPeeks.getSnapshot() - 1) }
    },
    loadProjectLinks: createProjectLinkReader(() => ctx.get('remote.orgChart'), () => goalTreeOf(ctx.get('workspaceStore'))),
    peekCard: (pageId: string): void => {
      const { spaceId, actorId } = store.getSnapshot()
      if (spaceId !== null) ctx.sidePeek.open({ kind: SPACE_CARD_PEEK, id: spaceCardPeekId({ spaceId, actorId, pageId }) })
    },
    loadDirectories: () => {
      const state = ctx.workspaces.list.getSnapshot()
      if (state.phase !== 'ready') return Promise.reject(new Error(t('mount.unavailable')))
      return Promise.resolve(state.items.map(item => ({ id: item.workspaceId, title: item.title, path: item.path })))
    },
    pickDirectory,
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
      if ((destination === 'members' || destination === 'members-invite')
        && store.openAdoptedMemberPage(destination === 'members-invite')) return
      if (destination === 'mounts') {
        store.navigate('settings-folders')
        ctx.layout.selectPanel(PANEL_ID)
        return
      }
      store.navigate(destination)
      ctx.layout.selectPanel(PANEL_ID)
    },
    openDocument: (pageId: string): boolean => ctx.get('uiSpaceDocsOpener')?.(pageId) === true,
    openFiles: (): void => {
      store.cancelReferenceNavigation()
      ctx.layout.selectPanel(FILES_PANEL_ID)
    },
    startChat: () => {
      const current = store.getSnapshot()
      const mountWorkspaceId = (current.snapshot?.space.id === current.spaceId
        ? current.snapshot.space.mountWorkspaceId
        : current.spaces.find(space => space.id === current.spaceId)?.mountWorkspaceId) ?? null
      ctx.uiWorkspace.startSession(mountWorkspaceId !== null && mountWorkspaceId !== ''
        ? mountWorkspaceId as WorkspaceId
        : undefined, { fresh: true })
    },
  }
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
  ctx.slots.inject('sidebar.space.switcher', () => ctx.slots.register({
    name: 'sidebar.space.switcher', locale: NS, inject: () => injection,
  }, SpaceSwitcher))
  ctx.slots.inject('shell.topbar.root', () => ctx.slots.register({
    name: 'shell.topbar.root', locale: NS, inject: () => injection,
  }, SpaceRootCrumb))
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: 'spaces', order: 10, locale: NS, inject: () => injection,
  }, SpaceSidebar))
  ctx.slots.inject('shell.peek', () => ctx.slots.register({
    name: 'shell.peek', key: SPACE_CARD_PEEK, locale: NS, inject: () => injection,
  }, SpaceCardPeek))
  ctx.slots.inject('shell.peek', () => ctx.slots.register({
    name: 'shell.peek', key: SPACE_TASK_PEEK, locale: NS, inject: () => injection,
  }, SpaceTaskPeekBody))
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
  /** Start a configured identity provider sign-in for the selected Space. */
  startSso?: ((spaceId: string) => Promise<void>) | undefined
  /** Save the displayed human member role description and refresh the member directory. */
  saveMemberDescription?: SaveMemberDescription
  hooks: {
    space: { getSnapshot: SpaceScreenStore['getSnapshot']; subscribe: SpaceScreenStore['subscribe'] }
    spaceTree: HostObservable<SpaceTreeState>
    /** Number of mounted task previews, which host execution dialogs while shown. */
    taskPeeks: HostObservable<number>
  }
  /** Fold or unfold the sidebar Space tree. */
  setSpaceTreeOpen: (open: boolean) => void
  /** Show or hide one document's child pages in the sidebar tree. */
  setSpaceBranchOpen: (pageId: string, open: boolean) => void
  /** Preview a database card in the shell side peek. */
  peekCard: (pageId: string) => void
  /** Preview a task in the shell side peek. Call from an event or microtask. */
  peekTask?: ((taskId: string, tab?: SpaceTaskPeekTab) => void) | undefined
  /** Record a mounted task preview; returns its withdrawal. */
  reportTaskPeek?: () => () => void
  /** Read the team and objective choices offered by installed organization features. */
  loadProjectLinks?: ProjectLinkReader
  /** Close the shell side peek; unsaved sheets inside it may refuse. */
  closePeek: () => void
  /**
   * Take the right side for an inline panel.
   * @param requestClose - hides the panel and reports whether it did.
   * @returns the release disposer, or undefined when the current occupant refuses to leave.
   */
  claimDock: (requestClose: () => boolean) => (() => void) | undefined
  navigationTrail?: Pick<import('@moonweaveai/orsus-client-ui-layout/client').NavigationTrail, 'visit' | 'returnTo'>
  finishWorkCreation?: (id: number, restore: boolean) => void
  startProjectPlanning?: (request: { projectId: string; agentId: string; requestId: string }) => Promise<{ sessionId: string }>
  startTaskPlanning?: (request: {
    taskId: string
    plannerId: string
    expectedRevision: number
    requestId: string
  }) => Promise<{ sessionId: string }>
  getProjectPlanningSession?: (projectId: string) => Promise<string | null>
  adoptProjectPlan?: (request: {
    projectId: string
    expectedRevision: number
    draftVersion: number
    milestoneIds: readonly string[]
    taskBlueprintIds: readonly string[]
    requestId: string
  }) => Promise<void>
  archiveProject?: (projectId: string, archived: boolean) => Promise<void>
  /** Access requests, templates and block authors; absent when the Host serves no Space Remote. */
  docs?: SpaceDocsPort | undefined
  trashTask?: (taskId: string) => Promise<void>
  untrashTask?: (taskId: string) => Promise<void>
  purgeTask?: (taskId: string) => Promise<void>
  /** Provide authenticated sharing commands for the given document. */
  publicLinks?: (pageId: string) => PublicLinkActions | undefined
  openPage: (pageId: string) => void
  openSession: (sessionId: string, seq?: number, source?: import('@moonweaveai/orsus-client-ui-layout/client').NavigationDestination) => void
  /** Open an existing task Session or the retained assistant through the right sidebar. */
  openTeamCollaboration: (sessionId?: string) => Promise<void>
  resolveContentReference: (reference: SpaceContentReference, signal?: AbortSignal) => Promise<SpaceResolvedContentReference>
  openContentReference: (url: string) => Promise<void>
  /** Resolve a current mounted-file identity before opening its existing workspace destination. */
  openGraphDataReference: (reference: DataReference) => Promise<void>
  loadContentReferences: (query: string, parent?: SpaceContentReference, beforeSeq?: number) => Promise<SpaceReferenceCandidatesValue>
  humanTask: (pageId: string, action: 'start' | 'submit' | 'accept', note?: string) => Promise<void>
  /** Admit an independent reviewer; its later decision updates the task resource. */
  requestNativeReview: (request: Parameters<ClientContext['remote']['space']['requestNativeReview']>[0]) => Promise<void>
  /** Explicitly admit or control durable project execution from the project view. */
  controlNativeProject: (request: Parameters<ClientContext['remote']['space']['controlNativeProject']>[0]) => Promise<void>
  navigate: (destination: Parameters<SpaceScreenStore['navigate']>[0]) => void
  /** Show the Files workbench panel. */
  openFiles?: () => void
  /** Open a page in Docs; false where no Docs page is registered. */
  openDocument?: (pageId: string) => boolean
  startChat: () => void
  /** Read configured permission choices from the current Host. */
  loadPermissionPresets: () => Promise<PermissionCatalog>
  loadDirectories: () => Promise<readonly { id: string; title: string; path: string }[]>
  pickDirectory: (enteredPath?: string) => Promise<{ id: string; title: string; path: string } | null>
  loadModels: () => Promise<ModelCatalog>
}>

export type { SpaceActivityContext, SpaceActivityTimelineOwnerProps, SpaceViewOwnerProps, SpaceViewRow } from './SpaceViewSlot.ts'
