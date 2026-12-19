/** Browser entry of the communication pages. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { IconInboxOutlineRegular, IconMessagesOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-settings-general/client'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-approval/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { KindName } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import type { GroupEntity, InboxEntity, PersonEntity } from '../kinds.ts'
import { dmPeer } from '../messages/model.ts'
import { registerCommsEntityAdapters, type OpenChannelOptions } from './entity-adapters.ts'
import { registerPagePath } from './paths.ts'
import { InboxHost } from '../inbox/InboxHost.tsx'
import { InboxBadge, InboxNotifications } from '../inbox/Surfaces.tsx'
import { createInboxContainer } from '../inbox/container.ts'
import { en as inboxEn, NS as INBOX_NS, zh as inboxZh } from '../inbox/locales.ts'
import { isWorkspaceInboxItem } from '../inbox/model.ts'
import { createMessagesContainer } from '../messages/container.ts'
import { en as messagesEn, NS as MESSAGES_NS, zh as messagesZh, type CommsMessagesKey } from '../messages/locales.ts'
import { MessagesPage } from '../messages/MessagesPage.tsx'
import { createSessionContainer } from '../session/container.ts'
import { en as sessionEn, NS as SESSION_NS, zh as sessionZh } from '../session/locales.ts'
import type { UnifiedPermissionMode } from '../session/GrantsPopover.tsx'
import {
  BUILTIN_SESSION_AGENT_ID, createSessionAgentSelectionStore, resolveResidentModelSelection,
  SessionAssistantIdentity, SessionHeaderAgent, SessionHeroBrandMark, SessionHeroHeading, WorkspaceAgentChip,
  type ModelCatalogGroupFace, type ResidentModelSpec, type SessionModelSelection, type SessionModelSync,
  type SessionModelSyncOptions,
} from '../session/SessionAgentSeat.tsx'
import { SessionApprovalBar } from '../session/SessionApprovalBar.tsx'
import { SessionChrome } from '../session/SessionChrome.tsx'
import '../session/translate.ts'

export type { OpenChannelOptions } from './entity-adapters.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open the Inbox panel and select one item by id. */
    uiCommsOpenInboxItem?: (id: string) => void
    /** Open the Messages panel, focus one channel by id, and optionally jump to a message anchor. */
    uiCommsOpenChannel?: (channelId: string, options?: OpenChannelOptions) => void
    /** Open an existing direct message with `personId`, or create one and focus it in Messages. */
    uiCommsOpenDm?: (personId: string) => Promise<void>
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Messages page copy. */
    'comms-messages': CommsMessagesKey
  }
}

/** Main panel id of the Messages page. */
export const MESSAGES_PANEL = 'comms-messages' as MainPanelId
/** Main panel id of the Inbox page. */
export const INBOX_PANEL = 'comms-inbox' as MainPanelId

/** Services the pages need before they register. */
export const inject = ['slots', 'locale', 'workspaceStore', 'breadcrumbs']

function MessagesIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconMessagesOutlineRegular size={size} />
}

function InboxIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconInboxOutlineRegular size={size} />
}

/** The general settings form, which holds the notification preference. */
interface PreferenceForm {
  getSnapshot(): { readonly value?: { readonly inboxNotificationsEnabled?: boolean } | undefined }
  subscribe(listener: () => void): () => void
}

/** Subagent address target accepted by `uiWorkspace.openSession`. */
interface SubagentSessionTarget {
  readonly parentSessionId: string
  readonly childSessionId: string
  readonly mode: 'continuable'
}

/** Optional Space scope predicate exposed on `uiWorkspace.spaceScope`. */
interface WorkspaceSpaceScopeFace {
  getSnapshot(): {
    readonly activeSpaceId: string | null
    readonly foreignSessionIds: ReadonlySet<string>
  }
  isSessionAdmitted?(sessionId: string, list: unknown, allWorkspaces: readonly unknown[]): boolean
}

/** Optional workspace navigation service for switching between branched Sessions and subagents. */
interface UiWorkspaceNavigation {
  openSession(
    sessionId: string | SubagentSessionTarget,
    options?: { readonly turnSeq?: number; readonly highlightText?: string },
  ): void
  readonly spaceScope?: WorkspaceSpaceScopeFace | undefined
}

/** Optional agent profile opener contributed by `client-ui-people`. */
type OpenAgentProfileFn = (agentId: string, tab?: string) => void

/** Optional workspaces catalog face consulted when checking Space session admission. */
interface WorkspacesListFace {
  readonly list?: {
    getSnapshot(): { readonly items: readonly unknown[] }
  } | undefined
}

/** Optional side-peek service closed cleanly on cross-surface navigation. */
interface SidePeekCloseFace {
  close(): boolean
}

/** Minimal cached space record read from `workspaceStore` for default autonomy inheritance. */
interface CachedSpaceRecord {
  readonly id?: string | undefined
  readonly status?: string | undefined
  readonly defaultAutonomy?: UnifiedPermissionMode | undefined
}

/** Optional active Space service face providing the active Space identifier. */
interface ActiveSpaceFace {
  getSnapshot?(): { readonly spaceId?: string | null | undefined } | undefined
  readonly spaceId?: string | null | undefined
}

function readActiveSpaceId(ctx: ClientContext): string | undefined {
  const services = [
    (ctx as { get(name: string): unknown }).get('uiSpace'),
    (ctx as { get(name: string): unknown }).get('uiSpaceMembers'),
  ]
  for (const service of services) {
    if (typeof service !== 'object' || service === null) continue
    const face = service as ActiveSpaceFace
    const fromSnap = face.getSnapshot?.()?.spaceId
    if (typeof fromSnap === 'string' && fromSnap !== '') return fromSnap
    if (typeof face.spaceId === 'string' && face.spaceId !== '') return face.spaceId
  }
  return undefined
}

/** Optional session summary fields inspected when navigating to a subagent Session. */
interface SessionListSummaryFace {
  readonly origin?: string
  readonly parentId?: string
  readonly parentSessionId?: string
}

/** Optional session controller face for branching, running slash commands, and inspecting blank/model state. */
interface SessionsForkFace {
  fork(opts: { readonly sessionId: string; readonly increaseTitle?: boolean }): Promise<string>
  readonly list?: {
    getSnapshot(): { readonly byId: Readonly<Record<string, SessionListSummaryFace | undefined>> }
  }
  binding?(sessionId: string): {
    readonly session: {
      command(line: string): Promise<{ readonly ok: boolean }>
      getSnapshot?(): { readonly blank?: boolean }
      readonly projections?: {
        faceOf?(key: 'modelSelection'): {
          getSnapshot(): {
            readonly next?: SessionModelSelection | null
            readonly lastUsed?: SessionModelSelection | null
          } | undefined
        } | undefined
      }
    }
  } | undefined
}

/** Minimal `ModelDirectory` snapshot fields exposed by `ui-model-selection`. */
interface ModelDirectorySnapshotFace {
  readonly current: SessionModelSelection | null
  readonly groups: readonly ModelCatalogGroupFace[]
  readonly status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  readonly pending: SessionModelSelection | null
}

/** Minimal `ModelDirectory` face exposed by `ui-model-selection`. */
interface ModelDirectoryFace {
  readonly store: {
    getSnapshot(): ModelDirectorySnapshotFace
  }
  load?(): Promise<ModelDirectorySnapshotFace>
  select(selection: SessionModelSelection): Promise<{ readonly ok: boolean } | undefined>
}

/** Optional `modelDirectories` service exposed by `ui-model-selection`. */
interface ModelDirectoryResolverFace {
  directoryFor(sessionId: string): ModelDirectoryFace
}

function sameSessionModelSelection(
  left: SessionModelSelection | null | undefined,
  right: SessionModelSelection,
  requireEffortMatch: boolean,
): boolean {
  if (left === null || left === undefined) return false
  if (left.provider !== right.provider || left.model !== right.model) return false
  if (requireEffortMatch && right.reasoningEffort !== undefined && left.reasoningEffort !== right.reasoningEffort) return false
  return true
}

function modelSpecKey(spec: ResidentModelSpec): string {
  return typeof spec === 'string'
    ? spec.trim()
    : `${spec.provider.trim()}/${spec.model.trim()}:${spec.reasoningEffort?.trim() ?? ''}`
}

/**
 * Create a Session model sync callback wired to `ctx.modelDirectories` and `ctx.sessions`.
 * Aligns a blank Session, an explicitly switched agent seat, or a live Resident model edit
 * to the Resident's configured model while short-circuiting when already in sync.
 * @param ctx - Client Context carrying optional `modelDirectories` and `sessions` services.
 * @returns the model sync callback used by Session agent seats.
 */
export function createSessionModelSync(ctx: ClientContext): SessionModelSync {
  const inFlight = new Map<string, Promise<boolean>>()
  return (
    sessionId: string,
    modelSpec: ResidentModelSpec | undefined,
    options?: SessionModelSyncOptions,
  ): Promise<boolean> => {
    if (modelSpec === undefined) return Promise.resolve(false)
    const modelDirectories = (ctx as ClientContext & {
      get(key: 'modelDirectories'): ModelDirectoryResolverFace | undefined
    }).get('modelDirectories')
    if (modelDirectories === undefined) return Promise.resolve(false)
    let directory: ModelDirectoryFace
    try {
      directory = modelDirectories.directoryFor(sessionId)
    } catch {
      // Session scope may not be materialized yet or the target is an addressed subagent session.
      return Promise.resolve(false)
    }
    const reason = options?.reason ?? (options?.explicitSwitch === true ? 'agent-switch' : 'init')
    const bypassAutoSyncGuard = reason === 'resident-changed' || reason === 'agent-switch'
    const requireEffortMatch = typeof modelSpec !== 'string' && modelSpec.reasoningEffort !== undefined
    const canAutoSync = (): boolean => {
      const sessions = ctx.get('sessions') as SessionsForkFace | undefined
      const binding = sessions?.binding?.(sessionId)
      if (binding?.session.getSnapshot?.().blank === false) return false
      const projected = binding?.session.projections?.faceOf?.('modelSelection')?.getSnapshot()
      if (projected?.next != null || projected?.lastUsed != null) return false
      if (directory.store.getSnapshot().pending !== null) return false
      return true
    }
    if (!bypassAutoSyncGuard && !canAutoSync()) return Promise.resolve(false)
    const dedupKey = `${sessionId}:${reason}:${modelSpecKey(modelSpec)}`
    const existing = inFlight.get(dedupKey)
    if (existing !== undefined) return existing
    const operation = (async (): Promise<boolean> => {
      let state = directory.store.getSnapshot()
      if ((state.status === 'idle' || state.status === 'loading' || state.groups.length === 0) && typeof directory.load === 'function') {
        state = await directory.load().catch(() => directory.store.getSnapshot())
      }
      if (!bypassAutoSyncGuard && !canAutoSync()) return false
      const target = resolveResidentModelSelection(modelSpec, state.groups)
      if (target === undefined) return false
      if (sameSessionModelSelection(state.current, target, requireEffortMatch)) return true
      const result = await directory.select(target)
      return result?.ok !== false
    })().finally(() => {
      if (inFlight.get(dedupKey) === operation) inFlight.delete(dedupKey)
    })
    inFlight.set(dedupKey, operation)
    return operation
  }
}

/** Optional client session status source exposed by `uiSession`. */
interface UiSessionStatusFace {
  readonly sessionStatus?: {
    getSnapshot(): ReadonlyMap<string, { readonly running?: boolean; readonly pendingInteraction?: unknown }>
    subscribe(listener: () => void): () => void
  }
}

/** Optional plugin navigation service for opening the external messages profile bundle. */
interface PluginNavigationFace {
  openBundle(packageName: string): void
}

function EmptyDockSeat(): null {
  return null
}

const MESSAGES_PROFILE_BUNDLE = '@moonweaveai/orsus-experimental-messages-profile'

function activityOfPerson(person: PersonEntity): kit.Activity {
  if (person.status === 'retired') return 'offline'
  const raw = person as PersonEntity & { readonly paused?: unknown; readonly state?: unknown }
  if (raw.paused === true) return 'paused'
  switch (raw.state) {
    case 'working': return 'tool'
    case 'thinking': return 'thinking'
    case 'waiting': return 'approval'
    case 'blocked': return 'blocked'
    default: return 'idle'
  }
}

/** The part of the Environment tab opener (client-ui-environment-view) this plugin calls. */
interface EnvironmentTabOpener {
  open(options: { readonly sessionId?: string; readonly surface: 'browser' }): Promise<void>
}

/**
 * Register the Messages and Inbox pages and their sidebar entries over the workspace store.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(MESSAGES_NS, { zh: messagesZh, en: messagesEn }), 'client-ui-comms: messages dictionary')
  ctx.effect(() => ctx.locale.register(INBOX_NS, { zh: inboxZh, en: inboxEn }), 'client-ui-comms: inbox dictionary')
  const store = ctx.workspaceStore
  const self = (): string => store.all('person').find(person => person.self)?.id ?? ''
  const messages = createMessagesContainer(store, self)
  void store.load('doc' as KindName)
  const inbox = createInboxContainer(store)
  ctx.effect(() => ctx.locale.register(SESSION_NS, { zh: sessionZh, en: sessionEn }), 'client-ui-comms: session dictionary')
  const session = createSessionContainer(store)
  const selection = createSessionAgentSelectionStore(store)
  const tSession = ctx.locale.bind(SESSION_NS)
  const tMessages = ctx.locale.bind(MESSAGES_NS)
  const tInbox = ctx.locale.bind(INBOX_NS)
  // The cards of sensitive calls read the copy of the approval namespace that ui-approval registers.
  // Open in takeover shows only while the Environment tab plugin is loaded.
  const cards: ApprovalCards = {
    t: ctx.locale.bind('approval'),
    get onOpenTakeover() {
      const tab = ctx.get('environmentViewTab') as EnvironmentTabOpener | undefined
      if (tab === undefined) return undefined
      return (item: InboxEntity) => {
        const sessionId = item.toolCall?.sessionId
        void tab.open({ surface: 'browser', ...(sessionId === undefined ? {} : { sessionId }) })
      }
    },
  }
  registerPagePath(ctx, MESSAGES_PANEL, () => tMessages('messages'))
  registerPagePath(ctx, INBOX_PANEL, () => tInbox('inbox'))
  const externalSources = {
    get connected(): boolean { return ctx.get('remote.messages') !== undefined },
    onConfigure: () => {
      const nav = ctx.get('pluginNavigation') as PluginNavigationFace | undefined
      if (nav !== undefined) nav.openBundle(MESSAGES_PROFILE_BUNDLE)
      else ctx.get('layout')?.selectPanel('customize' as MainPanelId)
    },
  }
  const channelFocusListeners = new Set<(channelId: string, options?: OpenChannelOptions) => void>()
  let pendingChannelFocus: { readonly channelId: string; readonly options?: OpenChannelOptions | undefined } | undefined
  const onFocusChannel = (listener: (channelId: string, options?: OpenChannelOptions) => void): () => void => {
    channelFocusListeners.add(listener)
    if (pendingChannelFocus !== undefined) {
      const pending = pendingChannelFocus
      pendingChannelFocus = undefined
      listener(pending.channelId, pending.options)
    }
    return () => { channelFocusListeners.delete(listener) }
  }
  const closeSidePeek = (): void => {
    const sidePeek = ctx.get('sidePeek') as SidePeekCloseFace | undefined
    sidePeek?.close()
  }
  const openChannel = (channelId: string, options?: OpenChannelOptions): void => {
    const cleanChannelId = channelId.trim()
    if (cleanChannelId === '') return
    const cleanMessageId = options?.messageId?.trim()
    const cleanOptions = cleanMessageId !== undefined && cleanMessageId !== ''
      ? { messageId: cleanMessageId }
      : undefined
    closeSidePeek()
    ctx.get('layout')?.selectPanel(MESSAGES_PANEL)
    if (channelFocusListeners.size === 0) {
      pendingChannelFocus = { channelId: cleanChannelId, options: cleanOptions }
    } else {
      for (const listener of channelFocusListeners) listener(cleanChannelId, cleanOptions)
    }
  }
  const isReadonlyArray = <T,>(value: readonly T[] | undefined): value is readonly T[] => Array.isArray(value)
  const listGroups = (): readonly GroupEntity[] => {
    if (typeof store.all === 'function') {
      const list = store.all('group')
      if (isReadonlyArray(list)) return list
    }
    if (typeof store.view === 'function') {
      const items = store.view('group').items
      if (isReadonlyArray(items)) return items
    }
    return []
  }
  const findExistingDm = (personId: string): GroupEntity | undefined => {
    const viewer = self()
    return listGroups().find((group) => {
      if (group.trashed || group.kind !== 'dm') return false
      if (viewer !== '') return dmPeer(group, viewer) === personId
      return group.members.includes(personId)
    })
  }
  const openDm = async (personId: string): Promise<void> => {
    const targetPersonId = personId.trim()
    if (targetPersonId === '') return
    if (typeof store.load === 'function') {
      await Promise.resolve(store.load('group')).catch((_loadErr: unknown) => {
        // Proceeding with any cached groups or createDM fallback if the background load fails.
      })
    }
    const existing = findExistingDm(targetPersonId)
    if (existing !== undefined) {
      if (existing.sec === 'hidden') {
        const unhideOutcome = await store.act('setGroupPreference', { id: existing.id, hidden: false }).catch(() => ({ ok: false as const }))
        if (!unhideOutcome.ok) {
          await store.act('createDM', { with: targetPersonId }).catch(() => undefined)
        }
      }
      openChannel(existing.id)
      return
    }
    const outcome = await store.act('createDM', { with: targetPersonId })
    if (!outcome.ok) return
    let createdId: string | undefined
    if (typeof outcome.value === 'string' && outcome.value.trim() !== '') {
      createdId = outcome.value.trim()
    } else if (typeof outcome.value === 'object' && outcome.value !== null && 'id' in outcome.value) {
      const candidate = (outcome.value as { readonly id?: unknown }).id
      if (typeof candidate === 'string' && candidate.trim() !== '') createdId = candidate.trim()
    }
    createdId ??= findExistingDm(targetPersonId)?.id
    if (createdId !== undefined) openChannel(createdId)
  }
  const spaceDefaultAutonomySource = {
    getSnapshot: (): UnifiedPermissionMode | undefined => {
      const rawSpaces = typeof store.getSnapshot === 'function'
        ? (store.getSnapshot().kinds as Readonly<Record<string, { readonly items?: readonly CachedSpaceRecord[] } | undefined>>)['space']?.items
        : undefined
      if (rawSpaces === undefined || rawSpaces.length === 0) return undefined
      const activeSpaceId = readActiveSpaceId(ctx)
      const active = (activeSpaceId === undefined ? undefined : rawSpaces.find(space => space.id === activeSpaceId))
        ?? rawSpaces.find(space => space.status === 'active')
        ?? rawSpaces[0]
      const raw = active?.defaultAutonomy
      return raw === 'ask' || raw === 'auto' || raw === 'full' ? raw : undefined
    },
    subscribe: (listener: () => void): (() => void) =>
      typeof store.subscribe === 'function' ? store.subscribe(listener) : () => undefined,
  }
  void Promise.resolve(store.load('space' as KindName)).catch((_spaceLoadErr: unknown) => {
    // Space default autonomy falls back to 'auto' when the space kind is unavailable.
  })
  ctx.effect(() => ctx.provide('uiCommsOpenChannel', openChannel), 'client-ui-comms: open channel')
  ctx.effect(() => ctx.provide('uiCommsOpenDm', openDm), 'client-ui-comms: open dm')
  const openAgentPermissionsProfile = (agentId?: string): void => {
    const openProfile = (ctx as { get(name: string): unknown }).get('uiPeopleOpenAgentProfile') as OpenAgentProfileFn | undefined
    if (agentId !== undefined && agentId.trim() !== '' && typeof openProfile === 'function') {
      openProfile(agentId, 'permissions')
      return
    }
    ctx.get('layout')?.selectPanel('org-chart' as MainPanelId)
  }
  const hasAgentPermissionsDestination = (): boolean =>
    typeof (ctx as { get(name: string): unknown }).get('uiPeopleOpenAgentProfile') === 'function'
    || ctx.get('layout') !== undefined
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: MESSAGES_PANEL, locale: MESSAGES_NS,
    inject: () => ({
      hooks: {
        ...messages.hooks,
        allowances: session.hooks.allowances,
        plugins: session.hooks.plugins,
        workSessions: session.hooks.workSessions,
        spaceDefaultAutonomy: spaceDefaultAutonomySource,
      },
      act: messages.act,
      reload: messages.reload,
      self: self(),
      t: tMessages,
      sessionT: tSession,
      onFocusChannel,
      onOpenAgentPermissions: hasAgentPermissionsDestination() ? openAgentPermissionsProfile : undefined,
      onOpenWorkSession: (sessionId: string, options?: { readonly turnSeq?: number }) => {
        const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
        uiWorkspace?.openSession(sessionId, options)
      },
      externalSources,
      cards,
    }),
  }, MessagesPage))
  const inboxFocusListeners = new Set<(id: string) => void>()
  let pendingInboxFocus: string | undefined
  const onFocusItem = (listener: (id: string) => void): () => void => {
    inboxFocusListeners.add(listener)
    if (pendingInboxFocus !== undefined) {
      const id = pendingInboxFocus
      pendingInboxFocus = undefined
      listener(id)
    }
    return () => { inboxFocusListeners.delete(listener) }
  }
  const focusInboxPanel = (id: string): void => {
    ctx.get('layout')?.selectPanel(INBOX_PANEL)
    if (inboxFocusListeners.size === 0) pendingInboxFocus = id
    else for (const listener of inboxFocusListeners) listener(id)
  }
  const openSessionTarget = (sid: string): void => {
    const cleanId = sid.trim()
    if (cleanId === '' || cleanId.startsWith('resident-')) return
    const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
    if (uiWorkspace === undefined) return
    const sessions = ctx.get('sessions') as SessionsForkFace | undefined
    const summary = sessions?.list?.getSnapshot().byId[cleanId]
    const parentSessionId = summary?.parentId ?? summary?.parentSessionId
    closeSidePeek()
    ctx.get('layout')?.selectPanel(null)
    if (summary?.origin === 'subagent' && parentSessionId !== undefined) {
      uiWorkspace.openSession({ parentSessionId, childSessionId: cleanId, mode: 'continuable' })
      return
    }
    uiWorkspace.openSession(cleanId)
  }
  const openVerifiedEntitySession = (sessionId: string): void => {
    const cleanId = sessionId.trim()
    if (cleanId === '' || cleanId.startsWith('resident-')) return
    if (cleanId.startsWith('chat:')) {
      openChannel(cleanId.slice('chat:'.length))
      return
    }
    const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
    if (uiWorkspace === undefined) return
    const sessions = ctx.get('sessions') as SessionsForkFace | undefined
    const listSnapshot = sessions?.list?.getSnapshot()
    const liveSummary = listSnapshot?.byId[cleanId]
    const hasLiveBinding = sessions?.binding?.(cleanId) !== undefined
    const hasWorkSession = typeof store.all === 'function'
      && store.all('session').some(row => row.sessionId === cleanId || row.id === cleanId)
    if (liveSummary === undefined && !hasLiveBinding && !hasWorkSession) return
    const spaceScope = uiWorkspace.spaceScope
    if (spaceScope !== undefined) {
      const scopeSnap = spaceScope.getSnapshot()
      if (scopeSnap.activeSpaceId !== null) {
        if (scopeSnap.foreignSessionIds.has(cleanId)) return
        if (liveSummary !== undefined && listSnapshot !== undefined && typeof spaceScope.isSessionAdmitted === 'function') {
          const workspaces = ctx.get('workspaces') as WorkspacesListFace | undefined
          const allWorkspaces = workspaces?.list?.getSnapshot().items ?? []
          if (!spaceScope.isSessionAdmitted(cleanId, listSnapshot, allWorkspaces)) return
        }
      }
    }
    const parentSessionId = liveSummary?.parentId ?? liveSummary?.parentSessionId
    closeSidePeek()
    ctx.get('layout')?.selectPanel(null)
    if (liveSummary?.origin === 'subagent' && parentSessionId !== undefined) {
      uiWorkspace.openSession({ parentSessionId, childSessionId: cleanId, mode: 'continuable' })
      return
    }
    uiWorkspace.openSession(cleanId)
  }
  const openApprovalSource = (item: InboxEntity): void => {
    if (item.channelId !== undefined && item.channelId.trim() !== '') {
      openChannel(item.channelId.trim())
      return
    }
    const sid = item.toolCall?.sessionId.trim()
    if (sid !== undefined && sid !== '') {
      if (sid.startsWith('chat:')) {
        openChannel(sid.slice('chat:'.length))
        return
      }
      openSessionTarget(sid)
      return
    }
    focusInboxPanel(item.id)
  }
  const lookupInboxItem = (itemId: string): InboxEntity | undefined => {
    if (typeof store.view === 'function') {
      const found = store.view('inbox').byId.get(itemId)
      if (found !== undefined) return found
    }
    return typeof store.all === 'function' ? store.all('inbox').find(entry => entry.id === itemId) : undefined
  }
  const openInboxItem = (id: string): void => {
    const item = lookupInboxItem(id)
    if (item !== undefined && !isWorkspaceInboxItem(item)) {
      openApprovalSource(item)
      return
    }
    focusInboxPanel(id)
  }
  ctx.effect(() => ctx.provide('uiCommsOpenInboxItem', openInboxItem), 'client-ui-comms: open inbox item')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: INBOX_PANEL, locale: INBOX_NS,
    inject: () => ({
      ...inbox, t: tInbox, onFocusItem,
      onOpenNotifications: ctx.get('settingsNavigation') === undefined ? undefined : () => { ctx.get('settingsNavigation')?.openSection('general') },
      onOpenSession: ctx.get('layout') === undefined ? undefined : () => { ctx.get('layout')?.selectPanel(null) },
    }),
  }, InboxHost))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: MESSAGES_PANEL, order: 15, locale: MESSAGES_NS, label: () => tMessages('messages'),
  }, MessagesIcon))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: INBOX_PANEL, order: 10, locale: INBOX_NS, label: () => tInbox('inbox'),
  }, InboxIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: INBOX_PANEL, locale: INBOX_NS,
    inject: () => ({ hooks: { items: inbox.hooks.items }, t: tInbox }),
  }, InboxBadge))
  ctx.inject(['configForms'], (scope) => {
    const forms = scope.get('configForms') as { get(namespace: string): PreferenceForm } | undefined
    if (forms === undefined) return
    const form = forms.get('ui-settings-general')
    const enabled = {
      getSnapshot: (): boolean => form.getSnapshot().value?.inboxNotificationsEnabled !== false,
      subscribe: (listener: () => void) => form.subscribe(listener),
    }
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'comms-inbox-notifications', locale: INBOX_NS,
      inject: () => ({
        hooks: { items: inbox.hooks.items, enabled },
        t: tInbox,
        openInbox: () => { scope.get('layout')?.selectPanel(INBOX_PANEL) },
        openItem: openApprovalSource,
      }),
    }, InboxNotifications))
  })
  // Render Work Session / Main Agent runtime tool-draft and background permission requests directly above the composer.
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'comms-session-approval', order: 30, locale: SESSION_NS,
    inject: () => ({
      hooks: { workSessions: session.hooks.workSessions, people: session.hooks.people, items: inbox.hooks.items },
      selection,
      act: session.act,
      t: tSession,
      cards,
    }),
  }, SessionApprovalBar))
  // Suppress default composer-dock activity and usage stats pills in the Lab v7 layout.
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'activity', order: 0, priority: -1,
  }, EmptyDockSeat))
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'usage', order: 1, priority: -1,
  }, EmptyDockSeat))
  const resolveSubagentIdentity = (sessionId: string, people: readonly PersonEntity[]) => {
    const sessions = ctx.get('sessions') as {
      binding?: (id: string) => {
        readonly session?: {
          getSnapshot?: () => {
            readonly subagent?: { readonly address?: { readonly parentSessionId?: string } }
          }
          projections?: { faceOf?: (key: string) => { getSnapshot?: () => unknown } }
        }
      } | undefined
    } | undefined
    const parentId = sessions?.binding?.(sessionId)?.session?.getSnapshot?.().subagent?.address?.parentSessionId
    if (parentId === undefined) return undefined
    const parentSession = sessions?.binding?.(parentId)?.session
    const rawTeam = parentSession?.projections?.faceOf?.('agentTeam').getSnapshot?.()
    if (typeof rawTeam === 'object' && rawTeam !== null && 'members' in rawTeam && Array.isArray(rawTeam.members)) {
      const member = (rawTeam.members as readonly Record<string, unknown>[]).find(row => row['id'] === sessionId)
      if (member !== undefined) {
        const residentId = typeof member['residentId'] === 'string' ? member['residentId'] : undefined
        const model = typeof member['model'] === 'string' ? member['model'] : undefined
        if (residentId !== undefined) {
          const person = people.find(row => row.id === residentId)
          if (person !== undefined) {
            const rawPerson = person as PersonEntity & { readonly avatar?: unknown; readonly model?: unknown }
            return {
              id: person.id,
              name: person.name,
              ...(typeof rawPerson.avatar === 'string' && rawPerson.avatar !== '' ? { avatar: rawPerson.avatar } : {}),
              ...(model !== undefined ? { model } : typeof rawPerson.model === 'string' ? { model: rawPerson.model } : {}),
            }
          }
        }
        const displayName = typeof member['displayName'] === 'string' && member['displayName'].trim() !== ''
          ? member['displayName'].trim()
          : typeof member['name'] === 'string' && member['name'].trim() !== ''
            ? member['name'].trim()
            : undefined
        if (displayName !== undefined) {
          const avatarSeed = typeof member['avatarSeed'] === 'string' && member['avatarSeed'] !== '' ? member['avatarSeed'] : sessionId
          return {
            id: avatarSeed,
            name: displayName,
            ...(model === undefined ? {} : { model }),
          }
        }
      }
    }
    const rawCatalog = parentSession?.projections?.faceOf?.('subagentCatalog').getSnapshot?.()
    if (typeof rawCatalog === 'object' && rawCatalog !== null && 'entries' in rawCatalog && Array.isArray(rawCatalog.entries)) {
      const entry = (rawCatalog.entries as readonly Record<string, unknown>[]).find(row => row['childSessionId'] === sessionId || row['id'] === sessionId)
      const label = entry !== undefined && typeof entry['label'] === 'string' && entry['label'].trim() !== '' ? entry['label'].trim() : undefined
      if (label !== undefined) return { id: sessionId, name: label }
    }
    return undefined
  }
  const syncSessionModel = createSessionModelSync(ctx)
  const agentSeatInject = () => ({
    hooks: { workSessions: session.hooks.workSessions, people: session.hooks.people },
    selection,
    onOpenPeople: ctx.get('layout') === undefined ? undefined : () => { ctx.get('layout')?.selectPanel('org-chart' as MainPanelId) },
    onSyncSessionModel: syncSessionModel,
    resolveSubagentIdentity,
    t: tSession,
  })
  ctx.slots.inject('conversation.hero.agentPreset', () => ctx.slots.register({
    name: 'conversation.hero.agentPreset', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, WorkspaceAgentChip))
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
    name: 'conversation.hero.brand.mark', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionHeroBrandMark))
  ctx.slots.inject('conversation.hero.heading', () => ctx.slots.register({
    name: 'conversation.hero.heading', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionHeroHeading))
  ctx.slots.inject('conversation.session.header.agent', () => ctx.slots.register({
    name: 'conversation.session.header.agent', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionHeaderAgent))
  ctx.slots.inject('conversation.chat.assistant.identity', () => ctx.slots.register({
    name: 'conversation.chat.assistant.identity', id: 'comms-session-assistant-identity', order: 0, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionAssistantIdentity))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'comms-session', order: -5, locale: SESSION_NS,
    inject: () => ({
      hooks: session.hooks,
      act: session.act,
      selection,
      t: tSession,
      openSession: (id: string) => {
        const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
        uiWorkspace?.openSession(id)
      },
      forkSession: async (id: string) => {
        const sessions = ctx.get('sessions') as SessionsForkFace | undefined
        if (sessions === undefined) return
        const childId = await sessions.fork({ sessionId: id, increaseTitle: true })
        const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
        uiWorkspace?.openSession(childId)
      },
      setSessionPermissionPreset: async (id: string, preset: string) => {
        const sessions = ctx.get('sessions') as SessionsForkFace | undefined
        const live = sessions?.binding?.(id)?.session
        if (live === undefined) return
        await live.command(`/permission ${preset}`)
      },
      openAgentPermissions: hasAgentPermissionsDestination()
        ? (agentId: string) => { openAgentPermissionsProfile(agentId) }
        : undefined,
    }),
  }, SessionChrome))
  // Global reactive agent activity bridge: mirror workspace persons, open inbox items, and live session status into animated avatars.
  ctx.effect(() => {
    const previous = new Map<string, kit.Activity>()
    const uiSession = ctx.get('uiSession') as UiSessionStatusFace | undefined
    const statusSource = uiSession?.sessionStatus
    const syncActivity = (): void => {
      const people = store.all('person')
      const workSessions = store.all('session')
      const openInbox = store.all('inbox').filter(item => item.status === 'open')
      const liveStatuses = statusSource?.getSnapshot()
      const overrides = selection.getSnapshot()
      const waitingAgents = new Set<string>(openInbox.map(item => item.agent))
      const runningAgents = new Set<string>()
      for (const work of workSessions) {
        if (work.status === 'waiting') waitingAgents.add(work.agent)
        if (work.sessionId !== undefined && liveStatuses !== undefined) {
          const live = liveStatuses.get(work.sessionId)
          if (live?.pendingInteraction !== undefined) waitingAgents.add(work.agent)
          else if (live?.running === true) runningAgents.add(work.agent)
        }
      }
      if (liveStatuses !== undefined) {
        for (const [sid, live] of liveStatuses.entries()) {
          const agent = overrides.get(sid)
          if (agent === undefined) continue
          if (live.pendingInteraction !== undefined) waitingAgents.add(agent)
          else if (live.running === true) runningAgents.add(agent)
        }
      }
      const syncOne = (id: string, next: kit.Activity): void => {
        const prev = previous.get(id)
        if (prev === next) return
        previous.set(id, next)
        if (next === 'approval') kit.emitAgentEvent(id, 'approval-asked')
        else if (next === 'idle' && (prev === 'thinking' || prev === 'tool' || prev === 'reading' || prev === 'writing')) {
          kit.emitAgentEvent(id, 'done')
        } else {
          kit.setAgentActivity(id, next)
        }
      }
      for (const person of people) {
        if (person.kind !== 'agent') continue
        const next: kit.Activity = person.status === 'retired'
          ? 'offline'
          : waitingAgents.has(person.id)
            ? 'approval'
            : runningAgents.has(person.id)
              ? 'thinking'
              : activityOfPerson(person)
        syncOne(person.id, next)
      }
      if (waitingAgents.has(BUILTIN_SESSION_AGENT_ID)
        || runningAgents.has(BUILTIN_SESSION_AGENT_ID)
        || previous.has(BUILTIN_SESSION_AGENT_ID)) {
        const next: kit.Activity = waitingAgents.has(BUILTIN_SESSION_AGENT_ID)
          ? 'approval'
          : runningAgents.has(BUILTIN_SESSION_AGENT_ID)
            ? 'thinking'
            : 'idle'
        syncOne(BUILTIN_SESSION_AGENT_ID, next)
      }
    }
    syncActivity()
    const stopStore = typeof store.subscribe === 'function' ? store.subscribe(syncActivity) : () => {}
    const stopSelection = selection.subscribe(syncActivity)
    const stopStatus = statusSource?.subscribe(syncActivity)
    return () => {
      stopStatus?.()
      stopSelection()
      stopStore()
    }
  }, 'client-ui-comms: reactive agent activity bridge')
  // Global reactive Resident model bridge: keep open Work Sessions in sync even when the user edits
  // an agent from Org & Agents while SessionHeaderAgent is unmounted.
  ctx.effect(() => {
    const observedModels = new Map<string, string | undefined>()
    const syncChangedAgentModels = (): void => {
      const people = store.all('person')
      const changed: Array<{ readonly agentId: string; readonly model: string }> = []
      for (const person of people) {
        if (person.kind !== 'agent' || person.status === 'retired') continue
        const raw = person as PersonEntity & { readonly model?: unknown }
        const nextModel = typeof raw.model === 'string' && raw.model.trim() !== '' ? raw.model.trim() : undefined
        if (!observedModels.has(person.id)) {
          observedModels.set(person.id, nextModel)
          continue
        }
        const prevModel = observedModels.get(person.id)
        if (prevModel === nextModel) continue
        observedModels.set(person.id, nextModel)
        if (nextModel !== undefined) changed.push({ agentId: person.id, model: nextModel })
      }
      if (changed.length === 0) return
      const sessions = ctx.get('sessions') as SessionsForkFace | undefined
      if (sessions?.binding === undefined) return
      const workSessions = store.all('session')
      const overrides = selection.getSnapshot()
      for (const { agentId, model } of changed) {
        const targetSessionIds = new Set<string>()
        for (const work of workSessions) {
          if (work.agent === agentId && work.sessionId !== undefined) targetSessionIds.add(work.sessionId)
        }
        for (const [sid, selectedAgent] of overrides.entries()) {
          if (selectedAgent === agentId && sid !== '__default__') targetSessionIds.add(sid)
        }
        for (const sid of targetSessionIds) {
          if (sessions.binding(sid) === undefined) continue
          void Promise.resolve(syncSessionModel(sid, model, { reason: 'resident-changed' })).catch(() => undefined)
        }
      }
    }
    syncChangedAgentModels()
    const stopStore = typeof store.subscribe === 'function' ? store.subscribe(syncChangedAgentModels) : () => {}
    return () => { stopStore() }
  }, 'client-ui-comms: reactive resident model sync')
  ctx.inject(['entityRegistry'], (scope) => {
    const entityRegistry = scope.get('entityRegistry')
    if (entityRegistry === undefined) return
    scope.effect(() => registerCommsEntityAdapters({
      store,
      entityRegistry,
      self,
      tMessages,
      tSession,
      getLiveSessions: () => ctx.get('sessions'),
      openSession: openVerifiedEntitySession,
      openChannel,
    }), 'client-ui-comms: entity adapters')
  })
}
