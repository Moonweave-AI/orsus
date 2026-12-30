/** Browser-safe request, result, and lifecycle vocabulary for the Session Remote service. */
import type { NativeFileApplication } from '@moonweaveai/orsus-native-command/types'

import type {
  AttachmentIdType, ImageAttachmentLimits, ImageAttachmentRef, ImageMediaType,
} from '@moonweaveai/orsus-attachment'
import type { Branded } from '@moonweaveai/orsus-brand'
import type { LlmAttemptId, MessageId } from '@moonweaveai/orsus-llm/brand'
import type { TextBlock } from '@moonweaveai/orsus-llm'
import type { SessionId, SessionSeqCursor } from '@moonweaveai/orsus-session/types'
import type { SessionProjectionMap } from '@moonweaveai/orsus-session-projection/types'
import type { Principal } from '@moonweaveai/orsus-typert-protocol'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { WorkspaceId, WorkspaceLocation } from '@moonweaveai/orsus-workspace/types'

export type { WorkspaceLocation } from '@moonweaveai/orsus-workspace/types'

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Host state persisted for cold Session list summaries. */
    sessionListMetadata: SessionListMetadata
    /** Host state for the boot-constant image-limit view. */
    imageLimits: null
    /** Durable model selection already used by a request and still pending for a later request. */
    modelSelection: ModelSelectionProjectionState
    /** Open turn and unanswered approval requests of one Session. */
    sessionActivity: SessionActivityState
    /** What the Session works on; null for a plain conversation that recorded nothing. */
    sessionWork: SessionWork | null
  }
  interface SessionProjectionMap {
    /** Persisted facts used to summarize a Session without activating it. */
    sessionListMetadata: SessionListMetadata
    /** Image-intake limits enforced by the Session prompt endpoint. */
    imageLimits: ImageAttachmentLimits
    /** Folders a person added to the Session's writable folders, as `sandbox-policy` folds them. */
    sandboxWritableFolders: string[]
    /** Durable model selection already used and selected for the next request. */
    modelSelection: ModelSelectionProjection
    /** What the Session is doing now, for presence dots and the Needs approval status. */
    sessionActivity: SessionActivityProjection
    /** What the Session works on, for its icon, filter, and group in the sidebar. */
    sessionWork: SessionWork | null
    /** Recorded `{ location, path }` pair of the Session's working folder, or null when none is recorded. */
    workspaceLocation: {
      /** Execution location owning {@link path}. */
      readonly location: WorkspaceLocation
      /** Directory path in {@link location}'s path semantics. */
      readonly path: string
    } | null
  }
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * Complete validated model selection requested for subsequent prompt
     * assembly. Log-only: it never enters derived model history.
     */
    'model/selection': ModelSelection
    /** What the Session works on. Log-only and ignorable: it never enters derived model history. */
    'session/work': SessionWork
  }
}

/** Sort of work a Session is for. */
export type SessionWorkKind =
  'chat' | 'message' | 'task' | 'project' | 'goal' | 'automation' | 'computer' | 'side-chat' | 'worker'

/** The item one Session works on. */
export interface SessionWork {
  readonly kind: SessionWorkKind
  /** Identity of the item inside its kind. */
  readonly ref: string
}

/** Ask for the one work session of an item. */
export interface SessionForWorkRequest extends SessionWork {
  /** Title a newly created session starts with; an existing session keeps its own. */
  readonly title?: string
  /** Workspace a newly created session joins; exclusive with `cwd`. */
  readonly workspaceId?: WorkspaceId
  /** Directory a newly created session owns when no Workspace is named. */
  readonly cwd?: string
  /** Preset a newly created session runs. */
  readonly agentPreset?: string
  /**
   * A Session the item's own record already links, such as one from before items had a derived Session.
   * It is continued and marked while it exists; a deleted or missing one is ignored.
   */
  readonly keep?: SessionId
}

/** The item's work session. */
export interface SessionForWorkValue {
  readonly sessionId: SessionId
  readonly created: boolean
}

/** Persisted hints used to summarize a cold Session. */
export interface SessionListMetadata {
  /** Whether the folded prefix contains no turn and no accepted human-authored message. */
  readonly blank: boolean
  /** Latest human-authored prompt time in the folded prefix. */
  readonly lastPromptAt: number | null
}

/**
 * Every available wire value a Session-list row carries as partial, possibly
 * stale hints. `kind` and `asOfSeq` are independent facts: `kind` says which
 * sequence space `asOfSeq` belongs to, and therefore how a client may merge
 * the block; `asOfSeq` is the producer's watermark in that space.
 */
export interface SessionProjectionHints {
  /**
   * `sequenced`: the Host's live registry produced the block for an attached
   * Session, so `asOfSeq` is comparable with baselines and frames of the same
   * connection. `cached`: a header-only listing viewed the block from the
   * persisted projection cache, so `asOfSeq` is the stored record's own
   * watermark and must not be compared with the connected Session's values.
   */
  readonly kind: 'cached' | 'sequenced'
  /** Watermark of the block in the sequence space named by `kind`. */
  readonly asOfSeq: number
  /** Provider-validated values present in the block; omitted keys remain unknown. */
  readonly values: SessionProjectionValues
}

/** Complete projection values at an exact Session event cursor. */
export interface SessionProjectionBaseline {
  readonly asOfSeq: number
  /** Provider-validated values; omitted keys are absent capabilities at this cut. */
  readonly values: SessionProjectionValues
}

/** Typed known projections plus JSON-safe values contributed outside this compilation face. */
export type SessionProjectionValues = Partial<SessionProjectionMap>
  & Readonly<Record<string, SessionProjectionValue>>

/**
 * Browser-submitted prompt content; the Host promotes image bytes to durable
 * references. File parts carry the opaque receipt returned by a preceding
 * `uploadFile` call on the same Session.
 */
export type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'image'
    readonly mediaType: ImageMediaType
    readonly data: string
    readonly name?: string
  }
  | { readonly type: 'file'; readonly receiptId: Branded<'file-upload-receipt-id'> }

/** Complete model selection for one Session. */
export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Host fold state for durable model selection. */
export interface ModelSelectionProjectionState {
  /** Selection consumed by the latest recorded model request. */
  readonly lastUsed: ModelSelection | null
  /** Later user selection not yet consumed by a matching model request. */
  readonly pending: ModelSelection | null
}

/** Client view of the durable model-selection fold. */
export interface ModelSelectionProjection {
  /** Selection consumed by the latest recorded model request. */
  readonly lastUsed: ModelSelection | null
  /** Selection the next request should use, falling back to {@link lastUsed}. */
  readonly next: ModelSelection | null
}

/** Host fold state for {@link SessionActivityProjection}. */
export interface SessionActivityState {
  /** Whether a turn has started and not ended. */
  readonly turnOpen: boolean
  /** Ids of `approval/asked` events without an `approval/decided`, oldest first. */
  readonly approvals: readonly string[]
}

/**
 * What a Session is doing, derived from its log alone. `needs-approval` wins over `working`.
 * Connection loss is not logged: a client shows its own Disconnected state from its stream.
 */
export interface SessionActivityProjection {
  readonly state: 'idle' | 'working' | 'needs-approval'
  /** Approval requests still waiting for an answer. */
  readonly openApprovals: number
}

/** One adapter-owned reasoning effort for an exact model route. */
export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
}

/** One provider and its successfully loaded model catalog. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider whose model catalog lookup failed. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Host-generation model catalog and the default used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelSelection
  /** Settings that can change the default or provider directory, absent on older hosts. */
  readonly settingsNamespaces?: readonly string[]
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

/** One client-requested mutation of a still-pending queue item. */
export type QueueAction =
  | {
    readonly kind: 'edit'
    /** Non-empty text-only replacement content. */
    readonly content: readonly TextBlock[]
  }
  | { readonly kind: 'remove' }
  | { readonly kind: 'steer' }

/** One Session list entry. */
export interface SessionSummary {
  /**
   * Whether this Session currently owns a live Agent. This is the online definition for an Agent's presence
   * dot: online while the Agent is live, offline otherwise; `running` tells idle from busy.
   */
  readonly agentAvailable: boolean
  /** Current for attached Sessions; otherwise the persistence format status when reported. */
  readonly formatStatus?: 'current' | 'migration-required'
  readonly sessionId: SessionId
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentSessionId?: SessionId
  readonly origin?: 'subagent'
  readonly cwd?: string
  readonly projections?: SessionProjectionHints
}

/** One session-content search result. */
export interface SessionSearchItem {
  readonly sessionId: SessionId
  readonly snippet: string
}

/** Maximum number of Sessions returned by one search. */
export const SESSION_SEARCH_RESULT_LIMIT = 20

/** Maximum search snippet length in Unicode code points. */
export const SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS = 240

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'session/provider-credentials-unavailable': Record<string, never>
    'session/provider-models-unavailable': { readonly provider: string }
    'session/model-unavailable': { readonly provider: string; readonly model: string }
    'session/compaction-threshold-invalid': { readonly sessionId: SessionId; readonly tokens: number }
    'session/writable-folder-refused': {
      readonly sessionId: SessionId
      readonly path: string
      readonly reason: 'not-a-directory' | 'too-broad' | 'protected' | 'already-writable' | 'unavailable'
    }
    'session/conflict': {
      readonly sessionId: SessionId
      readonly requestedCwd: string
      readonly existingCwd?: string
    }
    'session/projections-unavailable': Record<string, never>
    'session/unreadable': {
      readonly reason: 'damaged' | 'unsupported'
      /** What people and agents wrote, as far as it can be read. */
      readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
      readonly unreadableRecords: number
    }
    'session/writer-held': { readonly sessionId: SessionId }
    'session/agent-busy': { readonly reason: string }
    /** The side chat id names no open side chat of that Session. */
    'session/side-chat-not-found': { readonly sideChatId: SideChatId }
    /** The side chat's turn ended without an answer. */
    'session/side-chat-failed': { readonly reason: string }
    'session/invalid-time-zone': { readonly value: string }
    'session/project-forbidden': Record<string, never>
    'session/workspace-attach-failed': { readonly sessionId: SessionId; readonly workspaceId: string }
    'agent-preset/conflict': {
      readonly sessionId: SessionId
      readonly requestedPreset: string
    }
    'session/attachment-invalid': { readonly reason: string }
    'session/queue-item-not-found': { readonly itemId: MessageId }
    'session/steer-unavailable': { readonly itemId: MessageId }
    'session/title-invalid': { readonly sessionId: SessionId }
    'session/fork-unavailable': { readonly sessionId: SessionId }
    'session/restore-refused': { readonly sessionId: SessionId; readonly reason: SessionRestoreRefusal }
    'session/migration-required': { readonly sessionId: SessionId }
    /** This deployment keeps no index of message text; Session titles are still searchable in the client's own list. */
    'session/search-disabled': {}
    /** A removal of stored Sessions was refused: the caller is not the owner, or the selection changed since the preview. */
    'session/prune-refused': { readonly reason: 'owner-only' | 'selection-changed'; readonly sessions?: number }
    'subagent/not-found': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
    }
    'subagent/catalog-diagnostic': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
      readonly reason: 'corrupt' | 'unsupported' | 'unavailable'
    }
  }
}

/** Session-addressed request for the human-invocable skill catalog. */
export interface SkillListRequest {
  readonly sessionId: SessionId
}

/** One skill available to the Session's human-facing composer. */
export interface SkillEntry {
  /** Absolute SKILL.md path when supplied by a filesystem provider. */
  readonly path?: string
  /** Kebab-case identifier referenced as `/name`. */
  readonly name: string
  /** Short routing description. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Whether the same skill is also advertised to the model. */
  readonly modelInvocable: boolean
}

/** Human-invocable skills visible through one Session's composition. */
export interface SkillListValue {
  readonly skills: readonly SkillEntry[]
}

/** Session list request. */
export interface SessionListRequest {
  readonly cursor?: string
}

/** Why one stored Session could not be read; mirrors the reasons of Session persistence. */
export type SessionListProblemReason =
  | 'denied' | 'busy' | 'io' | 'empty' | 'damaged' | 'unsupported'
  | 'duplicate' | 'misplaced' | 'mixed-encoding' | 'legacy-layout'

/** One stored entry the Session list left out. Nothing on disk is changed. */
export interface SessionListProblem {
  /** Absolute Host path of the affected file or folder. */
  readonly path: string
  /** Why it was left out. */
  readonly reason: SessionListProblemReason
  /** Affected Session, when storage identifies it. */
  readonly sessionId?: SessionId
}

/** Stored entries the Session list left out. */
export interface SessionListProblems {
  /** Number of affected entries. */
  readonly count: number
  /** The entries with their Host paths; present for the Host owner only. */
  readonly entries?: readonly SessionListProblem[]
}

/** Session list response value. */
export interface SessionListValue {
  readonly items: readonly SessionSummary[]
  /** Present only while some stored entry could not be read. */
  readonly problems?: SessionListProblems
}

/** Session search request. */
export interface SessionSearchRequest {
  readonly query: string
}

/** Session search response value. */
export interface SessionSearchValue {
  readonly items: readonly SessionSearchItem[]
  readonly hasMore: boolean
  /** Present when some stored Session could not be read, so matches in it are missing. */
  readonly incomplete?: true
}

/** Request for a Session for a new conversation. */
export interface SessionCreateRequest {
  /** Require current administrator and host writer access to this Space mount when starting a fresh project Session. */
  readonly mountedProject?: { readonly spaceId: string; readonly mountId: string | null }
  /** Workspace the Session joins; exclusive with `cwd`. */
  readonly workspaceId?: WorkspaceId
  /** Directory the Session owns when no Workspace is named. */
  readonly cwd?: string
  /** Blank Session to reuse while it is reusable, or the identity of a new Session when none is stored under it. */
  readonly sessionId?: SessionId
  /** Preset the Session runs, replacing a reused Session's recorded preset; the configured default when omitted. */
  readonly agentPreset?: string
}

/** Session creation response value. */
export interface SessionCreateValue {
  /** The created or reused Session, which may differ from the requested `sessionId`. */
  readonly sessionId: SessionId
  /** Preset the Session runs, when the deployment composes a preset roster. */
  readonly agentPreset?: string
}

/** Request for what the context popover of one Session needs beyond its projections. */
export interface SessionContextBudgetRequest {
  readonly sessionId: SessionId
}

/** Automatic compaction thresholds and MCP server instructions of one Session's next request. */
export interface SessionContextBudgetValue {
  /** Threshold tokens the backend applies without a Session choice; null when it compacts by no token threshold. */
  readonly auto: number | null
  /** Thresholds the Session may choose, largest first. */
  readonly choices: number[]
  /** Heuristic tokens of the MCP server instructions in the system prompt. */
  readonly serverInstructionTokens: number
}

/** Choice of one Session's automatic compaction threshold. */
export interface SessionSetCompactionThresholdRequest {
  readonly sessionId: SessionId
  /** An offered choice, or null to follow the backend policy. */
  readonly tokens: number | null
}

/** A person's request that one Session may also write under a folder outside its workspace. */
export interface SessionAllowFolderRequest {
  readonly sessionId: SessionId
  /** Absolute or `~/` path of an existing directory. */
  readonly path: string
}

/** The canonical folder now writable in the Session. */
export interface SessionAllowFolderValue {
  readonly path: string
}

/** The one thing to say about an opened Session; every kind but `shortened` is needed before its next message. */
export type SessionOpenIssue =
  /** The folder the Session works in is not there; `name` is its last path segment. */
  | { readonly kind: 'folder'; readonly name: string }
  /** The agent preset the Session recorded no longer exists or does not load. */
  | { readonly kind: 'agent' }
  /** The model the Session used is not offered by any configured provider; `name` is the model. */
  | { readonly kind: 'model'; readonly name: string }
  /** The end of the stored log is gone. The Session can continue from what is left. */
  | { readonly kind: 'shortened' }

/** Ask what a stored Session is missing. */
export interface SessionOpenIssueRequest {
  readonly sessionId: SessionId
}

/** What is missing, or null when nothing is. */
export interface SessionOpenIssueValue {
  readonly issue: SessionOpenIssue | null
}

/** A person's replacement for a missing folder or agent. */
export interface SessionRepairRequest {
  readonly sessionId: SessionId
  /** Absolute path of the folder to work in from now on. */
  readonly folder?: string
  /** Execution location owning {@link folder}; defaults to `{ kind: 'host' }`. */
  readonly location?: WorkspaceLocation
  /** Agent preset replacing one that no longer exists. */
  readonly agentPreset?: string
}

/** What the Session still misses after the replacement. */
export type SessionRepairValue = SessionOpenIssueValue

/** Session model-selection request. */
export interface SessionSelectModelRequest extends ModelSelection {
  readonly sessionId: SessionId
}

/** Accepted model selection after Host resolution. */
export interface SessionSelectModelValue {
  readonly selected: ModelSelection
}

/** Session rename request. */
export interface SessionRenameRequest {
  readonly sessionId: SessionId
  readonly title: string
}

/** Normalized title and the durable event position that committed it. */
export interface SessionRenameValue {
  readonly title: string
  readonly seq: number
}

/** Session fork request. */
export interface SessionForkRequest {
  readonly sessionId: SessionId
  /** Exact inclusive source event seq; omission selects the latest completed-turn prefix. */
  readonly atSeq?: number
  /** False asks the Host to check for required migration before forking. Defaults to true. */
  readonly allowMigration?: boolean
}

/** Identity of a newly forked Session. */
export interface SessionForkValue {
  readonly sessionId: SessionId
}

/** Request for the restore points of one Session. */
export interface SessionRestorePointsRequest {
  readonly sessionId: SessionId
}

/** One restorable workspace state announced in a Session log. */
export interface SessionRestorePoint {
  /** Sequence of the `workspace/restore-point` event; the identity `restore` takes. */
  readonly seq: number
  /** The turn whose start the point captured. */
  readonly turn: number
  /** `turn-start` was taken when the turn began; `before-restore` was saved automatically by a restore. */
  readonly kind: 'turn-start' | 'before-restore'
  /** Last event the point includes; pass it as `fork.atSeq` to branch from the same point. Absent when no event precedes it. */
  readonly cutSeq?: number
  /** False when this Host no longer holds the snapshot, for example after a restart; the point still names a fork cut. */
  readonly restorable: boolean
}

/** The restore points of one Session in log order. */
export interface SessionRestorePointsValue {
  readonly points: readonly SessionRestorePoint[]
}

/** Request to return a Session's workspace to a restore point. */
export interface SessionRestoreRequest {
  readonly sessionId: SessionId
  /** Sequence of the `workspace/restore-point` event to return to. */
  readonly point: number
  /**
   * Approval request that authorizes the restore when the caller is not the owner: an `approval/asked` for the tool
   * `workspace/restore` with the reason `workspace-restore:<point>` and an `allowed-once` decision in the Session log.
   * The owner's call needs none, since the owner's confirmation is the approval.
   */
  readonly approval?: string
}

/** Outcome of a completed restore. */
export interface SessionRestoreValue {
  /** Sequence of the `before-restore` point saved first; restoring it undoes this restore. */
  readonly saved: number
  /** Sequence of the `workspace/restored` event. */
  readonly seq: number
  /** Files rewritten or deleted. */
  readonly files: number
  /** Files left as they were because their earlier content exceeded the capture size cap. */
  readonly unrestorable: number
}

/** Why a restore changed nothing. `unavailable` means this Host composes no workspace snapshots. */
export type SessionRestoreRefusal = 'unknown-point' | 'busy' | 'unapproved' | 'unavailable' | 'changed'

/** Request for the artifacts of one Session. */
export interface SessionArtifactsRequest {
  readonly sessionId: SessionId
}

/** One file a turn handed to the user: declared by the `present` tool or observed as changed. */
export interface SessionArtifact {
  /** `presented` files were declared by the model; `changed` files were observed in the working tree. */
  readonly kind: 'presented' | 'changed'
  /** Sequence of the announcing event: `deliverables/presented` or the turn's latest `workspace/changes`. */
  readonly seq: number
  readonly turn: number
  /** Original path as the announcement recorded it. */
  readonly path: string
  /** Label for a changed file; absent for a presented one. */
  readonly display?: string
  /** The model's description of a presented file. */
  readonly description?: string
  /** Lines added to a changed file. */
  readonly added?: number
  /** Lines deleted from a changed file. */
  readonly deleted?: number
}

/** The artifact index of one Session. */
export interface SessionArtifactsValue {
  /** Artifacts in turn order, presented files before changed files within a turn. */
  readonly artifacts: readonly SessionArtifact[]
  /** Turns that changed files whose summary this Host no longer serves, for example after a restart. */
  readonly expiredTurns: readonly number[]
}

/** Session prompt request. */
export interface SessionPromptRequest {
  /** Client-minted identity persisted on the exact accepted user message. */
  readonly requestId: SessionRequestId
  readonly sessionId: SessionId
  readonly mode: 'queue' | 'steer'
  /** At least one non-whitespace text part or attachment. */
  readonly content: readonly PromptContentPart[]
  readonly clientTimeZone?: string
}

/** Receipt after one prompt enters the target Agent inbox. */
export interface SessionPromptValue {
  readonly accepted: true
}

/** Durable image read request. */
export interface SessionAttachmentRequest {
  readonly sessionId: SessionId
  readonly attachmentId: AttachmentIdType
}

/** Durable image read response value. */
export interface SessionAttachmentValue {
  readonly attachment: ImageAttachmentRef
  readonly data: string
}

/** Pending queue mutation request. */
export interface SessionUpdateQueueRequest {
  readonly sessionId: SessionId
  readonly itemId: MessageId
  readonly action: QueueAction
}

/** Receipt after one pending queue mutation commits. */
export interface SessionUpdateQueueValue {
  readonly accepted: true
}

/** Active-turn cancellation request. */
export interface SessionCancelRequest {
  readonly sessionId: SessionId
}

/** Receipt after cancellation is admitted to the live Agent. */
export interface SessionCancelValue {
  readonly accepted: true
}

/** Request to open one path prepared by a Session-aware caller on the Host desktop. */
export interface SessionOpenWorkspacePathRequest {
  /** File-manager navigation when requested; omission uses the default application. */
  readonly action?: 'reveal'
  /** Registered application identifier; ignored for reveal. Omission preserves the operating system default. */
  readonly application?: string
  /** Path after best-effort Session workspace resolution, in Host filesystem syntax. */
  readonly path: string
}

/** Confirmation that the Host handed a workspace path to its native opener. */
export interface SessionOpenWorkspacePathValue {
  readonly opened: true
}

/** Client-minted prompt identity used to reconcile optimistic and durable messages. */
export type SessionRequestId = Branded<'session-request-id'>

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * Prompt correlation, optional Host-validated time zone, and the caller that
     * submitted the prompt. `principal` is written only for a caller other than
     * the owner. An absent `principal` does not show that a person sent the
     * prompt: Host code calls the same method in process. `ownerEntry` shows
     * that; see the `api-session/records-owner-prompt` event.
     */
    'user-rpc': { kind: 'user'; rpcId: SessionRequestId; clientTimeZone?: string; principal?: Principal; ownerEntry?: true }
  }
}

/** Durable identity selecting an ordinary Session or one direct subagent child. */
export type SessionAddress =
  | { readonly kind: 'session'; readonly sessionId: SessionId }
  | {
    readonly kind: 'subagent'
    readonly parentSessionId: SessionId
    readonly childSessionId: SessionId
    readonly mode: 'one-shot' | 'continuable' | 'unknown'
  }

/** One non-activating Session projection read. */
export interface SessionProjectionsRequest {
  readonly sessionId: SessionId
}

/** Exact projections carry their event cut; required migration returns sequence-free cache hints. Null means absent. */
export type SessionProjectionsValue =
  | (SessionProjectionBaseline & { readonly kind: 'sequenced' })
  | { readonly kind: 'migration-required'; readonly values: SessionProjectionValues }
  | null

/** One raw Session event in the Remote journal. */
export interface SessionEventEntry {
  readonly type: 'event'
  readonly event: SessionWireEvent
}

/** Current logical Session metadata carried on the browser wire. */
export interface SessionWireHeader {
  readonly version: number
  readonly id: SessionId
  readonly createdAt: number
  readonly cwd?: string
  readonly parentSession?: SessionId
  /** Whether the Session contains a fork-inherited prefix. */
  readonly isSeeded: boolean
  readonly origin?: 'subagent'
  readonly delegationDepth?: number
  readonly agentPreset?: string
}

/** Browser wire surface operation; replacement endpoints are earlier event seqs in surface order. */
export type SessionWireSurfaceOp =
  | 'append'
  | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number }

/** One history-page record with compact Assistant streams embedded inside events. */
export type SessionHistoryRecord = SessionEventEntry

/**
 * Exact Session event envelope accepted by the Client journal adapter.
 * Surface events require surfaceOp; only non-Assistant surface events may cite earlier sources.
 * Durable readers own recognition of merge-extensible event names.
 */
export interface SessionWireEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: JsonValue
  readonly ignorable?: true
  /** Earlier sources on current surface events; opaque JSON on unknown ignorable events. */
  readonly sourceEventSeqs?: JsonValue
  /** Canonical placement on current surface events; opaque JSON on unknown ignorable events. */
  readonly surfaceOp?: JsonValue
}

/** One message-aligned backwards-history request. */
export interface SessionPageRequest {
  readonly address: SessionAddress
  /** Inclusive log cut obtained from the corresponding follow opening frame. */
  readonly throughSeq: number
  readonly beforeSeq?: number
  readonly maxMessages?: number
  /** Stop at a Turn start after both minima, unless maxMessages or history exhaustion wins. */
  readonly turnWindow?: {
    /** Minimum append-origin user/assistant messages; must not exceed maxMessages. */
    readonly minMessages: number
    /** Minimum Turn starts crossed, including the partial Turn at beforeSeq. */
    readonly minTurns: number
  }
}

/** One live event request for a durable Session address. */
export interface SessionFollowRequest extends Pick<SessionPageRequest, 'maxMessages' | 'turnWindow'> {
  readonly address: SessionAddress
  /** Include process-local assistant presentation frames for the Web client. */
  readonly assistantStream?: true
}

/** One active assistant attempt in a reconnect opening snapshot. */
export interface SessionAssistantStreamAttempt {
  readonly attemptId: LlmAttemptId
  /** Last durable Session seq observed when this attempt started. */
  readonly startedAfterSeq: SessionSeqCursor
  readonly turn: number
  readonly step: number
  /** Dense position expected for the next live chunk frame. */
  readonly nextIndex: number
  /** Compact detached stream accumulated at this opening revision. */
  readonly stream: readonly JsonValue[]
}

/** Complete process-local assistant state at one follow opening. */
export interface SessionAssistantStreamBaseline {
  readonly revision: number
  readonly activeAttempt?: SessionAssistantStreamAttempt
}

/** Browser wire form of one process-local assistant frame. */
export type SessionAssistantStreamFrame =
  | {
    readonly type: 'start'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly startedAfterSeq: SessionSeqCursor
    readonly turn: number
    readonly step: number
  }
  | {
    readonly type: 'chunk'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly index: number
    readonly time: number
    readonly chunk: JsonValue
  }
  | {
    readonly type: 'end'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    /** Number of chunk frames represented by this terminal marker. */
    readonly index: number
    readonly outcome:
      | {
        readonly kind: 'committed'
        readonly eventType: 'assistant/message' | 'assistant/attempt'
        readonly seq: number
      }
      | { readonly kind: 'abandoned' }
  }

/** One contiguous backwards page of a Session log. */
export interface SessionPage {
  readonly records: readonly SessionHistoryRecord[]
  readonly hasMore: boolean
}

/** Complete opening window followed by ordered durable events and opted-in assistant frames. */
export type SessionFollowFrame =
  | {
    readonly type: 'snapshot'
    readonly header: SessionWireHeader
    readonly cursor: number
    readonly records: readonly SessionHistoryRecord[]
    readonly hasMore: boolean
    readonly projections: SessionProjectionBaseline
    readonly assistantStream?: SessionAssistantStreamBaseline
  }
  | SessionEventEntry
  | { readonly type: 'assistant-stream'; readonly frame: SessionAssistantStreamFrame }

/** Complete live control baseline emitted once per control stream generation. */
export interface SessionControlBaseline {
  readonly projections: Readonly<Record<SessionId, SessionProjectionBaseline>>
}

/** One finished projection value and its durable watermark. */
export interface SessionProjectionUpdate {
  readonly sessionId: SessionId
  readonly key: string
  readonly value: JsonValue
  readonly seq: number
}

/** Host-wide live state stream. Each generation starts with exactly one baseline. */
export type SessionControlFrame =
  | { readonly type: 'baseline'; readonly value: SessionControlBaseline }
  | ({ readonly type: 'projection' } & SessionProjectionUpdate)

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Ask whether a prompt for this Session records `ownerEntry` on its source. It is asked only when an
     * unrestricted owner Peer calls the `session/prompt` Remote method directly. Return true to record it;
     * otherwise delegate to `next()`. Without such a listener the source is unchanged.
     * @mode waterfall
     * @param sessionId - Session that receives the prompt.
     * @param next - the remaining listeners; the last answer is false.
     */
    'api-session/records-owner-prompt'(sessionId: SessionId, next: () => boolean): boolean
    /**
     * A Session became visible or its Agent was created or disposed.
     * Consumers upsert the summary and replace its current running and availability state.
     * @mode emit
     * @param summary - current list row for the Session.
     */
    'api-session/added'(summary: SessionSummary): void
    /**
     * A Session left the live Host registry.
     * @mode emit
     * @param sessionId - removed Session identity.
     */
    'api-session/removed'(sessionId: SessionId): void
    /**
     * One Agent changed running state.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param running - whether the Agent is running.
     */
    'api-session/status'(sessionId: SessionId, running: boolean): void
    /**
     * One user-authored durable message advanced Session list activity.
     * @mode emit
     * @param sessionId - addressed Session identity.
     * @param updatedAt - durable message time used for list ordering.
     */
    'api-session/activity'(sessionId: SessionId, updatedAt: number): void
    /**
     * One Agent failed outside a durable turn position.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param message - user-safe failure chain.
     */
    'api-session/error'(sessionId: SessionId, message: string): void
  }
}

/** JSON-compatible projection value accepted by list consumers. */
export type SessionProjectionValue = JsonValue

/** Application metadata returned by the serving desktop for one file. */
export type SessionWorkspacePathApplication = NativeFileApplication

/** One model call's tokens, with output attributed to a purpose when the step used tools. */
export interface UsagePoint {
  readonly time: number
  readonly sessionId: string
  /** Parent session when this session is a subagent child; empty for a top-level session. */
  readonly parentId: string
  /** Human-readable session title; omitted when no readable title is available. */
  readonly title?: string | undefined
  readonly model: string
  readonly output: number
  readonly plugin: number
  readonly skill: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheMiss: number
}

/** One tool or skill invocation. */
export interface UsageCall {
  readonly time: number
  readonly name: string
  readonly kind: 'plugin' | 'skill'
}

/** One user or assistant message. */
export interface UsageMessage {
  readonly time: number
  readonly model: string
  readonly cache: 'hit' | 'miss'
  readonly role: 'user' | 'assistant'
}

/** One local day's token total. `time` is local midnight. */
export interface UsageDay {
  readonly time: number
  readonly tokens: number
}

/** Usage the account page charts. Points cover the last 30 days; days and the longest task cover every scanned session. */
export interface UsageReport {
  readonly points: readonly UsagePoint[]
  readonly calls: readonly UsageCall[]
  readonly messages: readonly UsageMessage[]
  readonly longestTaskMs: number
  readonly days: readonly UsageDay[]
  /** Sessions this answer leaves out because reading them would take too long; the next request continues with them. */
  readonly pending?: number
}

/** Request for the recent conversation of one Session. */
export interface SessionExcerptRequest {
  readonly sessionId: SessionId
  /** Newest messages to return, at most {@link SESSION_EXCERPT_MAX_MESSAGES}; defaults to 6. */
  readonly maxMessages?: number
}

/** One visible message of a Session excerpt. */
export interface SessionExcerptMessage {
  readonly role: 'user' | 'assistant'
  /** Text blocks only, joined with a blank line and cut to {@link SESSION_EXCERPT_MAX_CHARACTERS}. */
  readonly text: string
  /** Whether `text` was cut. */
  readonly truncated: boolean
  /** Event time in Unix milliseconds. */
  readonly time: number
}

/**
 * The newest visible messages of a Session, oldest first. The excerpt carries no tool calls or results,
 * reasoning, system or developer text, images, or files.
 */
export interface SessionExcerptValue {
  readonly messages: readonly SessionExcerptMessage[]
}

/** Largest `maxMessages` an excerpt serves. */
export const SESSION_EXCERPT_MAX_MESSAGES = 20

/** Longest message text an excerpt keeps, in UTF-16 code units. */
export const SESSION_EXCERPT_MAX_CHARACTERS = 600

/** Identity of one open side chat. */
export type SideChatId = Branded<'side-chat-id'>

/** One question to a side chat over a Session's conversation. */
export interface SessionSideChatRequest {
  /** Session whose conversation the side chat reads. */
  readonly sessionId: SessionId
  /** Side chat to continue; omitted to fork the Session's latest completed turn into a new one. */
  readonly sideChatId?: SideChatId
  readonly text: string
}

/** The side chat's answer. */
export interface SessionSideChatValue {
  /** Pass back to continue the same side chat. */
  readonly sideChatId: SideChatId
  /** Assistant text of the answering turn. */
  readonly reply: string
}

/** Side chat to discard. */
export interface SessionCloseSideChatRequest {
  readonly sideChatId: SideChatId
}

/** Session log storage on this Host. */
export interface SessionStorageUsageValue {
  /** Stored Sessions, subagent children included. */
  readonly sessions: number
  /** Stored events across those Sessions, counting only Sessions whose backend reports a count. */
  readonly events: number
  /** Bytes on disk across those Sessions, counting only Sessions whose backend reports a size. */
  readonly bytes: number
  /** Creation time of the oldest stored Session in Unix milliseconds; absent when none is stored. */
  readonly oldestCreatedAt?: number
}

/** Remove stored Sessions that have been idle for a number of days, or preview which ones. */
export interface SessionPruneRequest {
  /** Sessions whose last activity is older than this many days are selected. A positive integer. */
  readonly olderThanDays: number
  /** Report the selection without removing anything. */
  readonly dryRun: boolean
  /** Required when `dryRun` is false: the Session count of the preview the member confirmed. A different selection is refused. */
  readonly expectedSessions?: number
}

/** The Sessions a prune selected. */
export interface SessionPruneValue {
  /** Whether nothing was removed. */
  readonly dryRun: boolean
  /** Sessions with activity before this Unix millisecond time were selected. */
  readonly cutoff: number
  /** Selected Sessions, subagent children included. */
  readonly sessions: number
  /** Bytes on disk of the selected Sessions, counting only Sessions whose backend reports a size. */
  readonly bytes: number
  /** Sessions actually removed; fewer than `sessions` when a writer took one after the selection. */
  readonly removed: number
}
