/** Browser entry of the communication pages. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { IconMessagesOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-settings-general/client'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-approval/client'
import type { IConversation } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { viewerSessionGrants, type KindName } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { INBOX_LOCALE_NAMESPACE, requestValues, requestWords, withSandboxWords } from '@moonweaveai/orsus-experimental-client-ui-home-inbox/client'
import '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import type { GroupEntity, InboxEntity, PersonEntity } from '../kinds.ts'
import { dmPeer } from '../messages/model.ts'
import { registerCommsEntityAdapters, type LiveSessionsFace, type OpenChannelOptions } from './entity-adapters.ts'
import { registerPagePath } from './paths.ts'
import { hashSource, writeConversationHash } from '../messages/route.ts'
import { createMessagesContainer } from '../messages/container.ts'
import { en as messagesEn, NS as MESSAGES_NS, zh as messagesZh, type CommsMessagesKey } from '../messages/locales.ts'
import { MessagesPage } from '../messages/MessagesPage.tsx'
import type { MessagesPageProps } from '../messages/MessagesPage.tsx'
import { createMessagesRailState } from '../messages/rail-state.ts'
import { MessagesBadge, MessagesNewSheetOverlay, MessagesSidebarView } from '../messages/MessagesSidebarView.tsx'
import { createSessionContainer } from '../session/container.ts'
import { openConversationSession, type ConversationSessionRequest, type ListedWork } from './conversation-session.ts'
import { en as sessionEn, NS as SESSION_NS, zh as sessionZh } from '../session/locales.ts'
import type { UnifiedPermissionMode } from '../session/GrantsPopover.tsx'
import {
  createSessionAgentSelectionStore, resolveResidentModelSelection, resolveSessionAgent, withConversationAgents,
  SessionAssistantIdentity, SessionSystemMark, SessionHeaderAgent, SessionHeroHeading, WorkspaceAgentChip,
  type ModelCatalogGroupFace, type ModelCatalogSource, type ResidentModelSpec, type SessionModelSelection, type SessionModelSync,
  type SessionModelSyncOptions,
} from '../session/SessionAgentSeat.tsx'
import { createSessionStart, type SessionRestoreRemote, type StoppableSession } from '../session/revert-all.ts'
import { SessionApprovalBar } from '../session/SessionApprovalBar.tsx'
import { publishStoredApprovals, type StoredApprovalPublisher } from '../session/stored-approvals.ts'
import { SessionAllowanceNote, SessionApprovalStatus } from '../session/SessionStatusNotes.tsx'
import { ArchivedReferenceNote } from '../session/ArchivedReferenceNote.tsx'
import { SessionChrome, SessionPermissionSeat } from '../session/SessionChrome.tsx'
import { BranchWorktreeRow } from '../session/BranchWorktreeRow.tsx'
import { WorktreeHeaderStatus } from '../session/WorktreeSection.tsx'
import { createWorktreeClient, type WorktreeAction, type WorktreeClient } from '../session/worktrees.ts'
import { SummaryChanges } from '../session/SummaryChanges.tsx'
import '../session/translate.ts'

export type { OpenChannelOptions } from './entity-adapters.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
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

/** Services the pages need before they register. */
export const inject = ['slots', 'locale', 'workspaceStore', 'breadcrumbs']

const NO_CLI_MENTIONS: ReturnType<ClientContext['cliMentionRows']['getSnapshot']> = []

function MessagesIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return <IconMessagesOutlineRegular size={size} />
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
    getSnapshot(): { readonly items: readonly unknown[]; readonly archivedSessionIds?: readonly string[] }
    subscribe(listener: () => void): () => void
  } | undefined
}

/** Whether the workspace catalog lists a Session as archived; a Host without that catalog archives none. */
function archivedSource(ctx: ClientContext, sessionId: string): { getSnapshot(): boolean; subscribe(listener: () => void): () => void } {
  const list = (ctx as { get(name: string): WorkspacesListFace | undefined }).get('workspaces')?.list
  return {
    getSnapshot: () => list?.getSnapshot().archivedSessionIds?.includes(sessionId) === true,
    subscribe: listener => list?.subscribe(listener) ?? (() => {}),
  }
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
  readonly running?: boolean
  readonly origin?: string
  readonly parentId?: string
  readonly parentSessionId?: string
}

/** Optional session controller face for branching, running slash commands, and inspecting blank/model state. */
interface SessionsForkFace {
  fork(opts: { readonly sessionId: string; readonly increaseTitle?: boolean }): Promise<string>
  readonly list?: {
    subscribe?(listener: () => void): () => void
    getSnapshot(): { readonly byId: Readonly<Record<string, SessionListSummaryFace | undefined>> }
  }
  binding?(sessionId: string): {
    readonly session: {
      command(line: string): Promise<
        | { readonly ok: true; readonly value: { readonly matched: boolean } }
        | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
      >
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
    subscribe(listener: () => void): () => void
  }
  load?(): Promise<ModelDirectorySnapshotFace>
  select(selection: SessionModelSelection): Promise<{ readonly ok: boolean } | undefined>
}

/** Optional `modelDirectories` service exposed by `ui-model-selection`. */
interface ModelDirectoryResolverFace {
  directoryFor(sessionId: string): ModelDirectoryFace
}

/** The Session's model directory; absent without `ui-model-selection` or before the Session scope exists. */
function modelDirectoryOf(ctx: ClientContext, sessionId: string): ModelDirectoryFace | undefined {
  const modelDirectories = (ctx as ClientContext & {
    get(key: 'modelDirectories'): ModelDirectoryResolverFace | undefined
  }).get('modelDirectories')
  if (modelDirectories === undefined) return undefined
  try {
    return modelDirectories.directoryFor(sessionId)
  } catch {
    // Session scope may not be materialized yet or the target is an addressed subagent session.
    return undefined
  }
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
    const directory = modelDirectoryOf(ctx, sessionId)
    if (directory === undefined) return Promise.resolve(false)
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
  readonly registerPendingInteraction?: (precedence: () => number) => StoredApprovalPublisher
  readonly sessionStatus?: {
    getSnapshot(): ReadonlyMap<string, { readonly running?: boolean; readonly pendingInteraction?: unknown }>
    subscribe(listener: () => void): () => void
  }
}

/** Optional WeChat page offered by the messages settings plugin. */
interface WechatPageOpener {
  open(): void
}

/** Optional plugin navigation service for opening the external messages profile bundle. */
interface PluginNavigationFace {
  openBundle(packageName: string): void
}

function EmptyDockSeat(): null {
  return null
}

const MESSAGES_PROFILE_BUNDLE = '@moonweaveai/orsus-experimental-messages-profile'

/** The part of the Environment tab opener (client-ui-environment-view) this plugin calls. */
interface EnvironmentTabOpener {
  open(options: { readonly sessionId?: string; readonly surface: 'browser' }): Promise<void>
  openResidentComputer?: MessagesPageProps['openComputer']
}

/**
 * Register the Messages page, its sidebar entry, and Session chrome over the workspace store.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(MESSAGES_NS, { zh: messagesZh, en: messagesEn }), 'client-ui-comms: messages dictionary')
  const store = ctx.workspaceStore
  const self = (): string => store.all('person').find(person => person.self)?.id ?? ''
  const messages = createMessagesContainer(store, self)
  const railState = createMessagesRailState()
  void store.load('doc' as KindName)
  const inboxItems = store.project('inbox', item => item)
  ctx.effect(() => ctx.locale.register(SESSION_NS, { zh: sessionZh, en: sessionEn }), 'client-ui-comms: session dictionary')
  const session = createSessionContainer(store)
  const selection = withConversationAgents(createSessionAgentSelectionStore(store), store)
  const tSession = ctx.locale.bind(SESSION_NS)
  const tMessages = ctx.locale.bind(MESSAGES_NS)
  // The cards of sensitive calls read the copy of the approval namespace that ui-approval registers.
  // Open in takeover shows only while the Environment tab plugin is loaded.
  const cards: ApprovalCards = {
    t: ctx.locale.bind('approval'),
    resolveText: text => ctx.locale.resolveText(text),
    values: requestValues,
    worded: item => withSandboxWords(item, ctx.locale.bind(INBOX_LOCALE_NAMESPACE)),
    words: request => requestWords(request, ctx.locale.bind(INBOX_LOCALE_NAMESPACE),
      id => session.hooks.people.getSnapshot().find(person => person.id === id)?.name),
    get onOpenTakeover() {
      const tab = ctx.get('environmentViewTab') as EnvironmentTabOpener | undefined
      if (tab === undefined) return undefined
      return (item: InboxEntity) => {
        const sessionId = item.toolCall?.sessionId
        void tab.open({ surface: 'browser', ...(sessionId === undefined ? {} : { sessionId }) })
      }
    },
  }
  // Read at render, so the button follows whether the Environment tab is installed.
  const tabOfAgentComputers = (): MessagesPageProps['openComputer'] =>
    (ctx.get('environmentViewTab') as EnvironmentTabOpener | undefined)?.openResidentComputer
  registerPagePath(ctx, MESSAGES_PANEL, () => tMessages('messages'))
  const configureSources = (): void => {
    const nav = ctx.get('pluginNavigation') as PluginNavigationFace | undefined
    if (nav !== undefined) nav.openBundle(MESSAGES_PROFILE_BUNDLE)
    else ctx.get('layout')?.selectPanel('customize' as MainPanelId)
  }
  // Read at render, so the button follows whether the WeChat page is installed.
  const openWeChatPage = (): (() => void) | undefined => {
    const page = ctx.get('uiWechat') as WechatPageOpener | undefined
    return page === undefined ? undefined : () => { page.open() }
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
    railState.setSelectedChannelId(cleanChannelId)
    ctx.get('layout')?.selectPanel(MESSAGES_PANEL)
    // Selecting the panel writes the page address first, so the conversation is added to it afterwards.
    writeConversationHash(cleanChannelId)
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
  // The CLI agent group of the `@` list; its plugin may mount after this page, or not at all.
  const cliListeners = new Set<() => void>()
  const tellCliListeners = (): void => { for (const listener of cliListeners) listener() }
  ctx.inject(['cliMentionRows'], (scope) => {
    const rows = kit.optionalService(scope, 'cliMentionRows') as ClientContext['cliMentionRows'] | undefined
    if (rows === undefined) return
    scope.effect(() => {
      const stop = rows.subscribe(tellCliListeners)
      tellCliListeners()
      return () => {
        stop()
        tellCliListeners()
      }
    }, 'comms: CLI agent mentions')
  })
  const cliMentions: ClientContext['cliMentionRows'] = {
    getSnapshot: () => (kit.optionalService(ctx, 'cliMentionRows') as ClientContext['cliMentionRows'] | undefined)
      ?.getSnapshot() ?? NO_CLI_MENTIONS,
    subscribe: (listener) => {
      cliListeners.add(listener)
      return () => { cliListeners.delete(listener) }
    },
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: MESSAGES_PANEL, locale: MESSAGES_NS,
    children: { 'messages.composer.worker': { kind: 'list', scope: 'root' } },
    inject: () => ({
      hooks: {
        ...messages.hooks,
        allowances: session.hooks.allowances,
        plugins: session.hooks.plugins,
        workSessions: session.hooks.workSessions,
        spaceDefaultAutonomy: spaceDefaultAutonomySource,
        railState,
        hash: hashSource,
        cliMentions,
      },
      railState,
      act: messages.act,
      reload: messages.reload,
      loadActivity: messages.loadActivity,
      self: self(),
      t: tMessages,
      sessionT: tSession,
      onFocusChannel,
      onOpenConversations: ctx.get('sidebarNavigation') === undefined
        ? undefined
        : () => { ctx.get('sidebarNavigation')?.openView(MESSAGES_PANEL) },
      onOpenAgentPermissions: hasAgentPermissionsDestination() ? openAgentPermissionsProfile : undefined,
      onOpenWorkSession: (sessionId: string, options?: { readonly turnSeq?: number }) => {
        const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceNavigation | undefined
        uiWorkspace?.openSession(sessionId, options)
      },
      startWorkSession: (request: ConversationSessionRequest) => openConversationSession({
        get: name => kit.optionalService(ctx, name),
        listed: () => (ctx.get('sessions') as { readonly list?: { getSnapshot(): { readonly byId: Record<string, ListedWork> } } } | undefined)
          ?.list?.getSnapshot().byId ?? {},
        agentOf: sessionId => session.hooks.workSessions.getSnapshot().items.find(row => row.sessionId === sessionId)?.agent,
        bind: async (sessionId, agent, title) => { await messages.act('bindSessionAgent', { sessionId, agent, title }) },
        closePanel: () => { (ctx.get('layout') as { selectPanel(id: null): void } | undefined)?.selectPanel(null) },
      }, request),
      onConfigureSources: configureSources,
      ...(openWeChatPage() === undefined ? {} : { onOpenWeChat: openWeChatPage() }),
      ...(tabOfAgentComputers() === undefined ? {} : { openComputer: tabOfAgentComputers() }),
      cards,
    }),
  }, MessagesPage))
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
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: MESSAGES_PANEL, order: 15, locale: MESSAGES_NS, label: () => tMessages('messages'),
  }, MessagesIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: MESSAGES_PANEL, locale: MESSAGES_NS,
    inject: () => ({ hooks: { groups: messages.hooks.groups } }),
  }, MessagesBadge))
  ctx.slots.inject('sidebar.panel.view', () => ctx.slots.register({
    name: 'sidebar.panel.view', id: MESSAGES_PANEL, locale: MESSAGES_NS,
    children: { 'messages.row.badge': { kind: 'list', scope: 'root' }, 'messages.sidebar.footer': { kind: 'list', scope: 'root' } },
    inject: () => ({
      hooks: {
        groups: messages.hooks.groups,
        messages: messages.hooks.messages,
        people: messages.hooks.people,
        inbox: messages.hooks.inbox,
        railState,
      },
      railState,
      act: messages.act,
      reload: messages.reload,
      cards,
      panelId: MESSAGES_PANEL,
      self: self(),
      t: tMessages,
      onOpenChannel: (channelId: string) => { openChannel(channelId) },
    }),
  }, MessagesSidebarView))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'comms-messages-new-sheet', locale: MESSAGES_NS,
    inject: () => ({
      hooks: {
        groups: messages.hooks.groups,
        people: messages.hooks.people,
        railState,
      },
      railState,
      self: self(),
      t: tMessages,
      act: messages.act,
      onOpenChannel: (channelId: string) => { openChannel(channelId) },
    }),
  }, MessagesNewSheetOverlay))
  // Render Work Session / Main Agent runtime tool-draft and background permission requests directly above the composer.
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'comms-session-approval', order: 30, locale: SESSION_NS,
    inject: () => ({
      hooks: { workSessions: session.hooks.workSessions, people: session.hooks.people, items: inboxItems },
      selection,
      act: session.act,
      cards,
      lockReason: () => tSession('onlyDeciders'),
    }),
  }, SessionApprovalBar))
  ctx.slots.inject('conversation.chat.turnNote', () => ctx.slots.register({
    name: 'conversation.chat.turnNote', id: 'comms-session-allowance', locale: SESSION_NS,
    inject: sessionId => ({
      hooks: {
        workSessions: session.hooks.workSessions, people: session.hooks.people, allowances: session.hooks.allowances,
        archived: archivedSource(ctx, sessionId),
      },
      selection,
      act: session.act,
      t: tSession,
    }),
  }, SessionAllowanceNote))
  ctx.slots.inject('conversation.session.archivedNote', () => ctx.slots.register({
    name: 'conversation.session.archivedNote', id: 'comms-group-references', locale: SESSION_NS,
    inject: () => ({
      hooks: { messages: messages.hooks.messages, groups: messages.hooks.groups, workSessions: session.hooks.workSessions },
      t: tSession,
    }),
  }, ArchivedReferenceNote))
  ctx.slots.inject('conversation.session.header.status', () => ctx.slots.register({
    name: 'conversation.session.header.status', id: 'comms-session-approval-status', locale: SESSION_NS,
    inject: () => ({ hooks: { items: inboxItems }, t: tSession }),
  }, SessionApprovalStatus))
  // The Session header and turn details show activity and usage, so the composer dock leaves out their default pills.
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
  const modelCatalogOf = (sessionId: string): ModelCatalogSource | undefined => {
    const store = modelDirectoryOf(ctx, sessionId)?.store
    return store === undefined ? undefined
      : { getSnapshot: () => store.getSnapshot().groups, subscribe: listener => store.subscribe(listener) }
  }
  const agentSeatInject = () => ({
    hooks: { workSessions: session.hooks.workSessions, people: session.hooks.people },
    selection,
    onOpenPeople: ctx.get('layout') === undefined ? undefined : () => { ctx.get('layout')?.selectPanel('org-chart' as MainPanelId) },
    onSyncSessionModel: syncSessionModel,
    resolveSubagentIdentity,
    modelCatalogOf,
    t: tSession,
  })
  ctx.slots.inject('conversation.hero.agentPreset', () => ctx.slots.register({
    name: 'conversation.hero.agentPreset', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, WorkspaceAgentChip))
  ctx.slots.inject('conversation.hero.heading', () => ctx.slots.register({
    name: 'conversation.hero.heading', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionHeroHeading))
  ctx.slots.inject('conversation.session.header.agent', () => ctx.slots.register({
    name: 'conversation.session.header.agent', priority: -10, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionHeaderAgent))
  ctx.slots.inject('conversation.chat.system-mark', () => ctx.slots.register({
    name: 'conversation.chat.system-mark', locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionSystemMark))
  ctx.slots.inject('conversation.chat.assistant.identity', () => ctx.slots.register({
    name: 'conversation.chat.assistant.identity', id: 'comms-session-assistant-identity', order: 0, locale: SESSION_NS,
    inject: agentSeatInject,
  }, SessionAssistantIdentity))
  // The branch seat and the permission seat read the same Session agent and act on the same container.
  const worktrees = createWorktreeClient()
  const refreshWorktree = (id: string): void => { void worktrees.refresh(id) }
  ctx.slots.inject('conversation.session.header.status', () => ctx.slots.register({
    name: 'conversation.session.header.status', id: 'comms-session-worktree', locale: SESSION_NS,
    inject: () => ({ hooks: { worktrees: worktrees.states }, refreshWorktree, t: tSession }),
  }, WorktreeHeaderStatus))
  const openBranchWorktree: WorktreeClient['openCopy'] = (sourceId, childId, name) => worktrees.openCopy(sourceId, childId, name)
  ctx.slots.inject('conversation.chat.branch.workspace', () => ctx.slots.register({
    name: 'conversation.chat.branch.workspace', locale: SESSION_NS,
    inject: () => ({ hooks: { worktrees: worktrees.states }, refreshWorktree, openBranchWorktree, t: tSession }),
  }, BranchWorktreeRow))
  const sessionSeatInject = () => ({
    hooks: { ...session.hooks, worktrees: worktrees.states },
    refreshWorktree,
    runWorktree: (id: string, action: WorktreeAction) => worktrees.run(id, action),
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
    reviewChanges: (id: string) => {
      const conversation = ctx.get('conversation') as { changesViews: { show(sessionId: string): boolean } } | undefined
      if (conversation?.changesViews.show(id) === true) return
      const sidebar = ctx.get('sidebarRight') as { openTabIn(sessionId: string, kind: string): void } | undefined
      sidebar?.openTabIn(id, 'review')
    },
    setSessionPermissionPreset: async (id: string, preset: string) => {
      const sessions = ctx.get('sessions') as SessionsForkFace | undefined
      const live = sessions?.binding?.(id)?.session
      if (live === undefined) throw new Error('this session is not materialized yet')
      const result = await live.command(`/permission ${preset}`)
      if (!result.ok) throw new Error(`permission switch failed: ${result.error.code}: ${result.error.message}`)
      if (!result.value.matched) throw new Error('the host offers no /permission command')
    },
    openAgentPermissions: hasAgentPermissionsDestination()
      ? (agentId: string) => { openAgentPermissionsProfile(agentId) }
      : undefined,
  })
  ctx.slots.inject('conversation.composer.location', () => ctx.slots.register({
    name: 'conversation.composer.location', id: 'comms-session', order: 10, locale: SESSION_NS,
    inject: sessionSeatInject,
  }, SessionChrome))
  const start = createSessionStart(
    () => kit.optionalService(ctx, 'remote.session') as SessionRestoreRemote | undefined,
    sessionId => (ctx.get('sessions') as { binding(id: string): { readonly session: StoppableSession } | undefined } | undefined)
      ?.binding(sessionId)?.session,
  )
  ctx.slots.inject('workbench.summary.changes', () => ctx.slots.register({
    name: 'workbench.summary.changes', locale: SESSION_NS,
    inject: () => ({
      hooks: { workSessions: session.hooks.workSessions, checkpoints: session.hooks.checkpoints, people: session.hooks.people },
      act: session.act,
      start,
    }),
  }, SummaryChanges))
  // Shadows the generic preset select so the footer keeps one permission selector: the unified agent modes.
  ctx.slots.inject('conversation.input.permission', () => ctx.slots.register({
    name: 'conversation.input.permission', priority: -10, locale: SESSION_NS,
    inject: sessionSeatInject,
  }, SessionPermissionSeat))
  ctx.slots.inject('conversation.side.permission', () => ctx.slots.register({
    name: 'conversation.side.permission', priority: -10, locale: SESSION_NS,
    inject: sessionSeatInject,
  }, SessionPermissionSeat))
  ctx.inject(['conversation'], (scope) => {
    const conversation = scope.get('conversation') as IConversation
    scope.effect(() => {
      let release: (() => void) | undefined
      let applied: string | undefined
      const follow = (): void => {
        const granted = viewerSessionGrants(session.hooks.people.getSnapshot())
        const next = granted === undefined ? undefined : JSON.stringify(granted)
        if (next === applied) return
        applied = next
        const previous = release
        // The new block is raised before the old one is dropped, so no composer opens in between.
        release = granted === undefined
          ? undefined
          : conversation.blocks.guard({ reason: tSession('viewerComposer'), lockStop: true, exceptSessions: granted })
        previous?.()
      }
      const stop = session.hooks.people.subscribe(follow)
      follow()
      return () => { stop(); release?.() }
    }, 'client-ui-comms: viewer composer block')
    scope.effect(() => conversation.agentNames.provide({
      nameOf: sessionId => resolveSubagentIdentity(sessionId, store.all('person'))?.name
        ?? resolveSessionAgent(selection.getSnapshot(), sessionId, store.all('session'), store.all('person'), {
          // The same name as above the messages: Orsus answers where no agent is assigned.
          fallbackToFirst: false, includeBuiltinFallback: true,
        })?.name,
      subscribe: (listener) => {
        const stopStore = store.subscribe(listener)
        const stopSelection = selection.subscribe(listener)
        return () => { stopStore(); stopSelection() }
      },
    }), 'comms session agent names')
  })
  ctx.inject(['uiSession'], (scope) => {
    const uiSession = scope.get('uiSession') as UiSessionStatusFace | undefined
    // A request of the running turn outranks a stored one, because it takes over the composer.
    const publish = uiSession?.registerPendingInteraction?.(() => -1)
    if (publish === undefined) return
    scope.effect(() => publishStoredApprovals(publish, () => store.all('inbox'), listener => store.subscribe(listener)), 'client-ui-comms: stored approval status')
  })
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
      getLiveSessions: () => kit.optionalService(ctx, 'sessions') as LiveSessionsFace | undefined,
      openSession: openVerifiedEntitySession,
      openChannel,
    }), 'client-ui-comms: entity adapters')
  })
}
