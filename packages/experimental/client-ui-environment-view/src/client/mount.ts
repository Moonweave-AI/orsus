/** Remote contribution, tab type, locale, and body registration of the Environment tab. @module */
import type { Context } from '@moonweaveai/cordis'
import type { ComputerStep, ExecutionTargetKind } from '../types.ts'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SidebarRightGuideEntry } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { IconMonitorOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import type { ScreenPermissionItem, ViewSurface } from '../types.ts'
import { ComputerUseSettingsSection, type ComputerUseSettingsInjected } from './ComputerUseSettings.tsx'
import { ComputerDockHeaderChip, type ComputerDockHeaderChipInjected } from './DockChip.tsx'
import { EnvironmentTab, EnvironmentTitle, type EnvironmentTabInjected } from './EnvironmentTab.tsx'
import { EnvironmentTargetPill, type EnvironmentTargetPillInjected } from './EnvironmentTargetPill.tsx'
import { ComputerDoneStatus, OutcomeCard, type ComputerDoneStatusInjected, type OutcomeCardInjected } from './OutcomeCard.tsx'
import {
  pickComputerSession, placeOfAddress, type ComputerSessionList, type ComputerSessionStatuses,
} from './computer-address.ts'
import { withMemberComputer, type MemberWorkspace } from './member-computer.ts'
import { EnvironmentViewModel, type RecordedStepMark } from './model.ts'
import { SignInHandoffBanner, type SignInHandoffBannerInjected } from './SignInHandoffBanner.tsx'
import { resolveSshProfilesRemote } from './ssh-profiles.ts'
import { en, NS, zh } from './locales.ts'

interface ShortcutCommandRegistrationLike {
  readonly id: string
  readonly label: () => string
  readonly aliases: readonly string[]
  readonly defaults: Readonly<Record<string, { readonly code: string; readonly modifiers: readonly ('primary' | 'control' | 'alt' | 'shift' | 'meta')[] }>>
  readonly regions: readonly ('page' | 'editable' | 'terminal')[]
  readonly modals: readonly string[]
  readonly resolve: () => { readonly status: 'handled'; readonly run: () => void } | { readonly status: 'pass' }
}

interface ShortcutsServiceLike {
  register(command: ShortcutCommandRegistrationLike): () => void
}

const DESK_SHORTCUT_DEFAULTS = {
  previousDesk: {
    'desktop:macos': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'desktop:windows': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'desktop:linux': { code: 'PageUp', modifiers: ['control', 'alt'] as const },
    'web:macos': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'web:windows': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'web:linux': { code: 'PageUp', modifiers: ['control', 'alt'] as const },
  },
  nextDesk: {
    'desktop:macos': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'desktop:windows': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'desktop:linux': { code: 'PageDown', modifiers: ['control', 'alt'] as const },
    'web:macos': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'web:windows': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'web:linux': { code: 'PageDown', modifiers: ['control', 'alt'] as const },
  },
  fullScreenToggle: {
    'desktop:macos': { code: 'Space', modifiers: ['control', 'alt'] as const },
    'desktop:windows': { code: 'Space', modifiers: ['control', 'alt'] as const },
    'desktop:linux': { code: 'Space', modifiers: ['control', 'alt'] as const },
    'web:macos': { code: 'Space', modifiers: ['control', 'alt'] as const },
    'web:windows': { code: 'Space', modifiers: ['control', 'alt'] as const },
    'web:linux': { code: 'Space', modifiers: ['control', 'alt'] as const },
  },
} as const

interface CommandPaletteEntry {
  readonly id: string
  readonly title: string
  readonly section: 'commands'
  readonly keywords: readonly string[]
  readonly onSelect: () => void
}

interface CommandPaletteLike {
  registerProvider(provider: () => readonly CommandPaletteEntry[]): () => void
}

interface DesktopScreenPreloadBridge {
  open?(detail?: { readonly source?: string; readonly sessionId?: string }): unknown
  isActive?(): boolean | Promise<boolean>
  subscribe?(listener: (state: { readonly active: boolean; readonly openSessionId?: string }) => void): () => void
  openPermissionSettings?(permission: ScreenPermissionItem['id']): void | Promise<void>
}

interface OptionalLayoutService {
  setRightbarWidth?(px: number | null): void
  setHash?(hash: string, mode: 'push' | 'replace'): void
  readonly hash?: HostObservable<string> | undefined
  readonly panelInfo?: HostObservable<unknown> | undefined
}

interface OptionalConversationImageService {
  imageUrl?(
    sessionId: SessionId,
    ref: {
      readonly attachmentId: string
      readonly mediaType: 'image/png'
      readonly bytes: number
      readonly width: number
      readonly height: number
    },
  ): Promise<string>
}

const SCREEN_SESSION_STATE_EVENT = 'orsus:screen-session:state' as const
const COMPUTER_DOCK_FOCUS_FRAME_EVENT = 'orsus:computer-dock:focus-frame' as const
const COMPUTER_DOCK_BACK_TO_LIVE_EVENT = 'orsus:computer-dock:back-to-live' as const

function readDesktopScreenCarrier(): {
  readonly desktopPresent: boolean
  readonly bridge?: DesktopScreenPreloadBridge | undefined
} {
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: { readonly screen?: DesktopScreenPreloadBridge }
    }
  ).orsusDesktop
  if (carrier === undefined) return { desktopPresent: false }
  return {
    desktopPresent: true,
    ...(carrier.screen === undefined ? {} : { bridge: carrier.screen }),
  }
}

/** Window width from which a computer Session opens with its Dock beside the conversation. */
const AUTO_DOCK_MIN_WIDTH = 1024

/** `#/computer…` addresses name a Session with the Environment tab open, not a page of their own. */
const COMPUTER_ADDRESS = /^#\/computer(?:\/([a-z]+))?(?:[/?]|$)/i

interface OptionalServices {
  readonly layout: OptionalLayoutService
  readonly uiConversation: OptionalConversationImageService
  readonly sessions: OptionalSessionsService
  readonly uiSession: OptionalSessionStatusService
}

/** The one part of the `uiSession` service this module reads: the request each Session waits for. */
interface OptionalSessionStatusService {
  readonly sessionStatus?: ReadableSource<ReadonlyMap<SessionId, { readonly pendingInteraction?: { readonly kind: string } | undefined }>>
}

interface RemoteEnvironmentBoundView {
  readonly environmentId: string
  readonly provider: string
  readonly isolation: string
  readonly workspacePath: string
  readonly image: string
  readonly owner: { readonly kind: string; readonly id: string }
}

interface OptionalWorkspacesService {
  readonly list?: ReadableSource<{
    readonly items: readonly {
      readonly workspaceId: string
      readonly path: string
      readonly sessionIds: readonly SessionId[]
      readonly location?: { readonly kind: string } | undefined
    }[]
  }> | undefined
  create?(input: {
    readonly path: string
    readonly location:
      | { readonly kind: 'ssh'; readonly profileId: string; readonly hostLabel?: string }
      | { readonly kind: 'environment'; readonly environmentId: string; readonly label?: string }
  }): Promise<{ readonly workspaceId: string; readonly sessionIds: readonly SessionId[] }>
}

interface OptionalUiWorkspaceOpener {
  readonly spaceScope?: ReadableSource<{ readonly activeSpaceId: string | null; readonly defaultWorkspaceId: string | null }> | undefined
  openWorkspace?(workspaceId: string, beforeOpen?: (nextSessionId: SessionId) => void): Promise<unknown>
}

interface OptionalSessionAgentStore {
  load?(kind: 'session' | 'file'): Promise<void>
  refetch?(kind: 'file'): Promise<void>
  all?(kind: 'session'): readonly { readonly id: string; readonly sessionId?: string; readonly agent?: string }[]
  act?(action: 'bindSessionAgent', input: { readonly sessionId: SessionId; readonly agent: string }): Promise<{ readonly ok: boolean }>
  act?(action: 'syncFiles', input: Record<string, never>): Promise<{ readonly ok: boolean }>
}

interface OptionalSpaceFilesRemote {
  snapshot?(req: { readonly spaceId: string; readonly actorId: string }): Promise<
    | {
      readonly ok: true
      readonly value: {
        readonly mounts: readonly { readonly id: string; readonly status?: string; readonly directoryWorkspaceId: string }[]
      }
    }
    | { readonly ok: false }
  >
  attachMount?(req: { readonly spaceId: string; readonly directoryWorkspaceId: string; readonly label: string | null }): Promise<
    | { readonly ok: true; readonly value: { readonly mount: { readonly id: string } } }
    | { readonly ok: false }
  >
  setPrimaryMount?(req: { readonly spaceId: string; readonly mountId: string; readonly actorId: string }): Promise<{ readonly ok: boolean }>
  setMount?(req: { readonly spaceId: string; readonly mountWorkspaceId: string }): Promise<{ readonly ok: boolean }>
}

interface OptionalSpaceMembersSource {
  getSnapshot(): {
    readonly spaceId?: string
    readonly members?: readonly { readonly principalId: string; readonly self?: boolean; readonly role?: string }[]
  } | undefined
  mountWorkspace?(directoryWorkspaceId: string, label: string | null, makePrimary?: boolean): Promise<boolean>
  refresh?(): Promise<void>
}

function matchesTargetId(binding: RemoteEnvironmentBoundView, targetId: string): boolean {
  if (targetId.startsWith('ssh:')) {
    const alias = targetId.slice(4)
    if (binding.provider !== 'ssh') return false
    return binding.image.startsWith(`ssh/${alias}@`) || binding.owner.id === alias || alias === ''
  }
  if (binding.provider === 'ssh') return false
  return targetId === 'auto' || targetId === 'container:auto' || targetId === 'container:own'
    || targetId === 'container:new' || binding.environmentId === targetId
}

async function linkWorkspaceToSpaceFiles(
  scope: Context,
  workspaceId: string,
  label: string | null,
  attachIfMissing: boolean,
): Promise<void> {
  try {
    const members = scope.get('uiSpaceMembers' as string) as OptionalSpaceMembersSource | undefined
    if (attachIfMissing && typeof members?.mountWorkspace === 'function') {
      const mounted = await members.mountWorkspace(workspaceId, label, true)
      if (mounted) {
        const store = scope.get('workspaceStore' as string) as OptionalSessionAgentStore | undefined
        await store?.act?.('syncFiles', {}).catch(() => undefined)
        if (typeof store?.refetch === 'function') await store.refetch('file').catch(() => undefined)
        else await store?.load?.('file').catch(() => undefined)
        return
      }
    }
    const directory = members?.getSnapshot()
    const spaceId = directory?.spaceId
    const self = directory?.members?.find(entry => entry.self)
    const actorId = self?.principalId
    if (!spaceId || !actorId || (self?.role !== 'owner' && self?.role !== 'admin')) return
    const spaceApi = scope.get('remote.space' as string) as OptionalSpaceFilesRemote | undefined
    if (spaceApi?.snapshot === undefined) return
    const snap = await spaceApi.snapshot({ spaceId, actorId })
    if (!snap.ok) return
    let mountId = snap.value.mounts.find(item => item.status === 'active' && item.directoryWorkspaceId === workspaceId)?.id
    if (mountId === undefined) {
      if (!attachIfMissing || spaceApi.attachMount === undefined) return
      const attached = await spaceApi.attachMount({ spaceId, directoryWorkspaceId: workspaceId, label })
      if (!attached.ok) return
      mountId = attached.value.mount.id
    }
    if (spaceApi.setPrimaryMount !== undefined) {
      await spaceApi.setPrimaryMount({ spaceId, mountId, actorId })
    } else if (spaceApi.setMount !== undefined) {
      await spaceApi.setMount({ spaceId, mountWorkspaceId: workspaceId })
    }
    await members?.refresh?.().catch(() => undefined)
    const store = scope.get('workspaceStore' as string) as OptionalSessionAgentStore | undefined
    await store?.act?.('syncFiles', {}).catch(() => undefined)
    if (typeof store?.refetch === 'function') await store.refetch('file').catch(() => undefined)
    else await store?.load?.('file').catch(() => undefined)
  } catch (_error: unknown) {
    // Linking Space Files is best-effort and must never block opening the remote Workspace.
  }
}

function readRemoteBinding(view: unknown): RemoteEnvironmentBoundView | null {
  if (!isRecord(view)) return null
  const current = view['current']
  if (!isRecord(current)) return null
  const environmentId = readOptionalString(current, 'environmentId')
  const provider = readOptionalString(current, 'provider')
  const isolation = readOptionalString(current, 'isolation')
  const workspacePath = readOptionalString(current, 'workspacePath')
  const image = readOptionalString(current, 'image')
  const owner = current['owner']
  if (
    environmentId === undefined || provider === undefined || isolation === undefined
    || workspacePath === undefined || image === undefined || !isRecord(owner)
  ) return null
  const ownerKind = readOptionalString(owner, 'kind')
  const ownerId = readOptionalString(owner, 'id')
  if (ownerKind === undefined || ownerId === undefined || isolation === 'same-world') return null
  return { environmentId, provider, isolation, workspacePath, image, owner: { kind: ownerKind, id: ownerId } }
}

interface OptionalSessionsService {
  readonly list?: ReadableSource<{ readonly byId: Readonly<Record<string, { readonly running?: boolean } | undefined>> }>
  binding?(sessionId: SessionId): {
    readonly eventSource?: ReadableSource<{ readonly entries: readonly { readonly event: { readonly type: string } }[] }>
    readonly session: { readonly projections: { faceOf?(key: string): HostObservable<unknown> | undefined } }
  } | undefined
  scope?(sessionId: SessionId): { get(service: string): unknown } | undefined
}

/** Whether a Session has already started (running or holds at least one user turn). */
function sessionStartedFlag(scope: Context, sessionId: SessionId): HostObservable<boolean> {
  const sessions = optionalService(scope, 'sessions')
  const read = (): boolean => {
    if (sessions?.list?.getSnapshot().byId[sessionId]?.running === true) return true
    const entries = sessions?.binding?.(sessionId)?.eventSource?.getSnapshot().entries
    return entries !== undefined && entries.some(entry => entry.event.type === 'user/message')
  }
  return {
    subscribe: (listener) => {
      const offList = sessions?.list?.subscribe(listener)
      const offEvents = sessions?.binding?.(sessionId)?.eventSource?.subscribe(listener)
      return () => { offList?.(); offEvents?.() }
    },
    getSnapshot: read,
  }
}

/**
 * Observe a value read from one of a Session's projections. `read` returns a stable reference for an unchanged view.
 * @returns the observable, or undefined while the Client holds no binding of the Session.
 */
function projectionFlag<T = boolean>(
  scope: Context, sessionId: SessionId, key: string, read: (view: unknown) => T,
): HostObservable<T> | undefined {
  const face = optionalService(scope, 'sessions')?.binding?.(sessionId)?.session.projections.faceOf?.(key)
  if (face === undefined) return undefined
  return { subscribe: listener => face.subscribe(listener), getSnapshot: () => read(face.getSnapshot()) }
}

const NEVER: HostObservable<boolean> = { subscribe: () => () => {}, getSnapshot: () => false }

const NO_DONE_TURNS: readonly number[] = []
const NO_TURNS: HostObservable<readonly number[]> = { subscribe: () => () => {}, getSnapshot: () => NO_DONE_TURNS }

/** The completed computer turns the `computerEnding` view lists. */
const doneTurnsOf = (view: unknown): readonly number[] =>
  isRecord(view) && Array.isArray(view['doneTurns']) ? view['doneTurns'] as readonly number[] : NO_DONE_TURNS

/** The `workDevice` view, or `null` before the Host has sent it. */
const deviceOf = (view: unknown): ExecutionTargetKind | null =>
  view === 'host' || view === 'container' || view === 'ssh' ? view : null

const NO_STEPS: readonly ComputerStep[] = []

/** The `computerSteps` view, or no steps before the Host has sent it. */
const computerStepsOf = (view: unknown): readonly ComputerStep[] =>
  Array.isArray(view) ? view as readonly ComputerStep[] : NO_STEPS

/** Whether the `sessionActivity` view holds an unanswered approval. */
const hasOpenApproval = (view: unknown): boolean =>
  isRecord(view) && typeof view['openApprovals'] === 'number' && view['openApprovals'] > 0

/** Pending-interaction kinds of an approval: a live one, and one a stored suspended call waits on. */
const APPROVAL_KINDS: ReadonlySet<string> = new Set(['approval', 'stored-approval'])

/**
 * Whether the Session waits for an approval: one its log holds, or one the Client offers as a card, which a stored
 * suspended call has without a log record.
 */
function approvalFlag(scope: Context, sessionId: SessionId): HostObservable<boolean> {
  const logged = projectionFlag(scope, sessionId, 'sessionActivity', hasOpenApproval)
  const offered = optionalService(scope, 'uiSession')?.sessionStatus
  return {
    subscribe: (listener) => {
      const off = [logged?.subscribe(listener), offered?.subscribe(listener)]
      return () => { for (const dispose of off) dispose?.() }
    },
    getSnapshot: () => logged?.getSnapshot() === true
      || APPROVAL_KINDS.has(offered?.getSnapshot().get(sessionId)?.pendingInteraction?.kind ?? ''),
  }
}

/** Cancel the Session's running turn through its Conversation scope. */
function cancelTurn(scope: Context, sessionId: SessionId): void {
  const conversation = optionalService(scope, 'sessions')?.scope?.(sessionId)?.get('conversation')
  if (typeof conversation !== 'object' || conversation === null || !('cancel' in conversation)) return
  const { cancel } = conversation
  if (typeof cancel !== 'function') return
  void Promise.resolve(Reflect.apply(cancel, conversation, [])).catch((_error: unknown) => {
    // The Conversation reports a failed cancellation in its own state.
  })
}

interface ReadableSource<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface WorkspaceCatalog {
  readonly phase: string
  readonly items: readonly unknown[]
  readonly archivedSessionIds: readonly SessionId[]
}

/**
 * Open what a computer address names: an existing computer Session, or a new Session when there is none, with the
 * Environment tab on its computer. Waits for the Session and Workspace catalogs.
 * @returns a disposer that abandons a wait still pending.
 */
function openComputerAddress(scope: Context, opener: EnvironmentViewOpener, kind: string | undefined): () => void {
  const named = placeOfAddress(kind)
  const surfaceOf = (place: string | undefined): ViewSurface => place === 'mine' || place === 'own' ? 'desktop' : 'browser'
  const sessions = (scope.get('sessions' as string) as { list?: ReadableSource<ComputerSessionList> } | undefined)?.list
  const workspaces = (scope.get('workspaces' as string) as { list?: ReadableSource<WorkspaceCatalog> } | undefined)?.list
  if (sessions === undefined || workspaces === undefined) {
    void opener.open({ surface: surfaceOf(named) })
    return () => {}
  }
  const offs: (() => void)[] = []
  let done = false
  const stop = (): void => {
    done = true
    for (const off of offs.splice(0)) off()
  }
  const attempt = (): void => {
    const list = sessions.getSnapshot()
    const catalog = workspaces.getSnapshot()
    if (done || list.phase !== 'ready' || catalog.phase !== 'ready') return
    stop()
    const statuses = (scope.get('uiSession' as string) as { sessionStatus?: ReadableSource<ComputerSessionStatuses> } | undefined)
      ?.sessionStatus?.getSnapshot() ?? new Map()
    const scoped = scope.uiWorkspace.spaceScope.filterSessions(list as never, catalog.items as never) as ComputerSessionList
    const found = pickComputerSession(scoped, statuses, new Set(catalog.archivedSessionIds), named)
    if (found !== undefined) {
      scope.uiWorkspace.openSession(found.sessionId)
      // A narrow window keeps the conversation, as the Dock's own first opening does.
      if (globalThis.innerWidth < AUTO_DOCK_MIN_WIDTH) return
      void opener.open({ surface: surfaceOf(found.place), sessionId: found.sessionId })
      return
    }
    const surface = surfaceOf(named)
    if (scope.uiWorkspace.newSessionTarget.getSnapshot() === undefined) {
      void opener.open({ surface })
      return
    }
    scope.uiWorkspace.startSession(undefined, { onPrepared: (sessionId) => { void opener.open({ surface, sessionId }) } })
  }
  offs.push(sessions.subscribe(attempt), workspaces.subscribe(attempt))
  attempt()
  return stop
}

function optionalService<K extends keyof OptionalServices>(scope: Context, name: K): OptionalServices[K] | undefined {
  const candidate: unknown = (scope as { get(service: string): unknown }).get(name)
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Step frame focus payload delivered by CUA tool rows into the Computer Dock. */
export interface ComputerDockFocusFramePayload {
  /** Optional owning Session identifier. */
  readonly sessionId?: string | undefined
  /** Originating tool call identifier. */
  readonly callId: string
  /** Surface kind recorded on the step (`'browser'` or `'computer'`). */
  readonly surface: 'browser' | 'computer'
  /** Action method recorded on the step. */
  readonly method: string
  /** Optional durable frame attachment identifier. */
  readonly frameAttachmentId?: string | undefined
  /** Optional target application name. */
  readonly targetApp?: string | undefined
  /** Optional target element label. */
  readonly targetLabel?: string | undefined
  /** Optional capture timestamp in epoch milliseconds. */
  readonly timestamp?: number | undefined
  /** Positions recorded on the screenshot, when the step has any. */
  readonly marks?: readonly RecordedStepMark[] | undefined
}

/** Return-to-live payload delivered by CUA tool rows into the Computer Dock. */
export interface ComputerDockBackToLivePayload {
  /** Optional owning Session identifier. */
  readonly sessionId?: string | undefined
  /** Optional originating tool call identifier. */
  readonly callId?: string | undefined
}

/** Client service bridging all full-screen entry points (`Use my screen`, composer, palette, approval takeover, settings). */
export interface ScreenSessionEntryService {
  /** Whether full-screen desktop control is available in this runtime. */
  readonly available: boolean
  /** Reactive indicator of whether a full-screen session is currently active. */
  readonly active: ObservableSnapshot<boolean>
  /**
   * Open the full-screen bar or focus an active screen session.
   * @param options - entry source and optional Session id.
   * @returns resolves once the launch request is dispatched.
   */
  open(options?: { readonly source?: string; readonly sessionId?: string }): Promise<void>
  /**
   * Pause the agent for human takeover from either an approval card or chat notice.
   * @param arg - Session id string or structured options object.
   * @returns resolves once the pause or takeover request settles.
   */
  pauseForTakeover(arg?: string | { readonly source?: string; readonly sessionId?: string }): Promise<void>
  /**
   * Hand control back to the agent after a takeover.
   * @param arg - Session id string or structured options object.
   * @returns resolves once the hand-back request settles.
   */
  handBack(arg?: string | { readonly sessionId?: string; readonly takeoverId?: string }): Promise<void>
  /**
   * Pin or clear paused state for a Session.
   * @param arg - Session id string or structured options object containing `pinned`.
   * @param pinnedArg - pinned flag when `arg` is a Session id string.
   * @returns resolves once the pause state update settles.
   */
  setStayPaused(
    arg: string | { readonly sessionId?: string; readonly takeoverId?: string; readonly pinned: boolean },
    pinnedArg?: boolean,
  ): Promise<void>
}

/** Client service allowing CUA conversation step cards to focus recorded frames inside the Computer Dock. */
export interface ComputerDockNavigationService {
  /**
   * Focus one recorded step frame inside the Computer Dock.
   * @param detail - step metadata and optional durable frame attachment id.
   */
  focusFrame(detail: ComputerDockFocusFramePayload): void
  /**
   * Clear step frame inspection and return the Computer Dock to its live surface.
   * @param detail - optional Session and call identifiers.
   */
  backToLive(detail?: ComputerDockBackToLivePayload): void
}

/**
 * Read the step marks whose coordinates are pixels of the step's screenshot. A `target` box with a size comes from
 * the accessibility tree, in window coordinates, and is left out.
 */
function readPictureMarks(value: unknown): RecordedStepMark[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown): RecordedStepMark[] => {
    if (!isRecord(item) || !isRecord(item['bounds'])) return []
    const { x, y, w, h } = item['bounds']
    if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') return []
    const kind = item['kind'] === 'annotate' || item['kind'] === 'drag' ? item['kind']
      : item['kind'] === 'target' && w === 0 && h === 0 ? 'point' : undefined
    if (kind === undefined) return []
    return [{ kind, x, y, w, h, ...(typeof item['n'] === 'number' ? { n: item['n'] } : {}) }]
  })
}

/** Command that opens the desktop; the add-tool menu looks its keys up by this id. */
const DESKTOP_COMMAND_ID = 'pane.open.environment'

/** Tab kind opened by the Overview popover and by approval cards. */
export const ENVIRONMENT_KIND = 'environment'

/** Implementation identity and keyed slot key of the tab. */
export const ENVIRONMENT_ID = '@moonweaveai/orsus-experimental-client-ui-environment-view'

/** Services required to mount the Remote and the tab. */
export const inject = ['remote', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace']

/** Client service that opens the Environment tab. */
export interface EnvironmentViewOpener {
  /**
   * Give the resident a local computer and show its desktop after the Session binds to it.
   * @param sessionId - the resident's main Session.
   * @param residentId - the resident selected by the member.
   * @returns a refusal message, or undefined after opening the verified desktop.
   */
  openAgentComputer(sessionId: SessionId, residentId: string): Promise<string | undefined>
  /**
   * Open one surface of an agent's own computer beside the current page, from anywhere the agent is shown. The agent's
   * main Session is opened or resumed, and it is given a computer when it has none.
   * @param residentId - the agent.
   * @param surface - what the computer shows first.
   * @returns a refusal message, or undefined after the request.
   */
  openResidentComputer(residentId: string, surface: ComputerSurface): Promise<string | undefined>
  /**
   * Open the Environment tab in a Session, creating one when none is in view.
   * @param options - `surface` selects the surface the tab shows first; `sessionId` names the Session to open the tab in,
   *   instead of the one in view.
   * @returns resolves once the tab is requested.
   */
  open(options?: { readonly surface?: ViewSurface; readonly sessionId?: SessionId }): Promise<void>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Opens the Environment tab. */
    environmentViewTab: EnvironmentViewOpener
    /** Connects full-screen control and session-specific takeover actions. */
    screenSessionEntry: ScreenSessionEntryService
    /** Lets CUA conversation step cards inspect recorded frames inside the Computer Dock. */
    computerDock: ComputerDockNavigationService
  }
}

/** What a person can open on an agent's computer. */
export type ComputerSurface = 'desktop' | 'browser' | 'terminal' | 'files'

/** The `remote.residentProfile` call that opens an agent's main Session. */
interface ResidentThreads {
  openThread(request: { readonly residentId: string }): Promise<
    { readonly ok: true; readonly value: { readonly sessionId: SessionId } }
    | { readonly ok: false; readonly error: { readonly message: string } }>
}

/**
 * Mount the Remote, register the tab, and publish the opener service.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated Remote definitions of the Host controller.
 * @returns disposer withdrawing the tab before the Remote.
 */
export async function mountEnvironmentView(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.environmentView', ...inject.slice(1)], (scope) => {
    const t = scope.locale.bind(NS)
    let surface: ViewSurface = 'browser'
    // Giving or removing an Agent computer changes the charter as the signed-in member first.
    const remote = withMemberComputer(
      scope.remote.environmentView,
      () => scope.get('workspaceStore' as string) as MemberWorkspace | undefined,
      key => t(key),
    )
    const models = new Map<SessionId, EnvironmentViewModel>()
    const sshModalOpen = createSnapshotStore(false)
    const getOrCreateModel = (sessionId: SessionId): EnvironmentViewModel => {
      let model = models.get(sessionId)
      if (model === undefined) {
        model = new EnvironmentViewModel(sessionId, remote, surface, (next) => { surface = next })
        models.set(sessionId, model)
      }
      return model
    }
    scope.effect(() => () => { for (const model of models.values()) model.dispose(); models.clear() }, 'environment-view: models')
    scope.effect(() => scope.locale.register(NS, { en, zh }), 'environment-view: copy')
    // The tab chip and its close control are named after what the person last asked this page to show.
    let asked: ViewSurface = 'browser'
    const request = (sessionId: SessionId, requestedKind: string): void => {
      asked = requestedKind === ENVIRONMENT_KIND ? 'desktop' : 'browser'
      if (asked === 'desktop') getOrCreateModel(sessionId).showDesktop()
      else getOrCreateModel(sessionId).selectOnOpen('browser')
    }
    scope.effect(() => scope.sidebarRightTabs.register({
      id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin', onRequest: request,
      title: () => t(asked === 'desktop' ? 'tab.desktop' : 'surface.browser'),
      guide: [{
        id: 'desktop', commandId: DESKTOP_COMMAND_ID as NonNullable<SidebarRightGuideEntry['commandId']>, order: 1, title: () => t('tab.desktop'),
        icon: IconMonitorOutlineRegular,
      }],
    }), 'environment-view: type')
    // The add-tool menu shows these keys beside the entry, as it does for the other tools.
    scope.inject(['shortcuts' as never], (shortcutScope) => {
      const shortcuts = shortcutScope.get('shortcuts' as string) as ShortcutsServiceLike
      const binding = { code: 'Digit8', modifiers: ['primary', 'alt'] as const }
      shortcutScope.effect(() => shortcuts.register({
        id: DESKTOP_COMMAND_ID, label: () => t('tab.desktop'), aliases: ['desktop', 'computer'],
        defaults: { 'desktop:macos': binding, 'desktop:windows': binding, 'desktop:linux': binding,
          'web:macos': binding, 'web:windows': binding },
        regions: ['page', 'editable', 'terminal'], modals: [],
        resolve: () => {
          const sessionId = scope.sidebarRight.mounted.getSnapshot()
          return sessionId === undefined ? { status: 'pass' } : { status: 'handled', run: () => {
            request(sessionId, ENVIRONMENT_KIND)
            scope.sidebarRight.openTab(ENVIRONMENT_KIND)
          } }
        },
      }), 'environment-view: desktop shortcut')
    })
    const setup = new AbortController()
    scope.effect(() => () => { setup.abort() }, 'environment-view: computer setup')
    const opener: EnvironmentViewOpener = {
      openAgentComputer: async (sessionId, residentId) => {
        const { signal } = setup
        const cancelled = (): boolean => signal.aborted
        const missing = t('lifecycle.computerMissing')
        if (!remote.listDesks || !remote.deskLifecycle || !remote.switchTarget) return t('computer.member.unavailable')
        const listed = await remote.listDesks(sessionId, signal)
        if (!listed.ok) return listed.error.message
        if (cancelled()) return missing
        let snapshot = listed.value
        const assigned = snapshot.desks.find(desk => desk.place === 'own' && desk.residentId === residentId)
        if (assigned && assigned.provider !== 'docker' && assigned.provider !== 'apple-container') return missing
        if (!assigned?.environmentId) {
          if (!assigned && !snapshot.agentsWithoutComputer.some(agent => agent.residentId === residentId)) return missing
          // A local charter without a registry record still holds the approved image and resources.
          const service = assigned ? scope.remote.environmentView : remote
          if (!service.deskLifecycle) return missing
          try {
            const result = await service.deskLifecycle(sessionId, {
              action: 'give', source: 'local-docker', residentId, sizePreset: assigned?.sizePreset ?? snapshot.newComputer.sizePreset,
            }, signal)
            if (!result.ok) return result.error.message
            snapshot = result.value
          } catch (error) {
            return error instanceof Error ? error.message : t('computer.member.refused')
          }
        }
        const computer = snapshot.desks.find(desk => desk.place === 'own' && desk.residentId === residentId)
        if (cancelled() || !computer?.environmentId || (computer.provider !== 'docker' && computer.provider !== 'apple-container')) return missing
        const bound = await remote.switchTarget(sessionId, computer.environmentId, signal)
        if (!bound.ok) return bound.error.message
        if (cancelled() || bound.value.activeTargetId !== computer.environmentId) return missing
        models.get(sessionId)?.reload()
        await opener.open({ sessionId, surface: 'desktop' })
        return undefined
      },
      openResidentComputer: async (residentId, surface) => {
        const profiles = scope.get('remote.residentProfile' as string) as ResidentThreads | undefined
        if (profiles === undefined) return t('computer.member.unavailable')
        const thread = await profiles.openThread({ residentId })
        if (!thread.ok) return thread.error.message
        const { sessionId } = thread.value
        const refused = await opener.openAgentComputer(sessionId, residentId)
        if (refused !== undefined || surface === 'desktop') return refused
        if (surface === 'browser') await opener.open({ sessionId, surface })
        else scope.sidebarRight.openSessionTab(sessionId, surface)
        return undefined
      },
      open: async (options) => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        const sessionId = options?.sessionId ?? mounted ?? await scope.sidebarRight.resolveOrCreateSession()
        if (options?.surface !== undefined) {
          surface = options.surface
          models.get(sessionId)?.selectOnOpen(options.surface)
        }
        if (options?.sessionId === undefined && mounted !== undefined) {
          scope.sidebarRight.openTab(ENVIRONMENT_KIND)
          return
        }
        scope.sidebarRight.openSessionTab(sessionId, ENVIRONMENT_KIND)
      },
    }

    const desktopCarrier = readDesktopScreenCarrier()
    const screenActiveStore = createSnapshotStore(false)
    scope.effect(() => {
      let live = true
      const cleanups: Array<() => void> = []
      if (desktopCarrier.bridge?.subscribe !== undefined) {
        cleanups.push(desktopCarrier.bridge.subscribe((next) => {
          if (!live) return
          screenActiveStore.set(next.active)
          if (typeof next.openSessionId === 'string' && next.openSessionId.trim()) {
            scope.uiWorkspace.openSession(next.openSessionId as SessionId)
          }
        }))
      }
      if (desktopCarrier.bridge?.isActive !== undefined) {
        void Promise.resolve(desktopCarrier.bridge.isActive()).then((active) => {
          if (live) screenActiveStore.set(active)
        }).catch(() => undefined)
      }
      if (typeof globalThis.addEventListener === 'function') {
        const onState = (event: Event): void => {
          if (!live) return
          const detail: unknown = Reflect.get(event, 'detail')
          if (!isRecord(detail)) return
          if (typeof detail['active'] === 'boolean') screenActiveStore.set(detail['active'])
        }
        globalThis.addEventListener(SCREEN_SESSION_STATE_EVENT, onState)
        cleanups.push(() => { globalThis.removeEventListener(SCREEN_SESSION_STATE_EVENT, onState) })
      }
      return () => {
        live = false
        for (const dispose of cleanups.reverse()) dispose()
      }
    }, 'environment-view: screen active sync')

    const resolveTargetSessionId = async (explicit?: string): Promise<SessionId> => {
      if (explicit !== undefined && explicit !== '') return explicit as SessionId
      return scope.sidebarRight.mounted.getSnapshot() ?? await scope.sidebarRight.resolveOrCreateSession()
    }

    /** Callers of these entry points show no error of their own, so a failure opens the view and says so there. */
    const setPausedOrReport = async (
      sessionId: SessionId, paused: boolean, notice: 'takeover-failed' | 'pause-failed',
    ): Promise<boolean> => {
      if (remote.setPaused === undefined) return true
      const done = await remote.setPaused(sessionId, paused, new AbortController().signal)
        .then(result => result.ok, () => false)
      if (done) return true
      getOrCreateModel(sessionId).reportPauseFailure(notice)
      await opener.open({ sessionId, surface: 'desktop' })
      return false
    }

    const screenSessionEntry: ScreenSessionEntryService = {
      available: typeof desktopCarrier.bridge?.open === 'function',
      active: screenActiveStore,
      open: async (options) => {
        if (typeof desktopCarrier.bridge?.open === 'function') {
          const outcome: unknown = await Promise.resolve(desktopCarrier.bridge.open({
            ...(options?.source === undefined ? {} : { source: options.source }),
            ...(options?.sessionId === undefined ? {} : { sessionId: options.sessionId }),
          }))
          if (isRecord(outcome) && outcome['opened'] === false) {
            const msg = typeof outcome['message'] === 'string' && outcome['message'] !== ''
              ? outcome['message']
              : t('dockSize.fullScreenUnavailable')
            throw new Error(msg)
          }
          return
        }
        if (remote.openFullScreen !== undefined) {
          const sessionId = await resolveTargetSessionId(options?.sessionId)
          const res = await remote.openFullScreen(sessionId, new AbortController().signal)
          if (!res.ok) {
            throw new Error(res.error.message || t('dockSize.fullScreenUnavailable'))
          }
          if (!res.value.opened) {
            const msg = res.value.errorCode === 'SCREEN_SESSION_DISABLED'
              ? t('dock.fullScreenOff')
              : (res.value.message || t('dockSize.fullScreenUnavailable'))
            throw new Error(msg)
          }
          return
        }
        throw new Error(t('dockSize.fullScreenUnavailable'))
      },
      pauseForTakeover: async (arg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg?.sessionId
        const sessionId = await resolveTargetSessionId(explicitSession)
        const existing = models.get(sessionId)
        if (existing !== undefined && existing.state.getSnapshot().connection === 'live') {
          await existing.takeOver()
          return
        }
        await setPausedOrReport(sessionId, true, 'takeover-failed')
      },
      handBack: async (arg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg?.sessionId
        const sessionId = await resolveTargetSessionId(explicitSession)
        const existing = models.get(sessionId)
        if (existing !== undefined && existing.state.getSnapshot().takeover !== null) {
          await existing.giveBack()
          // The view shows why; the caller keeps its take-over strip.
          if (existing.state.getSnapshot().takeover !== null) throw new Error(t('dock.handBackFailed'))
        }
        if (!await setPausedOrReport(sessionId, false, 'pause-failed')) throw new Error(t('dock.handBackFailed'))
      },
      setStayPaused: async (arg, pinnedArg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg.sessionId
        const pinned = typeof arg === 'string' ? (pinnedArg ?? true) : arg.pinned
        const sessionId = await resolveTargetSessionId(explicitSession)
        await setPausedOrReport(sessionId, pinned, 'pause-failed')
      },
    }

    const applyDockWidth = (expanded: boolean): void => {
      const layout = optionalService(scope, 'layout')
      if (typeof layout?.setRightbarWidth !== 'function') return
      const width = expanded && typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.7) : null
      layout.setRightbarWidth(width)
    }

    const computerDock: ComputerDockNavigationService = {
      focusFrame: (detail) => {
        void (async () => {
          const sessionId = await resolveTargetSessionId(detail.sessionId)
          const model = getOrCreateModel(sessionId)
          if (model.state.getSnapshot().dockSize === 'chip') {
            model.setDockSize('docked')
            applyDockWidth(false)
          }
          const captionParts = [detail.method, detail.targetApp, detail.targetLabel].filter(
            (part): part is string => part !== undefined && part !== '',
          )
          model.focusStepFrame({
            callId: detail.callId,
            surface: detail.surface,
            method: detail.method,
            caption: captionParts.length > 0 ? captionParts.join(' · ') : detail.method,
            ...(detail.frameAttachmentId === undefined ? {} : { frameAttachmentId: detail.frameAttachmentId }),
            ...(detail.targetApp === undefined ? {} : { targetApp: detail.targetApp }),
            ...(detail.targetLabel === undefined ? {} : { targetLabel: detail.targetLabel }),
            ...(detail.timestamp === undefined ? {} : { timestamp: detail.timestamp }),
            ...(detail.marks === undefined ? {} : { marks: detail.marks }),
          })
          await opener.open({
            sessionId,
            surface: detail.surface === 'browser' ? 'browser' : 'desktop',
          })
          if (detail.frameAttachmentId !== undefined) {
            const conversation = optionalService(scope, 'uiConversation')
            if (typeof conversation?.imageUrl === 'function') {
              const url = await conversation.imageUrl(sessionId, {
                attachmentId: detail.frameAttachmentId,
                mediaType: 'image/png',
                bytes: 1,
                width: 1,
                height: 1,
              }).catch(() => undefined)
              if (url !== undefined) model.setFocusedStepFrameImage(detail.callId, url)
            }
          }
        })()
      },
      backToLive: (detail) => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        const sessionId = (detail?.sessionId !== undefined && detail.sessionId !== ''
          ? detail.sessionId as SessionId
          : mounted)
        if (sessionId === undefined) return
        models.get(sessionId)?.clearFocusedStepFrame()
      },
    }

    scope.effect(() => {
      if (typeof globalThis.addEventListener !== 'function') return () => {}
      const onFocus = (event: Event): void => {
        const detail: unknown = Reflect.get(event, 'detail')
        if (!isRecord(detail)) return
        const callId = readOptionalString(detail, 'callId')
        const method = readOptionalString(detail, 'method')
        const rawSurface = detail['surface']
        if (callId === undefined || method === undefined || (rawSurface !== 'browser' && rawSurface !== 'computer')) return
        const sessionId = readOptionalString(detail, 'sessionId')
        const frameAttachmentId = readOptionalString(detail, 'frameAttachmentId')
        const targetApp = readOptionalString(detail, 'targetApp')
        const targetLabel = readOptionalString(detail, 'targetLabel')
        const timestamp = typeof detail['timestamp'] === 'number' ? detail['timestamp'] : undefined
        const marks = readPictureMarks(detail['marks'])
        computerDock.focusFrame({
          callId,
          surface: rawSurface,
          method,
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
          ...(targetApp === undefined ? {} : { targetApp }),
          ...(targetLabel === undefined ? {} : { targetLabel }),
          ...(timestamp === undefined ? {} : { timestamp }),
          ...(marks.length === 0 ? {} : { marks }),
        })
      }
      const onBackToLive = (event: Event): void => {
        const detail: unknown = Reflect.get(event, 'detail')
        if (!isRecord(detail)) {
          computerDock.backToLive()
          return
        }
        const sessionId = readOptionalString(detail, 'sessionId')
        const callId = readOptionalString(detail, 'callId')
        computerDock.backToLive({
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(callId === undefined ? {} : { callId }),
        })
      }
      globalThis.addEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocus)
      globalThis.addEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackToLive)
      return () => {
        globalThis.removeEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocus)
        globalThis.removeEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackToLive)
      }
    }, 'environment-view: computer-dock dom bridge')
    type PickerInjected = Omit<EnvironmentTargetPillInjected, 'hooks' | 'setSshModalOpen'> & Pick<EnvironmentTabInjected, 'hooks'>
    const injectPicker = (sessionId: SessionId): PickerInjected => {
      const model = getOrCreateModel(sessionId)
      return {
        model,
        sshProfiles: resolveSshProfilesRemote(scope),
        onOpenWorkstation: () => {
          if (model.state.getSnapshot().dockSize === 'chip') model.setDockSize('docked')
          void opener.open({ sessionId, surface: 'desktop' })
        },
        onOpenBrowser: () => { void opener.open({ sessionId, surface: 'browser' }) },
        operatesBrowserTab: projectionFlag(scope, sessionId, 'computerUse', place => place === 'tab'),
        recordedDevice: projectionFlag(scope, sessionId, 'workDevice', deviceOf),
        hooks: { view: model.state },
      }
    }
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title', key: ENVIRONMENT_ID, locale: NS, inject: injectPicker,
    }, EnvironmentTitle)), 'environment-view: title')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: ENVIRONMENT_ID, locale: NS,
      inject: (sessionId): EnvironmentTabInjected => {
        const model = getOrCreateModel(sessionId)
        return {
          model,
          hooks: { view: model.state },
          pendingApproval: approvalFlag(scope, sessionId),
          operatesThisComputer: projectionFlag(scope, sessionId, 'computerUse', place => place === 'mine'),
          finishedTask: projectionFlag(scope, sessionId, 'computerEnding', view => isRecord(view) && view['ending'] === 'done'),
          stoppedTask: projectionFlag(scope, sessionId, 'computerEnding', view => isRecord(view) && view['ending'] === 'stopped'),
          computerSteps: projectionFlag(scope, sessionId, 'computerSteps', computerStepsOf),
          sshProfiles: resolveSshProfilesRemote(scope),
          onSetDockExpanded: applyDockWidth,
          onOpenTerminal: () => { scope.sidebarRight.openSessionTab(sessionId, 'terminal') },
          onStopTask: () => { cancelTurn(scope, sessionId) },
          onClose: () => {
            applyDockWidth(false)
            const sr = scope.sidebarRight as {
              tabsIn?: (id: SessionId) => readonly { readonly id: string; readonly kind: string }[]
              closeIn?: (id: SessionId, tabId: never) => void
              isExpanded?: () => boolean
              toggleExpanded?: () => void
            }
            const envTabs = typeof sr.tabsIn === 'function'
              ? sr.tabsIn(sessionId).filter(tab => tab.kind === ENVIRONMENT_KIND)
              : []
            if (envTabs.length > 0 && typeof sr.closeIn === 'function') {
              for (const tab of envTabs) sr.closeIn(sessionId, tab.id as never)
              return
            }
            if (typeof sr.isExpanded === 'function' && sr.isExpanded() && typeof sr.toggleExpanded === 'function') {
              sr.toggleExpanded()
            }
          },
        }
      },
    }, EnvironmentTab)), 'environment-view: body')
    scope.effect(() => {
      const dynamicSlots = scope.slots as {
        inject(key: never, callback: () => () => void): () => void
        register(options: never, component: typeof EnvironmentTargetPill): () => void
      }
      const readWorkbenchRemoteBinding = async (
        sessionId: SessionId,
        targetId: string,
      ): Promise<RemoteEnvironmentBoundView | null> => {
        try {
          const response = await fetch(`/api/workbench.environment?sessionId=${encodeURIComponent(sessionId)}`, {
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
          })
          if (!response.ok) return null
          const body: unknown = await response.json()
          if (!isRecord(body) || body['ok'] !== true || !isRecord(body['environment'])) return null
          const env = body['environment']
          const environmentId = readOptionalString(env, 'environmentId')
          const provider = readOptionalString(env, 'provider')
          const workspacePath = readOptionalString(env, 'workspacePath')
          if (environmentId === undefined || provider === undefined || workspacePath === undefined || provider === 'host') {
            return null
          }
          const alias = targetId.startsWith('ssh:') ? targetId.slice(4) : ''
          return {
            environmentId,
            provider,
            isolation: provider === 'ssh' ? 'remote' : 'container',
            workspacePath,
            image: provider === 'ssh' && alias !== '' ? `ssh/${alias}@remote` : provider,
            owner: { kind: provider === 'ssh' ? 'ssh-profile' : 'resident', id: alias || environmentId },
          }
        } catch (_error: unknown) {
          return null
        }
      }
      const waitForRemoteBinding = async (
        sessionId: SessionId,
        targetId: string,
        timeoutMs = 5000,
      ): Promise<RemoteEnvironmentBoundView | null> => {
        const face = optionalService(scope, 'sessions')?.binding?.(sessionId)?.session.projections.faceOf?.('environmentBinding')
        if (face !== undefined) {
          const immediate = readRemoteBinding(face.getSnapshot())
          if (immediate !== null && matchesTargetId(immediate, targetId)) return immediate
          const projected = await new Promise<RemoteEnvironmentBoundView | null>((resolve) => {
            let settled = false
            const finish = (value: RemoteEnvironmentBoundView | null): void => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              clearInterval(poll)
              unsubscribe()
              resolve(value)
            }
            const check = (): void => {
              const next = readRemoteBinding(face.getSnapshot())
              if (next !== null && matchesTargetId(next, targetId)) finish(next)
            }
            const unsubscribe = face.subscribe(check)
            const poll = setInterval(check, 100)
            const timer = setTimeout(() => { finish(readRemoteBinding(face.getSnapshot())) }, Math.min(timeoutMs, 2000))
            check()
          })
          if (projected !== null && matchesTargetId(projected, targetId)) return projected
        }
        return await readWorkbenchRemoteBinding(sessionId, targetId)
      }
      const openWorkspaceKeepingAgent = async (
        sessionId: SessionId,
        workspaceId: string,
        remoteBind?: { readonly targetId: string; readonly workspacePath: string },
      ): Promise<void> => {
        const uiWorkspace = scope.get('uiWorkspace' as string) as OptionalUiWorkspaceOpener | undefined
        if (typeof uiWorkspace?.openWorkspace !== 'function') return
        const store = scope.get('workspaceStore' as string) as OptionalSessionAgentStore | undefined
        await store?.load?.('session').catch(() => undefined)
        const agent = store?.all?.('session').find(row => row.sessionId === sessionId || row.id === sessionId)?.agent
        let openedSessionId: SessionId | undefined
        await uiWorkspace.openWorkspace(workspaceId, (nextId) => {
          openedSessionId = nextId
        })
        if (store?.act !== undefined && agent !== undefined && openedSessionId !== undefined && openedSessionId !== sessionId) {
          await store.act('bindSessionAgent', { sessionId: openedSessionId, agent }).catch(() => undefined)
        }
        if (remoteBind !== undefined && openedSessionId !== undefined && openedSessionId !== sessionId) {
          const envRemote = scope.remote.environmentView as {
            readonly selectTargetDirectory?: (id: SessionId, target: string, path: string, signal: AbortSignal) => Promise<unknown>
            readonly switchTarget?: (id: SessionId, target: string, signal: AbortSignal) => Promise<unknown>
          }
          const signal = new AbortController().signal
          if (typeof envRemote.selectTargetDirectory === 'function') {
            await envRemote
              .selectTargetDirectory(openedSessionId, remoteBind.targetId, remoteBind.workspacePath, signal)
              .catch(() => undefined)
          } else if (typeof envRemote.switchTarget === 'function') {
            await envRemote.switchTarget(openedSessionId, remoteBind.targetId, signal).catch(() => undefined)
          }
        }
      }
      const injectTargetPill = (sessionId: SessionId): EnvironmentTargetPillInjected => ({
        ...injectPicker(sessionId),
        sessionStarted: sessionStartedFlag(scope, sessionId),
        setSshModalOpen: (next: boolean) => { sshModalOpen.set(next) },
        onTargetActivated: async (targetId: string) => {
          if (sessionStartedFlag(scope, sessionId).getSnapshot()) return
          try {
            const workspaces = scope.get('workspaces' as string) as OptionalWorkspacesService | undefined
            const uiWorkspace = scope.get('uiWorkspace' as string) as OptionalUiWorkspaceOpener | undefined
            if (targetId === 'host') {
              const items = workspaces?.list?.getSnapshot().items ?? []
              const currentWs = items.find(item => item.sessionIds.includes(sessionId))
              if (currentWs?.location !== undefined && currentWs.location.kind !== 'host') {
                const defaultId = uiWorkspace?.spaceScope?.getSnapshot().defaultWorkspaceId
                const hostWs = (defaultId != null ? items.find(item => item.workspaceId === defaultId && (item.location === undefined || item.location.kind === 'host')) : undefined)
                  ?? items.find(item => item.location === undefined || item.location.kind === 'host')
                if (hostWs !== undefined) {
                  await openWorkspaceKeepingAgent(sessionId, hostWs.workspaceId)
                  await linkWorkspaceToSpaceFiles(scope, hostWs.workspaceId, null, false)
                }
              }
              return
            }
            const binding = await waitForRemoteBinding(sessionId, targetId)
            if (binding === null || binding.isolation === 'same-world' || binding.workspacePath === '') return
            if (typeof workspaces?.create !== 'function' || typeof uiWorkspace?.openWorkspace !== 'function') return
            const location = binding.provider === 'ssh'
              ? (() => {
                const imageMatch = /^ssh\/([^@]+)/.exec(binding.image)
                const alias = imageMatch?.[1] ?? (targetId.startsWith('ssh:') ? targetId.slice(4) : targetId)
                const profileId = binding.owner.kind === 'ssh-profile' ? binding.owner.id : alias
                return { kind: 'ssh' as const, profileId, hostLabel: alias }
              })()
              : (() => {
                const deskLabel = getOrCreateModel(sessionId).state.getSnapshot().desks?.desks
                  .find(desk => desk.environmentId === binding.environmentId)?.label
                return {
                  kind: 'environment' as const,
                  environmentId: binding.environmentId,
                  ...(deskLabel !== undefined && deskLabel !== '' ? { label: deskLabel } : {}),
                }
              })()
            const created = await workspaces.create({ path: binding.workspacePath, location })
            const folderTail = binding.workspacePath.split('/').filter(Boolean).at(-1) ?? binding.workspacePath
            const mountLabel = location.kind === 'ssh'
              ? `${location.hostLabel ?? location.profileId}:${folderTail}`
              : `${location.label ?? folderTail}`
            await linkWorkspaceToSpaceFiles(scope, created.workspaceId, mountLabel, true)
            if (created.sessionIds.includes(sessionId)) return
            const bindTargetId = location.kind === 'ssh'
              ? `ssh:${location.hostLabel ?? location.profileId}`
              : location.environmentId
            await openWorkspaceKeepingAgent(sessionId, created.workspaceId, {
              targetId: bindTargetId,
              workspacePath: binding.workspacePath,
            })
          } catch (error: unknown) {
            scope.logger.debug(`Remote workspace activation skipped for '${sessionId}': ${String(error)}`)
          }
        },
        hooks: { view: getOrCreateModel(sessionId).state, sshModalOpen },
      })
      const offDevice = dynamicSlots.inject('conversation.composer.location' as never, () => dynamicSlots.register({
        name: 'conversation.composer.location',
        id: 'environment-target-pill',
        order: 0,
        locale: NS,
        inject: injectTargetPill,
      } as never, EnvironmentTargetPill))
      const offSignIn = dynamicSlots.inject('conversation.input.dock' as never, () => dynamicSlots.register({
        name: 'conversation.input.dock',
        id: 'environment-sign-in',
        order: -25,
        locale: NS,
        inject: (sessionId: SessionId): SignInHandoffBannerInjected => {
          const model = getOrCreateModel(sessionId)
          return {
            onOpenTab: () => { void opener.open({ sessionId, surface: 'browser' }) },
            onHandBack: () => model.handBackBrowserTabSignIn(),
            onStopTask: () => { cancelTurn(scope, sessionId) },
            hooks: {
              view: model.state,
              loggedSignIn: projectionFlag(scope, sessionId, 'computerSignIn', view => view === true) ?? NEVER,
            },
          }
        },
      } as never, SignInHandoffBanner as never))
      const offHeaderChip = dynamicSlots.inject('conversation.session.header.actions' as never, () => dynamicSlots.register({
        name: 'conversation.session.header.actions',
        id: 'computer-dock-header-chip',
        order: -8,
        locale: NS,
        inject: (sessionId: SessionId): ComputerDockHeaderChipInjected => {
          const model = getOrCreateModel(sessionId)
          return {
            model,
            // Once per Session, so a panel the member closed stays closed; a narrow window keeps the conversation.
            onComputerSession: (surface) => {
              const key = `${ENVIRONMENT_ID}.shown.${sessionId}`
              if (globalThis.innerWidth < AUTO_DOCK_MIN_WIDTH || globalThis.localStorage.getItem(key) !== null) return
              globalThis.localStorage.setItem(key, '1')
              void opener.open({ sessionId, surface })
            },
            onOpenDock: () => {
              model.setDockSize('docked')
              applyDockWidth(false)
              void opener.open({ sessionId })
            },
            hooks: {
              view: model.state,
              operatesTab: projectionFlag(scope, sessionId, 'computerUse', place => place === 'tab') ?? NEVER,
              operatesDesktop: projectionFlag(scope, sessionId, 'computerUse', place => place === 'mine' || place === 'own') ?? NEVER,
            },
          }
        },
      } as never, ComputerDockHeaderChip as never))
      const offSettings = dynamicSlots.inject('settings.section' as never, () => dynamicSlots.register({
        name: 'settings.section',
        id: 'computer-use',
        order: 25,
        label: () => t('settings.sectionTitle'),
        locale: NS,
        inject: (): ComputerUseSettingsInjected => ({
          remote,
          hooks: { mountedSession: scope.sidebarRight.mounted },
          resolveSessionId: resolveTargetSessionId,
          ...(typeof desktopCarrier.bridge?.openPermissionSettings === 'function'
            ? {
              onOpenSystemSettings: (permission: ScreenPermissionItem['id']) => {
                void desktopCarrier.bridge?.openPermissionSettings?.(permission)
              },
            }
            : {}),
          ...(screenSessionEntry.available
            ? {
              onTryFullScreen: () => screenSessionEntry.open({ source: 'settings-try-it' }),
            }
            : {}),
        }),
      } as never, ComputerUseSettingsSection as never))
      // A completed computer task's answer reads as its result.
      const offOutcome = dynamicSlots.inject('conversation.chat.answer' as never, () => dynamicSlots.register({
        name: 'conversation.chat.answer',
        locale: NS,
        inject: (sessionId: SessionId): OutcomeCardInjected => ({
          hooks: { doneTurns: projectionFlag(scope, sessionId, 'computerEnding', doneTurnsOf) ?? NO_TURNS },
        }),
      } as never, OutcomeCard as never))
      const offDone = dynamicSlots.inject('conversation.session.header.status' as never, () => dynamicSlots.register({
        name: 'conversation.session.header.status',
        id: 'computer-done',
        locale: NS,
        inject: (sessionId: SessionId): ComputerDoneStatusInjected => ({
          hooks: {
            finished: projectionFlag(scope, sessionId, 'computerEnding', view => isRecord(view) && view['ending'] === 'done') ?? NEVER,
          },
        }),
      } as never, ComputerDoneStatus as never))
      return () => { offDone(); offOutcome(); offSettings(); offHeaderChip(); offSignIn(); offDevice() }
    }, 'environment-view: header, composer, and computer-use settings')
    scope.inject(['shortcuts' as never], (shortcutScope) => {
      const raw: unknown = shortcutScope.get('shortcuts' as string)
      if (typeof raw !== 'object' || raw === null || !('register' in raw) || typeof raw.register !== 'function') return
      const shortcuts = raw as ShortcutsServiceLike
      const activeModel = (): EnvironmentViewModel | undefined => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        return mounted === undefined ? undefined : getOrCreateModel(mounted)
      }
      const toggleCommand: ShortcutCommandRegistrationLike = {
        id: 'computer.dock.toggle',
        label: () => t('dockSize.shortcutToggle'),
        aliases: ['computer', 'dock', 'workstation'],
        defaults: {},
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => ({
          status: 'handled',
          run: () => {
            const current = activeModel()
            if (current === undefined) {
              void opener.open()
              return
            }
            const before = current.state.getSnapshot().dockSize
            current.cycleDockSize()
            const after = current.state.getSnapshot().dockSize
            applyDockWidth(after === 'expanded')
            if (before === 'chip') void opener.open()
          },
        }),
      }
      const fullscreenToggleCommand: ShortcutCommandRegistrationLike = {
        id: 'computer.fullscreen.toggle',
        label: () => t('dockSize.openFullScreen'),
        aliases: ['computer', 'fullscreen', 'screen', 'cua'],
        defaults: DESK_SHORTCUT_DEFAULTS.fullScreenToggle,
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => {
          if (!screenSessionEntry.available) return { status: 'pass' }
          return {
            status: 'handled',
            run: () => {
              const sessionId = scope.sidebarRight.mounted.getSnapshot()
              void screenSessionEntry.open({
                source: 'shortcut',
                ...(sessionId === undefined ? {} : { sessionId }),
              }).catch(() => undefined)
            },
          }
        },
      }
      shortcutScope.effect(() => {
        const disposers: Array<() => void> = []
        disposers.push(shortcuts.register(toggleCommand))
        disposers.push(shortcuts.register(fullscreenToggleCommand))
        const registerDeskStep = (
          id: ShortcutCommandRegistrationLike['id'],
          delta: -1 | 1,
          label: 'dockSize.shortcutPrevDesk' | 'dockSize.shortcutNextDesk',
          alias: 'previous' | 'next',
          defaults: ShortcutCommandRegistrationLike['defaults'],
        ) => shortcuts.register({
          id,
          label: () => t(label),
          aliases: ['desk', 'computer', alias],
          defaults,
          regions: ['page'],
          modals: [],
          resolve: () => {
            const current = activeModel()
            if (current === undefined || (current.state.getSnapshot().desks?.desks.length ?? 0) < 2) {
              return { status: 'pass' }
            }
            return { status: 'handled', run: () => { current.stepDesk(delta) } }
          },
        })
        disposers.push(
          registerDeskStep('computer.desk.previous', -1, 'dockSize.shortcutPrevDesk', 'previous', DESK_SHORTCUT_DEFAULTS.previousDesk),
          registerDeskStep('computer.desk.next', 1, 'dockSize.shortcutNextDesk', 'next', DESK_SHORTCUT_DEFAULTS.nextDesk),
        )
        return () => { for (const dispose of disposers.reverse()) dispose() }
      }, 'environment-view: dock shortcuts')
    })
    scope.inject(['commandPalette' as never], (paletteScope) => {
      const raw: unknown = paletteScope.get('commandPalette' as string)
      if (typeof raw !== 'object' || raw === null || !('registerProvider' in raw) || typeof raw.registerProvider !== 'function') return
      const palette = raw as CommandPaletteLike
      paletteScope.effect(() => palette.registerProvider(() => [
        {
          id: 'command:connect-ssh',
          title: t('palette.connectSsh'),
          section: 'commands',
          keywords: ['ssh', 'remote', 'host', 'connect', 'server'],
          onSelect: () => { sshModalOpen.set(true) },
        },
        {
          id: 'command:open-workstation',
          title: t('palette.openWorkstation'),
          section: 'commands',
          keywords: ['workstation', 'environment', 'browser', 'desktop', 'cua'],
          onSelect: () => { void opener.open() },
        },
      ]), 'environment-view: command palette')
    })
    scope.inject(['layout' as never], (layoutScope) => {
      const layout = optionalService(layoutScope, 'layout')
      const hash = layout?.hash
      const setHash = layout?.setHash?.bind(layout)
      if (hash === undefined || setHash === undefined) return
      layoutScope.effect(() => {
        let live = true
        let abandon = (): void => {}
        const resolve = (): void => {
          const address = hash.getSnapshot()
          const match = COMPUTER_ADDRESS.exec(address)
          if (match === null) {
            // Leaving for another page withdraws a computer address still waiting for the catalogs.
            if (!address.startsWith('#/session')) abandon()
            return
          }
          // The layout is still applying this address, so the replacement waits for it to finish.
          queueMicrotask(() => {
            if (!live || hash.getSnapshot() !== address) return
            setHash('#/session', 'replace')
            // The write is refused while the layout waits for a page; a later panel change retries it.
            if (hash.getSnapshot() === address) return
            abandon()
            abandon = openComputerAddress(layoutScope, opener, match[1])
          })
        }
        const offs = [hash.subscribe(resolve), layout?.panelInfo?.subscribe(resolve)]
        resolve()
        return () => {
          live = false
          abandon()
          for (const off of offs) off?.()
        }
      }, 'environment-view: computer addresses')
    })
    scope.effect(() => scope.reflect.provide('environmentViewTab', opener), 'environment-view: opener')
    scope.effect(() => scope.reflect.provide('screenSessionEntry', screenSessionEntry), 'environment-view: screen-session-entry')
    scope.effect(() => scope.reflect.provide('computerDock', computerDock), 'environment-view: computer-dock')
  })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
