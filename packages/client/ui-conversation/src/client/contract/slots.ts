/** Target-neutral Conversation slot declarations and composed component props. */
import type { ContextBudgetAccess } from '../skeleton/ContextMeter.tsx'
import type { ReactNode, RefObject } from 'react'
import type { FileAttachmentRef, ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import type { SessionSnapshot } from '@moonweaveai/orsus-api-session-controller/client'
import type { FileUploadReceiptId } from '@moonweaveai/orsus-client-file-upload/client'
import type { ImageLightboxLabels } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceSnapshot } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { WorkspaceGitStatusValue } from '@moonweaveai/orsus-api-workspace-controller/types'
import type {
  MaybeSnapshotSelectorHook, ObservableSnapshot, SnapshotSelectorHook,
} from '@moonweaveai/orsus-client-store'
import type {
  FactoryComponentPropsOf, FactoryLocalComponentPropsOf,
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@moonweaveai/orsus-client-ui-slots'
import type { SessionPendingInteraction } from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import type { ComposerBlock } from './composer-blocks.ts'
import type { DraftAttachmentId, InputActions, InputNotice, InputState } from './input.ts'
import type { ComposerKeyboard, DraftSnapshot, EditSelection } from './draft-editor.ts'
import type { createConversationStore } from '../stores.ts'
import type { BusyEnterBehavior } from './composer-submission.ts'
import type { ConversationSnapshot } from './snapshot.ts'
import type { ViewTab } from './views.ts'
import type { UserTextDocumentInput, UserTextEvaluator, UserTextId, UserTextNode } from './user-text.ts'

/** Browser-owned draft attachment that has not crossed the durable Host boundary. */
export type ComposerAttachment = ComposerImageAttachment | ComposerFileAttachment

/** Browser-owned image, base64-encoded into the prompt at send time. */
export interface ComposerImageAttachment {
  kind: 'image'
  id: DraftAttachmentId
  file: File
  previewUrl: string
  /** Intrinsic pixel width, filled asynchronously by the intake header probe. */
  width?: number
  /** Intrinsic pixel height, filled asynchronously by the intake header probe. */
  height?: number
}

/** Browser-owned generic file whose bytes upload to the Host as soon as it is picked. */
export interface ComposerFileAttachment {
  kind: 'file'
  id: DraftAttachmentId
  file: File
}

/** Upload lifecycle of one picked file draft (files upload on pick, not on send). */
export type DraftFileUpload =
  | { readonly status: 'uploading'; readonly loaded: number; readonly total?: number }
  | { readonly status: 'ready'; readonly receiptId: FileUploadReceiptId; readonly file: FileAttachmentRef }
  | { readonly status: 'error'; readonly message: string }

/** Per-draft upload states keyed by draft attachment id. */
export type DraftFileUploads = Readonly<Record<string, DraftFileUpload>>

/** Input state handed to the optional attachment presentation plugin. */
export interface ComposerAttachmentsOwnerProps {
  /** Browser-owned draft attachments in input order. */
  attachments: readonly ComposerAttachment[]
  /** Whether a document-level file drop may add attachments now. */
  canAcceptDrop: boolean
  /**
   * Add one dropped batch through the composer's validation path.
   * @param files - dropped, pasted, or picked browser files in source order.
   * @param directories - members of `files` the drop source identified as directories.
   */
  onAddFiles: (files: readonly File[], directories?: ReadonlySet<File>) => void
  /** Remove one draft attachment through the Conversation service. */
  onRemoveAttachment: (id: DraftAttachmentId) => void
  /** Current per-draft upload states for file-kind attachments. */
  uploads: DraftFileUploads
  /** Restart one failed file upload. */
  onRetryFile: (id: DraftAttachmentId) => void
  /** Display-ready limits for the drop invitation. */
  dropLimits?: { readonly count: number; readonly size: string } | undefined
}

/**
 * One image inside a message record: a durable admitted reference, or the
 * local preview of a submission echo whose admission is still in flight.
 */
export type MessageImageSource =
  | {
    readonly attachment: ImageAttachmentRef
    /** Presentation-only name for the thumbnail and lightbox; loading uses the original reference. */
    readonly label?: string
  }
  | {
    readonly preview: {
      /** Browser-owned preview URL (lifecycle stays with the submitter). */
      readonly url: string
      readonly name?: string
      /** Intrinsic pixel width, when the intake probe has resolved it. */
      readonly width?: number
      /** Intrinsic pixel height, when the intake probe has resolved it. */
      readonly height?: number
    }
  }

/** Durable image loader with an optional synchronous cache read. */
export type MessageImageLoader = ((attachment: ImageAttachmentRef) => Promise<string>) & {
  peek?: (attachment: ImageAttachmentRef) => string | undefined
}

/** Message image group handed to the optional attachment presentation plugin. */
export interface MessageImagesOwnerProps {
  /** Durable references or submission-echo previews in source order. */
  images: readonly MessageImageSource[]
  /** Session-authorized image URL loader for the durable arm. */
  loadImage: MessageImageLoader
  /** Horizontal placement inside the owning record. */
  align: 'start' | 'end'
  /** Force every image into the compact message-attachment tile size. */
  compact?: boolean
  /** Fixed, uncropped thumbnail for an attachment list row. */
  thumbnail?: boolean
}

/** Message-image strings the owner resolves from its own locale namespace. */
export interface MessageImageLabels {
  /** Fallback display name for an unnamed image. */
  image: string
  /** Thumbnail tooltip inviting the original-image preview. */
  open: string
  /** Accessible thumbnail label; receives the image's display name. */
  openNamed: (label: string) => string
  /** Loading placeholder shown until bytes resolve. */
  loading: string
  /** Retry-control label shown when the load fails. */
  loadFailed: string
  /** Lightbox strings forwarded to the opened preview. */
  lightbox: ImageLightboxLabels
}

/** Root-scoped image gallery input with explicit reading authority and optional caller copy. */
export interface MessageImagesContentInput extends MessageImagesOwnerProps {
  readonly labels?: MessageImageLabels
}

/** Transform inputs and independently controlled rendering behavior. */
export interface UserTextInput extends UserTextDocumentInput {
  /** Enable renderer-owned reference actions; omitted values keep references read-only. */
  readonly interactive?: boolean
  /** Use CSS single-line overflow ellipsis without shortening source text. */
  readonly ellipsis?: boolean
}

/** Rule invalidation and document evaluation supplied by the data layer. */
export interface UserTextInjected {
  hooks: { userTextRevision: ObservableSnapshot<number> }
  /** Each invocation creates a caller-owned data-layer cache without registry subscriptions. */
  createUserTextEvaluator: () => UserTextEvaluator
  /** Report a failed rule while the original text remains visible. */
  reportTransformFailure: (error: unknown) => void
}

/** JSON-only owner data common to every business text node. */
export interface UserTextNodeOwnerProps {
  readonly raw: string
  readonly interactive: boolean
}

/** Complete props for the selected business node, including its Session scope. */
export type UserTextNodeProps<Id extends UserTextId = UserTextId> =
  PropsRuntime<'conversation.user.text.node', Id>

/** Selector hook over the current Session's assembled Conversation. */
export type UseConversation = SnapshotSelectorHook<ConversationSnapshot>
/** Selector hook over the registered Conversation View roster. */
export type UseConversationViews = SnapshotSelectorHook<readonly ViewTab[]>

/** One CLI agent a Messages composer can name after `@`, as its provider words it. */
export interface CliMentionRow {
  readonly id: string
  /** The name written after `@`. */
  readonly name: string
  /** One line: ready, why it cannot be asked, or what a program that cannot ask does with files. */
  readonly detail: string
  /** Heading of the group. */
  readonly group: string
  readonly icon: () => ReactNode
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** CLI agents the Messages composer offers; absent without a CLI worker plugin. */
    cliMentionRows: ObservableSnapshot<readonly CliMentionRow[]>
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotFactoryMap {
    /** Parse one original text and render its business nodes through the owned keyed Slot. */
    'conversation.user.text': {
      scope: 'session'
      props: UserTextInput
      inject: UserTextInjected
      children: {
        'conversation.user.text.node': { kind: 'keyed'; scope: 'session'; inline: true }
      }
    }
    /** Official reusable gallery, with explicit authorized loading and optional caller copy. */
    'conversation.images.content': {
      scope: 'root'
      props: MessageImagesContentInput
      locale: 'conversation'
    }
  }

  interface SlotMap {
    /** External worker entry above the active Messages composer. */
    'messages.composer.worker': { kind: 'list'; scope: 'root'; owner: { readonly channelId: string } }
    /** Marks beside the name of one Messages conversation row. */
    'messages.row.badge': { kind: 'list'; scope: 'root'; owner: { readonly channelId: string }; inline: true }
    /** Mark of the Session's agent beside a transcript system line; empty without a filler. */
    'conversation.chat.system-mark': { kind: 'single'; scope: 'session'; inline: true }
    /** Listed name of one model route inside a transcript sentence; the model id without a filler. */
    'conversation.chat.model-name': {
      kind: 'single'
      scope: 'session'
      inline: true
      owner: { provider: string; model: string }
    }
    /** One business-owned inline renderer for a pure JSON text node. */
    'conversation.user.text.node': {
      kind: 'keyed'
      scope: 'session'
      inline: true
      owner: UserTextNodeOwnerProps
      keyProps: { [Id in UserTextId]: { node: UserTextNode<Id> } }
    }
    /** Conversation shell beneath its root-scoped main-panel entry. */
    'main.conversation': { kind: 'single'; scope: 'session-maybe' }
    /** Strict per-Session Conversation body. */
    'conversation.session': {
      kind: 'single'
      scope: 'session'
      owner: { view?: string; chatOrigin?: ConversationChatOrigin }
    }
    /** Resident navigation container, including when no Session is selected. */
    'conversation.header': { kind: 'single'; scope: 'session-maybe' }
    /** Strict per-Session title, actions, and View navigation. */
    'conversation.session.header': {
      kind: 'single'
      scope: 'session'
      owner: {
        /** Parent-owned visibility shared with the header container styling. */
        hideChrome: boolean
      }
    }
    /** Optional editor for the current ordinary Session title. */
    'conversation.session.header.title': {
      kind: 'single'
      scope: 'session'
      owner: { displayTitle: string }
    }
    /** Optional replacement for one Session breadcrumb title. */
    'conversation.session.header.lineage': {
      kind: 'single'
      scope: 'session'
      owner: ConversationHeaderLineageOwnerProps
    }
    /**
     * State labels beside the Session title for facts the Session status feed
     * does not carry, such as a stored approval. Entries without content return null. An entry that says how the
     * finished work ended carries `data-session-outcome` and stands in for the idle label.
     */
    'conversation.session.header.status': {
      kind: 'list'
      scope: 'session'
    }
    /** Caption of the archived notice for facts the Conversation does not hold. An entry without content returns null. */
    'conversation.session.archivedNote': {
      kind: 'list'
      scope: 'session'
    }
    /** Actions of the viewer notice, such as a request for edit access. An entry without an action returns null. */
    'conversation.session.viewerActions': {
      kind: 'list'
      scope: 'session'
    }
    /** Notices about the whole Session, above its transcript. An entry without a notice returns null. */
    'conversation.session.notice': {
      kind: 'list'
      scope: 'session'
    }
    /** Title-adjacent Session actions in ascending order; receives Session standard props and renders beside the title when mounted. */
    'conversation.session.header.actions': {
      kind: 'list'
      scope: 'session'
      owner: ConversationHeaderActionOwnerProps
    }
    /** Right-aligned Session utilities in ascending order. */
    'conversation.session.header.utilities': {
      kind: 'list'
      scope: 'session'
      owner: ConversationHeaderActionOwnerProps
    }
    /** Global navigation before the Session title, available without a Session. */
    'conversation.header.leading': {
      kind: 'single'
      scope: 'root'
      owner: ConversationHeaderLeadingOwnerProps
    }
    /** The header’s trailing control seat, collapsed when empty. */
    'conversation.session.header.corner': {
      kind: 'single'
      scope: 'session'
      owner: ConversationHeaderCornerOwnerProps
    }
    /** Optional agent indicator in the Session header metadata row. */
    'conversation.session.header.agent': {
      kind: 'single'
      scope: 'session-maybe'
      owner: ConversationSessionHeaderAgentOwnerProps
    }
    /** Registered Conversation target Views, rendered one at a time. */
    'conversation.view': { kind: 'list'; scope: 'session'; owner: ConvViewOwnerProps }
    /** Selector-routed replacements for the current Session's resident composer. */
    'conversation.composer': { kind: 'chain'; scope: 'session'; owner: ComposerChainProps }
    /** Notice that replaces the blank-session Hero while no Session is shown, such as a missing addressed Session. */
    'conversation.unavailable': { kind: 'single'; scope: 'root' }
    /** Workspace picker shown by the blank-session Hero. */
    'conversation.hero.workspace': { kind: 'single'; scope: 'root'; owner: EmptyWorkspaceOwnerProps }
    /** Brand mark shown before the blank-session headline. */
    'conversation.hero.brand.mark': { kind: 'single'; scope: 'root'; owner: HeroBrandMarkOwnerProps }
    /** Optional heading and subtitle replacement for the blank-session Hero. */
    'conversation.hero.heading': { kind: 'single'; scope: 'session-maybe'; owner: HeroHeadingOwnerProps }
    /** Agent-preset control staged for a New Session. */
    'conversation.hero.agentPreset': { kind: 'single'; scope: 'session-maybe'; owner: HeroAgentPresetOwnerProps }
    /** Compact options right-aligned beside the New Session preset control; rendered only with a Session. */
    'conversation.hero.options': { kind: 'list'; scope: 'session' }
    /** Full-width entries above the composer card. */
    'conversation.input.dock': { kind: 'list'; scope: 'session'; owner: InputZone }
    /** Floating entries rendered inside the resident composer card. */
    'conversation.input.overlay': { kind: 'list'; scope: 'session' }
    /** Device and session controls placed between the project and model in the composer footer. */
    'conversation.composer.location': { kind: 'list'; scope: 'session'; owner: ComposerLocationOwnerProps }
    /** The project name in the composer footer; unfilled, it stays plain text. */
    'conversation.composer.project': { kind: 'single'; scope: 'session'; owner: ComposerProjectOwnerProps }
    /** Ambient entries below the composer card. */
    'conversation.composer.dock': { kind: 'list'; scope: 'session' }
    /** Compact controls at the left of the composer tool row. */
    'conversation.input.left': { kind: 'list'; scope: 'session' }
    /** Compact controls before the composer submit action. */
    'conversation.input.right': { kind: 'list'; scope: 'session' }
    /** Compact action after the model selector; it can expand across the toolbar while retaining the editor and submit action. */
    'conversation.input.activity': { kind: 'single'; scope: 'session'; owner: InputActivityOwnerProps }
    /** Resident composer body, including the no-Session inert state. */
    'conversation.composer.bar': { kind: 'single'; scope: 'session-maybe'; owner: ComposerBarOwnerProps }
    /** Optional draft-attachment rail and drop target. */
    'conversation.input.attachments': {
      kind: 'single'
      scope: 'session-maybe'
      owner: ComposerAttachmentsOwnerProps
    }
    /** Plan control inside the composer tool row. */
    'conversation.input.plan': { kind: 'single'; scope: 'session'; owner: InputControlOwnerProps }
    /** Current-session permission control inside the composer tool row. */
    'conversation.input.permission': { kind: 'single'; scope: 'session'; owner: InputControlOwnerProps }
    /**
     * The same control for a compact question field beside the main Conversation, such as a side question; the host of
     * that field declares it and provides the size container that collapses the mode name to its icon.
     */
    'conversation.side.permission': { kind: 'single'; scope: 'session'; owner: InputControlOwnerProps }
    /**
     * Model selector inside the composer tool row. When expanded controls cannot
     * share a line, the row sets --dsw-composer-model-text-display to none and
     * --dsw-composer-model-icon-display to block for an occupant's compact display.
     */
    'conversation.input.model': { kind: 'single'; scope: 'session'; owner: InputControlOwnerProps }
  }

  interface SlotFactoryMap {
    /** Reusable Conversation content instantiated by presentation hosts. */
    'conversation.content': {
      scope: 'session-maybe'
      props: ConversationContentInputProps
      children: {
        'conversation.session': { kind: 'single'; scope: 'session' }
        'conversation.composer': { kind: 'chain'; scope: 'session' }
        'conversation.composer.bar': { kind: 'single'; scope: 'session-maybe' }
        'conversation.input.dock': { kind: 'list'; scope: 'session' }
        'conversation.unavailable': { kind: 'single'; scope: 'root' }
        'conversation.hero.brand.mark': { kind: 'single'; scope: 'root' }
        'conversation.hero.heading': { kind: 'single'; scope: 'session-maybe' }
        'conversation.hero.workspace': { kind: 'single'; scope: 'root' }
        'conversation.hero.agentPreset': { kind: 'single'; scope: 'session-maybe' }
        'conversation.hero.options': { kind: 'list'; scope: 'session' }
        'conversation.session.archivedNote': { kind: 'list'; scope: 'session' }
        'conversation.session.viewerActions': { kind: 'list'; scope: 'session' }
        'conversation.session.notice': { kind: 'list'; scope: 'session' }
      }
      inject: ConversationInjected
      locale: 'conversation'
      slots: {
        views: { scope: 'session' }
        widthControls: { scope: 'root'; props: ConversationWidthControlsInputProps }
      }
    }
  }

  interface GlobalStandardProps {
    /** Workspace selector supplied by the independently loaded Workspace UI. */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  }

  interface SessionStandardProps {
    /** Selector hook over target-neutral Conversation assembly. */
    useConversation: UseConversation
    /** Selector hook over the Session input machine. */
    useInput: SnapshotSelectorHook<InputState>
    /** Stable public input actions for this Session. */
    inputActions: InputActions
  }

  interface SessionMaybeStandardProps {
    /** Selector hook whose values are absent without a current Session. */
    useConversation: MaybeSnapshotSelectorHook<ConversationSnapshot>
    /** Input values are absent without a current Session. */
    useInput: MaybeSnapshotSelectorHook<InputState>
    /** Input actions are absent without a current Session. */
    inputActions: InputActions | undefined
  }
}

/** Owner share of the Hero agent-preset control. */
export interface HeroAgentPresetOwnerProps {
  /** Marker field: the occupant owns its roster and staged selection. */
  children?: never
}

/** Header actions derive their state from standard Session props. */
export interface ConversationHeaderActionOwnerProps {
  /** Marker field: entries receive no owner-specific values. */
  children?: never
}

/** The header corner's occupant derives its state from standard Session props. */
export interface ConversationHeaderCornerOwnerProps {
  /** Marker field: the occupant receives no owner-specific values. */
  children?: never
}

/** The leading seat exposes global navigation independently of a Session. */
export interface ConversationHeaderLeadingOwnerProps {
  /** Marker field: the occupant receives no owner-specific values. */
  children?: never
}

/** Plain breadcrumb data handed to the optional lineage renderer. */
export interface ConversationHeaderLineageOwnerProps {
  /** Session represented by this breadcrumb title. */
  lineageSessionId: SessionId
  /** Display title available to a combined title/control renderer. */
  displayTitle: string
  /** Navigate to an ancestor title when present. */
  openTitle?: () => void
}

/** Point-in-time owner values for composer extension entries. */
export interface InputZone {
  readonly session: SessionSnapshot
}

/** Conversation View entries obtain their data from registered standard hooks. */
export interface ConvViewOwnerProps {
  /** Limit a Chat embed to the recorded origin of the selected channel message. */
  chatOrigin?: ConversationChatOrigin
  /** Open a tool call's inspector when an inspection target is available. */
  inspectCall: ((callId: string) => void) | undefined
  /** Focus request addressed to the selected View. */
  viewRequest: import('./views.ts').ConversationViewRequest | null
  /** Select a View and address one opaque focus identity to it. */
  openView: (view: string, focus: string) => void
  /** Acknowledge the current one-shot focus request. */
  completeViewRequest: () => void
}

/** Base props of one target-owned Conversation View entry. */
export type ConvViewProps = PropsRuntime<'conversation.view'>

/** Business callbacks and task presentation injected into the resident Conversation shell. */
export interface ConversationInjected {
  /** Open a recent Session through the Workspace navigation owner. */
  openRecent: (id: SessionId) => void
  /** Pick a folder and open its first conversation; present only while no conversation is shown. */
  requestFolder?: () => void
  /** Return an archived Session to the workspace list; rejects when the Host refuses. */
  restoreSession: (id: SessionId) => Promise<void>
  /** Connect and open a blank Session in the selected Workspace. */
  selectWorkspace: (workspaceId: WorkspaceId, openWorkspace?: ConversationContentInputProps['openWorkspace']) => Promise<void>
  /** Open a blank Session without a Workspace; absent when navigation cannot. */
  selectNoWorkspace?: () => Promise<void>
  /** Task-specific copy prepared before opening this Session. */
  emptyHero?: import('./empty-hero.ts').EmptyHeroPresentation
  /** Session-addressed state and locale selection. */
  hooks: {
    /** The blank Session a person started without a Workspace. */
    unfiledSession: ObservableSnapshot<{ readonly sessionId?: SessionId }>
    composerBlock: ObservableSnapshot<ComposerBlock | undefined>
    heroLocale: ObservableSnapshot<{ readonly active: string }>
    /** Whether a feature reports that the addressed Session cannot be shown; its notice replaces the hero and Composer. */
    sessionUnavailable: ObservableSnapshot<boolean>
  }
}

/** Business callbacks injected into the strict Session body. */
export interface ConversationSessionInjected {
  /** Package-owned View roster source bound only for the Conversation body. */
  readonly hooks: {
    readonly conversationViews: ObservableSnapshot<readonly ViewTab[]>
    readonly inspectCall: ObservableSnapshot<ConvViewOwnerProps['inspectCall']>
    /** Pending navigation from an external content surface. */
    readonly externalViewRequest: ObservableSnapshot<import('./views.ts').ConversationViewRequest | null>
  }
  /** Acknowledge external navigation after the shell adopts it. */
  acknowledgeExternalViewRequest: (request: import('./views.ts').ConversationViewRequest) => void
  /** Bind input draft persistence to the Session-owned store instance. */
  bindDraftPersistence: (write: (draft: DraftSnapshot) => void) => () => void
  /** Activate an embedded target without changing the Session's selected View. */
  activateEmbeddedView?: (view: string) => void
  /** Select and activate one View while addressing an opaque focus request to it. */
  openView: (view: string, focus: string) => void
}

/** Space display-title projection used to format Session workspace paths. */
export interface ConversationSpaceTitleScope {
  /** Active Space identifier, or null when Space isolation is inactive. */
  readonly activeSpaceId?: string | null
  /** Display title of the active Space. */
  readonly activeSpaceTitle?: string | null
  /** Known Space identifiers mapped to their display titles. */
  readonly spaceTitlesById?: Readonly<Record<string, string>>
}

/** Business callbacks injected into the strict Session header. */
export interface ConversationSessionHeaderInjected {
  /** View roster and Space titles for the header. */
  readonly hooks: {
    readonly conversationViews: ObservableSnapshot<readonly ViewTab[]>
    readonly spaceScope: ObservableSnapshot<ConversationSpaceTitleScope>
  }
  /** Select a Session through the Session Controller. */
  open: (sessionId: SessionId) => void
  /** Select and activate one registered Conversation View. */
  selectView: (view: string) => void
}

/** Owner share of the resident composer bar. */
export interface ComposerBarOwnerProps {
  /** A blank Session takes the hero wording; the Composer's place and controls are the same in both. */
  variant: 'hero' | 'composer'
  /**
   * A feature-owned reason that makes message input inert; `lockModel` also disables model selection and `lockStop`
   * the stop control.
   */
  blocked?: { readonly reason: string; readonly lockModel?: boolean; readonly lockStop?: boolean }
  /** Lock all message actions while preserving the resident composer surface. */
  disabled?: boolean
  /** Whether the shared Workspace picker is expanded. */
  workspacePickerOpen?: boolean
  /** Open the Workspace picker from the inert composer surface. */
  onRequestWorkspace?: () => void
  placeholder?: string
  /** Optional content rendered above the composer surface. */
  accessory?: ReactNode
  /** Whether a pending approval interaction is active for this session. */
  pendingApproval?: boolean
}

/** Package-private operations injected into the resident composer bar. */
export interface ComposerBarInjected {
  keyboard: ComposerKeyboard | undefined
  /**
   * Register one picked batch; resolves to the rejection copy or null. Where
   * the browser shell reports host paths (the Desktop application), files
   * and folders with a real path become `@path` references in the draft
   * instead of uploads; `directories` names the members the drop source
   * identified as directories.
   */
  addFiles: ((files: readonly File[], directories?: ReadonlySet<File>) => string | null) | undefined
  removeAttachment: ((id: DraftAttachmentId) => void) | undefined
  resolveDraftAttachments: ((ids: readonly DraftAttachmentId[]) => readonly ComposerAttachment[]) | undefined
  /** Read and change the Session's compaction threshold; absent without a session. */
  contextBudget?: ContextBudgetAccess | undefined
  /** Restart one failed file upload; absent without a session. */
  retryFileUpload: ((id: DraftAttachmentId) => void) | undefined
  toggleCommandMenu: ((selection: EditSelection) => void) | undefined
  stop: (() => void) | undefined
  /**
   * Read Git status for a registered project workspace.
   * @param workspaceId - Workspace owning the displayed project folder.
   * @param signal - Cancellation for the current read.
   * @returns Host Git status, or undefined when the host cannot report it.
   */
  readProjectGit?: (workspaceId: WorkspaceId, signal: AbortSignal) => Promise<WorkspaceGitStatusValue | undefined>
  hooks: {
    /** Space titles used by the composer project label. */
    spaceScope: ObservableSnapshot<ConversationSpaceTitleScope>
    /** Readable sequence while the fixed Stop command is registered. */
    stopShortcut: ObservableSnapshot<readonly string[]>
    /**
     * Live busy-state submission preference: the delivery mode plain Enter
     * and the primary Send button use while the addressed agent is busy.
     */
    busyEnter: ObservableSnapshot<BusyEnterBehavior>
    /** Display name of the agent working in this Session. */
    agentName: ObservableSnapshot<string | undefined>
    /** Live per-draft upload states for file-kind drafts. */
    fileUploads: ObservableSnapshot<DraftFileUploads>
    notices: ObservableSnapshot<InputNotice | null>
    lexicon: ObservableSnapshot<ReadonlyMap<'/' | '@' | '[[', readonly string[]>>
    menuLauncher: ObservableSnapshot<string | null>
  }
}

/** Project Git details available to the composer location controls. */
export interface ComposerLocationOwnerProps {
  /** The latest Git status for the registered project folder. */
  projectGit?: WorkspaceGitStatusValue | undefined
  /** Whether the latest Git status request failed. */
  projectGitUnavailable?: boolean | undefined
  /** Re-read project Git status after local changes. Undefined for a Session outside every registered project. */
  refreshProjectGit?: (() => void) | undefined
}

/** What the composer footer shows for the Session's project. */
export interface ComposerProjectOwnerProps {
  /** The project name. */
  name: string
  /** Hover text naming the folder. */
  title: string
  /** Footer styling for the replacing element. */
  className: string | undefined
  /** Styling for the name, which narrow composers hide. */
  labelClassName: string | undefined
}

/** Owner share of the named plan, permission, and model controls. */
export interface InputControlOwnerProps {
  /** Whether the composer currently refuses interaction. */
  locked: boolean
}

/** A toolbar activity hides ordinary accessory controls while expanded; its occupant must release expansion on unmount. */
export interface InputActivityOwnerProps extends InputControlOwnerProps {
  /** @param active - whether the occupant needs the toolbar width before the submit action. */
  onActiveChange: (active: boolean) => void
}

/** Full props of the resident composer bar. */
export type ComposerBarProps =
  PropsRuntime<'conversation.composer.bar'>
  & PropsRenderSlots<
    | 'conversation.input.attachments' | 'conversation.input.overlay'
    | 'conversation.input.permission'
    | 'conversation.input.left' | 'conversation.input.plan'
    | 'conversation.input.right' | 'conversation.input.model' | 'conversation.input.activity'
    | 'conversation.composer.location' | 'conversation.composer.project' | 'conversation.composer.dock'
  >
  & InjectFace<ComposerBarInjected>
  & PropsLocale<'conversation'>

/** Owner values used to elect a composer takeover. */
export interface ComposerChainProps {
  /** Current Session identity used by temporary business-owned entries. */
  sessionId: SessionId | undefined
  /** Current Session lifecycle state, absent without a selected Session. */
  session: SessionSnapshot | undefined
  /** Effective business-owned interaction awaiting the user in this Session. */
  pendingInteraction: SessionPendingInteraction | undefined
  /** Recheck the containing channel's authorization before submitting a decision. */
  allowPendingInteraction?: () => Promise<boolean>
}

/** Presentation props supplied to the blank-session brand mark. */
export interface HeroBrandMarkOwnerProps {
  /** Requested square edge in pixels. */
  size: number
  /** Host class preserving the surrounding mark geometry. */
  className?: string | undefined
  /** Active blank Session identity, when one is open. */
  sessionId?: SessionId | undefined
}

/** Owner share of the blank-session Hero heading seat. */
export interface HeroHeadingOwnerProps {
  /** Display name of the currently selected or default workspace. */
  readonly workspace: string
}

/** Owner share of the Session header agent indicator seat. */
export interface ConversationSessionHeaderAgentOwnerProps {
  /** Whether the open Session has not started yet. */
  readonly isBlank: boolean
}

/** What the main Conversation knows about a page load before the Session list arrives. */
export interface MainConversationInjected {
  /** Whether the page opened on a new Session, so the welcome content is right from the first frame. */
  readonly opensNewSession: boolean
}

/** Full props of the resident optional-Session Conversation shell. */
export type ConversationSlotProps =
  PropsRuntime<'main.conversation'>
  & MainConversationInjected
  & PropsRenderSlots<'conversation.header'>
  & PropsRenderFactories

/** Durable identity of a channel message associated with native Turns. */
export interface ConversationChatOrigin {
  readonly channelId: string
  readonly messageId: string
}

/** Inputs shared by main and embedded Conversation content occurrences. */
export interface ConversationContentInputProps {
  variant: 'main' | 'embedded'
  phase: 'settling' | 'hero' | 'active'
  hero: boolean
  /** Render only this region. The default renders the full native body. */
  region?: 'transcript' | 'composer'
  /**
   * Composer shown when the native pending interaction chain has no occupant. In the full body it replaces the
   * resident composer only while the Session accepts messages; a refused one keeps the resident composer and its reason.
   */
  composerFallback?: ReactNode
  /** Restrict the transcript region to Turns opened by this exact message. */
  chatOrigin?: ConversationChatOrigin
  /** Check authorization again before a channel composer submits a pending decision. */
  allowPendingInteraction?: () => Promise<boolean>
  /**
   * Replace main navigation for this occurrence. Retain the target before
   * calling preparation synchronously, then commit only while the owner is current.
   * @param workspaceId - Workspace selected by the shared picker.
   * @param beforeOpen - transfers the original draft and attachments into the retained target.
   * @returns completion; failure leaves the original occurrence selected.
   */
  openWorkspace?: (workspaceId: WorkspaceId, beforeOpen: (sessionId: SessionId) => void) => Promise<void>
}

/** Values passed from shared content to its occurrence-selected width controls. */
export interface ConversationWidthControlsInputProps {
  /** Mounted Conversation body measured and styled by the selected controls. */
  container: HTMLDivElement | null
  /** Current body phase; handles render only for an active transcript. */
  phase: ConversationContentInputProps['phase']
}

/** Full props of the reusable Conversation Factory definition. */
export type ConversationContentProps = FactoryComponentPropsOf<'conversation.content'>

/** Shared target-neutral Conversation store handle. */
export type ConversationStore = ReturnType<typeof createConversationStore>

/** Full props of the Factory's caller-selectable Conversation View position. */
export type ConversationViewsProps = FactoryLocalComponentPropsOf<'conversation.content', 'views'>

/** Full props of the Factory's caller-selected width-control position. */
export type ConversationWidthControlsProps =
  FactoryLocalComponentPropsOf<'conversation.content', 'widthControls'>

/** Full props of the strict Session body. */
export type ConversationSessionSlotProps =
  PropsRuntime<'conversation.session'>
  & PropsRenderSlots<'conversation.view'>
  & PropsStore<ConversationStore>
  & InjectFace<ConversationSessionInjected>

/** Full props of the resident navigation header. */
export type ConversationHeaderProps =
  PropsRuntime<'conversation.header'>
  & PropsRenderSlots<'conversation.header.leading' | 'conversation.session.header'>
  & PropsLocale<'conversation'>

/** Full props of the strict Session header. */
export type ConversationSessionHeaderSlotProps =
  PropsRuntime<'conversation.session.header'>
  & PropsRenderSlots<
    'conversation.session.header.lineage'
    | 'conversation.session.header.title'
    | 'conversation.session.header.agent'
    | 'conversation.session.header.status'
    | 'conversation.session.header.actions'
    | 'conversation.session.header.utilities'
    | 'conversation.session.header.corner'
  >
  & PropsStore<ConversationStore>
  & InjectFace<ConversationSessionHeaderInjected>
  & PropsLocale<'conversation'>

/** Full props of the draft-attachment renderer. */
export type ComposerAttachmentsProps =
  PropsRuntime<'conversation.input.attachments'> & PropsLocale<'conversation'>

/** Owner share common to blank-session Workspace pickers. */
export interface EmptyWorkspaceOwnerProps {
  open: boolean
  anchorRef?: RefObject<HTMLElement>
  /** Currently selected Workspace, when available. */
  selectedId?: WorkspaceId | undefined
  onPick: (workspaceId: WorkspaceId) => void
  /** Start without a Workspace; absent when the composition cannot. */
  onPickNone?: (() => void) | undefined
  /** The shown Session has no Workspace by choice. */
  noneSelected?: boolean | undefined
  onClose: () => void
}
