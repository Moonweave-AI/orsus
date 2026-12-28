import type { SessionDeepLinkAnchor } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { ChatMessageDestination } from '../navigation.ts'
/** Chat-owned Slot declarations and composed component props. */
import type { ReactNode, RefObject } from 'react'
import type { MessageId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'
import type { PendingSubmission } from '@moonweaveai/orsus-api-session-controller/client'
import type { FileAttachmentRef } from '@moonweaveai/orsus-attachment'
import type { InboxState } from '@moonweaveai/orsus-agent/types'
import type {
  CommandNode, CompactionSummaryNode, ConversationLocationDataStore, ConversationTurnDataMap,
  ConversationGroupData, GroupSnapshot,
  MessageImageLoader, MessageImageSource, MessageImagesOwnerProps, RenderEntry, TurnLocation, UserTextFacts, UserTextInput,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {
  HostObservable, InjectFace, KeyedSnapshotSelectorHook, PropsLocale, PropsRenderSlots, PropsRuntime,
  PropsRenderFactories, PropsStore, SlotHookFactory, SnapshotSelectorHook,
} from '@moonweaveai/orsus-client-ui-slots'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { MarkdownDelegate, MarkdownFileMentions, MarkdownLabels } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
// Type-only: the Session-scope access Hook (`useAccess`) the Chat entries read.
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type { createChatStore } from '../stores.ts'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'
import type { FlowMotionRows } from '../chat/flow-motion.ts'
import type { ToolCallId } from './store.ts'
import type { ChatConversationViewNode, ChatNode, ChatNodeKind } from './chat-nodes.ts'
import type {
  ChatNodeProcessSource, ChatNodeSource, ChatSnapshot, ChatTurnProcessPresentation,
} from './snapshot.ts'
import type { TurnProcessSpec } from './turn-process.ts'
import type { PerformanceUsageMode } from '../../chat-settings.ts'

/** Selector hook over the current Conversation binding's Chat target. */
export type UseChat = SnapshotSelectorHook<ChatSnapshot>

/** Per-key selector hook over one Chat Node. */
export type UseChatNode = KeyedSnapshotSelectorHook<ChatConversationViewNode | undefined>

/** Per-key selector hook over one Chat Node's Turn-process presentation. */
export type UseChatNodeProcess = KeyedSnapshotSelectorHook<ChatTurnProcessPresentation | undefined>

/**
 * Selector hook over the live presentation policy. Callers select one field or
 * a derived conclusion, never the whole policy, so a mode change re-renders
 * only components whose selected value changed.
 */
export type UsePresentation = SnapshotSelectorHook<ChatPresentationPolicy>

/** Where in a file an open should land. */
export interface OpenFileOptions {
  /** 1-based line to reveal; absent = the file's beginning. */
  readonly line?: number
}

/** Owner currency for the identity preceding an assistant row. */
export interface AssistantIdentityOwnerProps {
  /** Session sequence of this assistant row. */
  readonly seq: number
  /** Previous visible assistant sequence in the loaded history, independent of grouping and virtualization. */
  readonly previousSeq?: number | undefined
  /** Previous visible assistant sequence within the same turn; undefined for the first assistant row of each turn. */
  readonly turnPreviousSeq?: number | undefined
  /** Turn number this assistant header belongs to. */
  readonly turn?: number | undefined
  /** Epoch millisecond timestamp for the turn header clock. */
  readonly time?: number | undefined
  /** True only when this row belongs to the currently executing turn. */
  readonly isCurrentActiveTurn?: boolean | undefined
  /** True while a cancellation ended the Session's last turn and no turn started since. */
  readonly sessionStopped?: boolean | undefined
  /** Optional model display label for the turn header badge. */
  readonly model?: string | undefined
}

/** Owner currency of the completed-Turn extension chain. */
export interface TurnTailOwnerProps {
  turn: TurnLocation
  seq: number
  openFile: (path: string) => void
}

/** One assistant text block and its standard rendering. */
export interface AnswerOwnerProps {
  /** The finished Turn whose answer this text closes; undefined while the Turn runs and for every earlier text. */
  turn: number | undefined
  /** The answer text as recorded, in Markdown. */
  text: string
  /** The standard Markdown rendering; a feature that does not claim this answer returns it. */
  children: ReactNode
}

/** Owner currency of finalized-assistant actions. */
export interface AssistantActionOwnerProps {
  messageId: MessageId
}

/** Stable quota failure codes retained in the Session log; both raise the frame-wide notice. */
export type QuotaNoticeCode = 'QUOTA' | 'ACCOUNT_QUOTA'

/** The notice on display; `seq` keys remounts so an unretained later notice restarts its transient display. */
export interface QuotaNoticeState {
  /** Stable failure code retained in the Session log. */
  code: QuotaNoticeCode
  /** Per-publication sequence; the host keys its surface by it. */
  seq: number
}

/** Original model-provided reasoning offered to the expanded Body Slot. */
export interface ReasoningBodyOwnerProps {
  /** Complete or streaming reasoning text. */
  readonly text: string
  /** Whether the reasoning tail is still streaming. */
  readonly running: boolean
}

/** Session-independent original or derived display input to the Content Factory. */
export interface ReasoningContentInput extends ReasoningBodyOwnerProps {
  /** Localized Markdown controls, used unchanged when supplied; omission uses Chat's defaults. */
  readonly labels?: MarkdownLabels
}

/** Owner currency of one quota notice offered to the frame-wide chain. */
export interface QuotaNoticeOwnerProps {
  /** Stable failure code retained in the Session log. */
  code: QuotaNoticeCode
  /** Provider-neutral notice copy in the active locale. */
  message: string
  /** Take the notice down. */
  dismiss: () => void
  /**
   * Prevent later quota failures from replacing this notice. Dismissal clears
   * all holds; releasing the last hold resumes future notices without replay.
   * Callers must release on unmount.
   * @returns idempotent release that cannot clear another hold.
   */
  keepOpen: () => () => void
}

/** Quota notice host share: the notice on display and its dismissal. */
export interface QuotaNoticeInjected {
  hooks: {
    /** The notice on display, or none. */
    notice: HostObservable<QuotaNoticeState | null>
  }
  /** Take the notice down. */
  dismissNotice: () => void
  /**
   * Acquire a hold with the lifecycle defined by QuotaNoticeOwnerProps.keepOpen.
   * @returns idempotent release, or a no-op when no notice is live.
   */
  keepNoticeOpen: () => () => void
}

/** Full props of the Chat-owned frame-wide quota notice host. */
export type QuotaNoticeHostProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<'chat'>
  & PropsRenderSlots<'shell.quota-notice'>
  & InjectFace<QuotaNoticeInjected>

/** Optional text form of fenced blocks that Chat draws as something other than code. */
export interface ChatFenceText {
  /**
   * Write one fence as plain Markdown, for copied messages.
   * @param lang - fence language.
   * @param code - source inside the fence.
   * @returns the text, or undefined to keep the fence.
   */
  readable(lang: string, code: string): string | undefined
}

/** Owner share of one fenced block of assistant text. */
export interface FenceOwnerProps {
  /** Source inside the fence so far. */
  readonly code: string
  /** Fence language. */
  readonly lang: string
  /** The message is still being written. */
  readonly streaming: boolean
  /** The fence has its closing line, or the message is complete. */
  readonly closed: boolean
}

/** Optional prose file-mention provider consumed by Chat. */
export interface ChatFileMentions {
  /**
   * Resolve prose links for one closing Turn.
   * @param owner - closing-Turn identity and file opener.
   * @param sessionId - viewed Session, including when history is inherited from a fork.
   * @returns link resolver when available.
   */
  forClosing(owner: TurnTailOwnerProps, sessionId: SessionId): MarkdownFileMentions | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Optional prose file-mention provider. */
    chatFileMentions: ChatFileMentions
    /** Optional text form of drawn fences. */
    chatFenceText: ChatFenceText
  }
}

/** Hook constrained to business data published on the current Chat Node's Turn. */
export type UseChatNodeTurnData = <Key extends Extract<keyof ConversationTurnDataMap, string>>(
  key: Key,
) => Readonly<ConversationTurnDataMap[Key]> | undefined

/**
 * Subscribe to enclosing-Turn resets and own one initially collapsed disclosure.
 * Each invocation has independent open state; display-mode changes do not reset it.
 * @returns the current open state, explicit setter, and toggle action.
 */
export type UseDisclosure = () => {
  readonly expanded: boolean
  /** @param open - whether this disclosure is expanded. */
  readonly setExpanded: (open: boolean) => void
  readonly toggle: () => void
}

/**
 * Searchable process hiding bound to the current node render's viewport.
 * @param hidden - desired hidden state.
 * @param reveal - browser-find and focus-protection callback.
 * @returns the stable process-container ref.
 */
export type UseGroupAction = (hidden: boolean, reveal: () => void) => RefObject<HTMLDivElement>

/**
 * Plain header visibility bound to the flow's viewport, including growth on reveal.
 * @param ref - stable header element.
 * @param hidden - desired hidden state.
 */
export type UseGroupHeaderAction = (ref: RefObject<HTMLElement | null>, hidden: boolean) => void

/** Viewport capability supplied once for each rendered Chat flow. */
export interface ChatFlowHookContext {
  readonly motion: FlowMotionRows
}

/** Flow-wide behavior hooks bound to one viewport, independently of Session identity. */
export interface ChatFlowInjected {
  hooks: {
    groupAction: SlotHookFactory<'conversation.chat.flow', UseGroupAction>
    groupHeaderAction: SlotHookFactory<'conversation.chat.flow', UseGroupHeaderAction>
  }
}

/** Stable sources and capabilities bound to one rendered Chat Node. */
export interface ChatNodeHookContext {
  readonly turnData: ConversationLocationDataStore<ConversationTurnDataMap> | undefined
  readonly disclosureReset: ObservableSnapshot<number>
  readonly useGroupAction: UseGroupAction
}

/** Slot-level Hook factories for keyed Chat renderers. */
export interface ChatNodeInjected {
  hooks: {
    turnData: SlotHookFactory<'conversation.chat.node', UseChatNodeTurnData>
    disclosure: SlotHookFactory<'conversation.chat.node', UseDisclosure>
    groupAction: SlotHookFactory<'conversation.chat.node', UseGroupAction>
  }
}

/** Stable owner currency delivered to a keyed Chat renderer. */
export interface ChatNodeOwnerProps {
  /** Renderer-owned Node portion selected by the grouping Definition. */
  groupPart?: string
  cwd?: string | undefined
  openFile: (path: string, options?: OpenFileOptions) => void
  inspectCall: ((callId: ToolCallId) => void) | undefined
  forkAt: (seq: number) => void
  /** Branch before the message at `seq` and send `text` there; false when no branch was created. */
  editMessage?: ((seq: number, text: string) => Promise<boolean>) | undefined
  /** The Session is archived, so the transcript offers no branching. */
  archived?: boolean | undefined
  /** Session-authorized image loader supplied by the Chat view. */
  loadImage: MessageImageLoader
  fileMentions: (owner: TurnTailOwnerProps) => MarkdownFileMentions | undefined
  /** Turn-process state when this Node belongs to a projected Turn. */
  turnProcess?: TurnProcessOwnerProps | undefined
}

/** One attachment in the original user-message display order. */
export type UserContentAttachment =
  | { readonly type: 'image'; readonly image: MessageImageSource }
  | { readonly type: 'file'; readonly file: FileAttachmentRef }

/** Prepared user contents without row identity, admission state, time, or actions. */
export interface UserContentData {
  readonly text: string
  readonly attachments: readonly UserContentAttachment[]
  /** Blocks not represented by text or attachment presentation. */
  readonly extraBlocks: readonly unknown[]
  /** Labels displayed in the caller-provided reference summary. */
  readonly referenceLabels?: readonly string[]
}

/** Public content rendering input; reference renderers own their injected actions. */
export interface UserContentInput extends Pick<ChatNodeOwnerProps, 'loadImage'>,
  Pick<UserTextInput, 'interactive' | 'ellipsis'> {
  readonly content: UserContentData
  /** Transform inputs passed unchanged to UserText, separate from summary and rendering props. */
  readonly facts: Readonly<Partial<UserTextFacts>>
}

/** Shared presentation state for one Turn-process answer generation. */
export interface TurnProcessOwnerProps {
  /** Process content eligible to share one Turn-level disclosure. */
  readonly hasContent: boolean
  readonly spec: TurnProcessSpec
  readonly foldable: boolean
  readonly open: boolean
  setOpen(open: boolean): void
}

/** Shared presentation policy source for renderers that depend on the work-details mode. */
export interface PresentationInjected {
  hooks: {
    /** Live presentation policy derived from the accepted work-details mode. */
    presentation: ObservableSnapshot<ChatPresentationPolicy>
  }
}

/** Inputs of the notices for a Turn that ended before completing. */
export interface TurnNoticeInjected {
  /** Ask the agent to continue the unfinished work. */
  resume: () => void
  /** Show the model settings page; absent while no settings shell is mounted. */
  openModelSettings?: (() => void) | undefined
  hooks: {
    /** Display name of the agent working in this Session. */
    agentName: ObservableSnapshot<string | undefined>
    /** Whether this Session is archived and therefore read-only. */
    archived: ObservableSnapshot<boolean>
  }
}

/** Full props of one keyed Chat renderer. */
export type ChatNodeViewProps<Kind extends ChatNodeKind = ChatNodeKind> =
  PropsRuntime<'conversation.chat.node', Kind> & PropsLocale<'chat'> & PropsRenderFactories

/** Command-row owner share. */
export interface CommandRowOwnerProps {
  node: CommandNode
  compaction?: CompactionSummaryNode
}

/** Full props of a registered command row. */
export type CommandRowProps = PropsRuntime<'conversation.chat.commandview'>

/** Shared Chat store handle. */
export type ChatStore = ReturnType<typeof createChatStore>

/** In-memory reader position resilient to transcript reflow. */
export interface ChatScrollPosition {
  readonly anchorKey: string
  readonly anchorTop: number
  readonly scrollTop: number
}

/** Shared settings source for the performance row, composer, and turn tail. */
export interface PerformanceUsageInjected {
  hooks: {
    /** Accepted performance and usage detail preference. */
    performanceUsage: ObservableSnapshot<PerformanceUsageMode>
  }
}

/** Business callbacks injected into the Chat view. */
export interface ChatViewInjected {
  hooks: {
    /** Live presentation policy derived from the accepted work-details mode. */
    presentation: ObservableSnapshot<ChatPresentationPolicy>
    /** Whether this Session is archived and therefore read-only. */
    archived: ObservableSnapshot<boolean>
    /** Display name of the agent working in this Session, when it has one. */
    agentName: ObservableSnapshot<string | undefined>
    /** Explicit cross-content message destination. */
    messageNavigation: ObservableSnapshot<ChatMessageDestination | null>
    /** Deep-link anchor targeting a turn or matching message text from `uiWorkspace.openSession`. */
    deepLinkAnchor: ObservableSnapshot<SessionDeepLinkAnchor | null>
  }
  keyedHooks: {
    /** Resolve the stable source for one Chat Node key. */
    chatNode: (key: string) => ChatNodeSource
    /** Observe assembler-owned bottom membership for one Node. */
    chatNodeBottom: (key: string) => ObservableSnapshot<boolean>
    /** Resolve the stable Turn-process source for one Chat Node key. */
    chatNodeProcess: (key: string) => ChatNodeProcessSource
    /** Resolve one optional group without subscribing the root View to its data. */
    chatGroup: (key: string) => ObservableSnapshot<GroupSnapshot<ConversationGroupData<'chat'>> | undefined> | undefined
  }
  /** Retire a completed or visibly refused message navigation request. */
  acknowledgeNavigation: (destination: ChatMessageDestination) => void
  /** Retire a handled deep-link anchor without consuming a newer navigation request. */
  acknowledgeDeepLink?: (anchor: SessionDeepLinkAnchor) => void
  /** Open one HTTP(S) message link at the selected destination, using an external tab if Sidebar Browser is unavailable. */
  openExternalLink: (url: string) => void
  /** Route a content-owned fragment without opening an external browser. */
  openInternalLink: (href: string) => boolean
  openFile: (path: string, options?: OpenFileOptions) => Promise<void>
  loadOlder: () => void
  /** Jump loader: page history back through seq; resolves when the window covers it. */
  loadThrough: (seq: SessionSeq) => Promise<void>
  loadImage: MessageImageLoader
  chatScroll: {
    save: (position: ChatScrollPosition | null) => void
    read: () => ChatScrollPosition | null
  }
  /** Make a branch of this Session cut at `seq`; rejects with the Host's reason. */
  forkAt: (seq: number) => Promise<SessionId>
  /** Name a made branch and open it; rejects when the name is refused. */
  openBranch: (childId: SessionId, name: string) => Promise<void>
  /** Current title of this Session, used to propose the branch name. */
  sessionTitle: () => string | undefined
  /** Branch before the message at `seq` and send `text` there; false when no branch was created. */
  editMessage?: ((seq: number, text: string) => Promise<boolean>) | undefined
  fileMentions: (owner: TurnTailOwnerProps) => MarkdownFileMentions | undefined
  /** Prefill or submit a follow-up prompt triggered by an interactive rich widget action button. */
  onActionPrompt?: MarkdownDelegate['onActionPrompt']
}

/** Existing Session-owned node sources shared by the view and its flow renderer. */
export type ChatFlowDataInjected = Pick<ChatViewInjected, 'keyedHooks'> & {
  hooks: Pick<ChatViewInjected['hooks'], 'presentation'>
}

/** Ordered rows and reconciled local echoes rendered inside one Chat viewport. */
export interface ChatFlowOwnerProps extends Pick<ChatNodeOwnerProps,
  'cwd' | 'openFile' | 'inspectCall' | 'forkAt' | 'editMessage' | 'archived' | 'loadImage' | 'fileMentions'> {
  readonly entries: readonly RenderEntry[]
  readonly pendingInputs: readonly (PendingSubmission | InboxState['next-step'][number])[]
  readonly lastInputTurn: number | undefined
  readonly deferCollapse: boolean
}

/** Full props of the Chat-owned flow renderer. */
export type ChatFlowSlotProps =
  PropsRuntime<'conversation.chat.flow'>
  & PropsRenderSlots<'conversation.chat.node'>
  & PropsRenderFactories
  & PropsStore<ChatStore>
  & InjectFace<ChatFlowDataInjected>
  & PropsLocale<'chat'>

/**
 * Work the branch dialog runs on a made branch before it opens it.
 * @param childId - the branch.
 * @param name - the trimmed name entered in the dialog.
 */
export type BranchStep = (childId: SessionId, name: string) => Promise<void>

/** Owner share of the optional workspace row in the branch dialog. */
export interface BranchWorkspaceOwnerProps {
  /** The dialog is working, or the step already succeeded. */
  disabled: boolean
  /** Register the step the dialog runs on confirm, or clear it with `undefined`; stable across renders. */
  setStep: (step: BranchStep | undefined) => void
}

/** Full Chat view props. */
export type ChatViewSlotProps =
  PropsRuntime<'conversation.view'>
  & PropsRenderSlots<'conversation.chat.flow' | 'conversation.chat.branch.workspace'>
  & PropsStore<ChatStore>
  & InjectFace<ChatViewInjected>
  & PropsLocale<'chat'>

/** Full props shared by the user and output image entries. */
export type MessageImagesProps =
  PropsRuntime<'conversation.chat.user.images' | 'conversation.chat.message.images'> & PropsRenderFactories

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SessionStandardProps {
    /** Selector hook over the current Conversation binding's Chat target. */
    useChat: UseChat
  }

  interface LocaleNamespaceMap {
    /** Chat target, transcript node, statistics, and details copy. */
    chat: import('../locale.ts').ChatKey
  }

  interface SlotFactoryMap {
    /** Prepared user text, attachments, and references inside a caller-owned message row. */
    'conversation.chat.user.content': {
      scope: 'session'
      props: UserContentInput
      locale: 'chat'
      children: { 'conversation.chat.user.images': { kind: 'single'; scope: 'session' } }
    }
    /** One line for a CLI worker a recorded `cli-worker` notice names; the worker plugin draws it. */
    'conversation.chat.worker': {
      scope: 'root'
      props: ChatWorkerInput
      inject: ChatWorkerInjected
      locale: 'chat'
    }
    /** Session-independent reasoning Markdown with Chat labels and compact typography. */
    'conversation.chat.reasoning.content': {
      scope: 'root'
      props: ReasoningContentInput
      locale: 'chat'
    }
  }

  interface SlotMap {
    /** Ordered Chat rows and local echoes with viewport-bound visibility hooks. */
    'conversation.chat.flow': {
      kind: 'single'
      scope: 'session'
      owner: ChatFlowOwnerProps
      hookContext: ChatFlowHookContext
      inject: ChatFlowInjected
    }
    /**
     * Optional row of the branch dialog for where the branch keeps its files. The entry receives the source Session
     * and registers the step the dialog runs after it makes the branch and before it opens it. A rejected step stays
     * in the dialog with its reason, and confirming again runs the step again on the same branch.
     */
    'conversation.chat.branch.workspace': { kind: 'single'; scope: 'session'; owner: BranchWorkspaceOwnerProps }
    /**
     * Final Chat node renderer, keyed by `ChatNodeKind`. The component receives
     * the typed node, shared Chat actions, and Turn-data hook. Reusing a key
     * replaces that node renderer; a kind with no occupant renders no row.
     */
    'conversation.chat.node': {
      kind: 'keyed'
      scope: 'session'
      owner: ChatNodeOwnerProps
      keyProps: { [Kind in ChatNodeKind]: { node: ChatNode<Kind> } }
      hookContext: ChatNodeHookContext
      inject: ChatNodeInjected
    }
    /**
     * Renderer for one consecutive group of durable message images. The owner
     * supplies image references, an authorized loader, and alignment. A
     * registration replaces the shipped gallery; without one, images are omitted.
     */
    'conversation.chat.message.images': { kind: 'single'; scope: 'session'; owner: MessageImagesOwnerProps }
    /**
     * Presentation of one fenced block of assistant text, keyed by fence language. Only the languages `openui` and
     * `openui-lang` are offered; without an entry the block stays a code block. Tool results, reasoning, and pages are
     * never offered.
     */
    'conversation.chat.fence': { kind: 'keyed'; scope: 'session'; owner: FenceOwnerProps }
    /** User-message images, including pending and local-echo previews, independently replaceable from output images. */
    'conversation.chat.user.images': { kind: 'single'; scope: 'session'; owner: MessageImagesOwnerProps }
    /**
     * Command row keyed by the command name. The component receives the folded
     * command lifecycle and linked compaction when present. Reusing a key
     * replaces that command renderer; an unoccupied key uses the generic card.
     */
    'conversation.chat.commandview': { kind: 'keyed'; scope: 'session'; owner: CommandRowOwnerProps }
    /**
     * Expanded reasoning body with the unchanged model text. The official entry
     * has priority 100 and calls the reasoning Content Factory; smaller priority
     * values replace it. Contributions must preserve access to the original text.
     */
    'conversation.chat.reasoning.body': { kind: 'single'; scope: 'session'; owner: ReasoningBodyOwnerProps }
    /**
     * Name and avatar when an assistant identity changes. The sequence selects
     * the agent assigned at that point in the session.
     */
    'conversation.chat.assistant.identity': { kind: 'list'; scope: 'session'; owner: AssistantIdentityOwnerProps }
    /**
     * Ordered feature contributions before a completed Turn's action row. Each
     * entry receives the Turn, closing sequence, and file opener. A fresh `id`
     * adds an entry; entries without content return null.
     */
    'conversation.chat.turnTail': { kind: 'list'; scope: 'session'; owner: TurnTailOwnerProps }
    /**
     * Presentation of an assistant text block. A feature may present the text that closes a finished Turn in its
     * own layout; without an entry the Markdown renders as is. An entry returns `children` for every other text, so
     * the rendered Markdown keeps its elements when the Turn ends. A replacement keeps every part of the text visible.
     */
    'conversation.chat.answer': { kind: 'single'; scope: 'session'; owner: AnswerOwnerProps }
    /**
     * Ordered notes after a completed Turn's action row, such as a standing
     * permission that applies from this point. Entries without content return null.
     */
    'conversation.chat.turnNote': { kind: 'list'; scope: 'session'; owner: TurnTailOwnerProps }
    /**
     * Ordered actions for one finalized assistant message. Each entry receives
     * the durable message id; a fresh `id` adds an action and reusing one replaces
     * that entry. With no entries, the standard action row remains unchanged.
     */
    'conversation.chat.assistant-actions': { kind: 'list'; scope: 'session'; owner: AssistantActionOwnerProps }
    /**
     * Frame-wide quota notice chain. The Chat-owned host in `shell.overlay`
     * offers the one live notice; the first entry whose selector claims its
     * code takes over the surface, and the all-decline case renders the host's
     * generic warning Toast. The host lives outside the Chat panel, so a notice
     * survives switching or closing the panel that reported it.
     */
    'shell.quota-notice': { kind: 'chain'; scope: 'root'; owner: QuotaNoticeOwnerProps }
  }
}

/** What a `cli-worker` notice tells its line. */
export interface ChatWorkerInput {
  readonly runId: string
  readonly harnessId: string
  readonly task: string
  readonly event: 'started' | 'completed' | 'failed' | 'stopped' | 'unavailable' | 'starting'
}

/** What the worker plugin injects into the `conversation.chat.worker` Factory; it declares the fields. */
export interface ChatWorkerInjected {}
