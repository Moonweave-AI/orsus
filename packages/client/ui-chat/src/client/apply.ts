/** Register the Chat Conversation target, renderers, stats, and details surface. */
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type { Context } from '@moonweaveai/cordis'
import type { InboxState } from '@moonweaveai/orsus-agent/types'
import type { ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import { cutBeforeMessage } from './chat/edit-cut.ts'
import type { SessionBinding } from '@moonweaveai/orsus-api-session-controller/client'
import type { GroupKey } from '@moonweaveai/orsus-client-ui-conversation/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-browser/client'
import type {} from '@moonweaveai/orsus-client-ui-input-trigger/client'
// The `file` entry of `SidebarRightResourceParamsMap`, which types `{ params: { line } }` below.
import type {} from '@moonweaveai/orsus-client-ui-sidebar-documentpreview/client'
import { fileAddressFor } from '@moonweaveai/orsus-util-workspace-path'
// Type-only service and declaration merges used by the apply world.
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type { SessionDeepLinkAnchor } from '@moonweaveai/orsus-client-ui-workspace/client'
import type {
  ChatFlowDataInjected, ChatFlowInjected, ChatNodeInjected, ChatScrollPosition, ChatViewInjected,
  QuotaNoticeInjected, QuotaNoticeState, TurnTailOwnerProps,
} from './contract/slots.ts'
import type { ChatSnapshot } from './contract/snapshot.ts'
import { EMPTY_CHAT_SNAPSHOT } from './contract/snapshot.ts'
import { ApprovalCommand } from './chat/ApprovalCommand.tsx'
import { ChatView } from './chat/ChatView.tsx'
import { ChatNavigationService } from './navigation.ts'
import { ChatFlow } from './chat/ChatFlow.tsx'
import { registerChatNodeRenderers } from './chat/register-node-renderers.ts'
import { UserContent } from './chat/UserContent.tsx'
import { ActivityPill, UsagePill } from './chat/StatsPills.tsx'
import { registerConversationNodes } from './conversation-nodes/register.ts'
import { QuotaNoticeHost } from './chat/QuotaNoticeHost.tsx'
import { TakeoverComposerBar, type TakeoverComposerBarInjected } from './chat/TakeoverComposerBar.tsx'
import {
  UnverifiedInputStopNotice, type UnverifiedInputStopNoticeInjected,
} from './chat/UnverifiedInputStopNotice.tsx'
import {
  CHAT_SCREEN_OPEN_EVENT, COMPUTER_TAKEOVER_HAND_BACK_EVENT,
  COMPUTER_TAKEOVER_STAY_PAUSED_EVENT, createComputerControlTracker,
  type ComputerControlSessionTracker, type ComputerTakeoverState,
  type UnverifiedInputStopNoticeState,
} from './chat/computer-control-state.ts'
import { en, NS, zh } from './locale.ts'
import { TranscriptViewRow, type TranscriptViewRowInjected } from './settings/TranscriptViewRow.tsx'
import { createChatStore } from './stores.ts'
import { TranscriptViewPolicy } from './transcript-view.ts'
import { derivePresentationPolicy } from './presentation-policy.ts'
import { CHAT_SETTINGS_NAMESPACE, DEFAULT_LINK_OPENING, DEFAULT_TRANSCRIPT_VIEW_MODE, type ChatSettings } from '../chat-settings.ts'
import { LinkOpeningRow, type LinkOpeningRowInjected } from './settings/LinkOpeningRow.tsx'
import { PerformanceUsageRow, type PerformanceUsageRowInjected } from './settings/PerformanceUsageRow.tsx'
import { PerformanceUsagePolicy } from './performance-usage.ts'
import { useTurnDataValue } from './chat/use-turn-data.ts'
import { bindDisclosure } from './chat/use-disclosure.ts'
import { useFlowHidden, useMotionHidden } from './chat/flow-motion.ts'

const ABSENT_AGENT_NAME: ObservableSnapshot<string | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}
const ABSENT_ARCHIVED: ObservableSnapshot<boolean> = {
  getSnapshot: () => false,
  subscribe: () => () => {},
}
const ABSENT_DEEP_LINK: ObservableSnapshot<SessionDeepLinkAnchor | null> = {
  getSnapshot: () => null,
  subscribe: () => () => {},
}

const ABSENT_TAKEOVER: ObservableSnapshot<ComputerTakeoverState | null> = {
  getSnapshot: () => null,
  subscribe: () => () => {},
}

const ABSENT_UNVERIFIED_NOTICE: ObservableSnapshot<UnverifiedInputStopNoticeState | null> = {
  getSnapshot: () => null,
  subscribe: () => () => {},
}

interface OptionalScreenSessionService {
  readonly available?: boolean | undefined
  readonly active?: ObservableSnapshot<boolean> | undefined
  open?: (options?: { readonly source?: string; readonly sessionId?: string }) => void | Promise<void>
  pauseForTakeover?: (options?: { readonly source?: string; readonly sessionId?: string }) => void | Promise<void>
  handBack?: (options?: { readonly sessionId?: string; readonly takeoverId?: string }) => void | Promise<void>
  setStayPaused?: (options: {
    readonly sessionId?: string
    readonly takeoverId?: string
    readonly pinned: boolean
  }) => void | Promise<void>
}

interface OptionalDesktopScreenBridge {
  open?: (detail?: { readonly source?: string; readonly sessionId?: string }) => void | Promise<void>
  subscribe?: (listener: (state: { readonly active: boolean }) => void) => () => void
}

function readOptionalScreenService(scope: Context): OptionalScreenSessionService | undefined {
  const candidate = (scope as { get(name: string): unknown }).get('screenSessionEntry')
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

function readDesktopScreenBridge(): { readonly desktopPresent: boolean; readonly bridge?: OptionalDesktopScreenBridge } {
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: { readonly screen?: OptionalDesktopScreenBridge }
    }
  ).orsusDesktop
  if (carrier === undefined) return { desktopPresent: false }
  return {
    desktopPresent: true,
    ...(carrier.screen === undefined ? {} : { bridge: carrier.screen }),
  }
}

function dispatchWindowEvent(name: string, detail: unknown): void {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  globalThis.dispatchEvent(new CustomEvent(name, { detail }))
}

/** Bind group and header visibility to the viewport of one flow render. */
export const CHAT_FLOW_INJECT: ChatFlowInjected = {
  hooks: {
    groupAction: (_standard, { motion }) => function useGroupAction(hidden, reveal) {
      return useFlowHidden(hidden, reveal, motion)
    },
    groupHeaderAction: (_standard, { motion }) => function useGroupHeaderAction(ref, hidden) {
      useMotionHidden(ref, hidden, motion)
    },
  },
}

/** Bind node-local sources and forward the flow's existing visibility hook. */
export const CHAT_NODE_INJECT: ChatNodeInjected = {
  hooks: {
    turnData: (_standard, { turnData }) => function useTurnData(key) {
      return useTurnDataValue(turnData, key)
    },
    disclosure: (_standard, { disclosureReset }) => bindDisclosure(disclosureReset),
    groupAction: (_standard, { useGroupAction }) => useGroupAction,
  },
}

/** Services required by the Chat target and its presentation registrations. */
export const inject = [
  'slots', 'sessions', 'uiWorkspace', 'uiSession', 'uiConversation', 'locale',
  'configForms', 'remote', 'remote.session', 'sidebarRight',
]

/**
 * Mount all Chat-owned contributions.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  const navigation = new ChatNavigationService(ctx)
  const quotaNotice = createSnapshotStore<QuotaNoticeState | null>(null)
  let quotaNoticeSeq = 0
  // Each hold is its own token, so a release can only drop the hold it was
  // issued for: one arriving after a dismissal or a later acquisition leaves
  // that newer hold alone.
  const quotaNoticeHolds = new Set<symbol>()
  const chatSources = new WeakMap<SessionBinding, ObservableSnapshot<ChatSnapshot>>()
  const quotaSubscriptions = new Set<() => Promise<void>>()
  ctx.effect(() => async () => {
    await Promise.all([...quotaSubscriptions].map(dispose => dispose()))
  }, 'ui-chat: live quota notices')
  const chatSource = (binding: SessionBinding): ObservableSnapshot<ChatSnapshot> => {
    let source = chatSources.get(binding)
    if (source === undefined) {
      // One live quota failure publishes one frame-wide notice; history
      // replacement or paging never does, because an old failure scrolling
      // back into view is not news.
      const dispose = binding.ctx.effect(() => {
        const stop = binding.eventSource.subscribe(() => {
          const { change } = binding.eventSource.getSnapshot()
          if (change.kind !== 'append') return
          for (const { event } of change.entries) {
            if (event.type !== 'turn/end' || event.data.reason.kind !== 'error') continue
            const { code } = event.data.reason.error
            if (quotaNoticeHolds.size > 0 || (code !== 'QUOTA' && code !== 'ACCOUNT_QUOTA')) continue
            quotaNotice.set({ code, seq: ++quotaNoticeSeq })
          }
        })
        return () => {
          stop()
          chatSources.delete(binding)
          quotaSubscriptions.delete(dispose)
        }
      }, 'ui-chat: Provider binding quota notices')
      quotaSubscriptions.add(dispose)
      const target = ctx.uiConversation.binding(binding).target('chat')
      source = {
        getSnapshot: () => target.getSnapshot() ?? EMPTY_CHAT_SNAPSHOT,
        subscribe: listener => target.subscribe(listener),
      }
      chatSources.set(binding, source)
    }
    return source
  }
  registerConversationNodes(ctx)
  ctx.uiSession.provide({
    hooks: ['chat'],
    resolve: binding => ({ hooks: { chat: chatSource(binding) } }),
  })

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-chat: dictionaries')
  const t = ctx.locale.bind(NS)
  const chatStore = createChatStore()
  const chatScrollPositions = new Map<SessionId, ChatScrollPosition>()
  const chatSettings = ctx.configForms.get<ChatSettings>(CHAT_SETTINGS_NAMESPACE)
  const linkOpening = createSnapshotStore(chatSettings.getSnapshot().value?.linkOpening ?? DEFAULT_LINK_OPENING)
  ctx.effect(() => chatSettings.subscribe(() => {
    const accepted = chatSettings.getSnapshot().value?.linkOpening
    if (accepted !== undefined) linkOpening.set(accepted)
  }))
  ctx.inject(['sidebarRightTabs'], (scope) => {
    const tabs = scope.sidebarRightTabs
    const browserAvailable: ObservableSnapshot<boolean> = {
      getSnapshot: () => tabs.get('browser') !== undefined,
      subscribe: listener => tabs.subscribe(listener),
    }
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item',
      id: 'link-opening',
      order: 17,
      locale: NS,
      inject: (): LinkOpeningRowInjected => ({
        hooks: { linkOpening, browserAvailable },
        setLinkOpening: (destination) => {
          linkOpening.set(destination)
          void chatSettings.set('linkOpening', destination).catch((_error: unknown) => {
            // The local choice remains usable when persistence is unavailable.
          })
        },
      }),
    }, LinkOpeningRow))
  })
  const transcriptView = new TranscriptViewPolicy(chatSettings, DEFAULT_TRANSCRIPT_VIEW_MODE)
  const presentation = derivePresentationPolicy(transcriptView.mode, transcriptView.collapseTiming)
  const performancePolicy = new PerformanceUsagePolicy(chatSettings)
  ctx.effect(() => () => { transcriptView.dispose(); performancePolicy.dispose() })
  const performanceUsage = performancePolicy.mode
  const archivedSource = (sessionId: SessionId): ObservableSnapshot<boolean> => {
    const workspaceList = ctx.get('workspaces')?.list
    return workspaceList === undefined ? ABSENT_ARCHIVED : {
      getSnapshot: () => workspaceList.getSnapshot().archivedSessionIds.includes(sessionId),
      subscribe: (listener: () => void) => workspaceList.subscribe(listener),
    }
  }
  registerChatNodeRenderers(ctx, performanceUsage, presentation, sessionId => ({
    ...ctx.get('settingsNavigation') === undefined ? {} : { openModelSettings: () => {
      (ctx.get('settingsNavigation') as { readonly openSection: (id: string) => void } | undefined)?.openSection('models')
    } },
    resume: () => {
      void ctx.sessions.binding(sessionId)?.session.prompt([{ type: 'text', text: t('message.resume') }], 'queue').catch(() => {
        // Submission errors surface through the session snapshot's promptError state.
      })
    },
    hooks: {
      agentName: ctx.get('conversation')?.agentNames.observe(sessionId) ?? ABSENT_AGENT_NAME,
      archived: archivedSource(sessionId),
    },
  }))
  ctx.slots.registerFactory({
    name: 'conversation.chat.user.content', scope: 'session', locale: NS,
    children: { 'conversation.chat.user.images': { kind: 'single', scope: 'session' } },
  }, UserContent)

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'performance-usage',
    order: 30,
    locale: NS,
    inject: (): PerformanceUsageRowInjected => ({
      hooks: { performanceUsage },
      setPerformanceUsage: (mode) => { performancePolicy.setMode(mode) },
    }),
  }, PerformanceUsageRow))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'transcript-view',
    order: 12,
    locale: NS,
    inject: (): TranscriptViewRowInjected => ({
      hooks: { transcriptView: transcriptView.mode, collapseTiming: transcriptView.collapseTiming },
      setTranscriptView: (mode) => { transcriptView.setMode(mode) },
      setCollapseTiming: (timing) => { transcriptView.setCollapseTiming(timing) },
    }),
  }, TranscriptViewRow))

  const nodeSources = (binding: SessionBinding): ChatFlowDataInjected => {
    const chat = chatSource(binding)
    const conversation = ctx.uiConversation.binding(binding)
    return {
      hooks: { presentation },
      keyedHooks: {
        chatNode: key => chat.getSnapshot().nodes.source(key),
        chatNodeBottom: key => chat.getSnapshot().nodes.bottomSource(key),
        chatNodeProcess: key => chat.getSnapshot().nodes.processSource(key),
        chatGroup: key => conversation.snapshot.getSnapshot().views.grouped('chat')?.groupSource(key as GroupKey),
      },
    }
  }

  ctx.slots.inject('conversation.chat.flow', () => ctx.slots.register({
    name: 'conversation.chat.flow', locale: NS, store: chatStore,
    children: {
      'conversation.chat.node': { kind: 'keyed', scope: 'session', inject: CHAT_NODE_INJECT },
    },
    inject: (sessionId: SessionId): ChatFlowDataInjected => {
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) throw new Error(`ui-chat: unknown session "${sessionId}"`)
      return nodeSources(binding)
    },
  }, ChatFlow))

  ctx.slots.inject('conversation.view', () => {
    const disposeView = ctx.slots.register({
      name: 'conversation.view',
      id: 'chat',
      order: 0,
      label: () => t('view.chat'),
      locale: NS,
      children: {
        'conversation.chat.flow': { kind: 'single', scope: 'session', inject: CHAT_FLOW_INJECT },
        'conversation.chat.branch.workspace': { kind: 'single', scope: 'session' },
      },
      store: chatStore,
      inject: (sessionId: SessionId): ChatViewInjected => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) throw new Error(`ui-chat: unknown session "${sessionId}"`)
        const session = binding.session
        const chat = chatSource(binding)
        return {
          ...nodeSources(binding),
          hooks: {
            ...nodeSources(binding).hooks,
            messageNavigation: navigation.source(sessionId),
            agentName: ctx.get('conversation')?.agentNames.observe(sessionId) ?? ABSENT_AGENT_NAME,
            archived: archivedSource(sessionId),
            deepLinkAnchor: (
              ctx.uiWorkspace as { readonly deepLinkAnchor?: ObservableSnapshot<SessionDeepLinkAnchor | null> }
            ).deepLinkAnchor ?? ABSENT_DEEP_LINK,
          },
          acknowledgeNavigation: (destination) => { navigation.acknowledge(sessionId, destination) },
          acknowledgeDeepLink: (anchor) => { ctx.uiWorkspace.acknowledgeDeepLink(anchor) },
          fileMentions: (owner: TurnTailOwnerProps) => ctx.get('chatFileMentions')?.forClosing(owner, sessionId),
          // Files open in the right Sidebar, not in a desktop application: the
          // content stays in the product, beside the conversation that produced
          // it. A relative path, or an absolute one inside the session's
          // workspace, is addressed under this session's scope,
          // `orsus-resource://file/session/<id>/<path>`; an absolute path
          // elsewhere keeps its absolute spelling in the same Session's address.
          // Which tab type claims the
          // address is the Sidebar's decision, not this call site's.
          // A line travels as a navigation parameter, not as part of the
          // address: the file is one piece of content whether it is opened at
          // its top or at line 400, so the same tab is revealed and told where
          // to land.
          openFile: async (path, options) => {
            const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
            const url = fileAddressFor(sessionId, cwd, path)
            if (options?.line === undefined) ctx.sidebarRight.openResource(url)
            else ctx.sidebarRight.openResource(url, { params: { line: options.line } })
            await Promise.resolve()
          },
          openInternalLink: href => navigation.openContentLink(href),
          onActionPrompt: (prompt) => {
            const trimmed = prompt.trim()
            // An archived Session takes no prompt, so a link in its transcript drafts none.
            if (trimmed === '' || ctx.sessions.binding(sessionId) !== binding
              || archivedSource(sessionId).getSnapshot()) return
            const conversation = ctx.get('conversation')
            if (conversation !== undefined) {
              const input = conversation.input.for(binding.ctx)
              // The prompt goes after what the person already typed.
              const { draft, occurrences, claim } = input.state.getSnapshot()
              if (draft.trim() === '') input.setDraft(trimmed)
              else if (!draft.trimEnd().endsWith(trimmed)) {
                // Chips are positions in the text, so the text before the prompt stays as it is, up to the last chip.
                const chipsEnd = occurrences.reduce((end, chip) => Math.max(end, chip.offset + chip.length), 0)
                const typed = draft.slice(0, Math.max(chipsEnd, draft.trimEnd().length))
                input.setDraft({
                  text: `${typed}\n\n${trimmed}`,
                  references: occurrences,
                  ...claim === undefined ? {} : { command: { token: claim.token } },
                })
              }
              input.focus()
              return
            }
            void session.prompt([{ type: 'text', text: trimmed }], 'queue').catch(() => {
              // Submission errors surface through the session snapshot's promptError state.
            })
          },
          openExternalLink: (url) => {
            if (linkOpening.getSnapshot() === 'sidebar' && ctx.get('sidebarRightTabs')?.get('browser') !== undefined) {
              ctx.sidebarRight.openTab('browser', { params: { url } })
            } else {
              window.open(url, '_blank', 'noopener,noreferrer')
            }
          },
          loadOlder: () => { void session.loadOlder() },
          loadThrough: seq => session.loadThrough(seq),
          loadImage: Object.assign(
            (attachment: ImageAttachmentRef) => ctx.uiConversation.imageUrl(sessionId, attachment),
            { peek: (attachment: ImageAttachmentRef) => ctx.uiConversation.peekImageUrl(sessionId, attachment) },
          ),
          chatScroll: {
            save: (position) => {
              if (position === null) chatScrollPositions.delete(sessionId)
              else chatScrollPositions.set(sessionId, position)
            },
            read: () => chatScrollPositions.get(sessionId) ?? null,
          },
          editMessage: async (seq, text) => {
            const atSeq = cutBeforeMessage(binding.eventSource.getSnapshot().entries, seq)
            if (atSeq === undefined) return false
            let childId: SessionId | undefined
            try {
              await ctx.sessions.fork({ sessionId, atSeq, increaseTitle: true, onCreated: (id) => { childId = id } })
            } catch (error) {
              // Either no branch exists, or the branch exists and only its title failed.
              ctx.logger.warn(error, 'ui-chat: branching before an edited message failed')
            }
            if (childId === undefined) return false
            ctx.uiWorkspace.openSession(childId)
            using child = ctx.sessions.retain(childId, { source: 'controllerOperation' })
            const sent = await child.ready
              .then(async (branch) => {
                // The branch inherits the messages that waited at the cut. They belong to the source Session,
                // and one of them can be the unedited text, so none may reach the agent with the edited message.
                const inbox = branch.session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
                const waiting = inbox === undefined ? [] : [...inbox['next-turn'], ...inbox['next-step']]
                for (const { id } of waiting.filter(message => message.source.kind === 'user')) {
                  const removed = await branch.session.updateQueue(id, { kind: 'remove' })
                  if (!removed.ok && removed.error.code !== 'session/queue-item-not-found') return { ok: false as const }
                }
                return branch.session.prompt([{ type: 'text', text }], 'queue')
              })
              .then(result => result.ok, (error: unknown) => {
                ctx.logger.warn(error, 'ui-chat: sending an edited message failed')
                return false
              })
            // The branch stays open; an unsent edit waits in its composer.
            if (!sent) ctx.get('conversation')?.input.for(child.binding.ctx).setDraft(text)
            return true
          },
          forkAt: async (seq) => {
            const turn = [...chat.getSnapshot().timeline.turns.values()].find(turn => turn.end?.seq === seq)
            const messageId = turn?.data.get('turn-tail')?.closing?.finalNode.messageId
            return ctx.sessions.fork({ sessionId, atSeq: seq, onCreated: (childId) => {
              ctx.get('productAnalytics')?.track('branch_session_click', { session_id: childId, parent_session_id: sessionId, ...messageId === undefined ? {} : { parent_message_id: messageId }, click_position: 'footer' })
            } })
          },
          openBranch: async (childId, name) => {
            using child = ctx.sessions.retain(childId, { source: 'controllerOperation' })
            const branch = await child.ready
            const renamed = await branch.session.rename(name)
            if (!renamed.ok) throw new Error(renamed.error.message)
            ctx.uiWorkspace.openSession(childId)
          },
          sessionTitle: () => ctx.sessions.list.getSnapshot().byId[sessionId]?.title,
        }
      },
    }, ChatView)
    return disposeView
  })

  // The quota notice host lives in the frame-wide layer so a notice outlives
  // the Chat panel that reported it. Its chain child lets a package with a
  // billing surface claim the one live notice without importing Chat.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'chat.quota-notice', locale: NS,
    children: { 'shell.quota-notice': { kind: 'chain', scope: 'root' } },
    inject: (): QuotaNoticeInjected => ({
      hooks: { notice: quotaNotice },
      dismissNotice: () => { quotaNoticeHolds.clear(); quotaNotice.set(null) },
      keepNoticeOpen: () => {
        // Nothing live to retain: later failures must still publish.
        if (quotaNotice.getSnapshot() === null) return () => {}
        const token = Symbol('ui-chat quota notice hold')
        quotaNoticeHolds.add(token)
        return () => { quotaNoticeHolds.delete(token) }
      },
    }),
  }, QuotaNoticeHost))

  // One dock entry per pill, so a plugin replaces or adds a single pill by id.
  const statPillInject = () => ({ hooks: { performanceUsage } })
  ctx.slots.inject('conversation.composer.dock', function* () {
    yield ctx.slots.register({
      name: 'conversation.composer.dock', id: 'activity', order: 0, locale: NS, inject: statPillInject,
    }, ActivityPill)
    yield ctx.slots.register({
      name: 'conversation.composer.dock', id: 'usage', order: 1, locale: NS, inject: statPillInject,
    }, UsagePill)
  })

  ctx.slots.inject('conversation.approval.detail', () =>
    ctx.slots.register({ name: 'conversation.approval.detail' }, ApprovalCommand))

  // The sidebar owns screen entry. Task-specific takeover requests stay with the session.
  const desktopCarrier = readDesktopScreenBridge()
  const controlTrackers = new WeakMap<SessionBinding, ComputerControlSessionTracker>()
  const controlDisposers = new Set<() => Promise<void>>()
  ctx.effect(() => async () => {
    await Promise.all([...controlDisposers].map(dispose => dispose()))
  }, 'ui-chat: computer control trackers')
  const trackerFor = (binding: SessionBinding): ComputerControlSessionTracker => {
    let tracker = controlTrackers.get(binding)
    if (tracker === undefined) {
      tracker = createComputerControlTracker(binding)
      const created = tracker
      const dispose = binding.ctx.effect(() => () => {
        created.dispose()
        controlTrackers.delete(binding)
        controlDisposers.delete(dispose)
      }, 'ui-chat: session computer control tracker')
      controlDisposers.add(dispose)
      controlTrackers.set(binding, created)
    }
    return tracker
  }

  const openScreenForSession = (sessionId: SessionId): void => {
    const source = 'notice'
    const service = readOptionalScreenService(ctx)
    if (service?.pauseForTakeover !== undefined) {
      void Promise.resolve(service.pauseForTakeover({ source, sessionId })).catch(() => {
        // Screen-bar controller owns surfacing takeover errors.
      })
    } else if (service?.open !== undefined) {
      void Promise.resolve(service.open({ source, sessionId })).catch(() => {
        // Screen-bar controller owns surfacing open errors.
      })
    } else if (desktopCarrier.bridge?.open !== undefined) {
      void Promise.resolve(desktopCarrier.bridge.open({ source, sessionId })).catch(() => {
        // Desktop shell owns surfacing bridge errors.
      })
    }
    dispatchWindowEvent(CHAT_SCREEN_OPEN_EVENT, { source, sessionId })
  }

  ctx.slots.inject('conversation.input.dock', function* () {
    yield ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'computer-takeover',
      order: -20,
      locale: NS,
      inject: (sessionId: SessionId): TakeoverComposerBarInjected => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) {
          return {
            handBack: () => {},
            setStayPaused: () => {},
            hooks: { takeover: ABSENT_TAKEOVER },
          }
        }
        const tracker = trackerFor(binding)
        return {
          handBack: () => {
            const current = tracker.takeover.getSnapshot()
            if (current?.handBack === 'pending') return
            const detail = {
              sessionId,
              ...(current?.takeoverId === undefined ? {} : { takeoverId: current.takeoverId }),
            }
            const service = readOptionalScreenService(ctx)
            // Without a service the strip leaves when the log records the return.
            if (current !== null && service?.handBack !== undefined) {
              const giveBack = service.handBack.bind(service)
              tracker.setHandBack('pending', current.takeoverId)
              void (async () => { await giveBack(detail) })().then(
                () => { tracker.clearTakeover(current.takeoverId) },
                (error: unknown) => {
                  ctx.logger.warn(error, 'ui-chat: giving control back failed')
                  tracker.setHandBack('failed', current.takeoverId)
                },
              )
            }
            dispatchWindowEvent(COMPUTER_TAKEOVER_HAND_BACK_EVENT, detail)
          },
          setStayPaused: (pinned) => {
            const current = tracker.takeover.getSnapshot()
            tracker.setPinned(pinned)
            const detail = {
              sessionId,
              ...(current?.takeoverId === undefined ? {} : { takeoverId: current.takeoverId }),
              pinned,
            }
            const service = readOptionalScreenService(ctx)
            if (service?.setStayPaused !== undefined) {
              void Promise.resolve(service.setStayPaused(detail)).catch(() => {
                // Screen-bar controller surfaces stay-paused errors.
              })
            }
            dispatchWindowEvent(COMPUTER_TAKEOVER_STAY_PAUSED_EVENT, detail)
          },
          hooks: { takeover: tracker.takeover },
        }
      },
    }, TakeoverComposerBar)

    yield ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'unverified-input-stop',
      order: -15,
      locale: NS,
      inject: (sessionId: SessionId): UnverifiedInputStopNoticeInjected => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) {
          return {
            takeOver: () => {},
            retry: () => {},
            dismiss: () => {},
            hooks: { unverifiedNotice: ABSENT_UNVERIFIED_NOTICE },
          }
        }
        const tracker = trackerFor(binding)
        return {
          takeOver: () => {
            tracker.dismissNotice()
            openScreenForSession(sessionId)
          },
          retry: () => {
            tracker.dismissNotice()
            const promptText = t('unverifiedStop.retryPrompt')
            const conversation = ctx.get('conversation')
            if (conversation !== undefined) {
              const input = conversation.input.for(binding.ctx)
              input.setDraft(promptText)
              input.focus()
              return
            }
            void binding.session.prompt([{ type: 'text', text: promptText }], 'queue').catch(() => {
              // Submission errors surface through session promptError state.
            })
          },
          dismiss: () => { tracker.dismissNotice() },
          hooks: { unverifiedNotice: tracker.unverifiedNotice },
        }
      },
    }, UnverifiedInputStopNotice)
  })

}
