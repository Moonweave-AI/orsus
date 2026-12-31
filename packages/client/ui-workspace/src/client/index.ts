/**
 * Workspace plugin, browser half. Two registrations: WorkspaceBrowser fills
 * the sidebar shell's `sidebar.workspaces` hole (the whole browsing region),
 * and WorkspacePicker fills the conversation hero's picker hole
 * (`conversation.hero.workspace` — both hero forms). Both read real Host
 * Workspaces through the global useWorkspaces hook, and each declares its
 * own `single` directory-flow child hole for the composed picker package's
 * client half. WorkspaceBrowser additionally declares the two Session row
 * action lists, and this apply registers the shipped actions — pin, rename,
 * fork, archive, copy ID — into them the way any client plugin would, each
 * with its own behavior, plus the dialogs and the row-action notice into
 * `shell.overlay` (see the contract module doc). It also declares two
 * Session-row seats: the leading decoration a row renders only while its own
 * primary state is idle, and the section the row's hover card renders between
 * its relative time and its trailing status line. Export discipline:
 * packages/client/AGENTS.md.
 */
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type { Context } from '@moonweaveai/cordis'
import type { RemoteHostFacts } from '@moonweaveai/orsus-api-remotes/client'
import type { ISessions, SessionForkError } from '@moonweaveai/orsus-api-session-controller/client'
import type {
  IWorkspaces, SessionActivity, WorkspaceArchiveError, WorkspaceId, WorkspaceSnapshot,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { RemoteEndpoint } from '@moonweaveai/orsus-api-remote-access/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit, writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
// Type-only: pulls the Controller service merges.
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type {} from '@moonweaveai/orsus-api-workspace-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/orsus-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
// Type-only: pulls the Session root standard-hook merge.
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import {
  type ArchiveSessionInjected, type ForkSessionInjected, menuOpenStateFactory, type PinSessionInjected,
  type SessionArchiveConfirmInjected, type SessionArchiveConfirmRequest,
  type RenameSessionInjected, type RowToast, type RowToastInjected, type RowToastState, type SessionRenameDialogInjected,
  type SessionIdInjected, type SessionProblemActions, type UnavailableSessionInjected, type WorkspaceBrowserInjected,
  type WorkspacePickerInjected,
} from './contract/slots.ts'
import { workSessionBreadcrumbs } from './breadcrumbs.ts'
import { installWorkspaceShortcuts } from './shortcuts.ts'
import { UiWorkspaceService, type MainConversation } from './navigation.ts'
import { createWorkspaceViewStore } from './stores.ts'
import { SessionManager, type SessionManagerInjected } from './manager/SessionManager.tsx'
import { WorkspaceBrowser } from './rows/WorkspaceBrowser.tsx'
import { ArchiveSessionMenuItem, SessionArchiveConfirmDialog } from './session-actions/ArchiveSession.tsx'
import { ConversationSource, type ConversationSessionMenuInjected, type ConversationSourceInjected } from './session-actions/ConversationNavigation.tsx'
import {
  DeleteSessionDialog, DeleteSessionMenuItem, type DeleteSessionDialogInjected,
  type DeleteSessionMenuInjected, type DeleteSessionRequest,
} from './session-actions/DeleteSession.tsx'
import { derive } from './session-actions/derived.ts'
import { ForkSessionMenuItem } from './session-actions/ForkSession.tsx'
import { PinSessionMenuItem } from './session-actions/PinSession.tsx'
import { RenameSessionMenuItem, SessionHeaderTitle, SessionRenameDialog } from './session-actions/RenameSession.tsx'
import { RowActionToast } from './session-actions/RowActionToast.tsx'
import { registerToasts } from './toast/register.ts'
import { SessionIdMenuItem } from './session-actions/SessionId.tsx'
import { UnavailableSession } from './session-actions/UnavailableSession.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'
import { en, zh, type WorkspaceKey } from './locales.ts'

export type { SessionHierarchyContribution, SessionHierarchyGroup, SessionHierarchyState } from './session-hierarchy.ts'
export type { SearchEntry } from './shortcuts.ts'
export { UNSCOPED_WORKSPACE_SPACE_SCOPE, WorkspaceSpaceScopeRegistry, type WorkspaceSpaceScope } from './space-scope.ts'
export type {
  SessionDeepLinkAnchor, SessionFolder, SessionNavigationOptions, StartSessionOptions, UiWorkspace, WorkFolder,
} from './navigation.ts'
export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  MenuOpenState, RowToast, SessionRenameTarget, SessionRowOwnerProps, UseMenuOpenState, WorkspaceBrowserInjected,
  SessionRowScheduleOwnerProps,
  WorkspaceBrowserProps,
  WorkspacePickerInjected, WorkspacePickerProps,
} from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface GlobalStandardProps {
    /** Selector hook over the pure Workspace Controller snapshot. */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    /** Whether the current Peer may call `action` on one Workspace resource. */
    useWorkspaceAccess: (workspaceId: WorkspaceId, action: RemoteEndpoint) => boolean
  }

  interface LocaleNamespaceMap {
    /** The workspace browsing region and pick/create flow copy. */
    workspace: WorkspaceKey
  }
}

declare module '@moonweaveai/orsus-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    workspaceOperation: unknown
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'workspace'
const MANAGER_PANEL = 'sessions' as MainPanelId

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar / ui-conversation applies, whose activation order relative
 * to this one is NOT constrained: orsus.client.inject edges are informational
 * (loading/prefetch metadata, never apply sequencing) and neither owner
 * provides a waitable service. apply therefore depends on each slot
 * declaration through `slots.inject()` instead of assuming order.
 */
export const inject = [
  'slots', 'sessions', 'workspaces', 'locale', 'remote', 'remote.directoryPicker', 'layout', 'breadcrumbs', 'shortcuts',
  'remoteAccess',
]

/**
 * Register the browser and picker once their slot declarations are on the
 * ledger. Inject factories return plain callbacks; data reads use the
 * framework's global hooks.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces
  // One viewing-store instance, created here as ui-layout does for its layout
  // store: the browser declares the handle, and the UiWorkspace service writes
  // view order through the same instance the renderer hands the browser.
  const viewHandle = createWorkspaceViewStore()
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }
  const rowToast = createSnapshotStore<RowToastState | null>(null)
  let toastSeq = 0
  const notify = (toast: RowToast): void => { rowToast.set({ ...toast, seq: ++toastSeq }) }
  const uiWorkspace = new UiWorkspaceService(
    ctx, ctx.remote.directoryPicker, workspaces, sessions, viewInstance.actions, notify,
    // An earlier Undo can no longer apply once another action on the Sessions is being stored.
    () => {
      const kind = rowToast.getSnapshot()?.kind
      if (kind === 'deleted' || kind === 'archived' || kind === 'stoppedAndArchived') rowToast.set(null)
    },
  )
  ctx.slots.provideRoot({
    hooks: { workspaces: workspaces.list },
    keyedHooks: {
      workspaceAccess: (workspaceId, action) => action === undefined
        ? undefined
        : ctx.remoteAccess.source('workspace', workspaceId, action),
    },
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-workspace: dictionaries')
  const shortcutControls = uiWorkspace.shortcutControls
  const managerFilter = createSnapshotStore<ReturnType<SessionManagerInjected['hooks']['managerFilter']['getSnapshot']>>({ scope: 'all', query: '' })
  const openSessionManager = (): void => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== MANAGER_PANEL) ctx.layout.selectPanel(MANAGER_PANEL)
  }
  ctx.effect(function* () {
    const t = ctx.locale.bind(NS)
    const paths = workSessionBreadcrumbs({
      conversation: uiWorkspace.mainConversation,
      sessions,
      labels: () => ({ root: t('section.sessions'), newSession: t('crumbs.newSession'), untitled: t('session.untitled') }),
      subscribeLocale: listener => ctx.locale.subscribe(listener),
      openSessionManager,
    })
    yield paths.dispose
    yield ctx.breadcrumbs.register(null, paths.conversation)
    yield ctx.breadcrumbs.register(MANAGER_PANEL, paths.manager)
  }, 'ui-workspace: work session paths')

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await sessions.search(query, signal)
    if (!result.ok) {
      // Without an index of message text the list still matches titles and Workspace names itself.
      if (result.error.code === 'session/search-disabled') return { items: [], hasMore: false }
      throw new Error(result.error.message)
    }
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: 'sidebar.workspaces.directoryFlow' | 'conversation.hero.workspace.directoryFlow'): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const openSession: WorkspaceBrowserInjected['open'] = (sessionId) => {
    uiWorkspace.openSession(sessionId)
  }
  // Registry-global sets as Sets, rebuilt only when the Workspace snapshot changes.
  const pinnedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.pinnedSessionIds))
  const archivedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.archivedSessionIds))
  // Plugin-private facts the row actions and their overlay surfaces share:
  // the pending rename request and the notice on display. Each business
  // writes through its own injected callback and the surface reads through
  // its bound hook.
  const renameRequest = derive(shortcutControls.state, state => state.renameTarget)
  const archiveRequest = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
  // A title can arrive while the dialog is open; the dialog names the Session as its row does.
  ctx.effect(() => sessions.list.subscribe(() => {
    const pending = archiveRequest.getSnapshot()
    if (pending === null) return
    const displayTitle = sessions.list.getSnapshot().byId[pending.sessionId]?.displayTitle
    if (displayTitle && displayTitle !== pending.displayTitle) archiveRequest.set({ ...pending, displayTitle })
  }), 'ui-workspace.archive-request-title')
  const deleteRequest = createSnapshotStore<DeleteSessionRequest | null>(null)
  const requestDeleteSession = (row: Pick<DeleteSessionRequest, 'sessionId' | 'displayTitle'>): void => {
    const running = sessions.list.getSnapshot().byId[row.sessionId]?.running === true
    deleteRequest.set({ ...row, running })
  }
  const deleteDialogInjected = (): DeleteSessionDialogInjected => ({
    hooks: { deleteSessionRequest: deleteRequest },
    dismissDeleteSession: () => { deleteRequest.set(null) },
    deleteSession: async (request, stopActivity) => {
      const pinned = workspaces.list.getSnapshot().pinnedSessionIds.includes(request.sessionId)
      try {
        await uiWorkspace.deleteSession(request.sessionId, stopActivity ? { stopActivity } : {})
      } catch (error: unknown) {
        const activity = activeSessionRefusal(error)
        if (activity !== undefined && !stopActivity) return activity
        throw error
      }
      notify({
        kind: 'deleted', sessionId: request.sessionId, pinned,
        title: request.displayTitle || ctx.locale.bind(NS)('session.untitled'),
      })
      return undefined
    },
  })
  const requestSessionRename = shortcutControls.rename
  const unarchiveSession = (sessionId: SessionId): void => {
    void uiWorkspace.unarchiveSession(sessionId).catch(() => { notify({ kind: 'unarchiveFailed' }) })
  }
  const renameSession: SessionRenameDialogInjected['renameSession'] = async (sessionId, title) => {
    const result = await sessions.using(
      sessionId,
      { source: 'workspaceOperation' },
      reference => reference.binding.session.rename(title),
    )
    if (!result.ok) throw new Error(result.error.message)
  }
  const pinInjected = (): PinSessionInjected => ({
    hooks: { pinned: pinnedSet, archived: archivedSet },
    // Pin failures surface as a notice: nothing else on the surface moves, so
    // a silent failure would read as a dead action.
    pinSession: (sessionId) => {
      uiWorkspace.pinSession(sessionId).catch(() => { notify({ kind: 'pinFailed' }) })
    },
    unpinSession: (sessionId) => {
      uiWorkspace.unpinSession(sessionId).catch(() => { notify({ kind: 'unpinFailed' }) })
    },
  })
  const archiveInjected = (): ArchiveSessionInjected => ({
    hooks: { archived: archivedSet },
    // Archive preserves the log and the account position, so a quiet Session
    // needs no confirmation; the notice offers undo and the archived filter.
    // The Host's refusal for running work is the one case that asks first:
    // the confirmation names that work and offers to stop it.
    archiveSession: (sessionId) => {
      uiWorkspace.archiveSession(sessionId).then(() => {
        notify({ kind: 'archived', sessionId })
      }).catch((reason: unknown) => {
        const activity = activeSessionRefusal(reason)
        if (activity === undefined) {
          notify({ kind: 'archiveFailed' })
          return
        }
        const displayTitle = sessions.list.getSnapshot().byId[sessionId]?.displayTitle || ctx.locale.bind(NS)('session.untitled')
        archiveRequest.set({ sessionId, displayTitle, activity })
      })
    },
    unarchiveSession,
  })
  installWorkspaceShortcuts(ctx, uiWorkspace, shortcutControls, archiveInjected().archiveSession,
    (reason) => { notify({ kind: 'shortcutForkFailed', reason }) })
  const archiveConfirmInjected = (): SessionArchiveConfirmInjected => ({
    hooks: { archiveRequest },
    settleSessionArchive: () => { archiveRequest.set(null) },
    stopAndArchiveSession: async (sessionId) => {
      await uiWorkspace.archiveSession(sessionId, { stopActivity: true })
      notify({ kind: 'stoppedAndArchived', sessionId })
    },
  })
  const forkInjected = (): ForkSessionInjected => ({
    forkSession: (sessionId) => {
      uiWorkspace.forkSession(sessionId, (childId) => {
        ctx.get('productAnalytics')?.track('branch_session_click', { session_id: childId, parent_session_id: sessionId, click_position: 'sidebar' })
      }, { allowMigration: false }).catch((error: unknown) => {
        if (error instanceof Error && error.name === 'SessionForkError'
          && (error as SessionForkError).rpcError.code === 'session/migration-required') {
          notify({ kind: 'forkRequiresOpen', sessionId })
        } else {
          notify({ kind: 'shortcutForkFailed', reason: 'failed' })
        }
      })
    },
  })
  const sessionIdInjected = (): SessionIdInjected => ({
    copySessionId: async (sessionId) => {
      const copied = await writeClipboard(sessionId)
      notify({ kind: copied ? 'sessionIdCopied' : 'sessionIdCopyFailed' })
    },
  })
  const renameInjected = (): RenameSessionInjected => ({ requestSessionRename })
  const renameDialogInjected = (): SessionRenameDialogInjected => ({
    hooks: { renameRequest },
    settleSessionRename: shortcutControls.closeRename,
    renameSession,
  })
  const toastActions = {
    undoArchive: unarchiveSession,
    undoDelete: (sessionId: SessionId, pinned: boolean) => {
      void uiWorkspace.unarchiveSession(sessionId).then(() => {
        if (pinned) void workspaces.pinSession(sessionId).catch(() => { notify({ kind: 'restorePinFailed' }) })
      }, () => { notify({ kind: 'undoDeleteFailed' }) })
    },
    showArchived: () => { viewInstance.actions.setArchivedFilter('show') },
    openForkSource: (sessionId: SessionId) => { openSession(sessionId) },
  }
  registerToasts(ctx, viewStore, toastActions)
  const rowToastInjected = (): Pick<RowToastInjected, 'hooks' | 'dismissToast'> => ({
    hooks: { toast: rowToast },
    dismissToast: () => { rowToast.set(null) },
  })
  // Present only while the Session Remote is, so the list itself never waits for it.
  let sessionRemote: Context['remote']['session'] | undefined
  ctx.inject(['remote.session'], (remoteCtx) => {
    sessionRemote = remoteCtx.remote.session
    remoteCtx.effect(() => () => { sessionRemote = undefined }, 'ui-workspace: unreadable Session actions')
  })
  const sessionProblems: SessionProblemActions = {
    retry: () => sessions.refresh(),
    canReveal: async () => {
      const result = await sessionRemote?.canOpenWorkspacePath()
      return result?.ok === true && result.value
    },
    reveal: async path => (await sessionRemote?.openWorkspacePath({ path, action: 'reveal' }))?.ok === true,
  }
  const spaceService: kit.MemberServices = name => kit.optionalService(ctx, name)
  const browserInjected = (): WorkspaceBrowserInjected => ({
    sessionProblems,
    // Explicit group actions keep their target; unscoped New Session inherits
    // the current Session Workspace before the recent-Workspace fallback.
    startSession: (workspaceId, options) => { uiWorkspace.startSession(workspaceId, options) },
    startUnfiledSession: () => {
      // The Workspace notice reports a refused creation.
      void uiWorkspace.openUnfiledSession().catch((reason: unknown) => { console.warn('new session failed:', reason) })
    },
    open: openSession,
    openSessionManager,
    searchSessions,
    searchResultLimit: sessions.searchResultLimit,
    requestSessionRename,
    renameWorkspace: async (workspaceId, title) => { await workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    unarchiveSession: async (sessionId) => {
      try {
        await uiWorkspace.unarchiveSession(sessionId)
      } catch (error: unknown) {
        notify({ kind: 'unarchiveFailed' })
        throw error
      }
    },
    createWorkspace: input => workspaces.create(input),
    retrySessionHierarchy: () => { uiWorkspace.sessionHierarchy.retry() },
    requestSearch: shortcutControls.search,
    searchOpened: shortcutControls.searchOpened,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: shortcutControls.directoryBusy,
    hooks: { sessionHierarchy: uiWorkspace.sessionHierarchy, spaceScope: uiWorkspace.spaceScope, directoryFlow: browserFlowSource, hostInfo,
      unbound: kit.memberUnbound(spaceService),
      workspaceShortcuts: shortcutControls.state, shortcuts: ctx.shortcuts.catalog },
  })
  const pickerInjected = (): WorkspacePickerInjected => ({
    createWorkspace: input => workspaces.create(input),
    hooks: { directoryFlow: pickerFlowSource, spaceScope: uiWorkspace.spaceScope },
  })
  const sessionMenuInjected = (): ConversationSessionMenuInjected => ({
    ...archiveInjected(), ...pinInjected(), ...forkInjected(), ...renameInjected(), ...sessionIdInjected(),
    hooks: { pinned: pinnedSet, archived: archivedSet, shortcuts: ctx.shortcuts.catalog },
    request: requestDeleteSession,
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: MANAGER_PANEL, locale: NS,
    children: { 'workspace.manager.related': { kind: 'list', scope: 'root' } },
    inject: (): SessionManagerInjected => {
      const actions = sessionMenuInjected()
      return {
        ...actions,
        hooks: { ...actions.hooks, managerFilter, sessionHierarchy: uiWorkspace.sessionHierarchy, spaceScope: uiWorkspace.spaceScope },
        setManagerScope: (scope) => { managerFilter.set({ ...managerFilter.getSnapshot(), scope }) },
        setManagerQuery: (query) => { managerFilter.set({ ...managerFilter.getSnapshot(), query }) },
        openManagedSession: (id) => { uiWorkspace.openSession(id) },
        createManagedSession: () => { uiWorkspace.startSession() },
        retrySessionHierarchy: () => { uiWorkspace.sessionHierarchy.retry() },
      }
    },
  }, kit.memberGate(spaceService, SessionManager)))
  // Each registration declares its owned children in the same call; slot
  // injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      children: {
        'sidebar.workspaces.related': { kind: 'list', scope: 'root' },
        'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
        // Every row entry reads the menu's open state through a hook bound
        // from the row's render occurrence (the owner passes the state pair
        // as hookContext).
        'sidebar.workspaces.session.menu.item': {
          kind: 'list', scope: 'root', inject: { hooks: { menuOpenState: menuOpenStateFactory, shortcuts: ctx.shortcuts.catalog } },
        },
        'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
        'sidebar.session.row.identity': { kind: 'list', scope: 'root' },
        'sidebar.session.row.badge': { kind: 'list', scope: 'root' },
        'sidebar.session.row.leading': { kind: 'list', scope: 'root' },
        'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
      },
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  // The shipped row actions take the same route as a plugin's: `slots.inject`
  // waits for the browser registration above to declare each list, and the
  // entries leave with it. Explicit orders leave room for plugin entries.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', function* () {
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'pin', order: 100, locale: NS, inject: pinInjected }, PinSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'rename', order: 200, locale: NS, inject: renameInjected }, RenameSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'fork', order: 300, locale: NS, inject: forkInjected }, ForkSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'archive', order: 400, locale: NS, inject: archiveInjected }, ArchiveSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'session-id', order: 450, locale: NS, inject: sessionIdInjected }, SessionIdMenuItem)
    yield ctx.slots.register({
      name: 'sidebar.workspaces.session.menu.item', id: 'delete', order: 500, locale: NS,
      inject: (): DeleteSessionMenuInjected => ({ hooks: { archived: archivedSet }, request: requestDeleteSession }),
    }, DeleteSessionMenuItem)
  })
  ctx.slots.inject('conversation.session.header.title', () => ctx.slots.register({
    name: 'conversation.session.header.title', locale: NS,
    inject: () => ({ renameSession }),
  }, SessionHeaderTitle))
  ctx.slots.inject('conversation.header.leading', () => ctx.slots.register({
    name: 'conversation.header.leading', locale: NS,
    inject: (): ConversationSourceInjected => ({
      hooks: { conversationSource: uiWorkspace.conversationSource },
      returnToSource: async () => {
        const source = uiWorkspace.conversationSource.getSnapshot()
        if (source === undefined) return
        try {
          await source.restore()
          if (uiWorkspace.conversationSource.getSnapshot() === source) uiWorkspace.conversationSource.set(undefined)
        } catch {
          notify({ kind: 'returnFailed' })
        }
      },
    }),
  }, ConversationSource))
  // The surfaces the actions raise live in the frame-wide layer: they must
  // outlive the row menu the action sat in.
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-rename', locale: NS, inject: renameDialogInjected,
    }, SessionRenameDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-archive', locale: NS, inject: archiveConfirmInjected,
    }, SessionArchiveConfirmDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-delete', locale: NS, inject: deleteDialogInjected,
    }, DeleteSessionDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.row-toast', inject: rowToastInjected,
      children: { 'workspace.toast': { kind: 'keyed', scope: 'root' } },
    }, RowActionToast)
  })
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected,
      locale: NS,
    },
    WorkspacePicker,
  ))
  ctx.slots.inject('conversation.unavailable', function* () {
    let dispose: (() => void) | undefined
    let shown: MainConversation | undefined
    // Occupying the seat hides the hero, so the notice registers only while it applies.
    const sync = (): void => {
      const conversation = uiWorkspace.mainConversation.getSnapshot()
      const applies = conversation.unavailable === true || conversation.opening !== undefined
      const next = applies ? conversation : undefined
      if (next === shown) return
      shown = next
      dispose?.()
      dispose = next === undefined
        ? undefined
        : ctx.slots.register({
          name: 'conversation.unavailable', locale: NS,
          inject: (): UnavailableSessionInjected => ({
            startSession: () => { uiWorkspace.startSession() },
            ...(next.unavailable === undefined ? {} : { unavailable: next.unavailable }),
            ...(next.opening === undefined ? {} : { opening: next.opening }),
          }),
        }, UnavailableSession)
    }
    yield uiWorkspace.mainConversation.subscribe(sync)
    yield () => { dispose?.() }
    sync()
  })
}

/**
 * The activity a Host `workspace/session-active` refusal reported, or nothing
 * for any other failure. The class identity check goes by name: client plugin
 * bundles do not share error-class identity.
 */
function activeSessionRefusal(reason: unknown): readonly SessionActivity[] | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError') return undefined
  const { rpcError } = reason as WorkspaceArchiveError
  return rpcError.code === 'workspace/session-active' ? rpcError.details.activity : undefined
}
