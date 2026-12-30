/** Workspace archive and directory UI capability. */

import { Service, type Context } from '@moonweaveai/cordis'
import type { ClientRemote, DirectoryListing, DirectoryPickerTarget, RemoteFailure } from '@moonweaveai/orsus-api-remotes/client'
import type {
  ISessions,
  SessionCreateError,
  SessionBinding,
  SessionReference,
  SessionTarget,
  SessionListState,
  SessionSummary,
} from '@moonweaveai/orsus-api-session-controller/client'
// Type-only: pulls the `agentPreset` Session projection value into this program.
import type {} from '@moonweaveai/orsus-agent-preset-registry/types'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SubagentAddress } from '@moonweaveai/orsus-subagent/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceLocation, WorkspaceSnapshot, WorkspaceView,
} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { sameLocation } from '@moonweaveai/orsus-util-workspace-path'
import type { NavigationDestination } from '@moonweaveai/orsus-client-ui-layout/client'
import type { DraftInitializationOptions, EmptyHeroPresentation } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { RowToast } from './contract/slots.ts'
import { pinOrderAccounts, pinOrderSource } from './pin-order.ts'
import { SessionHierarchyRegistry } from './session-hierarchy.ts'
import { CONVERSATION_HASH, newSessionHash, opensNewSession, parseSessionRoute, sessionHash, type SessionRoute } from './session-route.ts'
import { createWorkspaceShortcutControls } from './shortcuts.ts'
import {
  filterWorkspacesForSpace,
  canStartUnfiled, isSessionAdmittedInSpace,
  WorkspaceSpaceScopeRegistry,
  type WorkspaceSpaceScope, formatWorkspaceDisplayLabel,
} from './space-scope.ts'
import type { SearchEntry } from './shortcuts.ts'
import type { WorkspaceViewStoreActions } from './stores.ts'

interface MainSelection {
  readonly sessionId?: SessionId
  readonly subagentAddress?: SubagentAddress
}

/** Content preparation and Agent preset for the Session a Workspace flow opens. */
export interface StartSessionOptions extends DraftInitializationOptions, SessionNavigationOptions {
  /** Agent preset the Session runs; the Host default when omitted. */
  readonly agentPreset?: string
  /** Create a new Session even when a reusable blank Session exists. */
  readonly fresh?: boolean
  /** Prepare the retained Session after any draft setup and before navigation commits. */
  readonly onPrepared?: (sessionId: SessionId) => void
  /** Localized hero copy for a fresh blank Session, shown before its first message. */
  readonly emptyHero?: EmptyHeroPresentation
}

/** The Session the native Conversation shows. */
export interface MainConversation {
  /** Absent while no Session is selected. */
  readonly sessionId?: SessionId
  /** Heading the opener supplied instead of the Session's title. */
  readonly label?: string
  /** Whether the address names a Session the active Space does not offer. */
  readonly unavailable?: true
  /** A Session asked for and not shown yet; `failure` is present once it could not be opened. */
  readonly opening?: {
    readonly failure?: { readonly detail?: string; readonly retry: () => void }
  }
}

/** The Conversation while a Session is being found or created for it. */
export interface SessionOpening {
  /**
   * Say that the Session could not be opened; ignored once something else is shown.
   * @param detail - what the Host reported, if anything.
   * @param retry - asks for the Session again.
   */
  failed(detail: string | undefined, retry: () => void): void
  /** Say that the active Space does not offer the Session; ignored once something else is shown. */
  unavailable(): void
  /** Whether the person has navigated elsewhere meanwhile. */
  readonly superseded: boolean
}

/** Deep-link anchor targeting one turn or matching text fragment inside a Work Session. */
export interface SessionDeepLinkAnchor {
  /** Destination Session identity. */
  readonly sessionId: SessionId
  /** Optional durable message sequence or turn index to scroll to. */
  readonly turnSeq?: number
  /** Optional text fragment to locate and pulse inside the transcript. */
  readonly highlightText?: string
  /** Monotonic request counter distinguishing repeated jumps to the same anchor. */
  readonly nonce: number
}

/** Source to return to from a native Conversation opened by a domain. */
export interface SessionNavigationOptions {
  /** Offer this authorized destination as the Conversation's return control once opening succeeds. */
  readonly source?: NavigationDestination
  /** Localized name of the Conversation's breadcrumb; defaults to the Session's title. */
  readonly label?: string
  /** Optional durable message sequence or turn number to scroll to on open. */
  readonly turnSeq?: number
  /** Optional text fragment to match and highlight pulse on open. */
  readonly highlightText?: string
}

/** Workspace a New Session without an explicit one starts in. */
export interface NewSessionTarget {
  /** Target Workspace. */
  readonly workspaceId: WorkspaceId
  /** Readable Workspace name; empty while the shown Session has no Workspace and New Session starts another such Session. */
  readonly label: string
  /** Workspace directory; empty whenever the name is. */
  readonly path: string
}

/** A working folder is always a device and a path together. */
export interface WorkFolder {
  /** Execution location owning the folder. */
  readonly location: WorkspaceLocation
  /** Canonical directory path on that location. */
  readonly path: string
}

/** Where a conversation works, as the screen shows it (a pending choice first, then the saved one). */
export interface SessionFolder {
  /** Execution location of the conversation. */
  readonly location: WorkspaceLocation
  /** Working directory path on that location; absent while choosing a folder. */
  readonly path?: string
  /** Registered Workspace backing this location and path, when present. */
  readonly workspaceId?: WorkspaceId
  /** Connection or selection readiness of the working folder. */
  readonly phase: 'ready' | 'pending' | 'failed'
  /** Localized failure sentence when `phase` is `'failed'`. */
  readonly failure?: string
  /** Whether the conversation has started and therefore keeps its device and folder. */
  readonly started: boolean
  /**
   * A choice is on the screen that the conversation does not have yet, so a message sent now would go to the earlier
   * folder. A saved folder whose device is still connecting is `'pending'` without this flag: the Host holds that turn.
   */
  readonly switching?: boolean
}

/** The remembered Session that was started without a Workspace. */
export interface UnfiledSession {
  readonly sessionId?: SessionId
}

/** Workspace archive and directory operations consumed by Client UI domains. */
export interface UiWorkspace {
  /** Working folder of the conversation on the screen, or of the new one being prepared. */
  readonly currentFolder: ObservableSnapshot<SessionFolder | undefined>
  /**
   * Observe the working folder of one Session (pending choice first, then saved facts).
   * @param sessionId - target Session identity.
   * @returns stable observable snapshot for `sessionId`.
   */
  locationOf(sessionId: SessionId): ObservableSnapshot<SessionFolder | undefined>
  /**
   * Select a device and optional folder. Updates {@link currentFolder} synchronously; without `path`
   * picks the device's most recently used folder, else its default folder, else leaves `path` absent.
   * Rejects only after restoring the previous pair on screen. On a started conversation, opens a new
   * conversation in the chosen folder.
   * @param choice - target device, optional folder path, and optional source Session.
   */
  selectLocation(choice: {
    readonly location: WorkspaceLocation
    readonly path?: string
    readonly sessionId?: SessionId
  }): Promise<void>
  /**
   * List known folders of one device from memory, most recently used first.
   * @param location - target execution location.
   * @returns deduplicated working folders ordered by recency.
   */
  foldersOf(location: WorkspaceLocation): readonly WorkFolder[]
  /** Cached directory-picker targets kept in memory and updated after target refreshes. */
  readonly directoryTargets: ObservableSnapshot<readonly DirectoryPickerTarget[]>
  /**
   * Workspace `startSession` uses without an explicit one: the visible Conversation's Workspace, then the one
   * with the latest Session, then the active Space's default. Undefined while none is available. While the visible
   * Conversation has no Workspace, the name and directory are empty and a `startSession` call without arguments starts
   * another Session without a Workspace.
   */
  readonly newSessionTarget: ObservableSnapshot<NewSessionTarget | undefined>
  /** Domain-owned, authorized sidebar group paths. */
  readonly sessionHierarchy: SessionHierarchyRegistry
  /** Active Space isolation scope restricting visible Workspaces and Sessions. */
  readonly spaceScope: WorkspaceSpaceScopeRegistry
  /** Latest pending deep-link anchor requested via `openSession(id, { turnSeq, highlightText })`. */
  readonly deepLinkAnchor: ObservableSnapshot<SessionDeepLinkAnchor | null>
  /**
   * Acknowledge and clear a handled deep-link anchor without erasing a newer navigation request.
   * @param anchor - exact anchor instance that completed scrolling and highlighting.
   */
  acknowledgeDeepLink(anchor: SessionDeepLinkAnchor): void
  /**
   * Exclude dedicated drafts from automatic blank Session reuse.
   * @param excludes - Predicate over an eligible candidate's catalog row.
   * @returns Disposer for the predicate.
   */
  registerBlankReuseGuard(excludes: (session: SessionSummary) => boolean): () => void
  /**
   * Use an optional palette for the existing Session search shortcut.
   * The workspace search button continues to open workspace search.
   * @param launch - open or close the palette for the current keypress.
   * @param entry - name of what `launch` opens, shown by search buttons outside the palette; without it they keep the workspace wording.
   * @returns disposer restoring the workspace search shortcut action.
   * @throws when a launcher is already registered.
   */
  registerSearchLauncher(launch: () => void, entry?: SearchEntry): () => void
  /** Wording for a button that opens the same search as the Session search shortcut. */
  readonly searchEntry: ObservableSnapshot<SearchEntry | undefined>
  /** Whether workspace search was asked for and the workspace list has not opened it yet; the sidebar then shows that list. */
  readonly searchRequested: ObservableSnapshot<boolean>
  /** Open the search that the Session search shortcut opens: the registered palette, else workspace search. */
  openSearch(): void
  /**
   * Select a Session and show its Conversation as one UI navigation action.
   * @param target - known Session identity or durable direct-parent subagent address to display.
   * @param options - optional contextual return destination.
   */
  openSession(target: SessionTarget, options?: SessionNavigationOptions): void
  /**
   * Bring the Conversation to the front for a Session that still has to be found or created, so that the request shows
   * an effect at once. Opening any Session replaces the notice.
   * @returns the handle reporting how the request ended.
   */
  beginSessionOpening(): SessionOpening
  /**
   * Connect a Workspace and open its Session unless a later navigation supersedes it.
   * @param workspaceId - target Workspace.
   * @param beforeOpen - optional synchronous preparation for the selected Session,
   * skipped after supersession; a throw aborts the open and releases the retained reference.
   * @param options - choices for the Session the connection creates or reuses and its return destination.
   * @returns completion; a superseded request may create a Session but does not open it.
   * @throws on failure; a refused creation is also shown through the Workspace
   * notice unless a later navigation or disposal superseded the request.
   */
  openWorkspace(
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options?: Pick<StartSessionOptions, 'agentPreset'> & SessionNavigationOptions,
  ): Promise<void>
  /**
   * Fork a Session without changing the current selection.
   * @param sessionId - source Session.
   * @param onCreated - observer before the optional child-title update.
   * @param options - optional permission to start source migration; omission preserves the Host default.
   * @returns the child SessionId after creation and inherited-title increment.
   */
  forkSession(
    sessionId: SessionId,
    onCreated?: (childId: SessionId) => void,
    options?: Pick<Parameters<ISessions['fork']>[0], 'allowMigration'>,
  ): Promise<SessionId>
  /**
   * Resolve the Session for a new conversation in a Workspace: the Host reuses
   * the first listed blank member while it is reusable and otherwise creates one,
   * under the requested preset or the Host default.
   * @param workspaceId - target Workspace.
   * @param options - choices for the created or reused Session.
   * @returns a Session already addressable through the Session Controller.
   */
  connectWorkspace(workspaceId: WorkspaceId, options?: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId>
  /**
   * Create a fresh Session, or reuse a blank when preparing an explicit draft. A creation the Host
   * refuses is shown through the Workspace notice and leaves the selection as it was.
   * @param workspaceId - explicit target; absent uses {@link newSessionTarget}.
   * @param options - initial content and the reused blank's preset; existing text or attachments
   * are preserved unless clearPreviousDraft is true.
   */
  startSession(workspaceId?: WorkspaceId, options?: StartSessionOptions): void
  /** The blank Session a person last started without a Workspace; it persists across reloads. */
  readonly unfiledSession: ObservableSnapshot<UnfiledSession>
  /**
   * Open a blank Session that belongs to no Workspace and runs in the Host's default directory,
   * reusing the previous one while it is still blank. A refused creation is shown through the Workspace notice.
   * @param beforeOpen - optional synchronous preparation for the selected Session.
   * @returns completion; a superseded request may create a Session but does not open it.
   * @throws on failure to create or prepare the Session.
   */
  openUnfiledSession(beforeOpen?: (sessionId: SessionId) => void): Promise<void>
  /* jscpd:ignore-start -- these signatures match the Workspace commands, but each documents its own selection and ordering effects. */
  /**
   * Archive a Session and clear it when it is the current selection.
   * @param sessionId - Session to archive.
   * @param options - `stopActivity` asks the Host to stop the Session's running work instead of refusing.
   */
  archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
  /**
   * Remove a Session from active surfaces and clear it when selected.
   * @param sessionId - Session to delete.
   * @param options - permission to stop running work before deleting.
   */
  deleteSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
  /**
   * Unarchive a Session, restoring it to its recorded Workspace position.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Pin a Session on the Host, then lead it in its accounts' saved orders
   * (its Workspace group or Ungrouped, and the flat list). The order write
   * reads the memberships current at completion, so reorders that landed
   * while the Host call was pending keep their positions.
   * @param sessionId - Session to pin.
   */
  pinSession(sessionId: SessionId): Promise<void>
  /**
   * Unpin a Session on the Host; saved positions stay as they are.
   * @param sessionId - Session to unpin.
   */
  unpinSession(sessionId: SessionId): Promise<void>
  /* jscpd:ignore-end */
  /**
   * Open the Host-native directory picker.
   * @returns the selected directory, or null when cancelled.
   */
  pickDirectory(): Promise<string | null>
  /**
   * List available browse targets (`This Computer`, SSH hosts, Agent Computers).
   * @param signal - cancellation for target discovery.
   * @returns ordered target descriptors.
   */
  listDirectoryTargets(signal?: AbortSignal): Promise<readonly DirectoryPickerTarget[]>
  /**
   * List one directory level on the Host or a remote target.
   * @param path - directory path; absent selects the target's home directory.
   * @param signal - cancellation for a superseded scan.
   * @param location - optional remote execution location (SSH host or Agent Computer).
   * @param options - optional refresh directive (`fresh: true` bypasses kept-listing staleness).
   * @returns directory entries and breadcrumb ancestry.
   */
  listDirectory(
    path?: string,
    signal?: AbortSignal,
    location?: WorkspaceLocation,
    options?: { readonly fresh?: boolean },
  ): Promise<DirectoryListing>
  /**
   * Create a child directory.
   * @param path - existing parent directory.
   * @param name - child directory name.
   * @param location - optional remote execution location (SSH host or Agent Computer).
   * @returns created absolute path.
   */
  createDirectory(path: string, name: string, location?: WorkspaceLocation): Promise<string>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Cross-Controller Workspace navigation and directory UI capability. */
    uiWorkspace: UiWorkspace
  }
}

/** Structured directory failure exposed to directory UI consumers. */
export class DirectoryBrowseError extends Error {
  override readonly name = 'DirectoryBrowseError'

  /** @param rpcError - Host directory business failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`directory browse failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Implements Workspace archive and directory UI operations. */
class UiWorkspaceService extends Service implements UiWorkspace {
  readonly sessionHierarchy: SessionHierarchyRegistry = new SessionHierarchyRegistry()
  readonly spaceScope: WorkspaceSpaceScopeRegistry = new WorkspaceSpaceScopeRegistry()
  /** Latest pending deep-link anchor consumed by ChatView to scroll and pulse a target turn or message. */
  readonly deepLinkAnchor = createSnapshotStore<SessionDeepLinkAnchor | null>(null)
  readonly newSessionTarget = createSnapshotStore<NewSessionTarget | undefined>(undefined)
  private readonly currentFolderStore = createSnapshotStore<SessionFolder | undefined>(undefined)
  get currentFolder(): ObservableSnapshot<SessionFolder | undefined> { return this.currentFolderStore }
  private readonly locationStores = new Map<SessionId, ReturnType<typeof createSnapshotStore<SessionFolder | undefined>>>()
  private readonly pendingBySession = new Map<SessionId, PendingFolderOverlay>()
  private pendingScreen: PendingFolderOverlay | undefined
  private locationSelectSeq = 0
  private folderUseTick = 0
  private readonly folderUsedAt = new Map<string, number>()
  private readonly committedSessionFolders = new Map<SessionId, CommittedSessionFolder>()
  private readonly knownWorkspaces = new Map<WorkspaceId, WorkspaceView>()
  private readonly watchedBindings = new WeakSet<SessionBinding>()
  private readonly bindingDisposers = new Set<() => void>()
  private readonly directoryTargetsStore = createSnapshotStore<readonly DirectoryPickerTarget[]>([])
  get directoryTargets(): ObservableSnapshot<readonly DirectoryPickerTarget[]> { return this.directoryTargetsStore }
  private cachedTargets: readonly DirectoryPickerTarget[] = []
  private deepLinkNonce = 0
  /** Shortcut requests consumed by the workspace browser and shortcut resolver. */
  readonly shortcutControls: ReturnType<typeof createWorkspaceShortcutControls> = createWorkspaceShortcutControls()
  /** In-memory source for the visible native Conversation. */
  readonly conversationSource = createSnapshotStore<NavigationDestination | undefined>(undefined)
  /** The Session the native Conversation shows, which its breadcrumb names. */
  readonly mainConversation = createSnapshotStore<MainConversation>({})

  get searchEntry(): ObservableSnapshot<SearchEntry | undefined> { return this.shortcutControls.searchEntry }

  get searchRequested(): ObservableSnapshot<boolean> { return this.shortcutControls.searchRequested }

  openSearch(): void { this.shortcutControls.openSearch() }

  registerSearchLauncher(launch: () => void, entry?: SearchEntry): () => void {
    return this.shortcutControls.registerSearchLauncher(launch, entry)
  }

  /** The latest in-flight connection per Workspace; a request joins it only when both name the same preset. */
  private readonly connecting = new Map<WorkspaceId, {
    readonly agentPreset: string | undefined
    readonly attempt: Promise<SessionId>
  }>()
  private readonly lifetime = new AbortController()
  private openingWorkspace: AbortSignal | undefined
  /** Address written for a New Session page that is still being opened. */
  private announced: string | undefined
  private readonly blankReuseGuards = new Set<(session: SessionSummary) => boolean>()
  /** Session ids in the last ready catalog. An open Session leaves when a later catalog drops it. */
  private listedIds = new Set<SessionId>()
  readonly unfiledSession = createSnapshotStore<UnfiledSession>(
    {}, { persist: { name: 'orsus.sessions.unfiled' } },
  )
  private creatingUnfiled: Promise<SessionId> | undefined
  private readonly selection = createSnapshotStore<MainSelection>(
    {}, { persist: { name: 'orsus.sessions.current' } },
  )
  /** Whether this page opened on a new Session: its address names one, or no Session was open before. Known before any catalog arrives. */
  readonly opensNewSession = opensNewSession(this.ctx.layout.hash?.getSnapshot(), this.selection.getSnapshot().sessionId !== undefined)
  private mainReference: SessionReference | undefined
  /** Fragment last written for the shown Conversation. */
  private address: string | undefined
  /** Address chosen while startup restoration was connecting; followed when it settles. */
  private pendingRoute: SessionRoute | undefined

  /**
   * @param ctx - Client root Context.
   * @param directoryPicker - the directory-picking Remote namespace.
   * @param workspaces - pure Workspace Controller.
   * @param sessions - pure Session Controller.
   * @param view - the browser's viewing-store write set (one instance shared with its registration).
   * @param notify - show one notice through the Workspace notice channel.
   * @param withdrawUndo - take down a notice that offers Undo; every action a person starts here calls it first.
   */
  constructor(
    ctx: Context,
    private readonly directoryPicker: ClientRemote['directoryPicker'],
    private readonly workspaces: IWorkspaces,
    private readonly sessions: ISessions,
    private readonly view: Pick<WorkspaceViewStoreActions, 'pinSessionOrder'>,
    private readonly notify: (toast: RowToast) => void,
    private readonly withdrawUndo: () => void,
  ) {
    super(ctx, 'uiWorkspace')
    ctx.effect(() => {
      const stop = this.watchNavigation()
      const stopReset = ctx.on('connection/reset', () => {
        // An opener's destination and heading belong to the authority that supplied them.
        this.conversationSource.set(undefined)
        const { sessionId } = this.mainConversation.getSnapshot()
        this.mainConversation.set(sessionId === undefined ? {} : { sessionId })
      })
      return () => {
        stop()
        stopReset()
        this.lifetime.abort()
        for (const dispose of this.bindingDisposers) dispose()
        this.bindingDisposers.clear()
        const reference = this.mainReference
        this.mainReference = undefined
        reference?.release()
      }
    }, 'ui-workspace: Workspace navigation policy')
  }

  locationOf(sessionId: SessionId): ObservableSnapshot<SessionFolder | undefined> {
    const existing = this.locationStores.get(sessionId)
    if (existing !== undefined) {
      this.watchSessionBinding(sessionId)
      return existing
    }
    const store = createSnapshotStore<SessionFolder | undefined>(undefined)
    this.locationStores.set(sessionId, store)
    this.watchSessionBinding(sessionId)
    const initial = this.computeSessionFolder(sessionId)
    if (initial !== undefined) store.set(initial)
    return store
  }

  foldersOf(location: WorkspaceLocation): readonly WorkFolder[] {
    const workspaces = this.eligibleWorkspacesForFolders()
    const sessionsById = this.sessions.list.getSnapshot().byId
    const enrichedTarget = this.enrichLocation(location)
    const ranked: { readonly folder: WorkFolder; readonly rank: number; readonly index: number }[] = []
    const seenPaths = new Set<string>()
    for (const [index, item] of workspaces.entries()) {
      const itemLoc = item.location ?? HOST_WORKSPACE_LOCATION
      if (!sameWorkspaceLocation(itemLoc, enrichedTarget) || seenPaths.has(item.path)) continue
      seenPaths.add(item.path)
      let latest = this.folderUsedAt.get(folderUseKey(itemLoc, item.path)) ?? Number.NEGATIVE_INFINITY
      for (const sessionId of item.sessionIds) {
        const session = sessionsById[sessionId]
        if (session !== undefined && !session.blank) latest = Math.max(latest, session.updatedAt)
      }
      const updated = Date.parse(item.updatedAt)
      const created = Date.parse(item.createdAt)
      if (!Number.isNaN(updated)) latest = Math.max(latest, updated)
      if (!Number.isNaN(created)) latest = Math.max(latest, created)
      ranked.push({
        folder: { location: mergeLocationLabels(enrichedTarget, itemLoc), path: item.path },
        rank: latest,
        index,
      })
    }
    ranked.sort((left, right) => right.rank !== left.rank ? right.rank - left.rank : left.index - right.index)
    return ranked.map(entry => entry.folder)
  }

  async selectLocation(choice: {
    readonly location: WorkspaceLocation
    readonly path?: string
    readonly sessionId?: SessionId
  }): Promise<void> {
    this.withdrawUndo()
    const mainSessionId = this.mainReference?.sessionId ?? this.mainConversation.getSnapshot().sessionId
    const sourceSessionId = choice.sessionId ?? mainSessionId
    const affectsMain = choice.sessionId === undefined || choice.sessionId === mainSessionId || mainSessionId === undefined
    const sourceStarted = sourceSessionId !== undefined && this.isSessionStarted(sourceSessionId)
    const location = this.enrichLocation(choice.location)
    const resolvedPath = choice.path !== undefined && choice.path !== ''
      ? choice.path
      : this.defaultPathForLocation(location)
    const requestId = ++this.locationSelectSeq

    if (resolvedPath === undefined) {
      if (affectsMain) {
        const nav = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
        this.openingWorkspace = nav
        nav.addEventListener('abort', () => {
          if (this.openingWorkspace === nav) this.openingWorkspace = undefined
          this.clearPendingRequest(requestId)
        }, { once: true })
      }
      const draftOverlay: PendingFolderOverlay = { requestId, location, phase: 'ready' }
      if (!sourceStarted && sourceSessionId !== undefined) this.pendingBySession.set(sourceSessionId, draftOverlay)
      if (affectsMain) this.pendingScreen = draftOverlay
      this.refreshFolderSnapshots()
      return
    }

    const existing = this.findWorkspaceByLocationAndPath(location, resolvedPath)
    const navigation = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
    this.openingWorkspace = navigation
    const agentPreset = !sourceStarted && sourceSessionId !== undefined
      ? this.recordedPresetOf(sourceSessionId)
      : undefined
    const carryBlankDraft = !sourceStarted && sourceSessionId !== undefined
      ? this.captureBlankDraft(sourceSessionId)
      : undefined
    const boundAgent = !sourceStarted && sourceSessionId !== undefined
      ? this.readBoundSessionAgent(sourceSessionId)
      : undefined

    const initialOverlay: PendingFolderOverlay = {
      requestId,
      location: existing === undefined ? location : mergeLocationLabels(location, existing.location ?? HOST_WORKSPACE_LOCATION),
      path: resolvedPath,
      ...(existing === undefined ? {} : { workspaceId: existing.workspaceId }),
      phase: 'pending',
    }
    if (!sourceStarted && sourceSessionId !== undefined) this.pendingBySession.set(sourceSessionId, initialOverlay)
    if (affectsMain) this.pendingScreen = initialOverlay
    this.refreshFolderSnapshots()

    const isCurrent = (): boolean => !navigation.aborted && this.locationSelectSeq === requestId
    try {
      const workspace = existing ?? await this.workspaces.create(
        location.kind === 'host' ? { path: resolvedPath } : { path: resolvedPath, location },
      )
      this.knownWorkspaces.set(workspace.workspaceId, workspace)
      const effectiveLocation = this.enrichLocation(mergeLocationLabels(location, workspace.location ?? HOST_WORKSPACE_LOCATION))
      this.recordFolderUse(effectiveLocation, workspace.path)
      if (!isCurrent()) return
      const resolvedOverlay: PendingFolderOverlay = {
        requestId,
        location: effectiveLocation,
        path: workspace.path,
        workspaceId: workspace.workspaceId,
        phase: 'pending',
      }
      if (!sourceStarted && sourceSessionId !== undefined) this.pendingBySession.set(sourceSessionId, resolvedOverlay)
      if (affectsMain) this.pendingScreen = resolvedOverlay
      this.refreshFolderSnapshots()

      await this.openWorkspaceSession(
        workspace.workspaceId,
        undefined,
        agentPreset === undefined ? undefined : { agentPreset },
        {
          navigation,
          suppressCreateToast: true,
          preservePendingRequestId: requestId,
          onRetained: (nextSessionId, nextBinding) => {
            this.committedSessionFolders.set(nextSessionId, {
              location: effectiveLocation,
              path: workspace.path,
              workspaceId: workspace.workspaceId,
            })
            this.clearPendingRequest(requestId, false)
            if (nextSessionId !== sourceSessionId) {
              carryBlankDraft?.(nextSessionId, nextBinding)
              if (boundAgent !== undefined) this.bindSessionAgent(nextSessionId, boundAgent)
            }
          },
        },
      )
      if (isCurrent()) {
        this.clearPendingRequest(requestId, false)
        this.refreshFolderSnapshots()
      }
    } catch (error: unknown) {
      if (!isCurrent()) return
      this.clearPendingRequest(requestId, true)
      if (!this.lifetime.signal.aborted) {
        this.notify({
          kind: 'locationFailed',
          device: this.formatLocationDevice(location),
          path: resolvedPath,
          reason: locationFailureReason(error),
        })
      }
      throw error
    } finally {
      if (this.openingWorkspace === navigation) this.openingWorkspace = undefined
    }
  }

  connectWorkspace(workspaceId: WorkspaceId, options: Pick<StartSessionOptions, 'agentPreset'> = {}): Promise<SessionId> {
    return this.connectBlank(workspaceId, options)
  }

  registerBlankReuseGuard(excludes: (session: SessionSummary) => boolean): () => void {
    this.blankReuseGuards.add(excludes)
    return () => { this.blankReuseGuards.delete(excludes) }
  }

  /**
   * @param reuse - preset and freshness choice for the reused or created blank; defaults to reusing an existing blank.
   */
  private async connectBlank(
    workspaceId: WorkspaceId,
    reuse: Pick<StartSessionOptions, 'agentPreset' | 'fresh'> = {},
  ): Promise<SessionId> {
    const workspace = this.workspaces.list.getSnapshot().items
      .find(item => item.workspaceId === workspaceId)
      ?? this.knownWorkspaces.get(workspaceId)
    if (workspace === undefined) {
      throw new Error(`uiWorkspace.connectWorkspace: unknown workspace ${workspaceId}`)
    }
    if (reuse.fresh === true) return this.createNamed({
      workspaceId,
      ...(reuse.agentPreset === undefined ? {} : { agentPreset: reuse.agentPreset }),
    })
    const inflight = this.connecting.get(workspaceId)
    if (inflight !== undefined && inflight.agentPreset === reuse.agentPreset) return inflight.attempt

    const attempt = this.createInWorkspace(workspace, reuse).finally(() => {
      if (this.connecting.get(workspaceId)?.attempt === attempt) this.connecting.delete(workspaceId)
    })
    this.connecting.set(workspaceId, { agentPreset: reuse.agentPreset, attempt })
    return attempt
  }

  private createInWorkspace(workspace: WorkspaceView, options: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId> {
    const archived = this.workspaces.list.getSnapshot().archivedSessionIds
    const sessions = this.sessions.list.getSnapshot()
    const wsLocation = workspace.location ?? HOST_WORKSPACE_LOCATION
    const blank = sessions.ids.find((id) => {
      if (id.startsWith('resident-')) return false
      const summary = sessions.byId[id]
      if (summary === undefined || !summary.blank || summary.origin === 'subagent' || summary.cwd !== workspace.path
        || !workspace.sessionIds.includes(id) || archived.includes(id)) return false
      const projectionValues: Readonly<Record<string, unknown>> | undefined = sessions.projectionsBySession[id]?.values
      const summaryValues: Readonly<Record<string, unknown>> | undefined = summary.projectionValues
      const projected = readProjectedWorkspaceLocation(
        projectionValues?.['workspaceLocation'] ?? summaryValues?.['workspaceLocation'],
      )
      if (projected !== undefined && (!sameWorkspaceLocation(projected.location, wsLocation) || projected.path !== workspace.path)) {
        return false
      }
      for (const excludes of this.blankReuseGuards) if (excludes(summary)) return false
      return true
    })
    return this.createNamed({
      workspaceId: workspace.workspaceId,
      ...(blank === undefined ? {} : { sessionId: blank }),
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
    })
  }

  /**
   * Create through the Host. A named blank the Host declined may still read as
   * blank from stale cached list metadata, which hides it from the Session tree;
   * its projections are reloaded so the row reflects its log.
   */
  private async createNamed(request: {
    readonly workspaceId: WorkspaceId
    readonly sessionId?: SessionId
    readonly agentPreset?: string
  }): Promise<SessionId> {
    const sessionId = await this.sessions.create(request)
    const named = request.sessionId
    if (named !== undefined && named !== sessionId) {
      void this.sessions.refreshProjections(named).catch((reason: unknown) => {
        console.warn('declined blank Session projection reload failed:', reason)
      })
    }
    return sessionId
  }

  /**
   * Reopen a saved blank Session under the preset its log recorded, or under
   * the Host default once that preset no longer activates. Listed values are
   * cached hints that can lag the log after an unclean Host exit, so the
   * Session's projections are reloaded before the preset is read; a Session
   * that still awaits a format migration reloads only those cached hints.
   */
  private async restoreBlank(workspaceId: WorkspaceId, sessionId: SessionId): Promise<SessionId> {
    await this.sessions.refreshProjections(sessionId)
    const recorded = this.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset
    const request = { workspaceId, sessionId }
    if (typeof recorded !== 'string') return this.createNamed(request)
    try {
      return await this.createNamed({ ...request, agentPreset: recorded })
    } catch (error: unknown) {
      const code = sessionCreateErrorOf(error)?.rpcError.code
      if (code !== 'agent-preset/not-found' && code !== 'agent-preset/invalid') throw error
      return this.createNamed(request)
    }
  }

  acknowledgeDeepLink(anchor: SessionDeepLinkAnchor): void {
    if (this.deepLinkAnchor.getSnapshot() === anchor) this.deepLinkAnchor.set(null)
  }

  openSession(target: SessionTarget, options?: SessionNavigationOptions): void {
    this.dropAllPendingOverlays()
    const targetSessionId = typeof target === 'string' ? target : target.childSessionId
    if (options?.turnSeq !== undefined || (options?.highlightText !== undefined && options.highlightText.trim() !== '')) {
      this.deepLinkAnchor.set({
        sessionId: targetSessionId,
        ...(options.turnSeq === undefined ? {} : { turnSeq: options.turnSeq }),
        ...(options.highlightText !== undefined && options.highlightText.trim() !== ''
          ? { highlightText: options.highlightText.trim() }
          : {}),
        nonce: ++this.deepLinkNonce,
      })
    } else if (this.deepLinkAnchor.getSnapshot()?.sessionId !== targetSessionId) {
      this.deepLinkAnchor.set(null)
    }
    this.replaceMain(target, this.lifetime.signal, 'reveal', undefined, options)
  }

  beginSessionOpening(): SessionOpening {
    const notice: MainConversation = { opening: {} }
    this.clearMain('reveal', notice)
    const superseded = (): boolean => this.mainConversation.getSnapshot() !== notice
    return {
      failed: (detail, retry) => {
        if (superseded()) return
        this.mainConversation.set({ opening: { failure: { ...(detail === undefined ? {} : { detail }), retry } } })
      },
      unavailable: () => {
        // The `opening` mark keeps the restored selection from replacing the notice.
        if (!superseded()) this.mainConversation.set({ unavailable: true, opening: {} })
      },
      get superseded() { return superseded() },
    }
  }

  openWorkspace(
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options: Pick<StartSessionOptions, 'agentPreset'> & SessionNavigationOptions = {},
  ): Promise<void> {
    return this.openWorkspaceSession(workspaceId, beforeOpen, options)
  }

  async openUnfiledSession(beforeOpen?: (sessionId: SessionId) => void): Promise<void> {
    this.dropAllPendingOverlays()
    const navigation = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
    this.openingWorkspace = navigation
    const moveEntered = this.followShownDraft()
    try {
      const sessionId = this.reusableUnfiledSession() ?? await this.createUnfiled()
      if (navigation.aborted) return
      this.replaceMain(sessionId, navigation, 'reveal', (id, opening) => {
        beforeOpen?.(id)
        moveEntered(opening)
      })
    } catch (error: unknown) {
      if (!navigation.aborted) this.notify({ kind: 'createFailed', message: creationFailureMessage(error) })
      throw error
    } finally {
      if (this.openingWorkspace === navigation) this.openingWorkspace = undefined
    }
  }

  /** Create and remember the Session; requests made before the Host answers share it. */
  private createUnfiled(): Promise<SessionId> {
    this.creatingUnfiled ??= this.sessions.create({}).then((sessionId) => {
      this.unfiledSession.set({ sessionId })
      return sessionId
    }).finally(() => { this.creatingUnfiled = undefined })
    return this.creatingUnfiled
  }

  /** Whether this is the remembered Session without a Workspace in a scope that lists such Sessions. */
  private reopensUnfiled(sessionId: SessionId, scope: WorkspaceSpaceScope): boolean {
    return sessionId === this.unfiledSession.getSnapshot().sessionId && canStartUnfiled(scope)
  }

  private reusableUnfiledSession(): SessionId | undefined {
    const { sessionId } = this.unfiledSession.getSnapshot()
    if (sessionId === undefined) return undefined
    const summary = this.sessions.list.getSnapshot().byId[sessionId]
    const { items, archivedSessionIds } = this.workspaces.list.getSnapshot()
    if (summary === undefined || !summary.blank || archivedSessionIds.includes(sessionId)
      || items.some(item => item.sessionIds.includes(sessionId))) return undefined
    for (const excludes of this.blankReuseGuards) if (excludes(summary)) return undefined
    return sessionId
  }

  private async openWorkspaceSession(
    workspaceId: WorkspaceId,
    beforeOpen: ((sessionId: SessionId) => void) | undefined,
    options: (Pick<StartSessionOptions, 'agentPreset' | 'fresh'> & SessionNavigationOptions) | undefined,
    internal?: {
      readonly navigation?: AbortSignal
      readonly suppressCreateToast?: boolean
      readonly preservePendingRequestId?: number
      readonly onRetained?: (sessionId: SessionId, opening: SessionBinding) => void
    },
  ): Promise<void> {
    if (internal?.preservePendingRequestId === undefined) this.dropAllPendingOverlays()
    const navigation = internal?.navigation ?? AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
    this.openingWorkspace = navigation
    const moveEntered = this.followShownDraft()
    this.announceNewSession(workspaceId)
    try {
      let sessionId: SessionId
      try {
        sessionId = await this.connectBlank(workspaceId, options)
      } catch (error: unknown) {
        // Startup restoration calls connectWorkspace directly and reports to the console.
        if (!navigation.aborted) {
          if (internal?.suppressCreateToast !== true) {
            this.notify({ kind: 'createFailed', message: creationFailureMessage(error) })
          }
          this.withdrawAnnouncement()
        }
        throw error
      }
      if (!navigation.aborted) {
        const workspace = this.workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
          ?? this.knownWorkspaces.get(workspaceId)
        this.replaceMain(sessionId, navigation, 'reveal', (id, opening) => {
          if (workspace !== undefined) {
            this.committedSessionFolders.set(id, {
              location: this.enrichLocation(workspace.location ?? HOST_WORKSPACE_LOCATION),
              path: workspace.path,
              workspaceId: workspace.workspaceId,
            })
            this.recordFolderUse(workspace.location ?? HOST_WORKSPACE_LOCATION, workspace.path)
          }
          internal?.onRetained?.(id, opening)
          beforeOpen?.(id)
          moveEntered(opening)
        }, options)
      }
    } finally {
      if (this.openingWorkspace === navigation) {
        this.openingWorkspace = undefined
        this.announced = undefined
      }
    }
  }

  /**
   * The shown Conversation stays usable while the Host prepares the requested Session. Text entered into its empty
   * message field in that time is meant for the requested one.
   * @returns an action that moves such text into the opening Session.
   */
  private followShownDraft(): (opening: SessionBinding) => void {
    const conversation = this.ctx.get('conversation')
    if (conversation === undefined || this.mainReference === undefined) return () => undefined
    return conversation.input.followDraft(this.mainReference.binding)
  }

  /**
   * Name the Workspace's New Session page in the address while the Host is still preparing its Session, so the address
   * does not name the Conversation being left. A selected global panel keeps its own address.
   */
  private announceNewSession(workspaceId: WorkspaceId): void {
    const { layout } = this.ctx
    if (layout.hash === undefined || layout.panelInfo.getSnapshot().activePanelId !== null) return
    const address = newSessionHash(workspaceId)
    this.announced = address
    if (layout.hash.getSnapshot() !== address) layout.setHash?.(address, 'push')
  }

  /** Return the address to the shown Conversation when the announced page could not be opened. */
  private withdrawAnnouncement(): void {
    const { hash } = this.ctx.layout
    const announced = this.announced
    this.announced = undefined
    if (announced !== undefined && hash?.getSnapshot() === announced) this.syncAddress('replace')
  }

  async forkSession(
    sessionId: SessionId,
    onCreated?: (childId: SessionId) => void,
    options?: Pick<Parameters<ISessions['fork']>[0], 'allowMigration'>,
  ): Promise<SessionId> {
    return this.sessions.fork({
      sessionId,
      increaseTitle: true,
      ...onCreated === undefined ? {} : { onCreated },
      ...options?.allowMigration === undefined ? {} : { allowMigration: options.allowMigration },
    })
  }

  private resolveNewSessionTarget(): WorkspaceView | undefined {
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const scope = this.spaceScope.getSnapshot()
    // The primary Space also lists Workspaces that belong to no Space.
    const eligible = scope.activeSpaceId !== null && scope.primarySpaceId === scope.activeSpaceId
      ? workspace.items.filter(item => !scope.foreignWorkspaceIds.has(item.workspaceId))
      : filterWorkspacesForSpace(workspace.items, scope)
    const current = this.ctx.layout.panelInfo.getSnapshot().activePanelId === null ? this.mainReference?.sessionId : undefined
    const showing = current === undefined ? undefined : eligible.find(item => item.sessionIds.includes(current))
    if (showing !== undefined) return showing
    const recent = workspace.phase === 'ready' && sessions.phase === 'ready' ? recentWorkspace(eligible, sessions.byId) : undefined
    return recent ?? workspace.items.find(item => item.workspaceId === scope.defaultWorkspaceId)
  }

  /** Whether the visible Conversation has no Workspace and the active scope can start another such Session. */
  private showsUnfiled(): boolean {
    const current = this.ctx.layout.panelInfo.getSnapshot().activePanelId === null ? this.mainReference?.sessionId : undefined
    const { items, phase } = this.workspaces.list.getSnapshot()
    if (current === undefined || phase !== 'ready' || !canStartUnfiled(this.spaceScope.getSnapshot())) return false
    const summary = this.sessions.list.getSnapshot().byId[current]
    if (summary === undefined || summary.origin === 'subagent' || items.some(item => item.sessionIds.includes(current))) return false
    const sessionLocation = this.sessionLocationHint(current)
    // A new Session can be listed before its Workspace names it as a member; its directory names the Workspace then.
    return current === this.unfiledSession.getSnapshot().sessionId
      || !items.some(item => sameWorkspaceLocation(item.location, sessionLocation) && item.path === summary.cwd)
  }

  /** Publish the New Session target after any of its inputs changes. */
  private syncNewSessionTarget(): void {
    const target = this.resolveNewSessionTarget()
    const previous = this.newSessionTarget.getSnapshot()
    if (target === undefined) {
      if (previous !== undefined) this.newSessionTarget.set(undefined)
      return
    }
    const { activeSpaceTitle } = this.spaceScope.getSnapshot()
    const unfiled = this.showsUnfiled()
    const label = unfiled
      ? ''
      : formatWorkspaceDisplayLabel(target.title, this.ctx.locale.bind('workspace')('workspace.defaultName'), activeSpaceTitle)
    const path = unfiled ? '' : target.path
    if (previous?.workspaceId === target.workspaceId && previous.label === label && previous.path === path) return
    this.newSessionTarget.set({ workspaceId: target.workspaceId, label, path })
  }

  startSession(workspaceId?: WorkspaceId, options?: StartSessionOptions): void {
    if (workspaceId === undefined && options === undefined && this.showsUnfiled()
      && this.resolveNewSessionTarget() !== undefined) {
      void this.openUnfiledSession().catch((reason: unknown) => { console.warn('new session failed:', reason) })
      return
    }
    const { agentPreset, fresh, source, label, onPrepared, emptyHero, ...draftOptions } = options ?? {}
    const initializeDraft = draftOptions.prompt !== undefined || draftOptions.clearPreviousDraft === true
    const target = workspaceId ?? this.resolveNewSessionTarget()?.workspaceId
    if (target === undefined) {
      if (initializeDraft || onPrepared !== undefined || emptyHero !== undefined) {
        this.notify({ kind: 'createFailed', message: this.ctx.locale.bind('workspace')('draft.workspaceRequired') })
        return
      }
      this.clearMain('reveal')
      return
    }
    const beforeOpen = initializeDraft || onPrepared !== undefined || emptyHero !== undefined ? (id: SessionId): void => {
      if (initializeDraft || emptyHero !== undefined) {
        const binding = this.sessions.binding(id)
        if (binding === undefined) this.draftPreparationFailed()
        if (initializeDraft) this.prepareDraft(binding, draftOptions)
        if (emptyHero !== undefined) {
          const conversation = this.ctx.get('conversation')
          if (conversation === undefined) this.draftPreparationFailed()
          conversation.setEmptyHero(binding, emptyHero)
        }
      }
      onPrepared?.(id)
    } : undefined
    const navigationOptions = {
      ...(agentPreset === undefined ? {} : { agentPreset }),
      ...(source === undefined ? {} : { source }),
      ...(label === undefined ? {} : { label }),
    }
    const opening = fresh === true || emptyHero !== undefined
      ? this.openWorkspaceSession(target, beforeOpen, { ...navigationOptions, fresh: true })
      : this.openWorkspace(target, beforeOpen, navigationOptions)
    void opening.catch(
      (reason: unknown) => { console.warn('new session failed:', reason) },
    )
  }

  private prepareDraft(binding: SessionBinding, options: DraftInitializationOptions): void {
    const conversation = this.ctx.get('conversation')
    if (conversation === undefined) this.draftPreparationFailed()
    if (conversation.input.requestDraftInitialization(binding, options) === 'blocked') this.draftPreparationFailed()
  }

  private draftPreparationFailed(): never {
    const message = this.ctx.locale.bind('workspace')('draft.initializationFailed')
    this.notify({ kind: 'createFailed', message })
    throw new Error(message)
  }

  async archiveSession(sessionId: SessionId, options: { readonly stopActivity?: boolean } = {}): Promise<void> {
    this.withdrawUndo()
    await this.workspaces.archiveSession(sessionId, options)
    // An open Session stays in view, read-only; an archived blank one has nothing to read.
    if (this.mainReference?.sessionId === sessionId) this.clearArchivedCurrent()
  }

  async deleteSession(sessionId: SessionId, options: { readonly stopActivity?: boolean } = {}): Promise<void> {
    this.withdrawUndo()
    await this.workspaces.deleteSession(sessionId, options)
    if (this.mainReference?.sessionId === sessionId) this.clearMain()
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    this.withdrawUndo()
    await this.workspaces.unarchiveSession(sessionId)
  }

  async pinSession(sessionId: SessionId): Promise<void> {
    this.withdrawUndo()
    await this.workspaces.pinSession(sessionId)
    const { items, pinnedSessionIds, archivedSessionIds } = this.workspaces.list.getSnapshot()
    this.view.pinSessionOrder(
      sessionId,
      pinOrderAccounts(items, sessionId),
      pinOrderSource(items, this.sessions.list.getSnapshot(), { pinnedSessionIds, archivedSessionIds }),
    )
  }

  async unpinSession(sessionId: SessionId): Promise<void> {
    this.withdrawUndo()
    await this.workspaces.unpinSession(sessionId)
  }

  async pickDirectory(): Promise<string | null> {
    const result = await this.directoryPicker.pick()
    if (!result.ok) throw new Error(`directory picker failed: ${result.error.message}`)
    return result.value
  }

  async listDirectoryTargets(signal?: AbortSignal): Promise<readonly DirectoryPickerTarget[]> {
    const fn = (this.directoryPicker as {
      readonly listTargets?: (signal?: AbortSignal) => Promise<
        | { readonly ok: true; readonly value: readonly DirectoryPickerTarget[] }
        | { readonly ok: false; readonly error: RemoteFailure }
      >
    }).listTargets
    if (typeof fn !== 'function') {
      const fallback: readonly DirectoryPickerTarget[] = [{ location: { kind: 'host' }, label: 'This Computer', online: true }]
      this.cachedTargets = fallback
      this.directoryTargetsStore.set(fallback)
      return fallback
    }
    const result = await fn.call(this.directoryPicker, signal)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    this.cachedTargets = result.value
    this.directoryTargetsStore.set(result.value)
    this.refreshFolderSnapshots()
    return result.value
  }

  async listDirectory(
    path?: string,
    signal?: AbortSignal,
    location?: WorkspaceLocation,
    options?: { readonly fresh?: boolean },
  ): Promise<DirectoryListing> {
    const result = await this.directoryPicker.list(path, location, options, signal)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  async createDirectory(path: string, name: string, location?: WorkspaceLocation): Promise<string> {
    const result = await this.directoryPicker.createDirectory(path, name, location)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  private watchNavigation(): () => void {
    let initial: 'waiting' | 'connecting' | 'done' = 'waiting'
    let lastActiveSpaceId: string | null = this.spaceScope.getSnapshot().activeSpaceId
    let clearedBySpaceSwitch = false
    let catalogChanged = false
    const { hash } = this.ctx.layout
    const isSelectedAdmitted = (scope: WorkspaceSpaceScope): boolean => {
      const current = this.mainReference?.sessionId
      if (current === undefined || scope.activeSpaceId === null) return true
      const sessions = this.sessions.list.getSnapshot()
      const allWorkspaces = this.workspaces.list.getSnapshot().items
      const address = this.sessions.subagentAddress(current)
      const anchor = address?.parentSessionId ?? current
      return isSessionAdmittedInSpace(current, sessions, allWorkspaces, scope)
        || (anchor !== current && isSessionAdmittedInSpace(anchor, sessions, allWorkspaces, scope))
    }
    const handleSpaceScopeChange = (): void => {
      if (this.lifetime.signal.aborted) return
      const nextScope = this.spaceScope.getSnapshot()
      const switched = nextScope.activeSpaceId !== lastActiveSpaceId
      lastActiveSpaceId = nextScope.activeSpaceId
      if (!switched || nextScope.activeSpaceId === null) return
      if (this.mainReference !== undefined && !isSelectedAdmitted(nextScope)) {
        clearedBySpaceSwitch = true
        initial = 'done'
        this.clearMain('keep-address')
        this.syncAddress('replace')
      }
    }
    const reconcile = (): void => {
      if (this.lifetime.signal.aborted) return
      if (this.mainReference !== undefined) clearedBySpaceSwitch = false
      if (this.clearArchivedCurrent()) return
      const sessions = this.sessions.list.getSnapshot()
      const released = this.releaseUnlistedCurrent()
      if (released && sessions.ids.length === 0) {
        initial = 'done'
        return
      }
      const scope = this.spaceScope.getSnapshot()
      const workspace = this.workspaces.list.getSnapshot()
      const hasVisibleSessions = scope.activeSpaceId === null
        ? sessions.ids.length > 0
        : sessions.ids.some(id => isSessionAdmittedInSpace(id, sessions, workspace.items, scope))
      if (released) initial = 'waiting'
      else if (initial === 'done' && !clearedBySpaceSwitch && this.mainReference === undefined && sessions.phase === 'ready' && hasVisibleSessions
        // A requested Session owns the Conversation until the request ends and the person moves on.
        && this.mainConversation.getSnapshot().opening === undefined) {
        initial = 'waiting'
      }
      if (initial === 'connecting') catalogChanged = true
      if (initial !== 'waiting') return
      if (workspace.phase !== 'ready' || sessions.phase !== 'ready') return
      if (this.mainReference !== undefined) {
        initial = 'done'
        return
      }
      if (this.openingWorkspace?.aborted === false) return
      initial = 'connecting'
      catalogChanged = false
      void this.restoreSelection(workspace, sessions).then(
        () => {
          initial = 'done'
          const route = this.pendingRoute
          this.pendingRoute = undefined
          if (route !== undefined) this.followRoute(route)
          else if (catalogChanged && this.mainConversation.getSnapshot().unavailable === true) reconcile()
        },
        (reason: unknown) => {
          if (this.lifetime.signal.aborted) return
          initial = 'waiting'
          this.pendingRoute = undefined
          console.warn('initial Session restoration failed:', reason)
        },
      )
    }

    const disposeWorkspaces = this.workspaces.list.subscribe(reconcile)
    const disposeSessions = this.sessions.list.subscribe(reconcile)
    const disposeSpaceScope = this.spaceScope.subscribe(handleSpaceScopeChange)
    reconcile()
    const disposeRoute = hash?.subscribe(() => {
      const route = parseSessionRoute(hash.getSnapshot())
      if (initial === 'done') this.followRoute(route)
      else if (initial === 'connecting' && hash.getSnapshot() !== this.address && hash.getSnapshot() !== this.announced) {
        this.pendingRoute = route
      }
    })
    // A blank Session's address names its Workspace until the first message gives the Session its own.
    // A new Session can be listed before its Workspace names it as a member, so both catalogs re-address.
    const disposeAddress = [this.sessions.list, this.workspaces.list].map(source => source.subscribe(() => {
      if (hash !== undefined && this.address !== undefined && hash.getSnapshot() === this.address) this.syncAddress('replace')
    }))
    const syncTarget = (): void => {
      this.pruneKnownWorkspaces()
      this.syncNewSessionTarget()
      this.refreshFolderSnapshots()
    }
    const disposeTarget = [
      this.workspaces.list, this.sessions.list, this.spaceScope, this.mainConversation, this.unfiledSession,
      this.ctx.layout.panelInfo, this.ctx.locale,
    ].map(source => source.subscribe(syncTarget))
    syncTarget()
    void this.primeDirectoryTargets()
    return () => {
      this.lifetime.abort()
      for (const dispose of disposeTarget) dispose()
      for (const dispose of disposeAddress) dispose()
      disposeRoute?.()
      disposeSpaceScope()
      disposeSessions()
      disposeWorkspaces()
    }
  }

  private async restoreSelection(workspaces: WorkspaceSnapshot, sessions: SessionListState): Promise<void> {
    const scope = this.spaceScope.getSnapshot()
    const scopedWorkspaces = filterWorkspacesForSpace(workspaces.items, scope)
    const saved = this.selection.getSnapshot()
    const route = parseSessionRoute(this.ctx.layout.hash?.getSnapshot() ?? '')
    if (route?.kind === 'session' && route.id !== saved.sessionId) {
      this.openRoutedSession(route.id, 'preserve')
      return
    }
    const routed = route?.kind === 'new' ? scopedWorkspaces.find(item => item.workspaceId === route.workspaceId) : undefined
    if (routed !== undefined && !(saved.sessionId !== undefined && routed.sessionIds.includes(saved.sessionId)
      && sessions.byId[saved.sessionId]?.blank === true)) {
      const opening = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
      const blank = await this.connectWorkspace(routed.workspaceId)
      if (!opening.aborted) this.replaceMain(blank, opening, 'preserve')
      return
    }
    if (saved.subagentAddress !== undefined) {
      if (scope.activeSpaceId === null
        || isSessionAdmittedInSpace(saved.subagentAddress.parentSessionId, sessions, workspaces.items, scope)) {
        this.replaceMain(saved.subagentAddress, this.lifetime.signal, 'preserve')
        return
      }
    }
    const rawSummary = saved.sessionId === undefined ? undefined : sessions.byId[saved.sessionId]
    // A blank Session without a Workspace is not listed in a Space; the person's own choice still reopens it.
    const summary = rawSummary !== undefined
      && (scope.activeSpaceId === null || isSessionAdmittedInSpace(rawSummary.id, sessions, workspaces.items, scope)
        || this.reopensUnfiled(rawSummary.id, scope))
      ? rawSummary
      : undefined
    const workspace = summary === undefined ? undefined
      : scopedWorkspaces.find(item => item.sessionIds.includes(summary.id))
    if (summary !== undefined && (!summary.blank || workspace === undefined)) {
      this.replaceMain(summary.id, this.lifetime.signal, 'preserve')
      return
    }
    const navigation = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
    let sessionId: SessionId | undefined
    if (summary !== undefined && workspace !== undefined && summary.cwd === workspace.path
      && !workspaces.archivedSessionIds.includes(summary.id)) {
      sessionId = await this.restoreBlank(workspace.workspaceId, summary.id)
    }
    let target = workspace?.workspaceId
      ?? (scope.activeSpaceId !== null
        ? (scope.defaultWorkspaceId ?? undefined)
        : recentWorkspace(scopedWorkspaces, sessions.byId)?.workspaceId)
    if (target === undefined && scope.activeSpaceId === null && workspaces.items.length === 0 && sessions.ids.length === 0) {
      const prepared = await this.initializeDefaultWorkspace(navigation)
      if (navigation.aborted) return
      target = prepared?.workspaceId
    }
    if (sessionId === undefined && target !== undefined) sessionId = await this.connectWorkspace(target)
    if (sessionId !== undefined && !navigation.aborted) {
      this.replaceMain(sessionId, navigation, 'preserve')
    }
  }

  private async initializeDefaultWorkspace(signal: AbortSignal): Promise<WorkspaceView | undefined> {
    try {
      return await this.workspaces.initializeDefault(signal)
    } catch (_error: unknown) {
      if (!signal.aborted) this.notify({ kind: 'defaultWorkspaceFailed' })
      return undefined
    }
  }

  /**
   * Drop the open Session once a ready catalog that used to list it no longer does.
   * The first ready catalog only records membership, so a Session opened before that catalog is kept.
   * @returns true when the open Session was released.
   */
  private releaseUnlistedCurrent(): boolean {
    const sessions = this.sessions.list.getSnapshot()
    if (sessions.phase !== 'ready') return false
    const current = this.mainReference?.sessionId
    const address = current === undefined ? undefined : this.sessions.subagentAddress(current)
    const anchor = address?.parentSessionId ?? current
    const known = anchor !== undefined && this.listedIds.has(anchor)
    const stillListed = anchor !== undefined && sessions.byId[anchor] !== undefined
    this.listedIds = new Set(sessions.ids)
    if (!known || stillListed) return false
    this.clearMain()
    return true
  }

  /** @returns true when the current selection was a blank Session that got archived and was cleared. */
  private clearArchivedCurrent(): boolean {
    const current = this.mainReference?.sessionId
    if (current === undefined
      || !this.workspaces.list.getSnapshot().archivedSessionIds.includes(current)
      || this.sessions.list.getSnapshot().byId[current]?.blank !== true) return false
    this.clearMain()
    return true
  }

  /**
   * Leave the open Session.
   * @param panel - `preserve` keeps a selected page in front, `reveal` shows the empty Conversation, and
   * `keep-address` also leaves the address as it is.
   * @param conversation - what the Conversation reports instead of a Session.
   */
  private clearMain(panel: 'reveal' | 'preserve' | 'keep-address' = 'preserve', conversation: MainConversation = {}): void {
    this.dropAllPendingOverlays(false)
    const previous = this.mainReference
    this.mainReference = undefined
    this.selection.set({})
    this.conversationSource.set(undefined)
    this.mainConversation.set(conversation)
    if (panel === 'reveal') this.ctx.layout.selectPanel(null)
    if (panel !== 'keep-address') this.syncAddress('replace')
    // A release updates the Session catalog, which restores what the address names, so the address changes first.
    previous?.release()
    this.refreshFolderSnapshots()
  }

  /** Fragment of the shown Conversation. */
  private currentAddress(): string {
    const current = this.mainReference?.sessionId
    if (current === undefined) return CONVERSATION_HASH
    const summary = this.sessions.list.getSnapshot().byId[current]
    const { items } = this.workspaces.list.getSnapshot()
    const sessionLocation = this.sessionLocationHint(current)
    // A new Session can be listed before its Workspace names it as a member; its directory names the Workspace then.
    const workspace = summary?.blank === true
      ? items.find(item => item.sessionIds.includes(current))
        ?? (current === this.unfiledSession.getSnapshot().sessionId
          ? undefined
          : items.find(item => sameWorkspaceLocation(item.location, sessionLocation) && item.path === summary.cwd))
      : undefined
    return workspace === undefined ? sessionHash(current) : newSessionHash(workspace.workspaceId)
  }

  /** Name the shown Conversation in the address; an unavailable Session and a pending route keep the address that named them. */
  private syncAddress(mode: 'push' | 'replace'): void {
    const { layout } = this.ctx
    const { unavailable, opening } = this.mainConversation.getSnapshot()
    if (layout.hash === undefined || this.pendingRoute !== undefined || layout.panelInfo.getSnapshot().activePanelId !== null
      || unavailable === true || opening !== undefined) return
    const address = this.currentAddress()
    this.address = address
    if (layout.hash.getSnapshot() !== address) layout.setHash?.(address, mode)
  }

  /** Show what a changed address names; an address that already describes the Conversation changes nothing. */
  private followRoute(route: SessionRoute | undefined): void {
    if (route === undefined || this.lifetime.signal.aborted) return
    // The address a running Workspace open wrote is not a request to open it again.
    if (this.announced !== undefined && this.ctx.layout.hash?.getSnapshot() === this.announced) return
    const { unavailable } = this.mainConversation.getSnapshot()
    if (route.kind === 'conversation') {
      if (unavailable === true) this.mainConversation.set({})
      this.syncAddress('replace')
      return
    }
    if (unavailable !== true && this.ctx.layout.hash?.getSnapshot() === this.currentAddress()) {
      this.syncAddress('replace')
      return
    }
    if (route.kind === 'session') this.openRoutedSession(route.id, 'reveal')
    else this.startSession(this.workspaces.list.getSnapshot().items.find(item => item.workspaceId === route.workspaceId)?.workspaceId)
  }

  /** Open an addressed Session, or report that the active Space does not offer it. */
  private openRoutedSession(id: string, panel: 'reveal' | 'preserve'): void {
    const sessions = this.sessions.list.getSnapshot()
    const { items } = this.workspaces.list.getSnapshot()
    const scope = this.spaceScope.getSnapshot()
    const sessionId = sessions.ids.find(item => item === id)
    if (sessionId !== undefined
      && (scope.activeSpaceId === null || isSessionAdmittedInSpace(sessionId, sessions, items, scope, true)
        || this.reopensUnfiled(sessionId, scope))) {
      this.replaceMain(sessionId, this.lifetime.signal, panel)
      return
    }
    const subagent = this.sessions.subagentAddress(id as SessionId)
    if (subagent !== undefined
      && (scope.activeSpaceId === null || isSessionAdmittedInSpace(subagent.parentSessionId, sessions, items, scope, true))) {
      this.replaceMain(subagent, this.lifetime.signal, panel)
      return
    }
    // Catalog changes repeat the lookup; the notice that is already shown stays mounted.
    if (this.mainConversation.getSnapshot().unavailable !== true) this.clearMain('keep-address', { unavailable: true })
    if (panel === 'reveal') this.ctx.layout.selectPanel(null)
  }

  private replaceMain(
    target: SessionTarget,
    signal: AbortSignal,
    panel: 'reveal' | 'preserve',
    beforeOpen?: (sessionId: SessionId, opening: SessionBinding) => void,
    options?: SessionNavigationOptions,
  ): void {
    signal.throwIfAborted()
    const reference = this.sessions.retain(target, { source: 'mainView' })
    try {
      signal.throwIfAborted()
      beforeOpen?.(reference.sessionId, reference.binding)
      if (signal.aborted) {
        reference.release()
        return
      }
      const subagentAddress = typeof target === 'string'
        ? this.sessions.subagentAddress(reference.sessionId)
        : target
      this.selection.set({
        sessionId: reference.sessionId,
        ...(subagentAddress === undefined ? {} : { subagentAddress }),
      })
    } catch (error: unknown) {
      reference.release()
      throw error
    }
    const previous = this.mainReference
    this.mainReference = reference
    this.watchRetainedBinding(reference.binding)
    try {
      const label = options?.label
      this.mainConversation.set({ sessionId: reference.sessionId, ...label === undefined ? {} : { label } })
      const shown = this.ctx.layout.panelInfo.getSnapshot().activePanelId === null
      if (panel === 'reveal') this.ctx.layout.selectPanel(null)
      // A background selection changes the address and return control only while the Conversation is shown.
      else if (!shown) return
      // Leaving another panel already added a history entry.
      this.syncAddress(panel === 'reveal' && shown ? 'push' : 'replace')
      this.conversationSource.set(options?.source)
    } finally {
      previous?.release()
      this.refreshFolderSnapshots()
    }
  }

  private async primeDirectoryTargets(): Promise<void> {
    const picker = this.directoryPicker as {
      readonly listTargets?: (signal?: AbortSignal) => Promise<
        | { readonly ok: true; readonly value: readonly DirectoryPickerTarget[] }
        | { readonly ok: false; readonly error: RemoteFailure }
      >
      readonly followTargets?: (signal?: AbortSignal) => AsyncIterable<readonly DirectoryPickerTarget[]> & { dispose?(): void }
    }
    const aborted = (): boolean => this.lifetime.signal.aborted
    if (typeof picker.listTargets === 'function') {
      try {
        const result = await picker.listTargets.call(this.directoryPicker, this.lifetime.signal)
        if (result.ok && !aborted()) {
          this.cachedTargets = result.value
          this.directoryTargetsStore.set(result.value)
          this.refreshFolderSnapshots()
        }
      } catch (_error: unknown) {
        // Background target warmup is opportunistic; explicit picker reads report failures directly.
      }
    }
    if (typeof picker.followTargets === 'function' && !aborted()) {
      try {
        const stream = picker.followTargets.call(this.directoryPicker, this.lifetime.signal)
        this.lifetime.signal.addEventListener('abort', () => { stream.dispose?.() }, { once: true })
        for await (const next of stream) {
          if (aborted()) break
          this.cachedTargets = next
          this.directoryTargetsStore.set(next)
          this.refreshFolderSnapshots()
        }
      } catch (_error: unknown) {
        // Optional stream disconnection falls back to cached targets and on-open listDirectoryTargets refreshes.
      }
    }
  }

  private pruneKnownWorkspaces(): void {
    if (this.knownWorkspaces.size === 0) return
    const listed = new Set(this.workspaces.list.getSnapshot().items.map(item => item.workspaceId))
    for (const id of this.knownWorkspaces.keys()) {
      if (listed.has(id)) this.knownWorkspaces.delete(id)
    }
  }

  private allKnownWorkspaces(): readonly WorkspaceView[] {
    const items = this.workspaces.list.getSnapshot().items
    if (this.knownWorkspaces.size === 0) return items
    const listed = new Set(items.map(item => item.workspaceId))
    const extras = [...this.knownWorkspaces.values()].filter(item => !listed.has(item.workspaceId))
    return extras.length === 0 ? items : [...extras, ...items]
  }

  private eligibleWorkspacesForFolders(): readonly WorkspaceView[] {
    const all = this.allKnownWorkspaces()
    const scope = this.spaceScope.getSnapshot()
    if (scope.activeSpaceId === null) return all
    if (scope.primarySpaceId === scope.activeSpaceId) {
      return all.filter(item => !scope.foreignWorkspaceIds.has(item.workspaceId))
    }
    return filterWorkspacesForSpace(all, scope)
  }

  private findWorkspaceByLocationAndPath(location: WorkspaceLocation, path: string): WorkspaceView | undefined {
    return this.allKnownWorkspaces().find(
      item => sameWorkspaceLocation(item.location, location) && item.path === path,
    )
  }

  private defaultPathForLocation(location: WorkspaceLocation): string | undefined {
    const recent = this.foldersOf(location)[0]
    if (recent !== undefined && recent.path !== '') return recent.path
    const target = this.cachedTargets.find(item => sameWorkspaceLocation(item.location, location)) as (
      DirectoryPickerTarget & { readonly defaultPath?: string }
    ) | undefined
    if (typeof target?.defaultPath === 'string' && target.defaultPath !== '') return target.defaultPath
    return undefined
  }

  private recordFolderUse(location: WorkspaceLocation, path: string): void {
    this.folderUsedAt.set(folderUseKey(location, path), Date.now() + (++this.folderUseTick))
  }

  private enrichLocation(location: WorkspaceLocation): WorkspaceLocation {
    if (location.kind === 'host') return HOST_WORKSPACE_LOCATION
    const target = this.cachedTargets.find(item => sameWorkspaceLocation(item.location, location))
    let merged = target === undefined ? location : mergeLocationLabels(location, target.location)
    const ws = this.allKnownWorkspaces().find(item => sameWorkspaceLocation(item.location, merged))
    if (ws?.location !== undefined) merged = mergeLocationLabels(merged, ws.location)
    if (merged.kind === 'ssh' && merged.hostLabel === undefined && target?.label !== undefined && target.label !== '') {
      return { kind: 'ssh', profileId: merged.profileId, hostLabel: target.label }
    }
    if (merged.kind === 'environment' && merged.label === undefined && target?.label !== undefined && target.label !== '') {
      return { kind: 'environment', environmentId: merged.environmentId, label: target.label }
    }
    return merged
  }

  private formatLocationDevice(location: WorkspaceLocation): string {
    const enriched = this.enrichLocation(location)
    const t = this.ctx.locale.bind('workspace')
    if (enriched.kind === 'host') return t('location.host')
    if (enriched.kind === 'ssh') return enriched.hostLabel ?? enriched.profileId
    return enriched.label !== undefined && enriched.label !== '' ? enriched.label : t('location.environment')
  }

  private clearPendingRequest(requestId: number, refresh = true): void {
    let changed = false
    if (this.pendingScreen?.requestId === requestId) {
      this.pendingScreen = undefined
      changed = true
    }
    for (const [sessionId, overlay] of this.pendingBySession.entries()) {
      if (overlay.requestId === requestId) {
        this.pendingBySession.delete(sessionId)
        changed = true
      }
    }
    if (changed && refresh) this.refreshFolderSnapshots()
  }

  private dropAllPendingOverlays(refresh = true): void {
    this.locationSelectSeq++
    const hadAny = this.pendingScreen !== undefined || this.pendingBySession.size > 0
    this.pendingScreen = undefined
    this.pendingBySession.clear()
    if (hadAny && refresh) this.refreshFolderSnapshots()
  }

  private recordedPresetOf(sessionId: SessionId): string | undefined {
    const live = this.readProjectionValue(sessionId, 'agentPreset')
    return typeof live === 'string' && live !== '' ? live : undefined
  }

  private bindingForLocation(sessionId: SessionId): SessionBinding | undefined {
    if (this.mainReference?.sessionId === sessionId) return this.mainReference.binding
    if (this.locationStores.has(sessionId)) return this.sessions.binding(sessionId)
    return undefined
  }

  private captureBlankDraft(sourceSessionId: SessionId): ((nextSessionId: SessionId, nextBinding: SessionBinding) => void) | undefined {
    const conversation = this.ctx.get('conversation')
    const sourceBinding = this.mainReference?.sessionId === sourceSessionId
      ? this.mainReference.binding
      : this.sessions.binding(sourceSessionId)
    if (conversation === undefined || sourceBinding === undefined) return undefined
    try {
      const facade = conversation.input.for(sourceBinding.ctx) as {
        readonly draftSnapshot?: Parameters<typeof conversation.input.requestDraftInitialization>[1]['prompt']
        readonly state?: { getSnapshot(): { readonly draft: string } }
      }
      const prompt = facade.draftSnapshot ?? facade.state?.getSnapshot().draft
      if (prompt === undefined || (typeof prompt === 'string' ? prompt === '' : prompt.text === '')) return undefined
      return (_nextSessionId: SessionId, nextBinding: SessionBinding): void => {
        if (conversation.input.requestDraftInitialization(nextBinding, { prompt }) === 'applied') {
          conversation.input.requestDraftInitialization(sourceBinding, { clearPreviousDraft: true })
        }
      }
    } catch (_error: unknown) {
      return undefined
    }
  }

  private readBoundSessionAgent(sessionId: SessionId): string | undefined {
    const store = this.ctx.get('workspaceStore' as string) as OptionalSessionAgentStore | undefined
    return store?.all?.('session').find(row => row.sessionId === sessionId || row.id === sessionId)?.agent
  }

  private bindSessionAgent(sessionId: SessionId, agent: string): void {
    const store = this.ctx.get('workspaceStore' as string) as OptionalSessionAgentStore | undefined
    void store?.act?.('bindSessionAgent', { sessionId, agent }).catch(() => undefined)
  }

  private watchSessionBinding(sessionId: SessionId): void {
    const binding = this.bindingForLocation(sessionId)
    if (binding !== undefined) this.watchRetainedBinding(binding)
  }

  private watchRetainedBinding(binding: SessionBinding): void {
    if (this.watchedBindings.has(binding)) return
    this.watchedBindings.add(binding)
    const onChange = (): void => {
      if (!this.lifetime.signal.aborted) this.refreshFolderSnapshots()
    }
    const offs: (() => void)[] = [
      binding.session.subscribe(onChange),
      binding.eventSource.subscribe(onChange),
    ]
    const projections = binding.session.projections
    for (const key of ['workspaceLocation', 'workingDirectory', 'environmentBinding'] as const) {
      offs.push(projections.faceOf(key).subscribe(onChange))
    }
    let cleaned = false
    const cleanup = (): void => {
      if (cleaned) return
      cleaned = true
      this.bindingDisposers.delete(cleanup)
      for (const off of offs) off()
    }
    this.bindingDisposers.add(cleanup)
    binding.ctx.effect(() => cleanup, 'ui-workspace: Session location projections')
  }

  private readProjectionValue(sessionId: SessionId, key: string): unknown {
    const binding = this.bindingForLocation(sessionId)
    const live = binding?.session.projections.faceOf(key).getSnapshot()
    if (live !== undefined) return live
    const list = this.sessions.list.getSnapshot()
    const projectionValues: Readonly<Record<string, unknown>> | undefined = list.projectionsBySession[sessionId]?.values
    const listed = projectionValues?.[key]
    if (listed !== undefined) return listed
    const summaryValues: Readonly<Record<string, unknown>> | undefined = list.byId[sessionId]?.projectionValues
    return summaryValues?.[key]
  }

  private isSessionStarted(sessionId: SessionId): boolean {
    const summary = this.sessions.list.getSnapshot().byId[sessionId]
    if (summary !== undefined && (!summary.blank || summary.running)) return true
    const binding = this.bindingForLocation(sessionId)
    if (binding !== undefined) {
      const snap = binding.session.getSnapshot()
      if (!snap.blank || snap.running || snap.awaitingFirstTurn) return true
      return binding.eventSource.getSnapshot().entries.some(entry => entry.event.type === 'user/message')
    }
    return false
  }

  private sessionLocationHint(sessionId: SessionId): WorkspaceLocation {
    const projected = readProjectedWorkspaceLocation(this.readProjectionValue(sessionId, 'workspaceLocation'))
    if (projected !== undefined) return projected.location
    const items = this.allKnownWorkspaces()
    const member = items.find(item => item.sessionIds.includes(sessionId))
    if (member?.location !== undefined) return member.location
    const committed = this.committedSessionFolders.get(sessionId)
    if (committed !== undefined) return committed.location
    const envLoc = readEnvironmentBindingLocation(this.readProjectionValue(sessionId, 'environmentBinding'))
    return envLoc?.location ?? HOST_WORKSPACE_LOCATION
  }

  private computeSessionFolder(sessionId: SessionId): SessionFolder | undefined {
    const pending = this.pendingBySession.get(sessionId)
    if (pending !== undefined) {
      return overlayToSessionFolder(pending)
    }
    return this.computeSavedSessionFolder(sessionId)
  }

  private computeSavedSessionFolder(sessionId: SessionId): SessionFolder | undefined {
    const started = this.isSessionStarted(sessionId)
    const allWorkspaces = this.allKnownWorkspaces()
    const sessionsList = this.sessions.list.getSnapshot()
    const summary = sessionsList.byId[sessionId]
    const projectedLoc = readProjectedWorkspaceLocation(this.readProjectionValue(sessionId, 'workspaceLocation'))
    const rawWorkingDir = this.readProjectionValue(sessionId, 'workingDirectory')
    const projectedWorkingDir = typeof rawWorkingDir === 'string' && rawWorkingDir !== '' ? rawWorkingDir : undefined
    const envState = readProjectedEnvironmentBinding(this.readProjectionValue(sessionId, 'environmentBinding'))
    const envLoc = readEnvironmentBindingLocation(this.readProjectionValue(sessionId, 'environmentBinding'))
    const memberWs = allWorkspaces.find(item => item.sessionIds.includes(sessionId))
    const committed = this.committedSessionFolders.get(sessionId)
    if (projectedLoc !== undefined || memberWs !== undefined) {
      this.committedSessionFolders.delete(sessionId)
    }

    let rawLocation: WorkspaceLocation | undefined
    let path: string | undefined

    if (projectedLoc !== undefined) {
      rawLocation = projectedLoc.location
      path = projectedLoc.path
    } else if (memberWs !== undefined) {
      rawLocation = memberWs.location ?? envLoc?.location ?? HOST_WORKSPACE_LOCATION
      path = sameWorkspaceLocation(rawLocation, HOST_WORKSPACE_LOCATION)
        ? (projectedWorkingDir ?? memberWs.path)
        : (envLoc !== undefined && sameWorkspaceLocation(envLoc.location, rawLocation) && envLoc.path !== '' ? envLoc.path : memberWs.path)
    } else if (committed !== undefined) {
      rawLocation = committed.location
      path = committed.path
    } else if (envLoc !== undefined) {
      rawLocation = envLoc.location
      path = envLoc.path !== '' ? envLoc.path : projectedWorkingDir
    } else if (summary !== undefined) {
      rawLocation = HOST_WORKSPACE_LOCATION
      path = projectedWorkingDir ?? summary.cwd
    } else {
      return undefined
    }

    const location = this.enrichLocation(rawLocation)
    const isRememberedUnfiled = sessionId === this.unfiledSession.getSnapshot().sessionId
      && memberWs === undefined && committed === undefined && projectedLoc === undefined && envLoc === undefined
    const matchedWs = isRememberedUnfiled
      ? undefined
      : (memberWs !== undefined
        && sameWorkspaceLocation(memberWs.location, location)
        && (path === undefined || memberWs.path === path)
        ? memberWs
        : (path === undefined
          ? undefined
          : allWorkspaces.find(item => sameWorkspaceLocation(item.location, location) && item.path === path)))
    const workspaceId = matchedWs?.workspaceId
      ?? (!isRememberedUnfiled && committed !== undefined
        && sameWorkspaceLocation(committed.location, location)
        && committed.path === path
        ? committed.workspaceId
        : undefined)

    let phase: SessionFolder['phase'] = 'ready'
    let failure: string | undefined
    if (envState !== undefined && (location.kind !== 'host' || envState.connection === 'failed' || envState.failed)) {
      if (envState.connection === 'failed' || envState.failed) {
        phase = 'failed'
        failure = envState.failure !== undefined && envState.failure.trim() !== ''
          ? envState.failure
          : this.ctx.locale.bind('workspace')('location.connectionFailed', {
            device: this.formatLocationDevice(location),
          })
      } else if (envState.connection === 'connecting') {
        phase = 'pending'
      }
    }

    return {
      location,
      ...(path !== undefined && path !== '' ? { path } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      phase,
      ...(failure !== undefined ? { failure } : {}),
      started,
    }
  }

  private computeCurrentFolder(): SessionFolder | undefined {
    if (this.pendingScreen !== undefined) {
      return overlayToSessionFolder(this.pendingScreen)
    }
    const mainSessionId = this.mainReference?.sessionId ?? this.mainConversation.getSnapshot().sessionId
    if (mainSessionId !== undefined) {
      this.watchSessionBinding(mainSessionId)
      return this.computeSessionFolder(mainSessionId)
    }
    const target = this.resolveNewSessionTarget()
    if (target === undefined) return undefined
    if (this.showsUnfiled()) {
      return { location: HOST_WORKSPACE_LOCATION, phase: 'ready', started: false }
    }
    return {
      location: this.enrichLocation(target.location ?? HOST_WORKSPACE_LOCATION),
      path: target.path,
      workspaceId: target.workspaceId,
      phase: 'ready',
      started: false,
    }
  }

  private refreshFolderSnapshots(): void {
    const nextCurrent = this.computeCurrentFolder()
    if (!sameSessionFolder(this.currentFolderStore.getSnapshot(), nextCurrent)) {
      this.currentFolderStore.set(nextCurrent)
    }
    for (const [sessionId, store] of this.locationStores.entries()) {
      this.watchSessionBinding(sessionId)
      const next = this.computeSessionFolder(sessionId)
      if (!sameSessionFolder(store.getSnapshot(), next)) {
        store.set(next)
      }
    }
  }

}

/**
 * `error` as the Session Controller's creation failure, or undefined when it
 * is not one. Client plugin bundles do not share error-class identity, so the
 * name decides.
 */
function sessionCreateErrorOf(error: unknown): SessionCreateError | undefined {
  return error instanceof Error && error.name === 'SessionCreateError' ? error as SessionCreateError : undefined
}

/**
 * The words a failed Session creation is reported in: a Host refusal keeps its
 * stable code and message; any other failure keeps its own message.
 */
function creationFailureMessage(error: unknown): string {
  const refused = sessionCreateErrorOf(error)
  if (refused !== undefined) return `${refused.rpcError.code}: ${refused.rpcError.message}`
  return error instanceof Error ? error.message : String(error)
}

interface PendingFolderOverlay {
  readonly requestId: number
  readonly location: WorkspaceLocation
  readonly path?: string
  readonly workspaceId?: WorkspaceId
  readonly phase: 'ready' | 'pending'
}

interface CommittedSessionFolder {
  readonly location: WorkspaceLocation
  readonly path: string
  readonly workspaceId: WorkspaceId
}

interface OptionalSessionAgentStore {
  all?(kind: 'session'): readonly { readonly id: string; readonly sessionId?: string; readonly agent?: string }[]
  act?(action: 'bindSessionAgent', input: { readonly sessionId: SessionId; readonly agent: string }): Promise<unknown>
}

const HOST_WORKSPACE_LOCATION: WorkspaceLocation = Object.freeze({ kind: 'host' })

function overlayToSessionFolder(overlay: PendingFolderOverlay): SessionFolder {
  return {
    location: overlay.location,
    ...(overlay.path === undefined ? {} : { path: overlay.path }),
    ...(overlay.workspaceId === undefined ? {} : { workspaceId: overlay.workspaceId }),
    phase: overlay.phase,
    started: false,
    switching: true,
  }
}

function sameWorkspaceLocation(
  left: WorkspaceLocation | undefined,
  right: WorkspaceLocation | undefined,
): boolean {
  const a = left ?? HOST_WORKSPACE_LOCATION
  const b = right ?? HOST_WORKSPACE_LOCATION
  if (a.kind !== b.kind) return false
  if (a.kind === 'host') return true
  if (a.kind === 'environment' && b.kind === 'environment') {
    return a.environmentId === b.environmentId
  }
  if (a.kind === 'ssh' && b.kind === 'ssh') {
    if (a.profileId === b.profileId) return true
    return (a.hostLabel !== undefined && b.profileId === a.hostLabel)
      || (b.hostLabel !== undefined && a.profileId === b.hostLabel)
  }
  return false
}

function sameSessionFolder(left: SessionFolder | undefined, right: SessionFolder | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return sameLocation(left.location, right.location)
    && left.path === right.path
    && left.workspaceId === right.workspaceId
    && left.phase === right.phase
    && left.failure === right.failure
    && left.started === right.started
    && left.switching === right.switching
}

function mergeLocationLabels(primary: WorkspaceLocation, secondary: WorkspaceLocation): WorkspaceLocation {
  if (primary.kind === 'ssh' && secondary.kind === 'ssh') {
    const hostLabel = primary.hostLabel ?? secondary.hostLabel
    const useSecondaryId = primary.hostLabel !== undefined
      && primary.profileId === primary.hostLabel
      && secondary.profileId !== primary.hostLabel
    const profileId = useSecondaryId ? secondary.profileId : primary.profileId
    return hostLabel === undefined ? { kind: 'ssh', profileId } : { kind: 'ssh', profileId, hostLabel }
  }
  if (primary.kind === 'environment' && secondary.kind === 'environment') {
    const label = primary.label ?? secondary.label
    return label === undefined
      ? { kind: 'environment', environmentId: primary.environmentId }
      : { kind: 'environment', environmentId: primary.environmentId, label }
  }
  return primary
}

function folderUseKey(location: WorkspaceLocation, path: string): string {
  if (location.kind === 'host') return `host\0${path}`
  if (location.kind === 'ssh') return `ssh:${location.profileId}\0${path}`
  return `env:${location.environmentId}\0${path}`
}

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

function readWorkspaceLocationValue(raw: unknown): WorkspaceLocation | undefined {
  if (!isObjectRecord(raw)) return undefined
  const kind = raw['kind']
  if (kind === 'host') return HOST_WORKSPACE_LOCATION
  if (kind === 'ssh' && typeof raw['profileId'] === 'string' && raw['profileId'] !== '') {
    const hostLabel = typeof raw['hostLabel'] === 'string' && raw['hostLabel'] !== '' ? raw['hostLabel'] : undefined
    return hostLabel === undefined
      ? { kind: 'ssh', profileId: raw['profileId'] }
      : { kind: 'ssh', profileId: raw['profileId'], hostLabel }
  }
  if (kind === 'environment' && typeof raw['environmentId'] === 'string' && raw['environmentId'] !== '') {
    const label = typeof raw['label'] === 'string' && raw['label'] !== '' ? raw['label'] : undefined
    return label === undefined
      ? { kind: 'environment', environmentId: raw['environmentId'] }
      : { kind: 'environment', environmentId: raw['environmentId'], label }
  }
  return undefined
}

function readProjectedWorkspaceLocation(raw: unknown): WorkFolder | undefined {
  if (!isObjectRecord(raw) || typeof raw['path'] !== 'string' || raw['path'] === '') return undefined
  const location = readWorkspaceLocationValue(raw['location'] ?? HOST_WORKSPACE_LOCATION)
  return location === undefined ? undefined : { location, path: raw['path'] }
}

function readProjectedEnvironmentBinding(raw: unknown): {
  readonly failed: boolean
  readonly connection?: 'ready' | 'connecting' | 'failed'
  readonly failure?: string
} | undefined {
  if (!isObjectRecord(raw)) return undefined
  const failed = raw['failed'] === true
  const rawConn = raw['connection']
  const connection = rawConn === 'ready' || rawConn === 'connecting' || rawConn === 'failed' ? rawConn : undefined
  const failure = typeof raw['failure'] === 'string' ? raw['failure'] : undefined
  return {
    failed,
    ...(connection === undefined ? {} : { connection }),
    ...(failure === undefined ? {} : { failure }),
  }
}

function readEnvironmentBindingLocation(raw: unknown): { readonly location: WorkspaceLocation; readonly path: string } | undefined {
  if (!isObjectRecord(raw) || !isObjectRecord(raw['current'])) return undefined
  const current = raw['current']
  const isolation = current['isolation']
  const provider = current['provider']
  if (typeof provider !== 'string' || provider === 'host' || isolation === 'same-world') return undefined
  const workspacePath = typeof current['workspacePath'] === 'string' ? current['workspacePath'] : ''
  if (provider === 'ssh') {
    const image = typeof current['image'] === 'string' ? current['image'] : ''
    const aliasMatch = /^ssh\/([^@]+)/.exec(image)
    const owner = isObjectRecord(current['owner']) ? current['owner'] : undefined
    const ownerId = owner?.['kind'] === 'ssh-profile' && typeof owner['id'] === 'string' ? owner['id'] : undefined
    const alias = aliasMatch?.[1] ?? ownerId
    const profileId = ownerId ?? alias
    if (profileId === undefined || profileId === '') return undefined
    return {
      location: alias === undefined ? { kind: 'ssh', profileId } : { kind: 'ssh', profileId, hostLabel: alias },
      path: workspacePath,
    }
  }
  const environmentId = typeof current['environmentId'] === 'string' ? current['environmentId'] : ''
  if (environmentId === '') return undefined
  return {
    location: { kind: 'environment', environmentId },
    path: workspacePath,
  }
}

function locationFailureReason(error: unknown): string {
  if (error instanceof Error && (error.name === 'WorkspaceCreateError' || error.name === 'SessionCreateError')) {
    const rpcError = (error as { readonly rpcError?: RemoteFailure }).rpcError
    if (rpcError !== undefined && rpcError.message !== '') return rpcError.message
  }
  return error instanceof Error ? error.message : String(error)
}

/** Stable tie-breaking follows Host Workspace order. */
function recentWorkspace(
  workspaces: readonly WorkspaceView[],
  sessions: SessionListState['byId'],
): WorkspaceView | undefined {
  let selected: WorkspaceView | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined && !session.blank) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
    if (selected === undefined || latest > selectedTime) {
      selected = workspace
      selectedTime = latest
    }
  }
  return selected
}

export { UiWorkspaceService }
