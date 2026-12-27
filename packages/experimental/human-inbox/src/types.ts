/**
 * Browser-safe human inbox vocabulary: branded ids, item records, audit
 * entries, and the `ctx.humanInbox` Service Definition.
 * @module @moonweaveai/orsus-experimental-human-inbox/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { FactId } from '@moonweaveai/orsus-experimental-memory/types'
import type { MemberRef, PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import type { ComputerActApprovalPayload } from '@moonweaveai/orsus-user-approval/types'
import type { AuditStreamService } from './audit-stream-types.ts'

/**
 * Identity of a suspended activation. The brand name is the one autonomy uses for its `AutonomyActivationId`, so
 * that type is assignable here without the inbox importing autonomy (which depends on the inbox).
 */
export type InboxActivationId = Branded<'AutonomyActivationId'>

export type { MemberRef, PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
export type { FactId } from '@moonweaveai/orsus-experimental-memory/types'
export type { ComputerActApprovalPayload } from '@moonweaveai/orsus-user-approval/types'
export * from './audit-stream-types.ts'

/** Identifies one inbox item. */
export type InboxItemId = Branded<'InboxItemId'>

/**
 * Brand an inbox item id.
 * @param value - non-empty item id issued by the inbox.
 * @returns the same string with its compile-time brand.
 */
export function InboxItemId(value: string): InboxItemId {
  return value as InboxItemId
}

/** Every inbox item kind. */
export const INBOX_ITEM_KINDS = [
  'approval', 'draft', 'requisition', 'proposal', 'mention', 'assignment', 'reminder', 'brief', 'alert', 'question',
] as const

/**
 * What an item asks of its recipients. `approval`, `draft`, `requisition`, and `proposal` need an approve or
 * reject decision; a `question` is answered with {@link HumanInboxService.answerQuestion}; the others are
 * acknowledged with `done`.
 */
export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number]

/** Kinds that a human settles with `approved` or `rejected`. */
export const DECISION_KINDS: readonly InboxItemKind[] = ['approval', 'draft', 'requisition', 'proposal']

/** Inbox section of memory confirmation items; a human approval raises a remembered fact to `verified`. */
export const MEMORY_CONFIRMATION_SECTION = 'memory-confirmation'

/** Human Inbox section holding the recorded decisions behind direct agent management. */
export const AGENT_APPROVAL_SECTION = 'resident-lifecycle'

/** A direct agent management operation that records a human decision. */
export type AgentOperation = 'create' | 'update' | 'archive' | 'restore'

/** Lowercase SHA-256 hex digest bound onto a lifecycle update approval trigger. */
const AMENDMENT_DIGEST_RE = /^[0-9a-f]{64}$/

export { canonicalizeJson } from '@moonweaveai/orsus-util-values'

/**
 * Build the Inbox trigger of one direct agent management decision.
 * @param operation - approved operation.
 * @param residentId - approved agent.
 * @param revision - charter revision an update replaces.
 * @param amendmentDigest - lowercase SHA-256 hex digest of the canonical amendment payload for `update` operations.
 * @returns the trigger stored in the approval item.
 */
export function agentApprovalTrigger(
  operation: AgentOperation,
  residentId: string,
  revision?: number,
  amendmentDigest?: string,
): string {
  if (amendmentDigest !== undefined) {
    if (operation !== 'update' || revision === undefined || !AMENDMENT_DIGEST_RE.test(amendmentDigest)) {
      throw new Error('agentApprovalTrigger amendmentDigest requires operation="update", a revision, and a 64-char lowercase hex SHA-256 digest')
    }
    return `resident:update:${residentId}:${revision}:${amendmentDigest}`
  }
  return `resident:${operation}:${residentId}${revision === undefined ? '' : `:${revision}`}`
}

/**
 * Whether approving the item grants authority, so approver policies and urgency screening apply to it:
 * every `approval` and every memory confirmation.
 * @param item - the item or draft item.
 * @returns true when the approver and urgency rules govern the item.
 */
export function isGovernedApproval(item: { readonly kind: InboxItemKind; readonly section?: string | undefined }): boolean {
  return item.kind === 'approval' || item.section === MEMORY_CONFIRMATION_SECTION
}

/**
 * Whether an approval item can only be decided for its one call: the call demanded its own decision, or the Host's
 * risk policy rated it at the highest tier. No standing scope is accepted for such an item.
 * @param item - the call and risk note of the item.
 * @param item.toolCall - the call the item decides, when it has one.
 * @param item.risk - risk note of the item, when it has one.
 * @returns true when only `once` may approve it.
 */
export function needsOneTimeDecision(item: {
  readonly toolCall?: { readonly freshApproval?: boolean | undefined } | undefined
  readonly risk?: { readonly tier?: 0 | 1 | 2 | 3 | undefined } | undefined
}): boolean {
  return item.toolCall?.freshApproval === true || item.risk?.tier === 3
}

/** Every item state. */
export const INBOX_ITEM_STATES = ['open', 'approved', 'rejected', 'done', 'expired'] as const

/** Lifecycle state. Only a personal `done` acknowledgement can return to `open`. */
export type InboxItemState = (typeof INBOX_ITEM_STATES)[number]

/** What a human can decide on an item. */
export const INBOX_DECISIONS = ['approved', 'rejected', 'done'] as const

/** A human's verdict on an open item. */
export type InboxDecision = (typeof INBOX_DECISIONS)[number]

/** How long an approved tool approval keeps applying; every scope except `once` becomes an allowance or a charter change. */
export const INBOX_DECISION_SCOPES = ['once', 'session', 'hour', 'always'] as const

/**
 * Reach of an approval: `once` (this call), `session` (the rest of the call's Session), `hour` (one hour), or
 * `always` (a charter permission change from `ask` to `write`).
 */
export type InboxDecisionScope = (typeof INBOX_DECISION_SCOPES)[number]

/**
 * The verdict recorded on a settled item. Consumers of an approval (the autonomy gate) read `scope` here;
 * the inbox itself grants nothing beyond the one waiting call.
 */
export interface InboxDecisionRecord {
  /** What the human decided. */
  readonly verdict: InboxDecision
  /**
   * Reach of an approved `approval` item; `once` when the decider named none. Absent on rejections and on other kinds.
   * `InboxDecision.scope` in the design vocabulary.
   */
  readonly scope?: InboxDecisionScope | undefined
  /** The deciding human; the person who granted the allowance when `storedAllowance` is true. */
  readonly by: MemberRef
  /** True when a stored allowance gave the verdict, so no person decided this item itself. */
  readonly storedAllowance?: boolean | undefined
  /** Epoch milliseconds. */
  readonly at: number
}

/** Sandbox mode names the risk note is derived from; mirrors the `orsus-sandbox` modes. */
export const INBOX_RISK_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const

/** One sandbox mode name. */
export type InboxRiskMode = (typeof INBOX_RISK_MODES)[number]

/** Risk levels, lowest first. */
export const INBOX_RISK_LEVELS = ['low', 'medium', 'high'] as const

/**
 * Risk note of a tool approval. It is computed from the Session's sandbox policy, never from model text,
 * so an agent cannot talk its own request down.
 */
export interface InboxRisk {
  readonly level: (typeof INBOX_RISK_LEVELS)[number]
  /** Tier the Host's risk policy gave the call; absent when no policy rated it. */
  readonly tier?: 0 | 1 | 2 | 3 | undefined
  /** Sandbox mode of the call's Session when the approval was posted. */
  readonly sandboxMode: InboxRiskMode
  /** One English sentence for clients without their own wording. */
  readonly note: string
}

/** Structured payload of a `draft` item: what would be sent if the recipient approves. */
export interface InboxDraftPayload {
  /** Addressees of the drafted message. */
  readonly to: readonly string[]
  readonly subject?: string | undefined
  /** Drafted message text. */
  readonly body: string
}

/** One question of an `ask_user_question` call, as the inbox stores it. */
export interface InboxQuestionItem {
  /** Id the answer echoes. */
  readonly id: string
  readonly question: string
  readonly detail?: string | undefined
  readonly header?: string | undefined
  readonly options?: readonly { readonly label: string; readonly description?: string | undefined }[] | undefined
  readonly multiSelect?: boolean | undefined
  /** A plan review names the option that approves the plan; an application consent names the application. */
  readonly intent?:
    | { readonly kind: 'plan-review'; readonly approve: string; readonly callId?: ToolCallId | undefined }
    | { readonly kind: 'app-access'; readonly app: string; readonly path: string; readonly allApps: boolean; readonly delegate?: string | undefined }
    | undefined
}

/** The answer to one {@link InboxQuestionItem}. */
export interface InboxQuestionAnswerItem {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string | undefined
}

/** The questions a `question` item bridges from `ask_user_question`, and the answer once given. */
export interface InboxQuestionPayload {
  readonly questions: readonly InboxQuestionItem[]
  /** Present once the item is answered. */
  readonly answer?: { readonly answers: readonly InboxQuestionAnswerItem[] } | undefined
}

/** Task-review bridge metadata of a `proposal` that asks for a verdict on a task outcome. */
export interface InboxReviewBridge {
  /** Space that owns the task. */
  readonly spaceId: string
  readonly taskId: string
  /** Attempt under review, when the task has several. */
  readonly attemptId?: string | undefined
  /** Session that produced the outcome. */
  readonly sessionId?: SessionId | undefined
}

/** Where a retry action reruns. */
export type InboxRetryTarget =
  | { readonly kind: 'schedule'; readonly scheduleId: string }
  | { readonly kind: 'automation'; readonly automationId: string; readonly runId?: string | undefined }

/**
 * What a human can do about an `alert` besides acknowledging it. The Host performs the action through
 * {@link HumanInboxService.performAction}; the inbox only validates and audits.
 */
export type InboxAction =
  | { readonly kind: 'retry'; readonly target: InboxRetryTarget }
  | { readonly kind: 'reauth'; readonly provider: string; readonly accountId?: string | undefined }

/** Why the poster believes the item is worth the recipient's attention; shown beside the item as its evidence (依据). */
export interface InboxBasis {
  /** Identifier or description of the trigger event that caused the item. */
  readonly trigger?: string | undefined
  /** The triage verdict that let the item through. */
  readonly triage?: string | undefined
  /** Remembered facts the item relies on. */
  readonly facts?: readonly FactId[] | undefined
  /** Unified diff of the change a draft, proposal, or requisition would make. */
  readonly diff?: string | undefined
}

/** What the calling policy knows about a tool call beyond its approval request. */
export interface ToolApprovalDetail {
  /** What made the requesting policy ask, kept on the approval item. */
  readonly askedBy?: ApprovalSource | undefined
  readonly sessionId: SessionId
  readonly callId: ToolCallId
  readonly toolName: string
  /** Plugin whose permission requires the approval. */
  readonly pluginId?: string | undefined
  /** Complete JSON text of the call's arguments. */
  readonly arguments: string
  /** When true, no standing allowance answers the approval and its decision stores none: the call needs a human decision of its own. */
  readonly freshApproval?: boolean
  /** An allowance "for this session" ends with the job that asked. */
  readonly jobScoped?: boolean
}

/** What made the requesting policy ask for a human decision, recorded when it asked. */
export type ApprovalSource = {
  /** Action class of the call. */
  readonly actionClass: string
  /** Effective autonomy level of that class for the call. */
  readonly level: number
  /** Permission mode of the agent. */
  readonly mode: 'ask' | 'auto' | 'full'
  /** Which part of the policy asked: the level, the ask mode, a sensitive class, an input safety check, or a named rule. */
  readonly by: 'level' | 'mode' | 'sensitive-class' | 'sink' | 'rule'
  /** Policy rule identifier when a rule decided the call. */
  readonly rule?: string | undefined
}

/**
 * Durable record on an `approval` item that an unattended activation suspended for. Approving the item lets the
 * same call, with identical arguments, run exactly once in the same Session; rejecting or expiring it closes the record.
 */
export interface InboxContinuation {
  /** Identity of the suspended activation: the Session and its turn that asked. */
  readonly activationId: InboxActivationId
  /** SHA-256 (hex) of the exact arguments JSON text of the pending call, computed by `argumentsHashOf` in the package entry point. */
  readonly argumentsHash: string
  /** Optional SHA-256 (hex) digest binding the suspended tool definition and effect lease across restarts. */
  readonly toolDigest?: string | undefined
  /** Epoch milliseconds after which an approval no longer lets the call run; set when a human approves. */
  readonly validUntil?: number | undefined
  /** Epoch milliseconds when the approved call was admitted to run; present means the single use is spent. */
  readonly consumedAt?: number | undefined
}

/** Where a continuation stands. `ready` is the only state that admits a call. */
export type InboxContinuationState = 'pending' | 'ready' | 'consumed' | 'closed'

/**
 * Where an item's continuation stands at a time.
 * @param item - an item that carries a continuation.
 * @param now - epoch milliseconds.
 * @returns `pending` while open, `ready` while approved and unspent and valid, `consumed` after the single use,
 * and `closed` after a rejection, expiry, or an approval that lapsed unused; undefined when the item has no continuation.
 */
export function continuationStateOf(item: HumanInboxItem, now: number): InboxContinuationState | undefined {
  const continuation = item.continuation
  if (continuation === undefined) return undefined
  if (item.state === 'open') return item.expiresAt !== undefined && item.expiresAt <= now ? 'closed' : 'pending'
  if (item.state !== 'approved') return 'closed'
  if (continuation.consumedAt !== undefined) return 'consumed'
  return continuation.validUntil !== undefined && continuation.validUntil <= now ? 'closed' : 'ready'
}

/** What an unattended activation asks the inbox to hold while it is suspended. */
export interface ToolSuspension {
  /** The approval item without its tool call and continuation; the inbox adds both. */
  readonly item: NewInboxItem
  /** Identity of the suspended activation. */
  readonly activationId: InboxActivationId
  /** Optional SHA-256 (hex) digest binding the suspended tool definition and effect lease across restarts. */
  readonly toolDigest?: string | undefined
  /** The call, with its complete arguments JSON text. */
  readonly call: Pick<ToolApprovalDetail, 'sessionId' | 'toolName' | 'arguments'> & {
    readonly callId?: ToolApprovalDetail['callId'] | undefined
    readonly pluginId?: string | undefined
    readonly freshApproval?: boolean | undefined
  }
}

/** Which approved continuation a gated call asks to use. */
export interface ContinuationQuery {
  readonly sessionId: SessionId
  readonly toolName: string
  /** Hash of the arguments JSON text, computed by `argumentsHashOf` in the package entry point. */
  readonly argumentsHash: string
  /** Optional SHA-256 (hex) digest binding the current tool definition and effect lease; mismatches refuse consumption. */
  readonly toolDigest?: string | undefined
}

/** The one tool call an `approval` item decides. The decision applies to no other call. */
export interface InboxToolCall {
  readonly sessionId: SessionId
  /** Absent when the approval request carried no call id. */
  readonly callId?: ToolCallId | undefined
  readonly toolName: string
  /** Absent when the requesting policy did not describe the call. */
  readonly pluginId?: string | undefined
  /**
   * JSON text of the call's arguments; absent when the requesting policy did not describe the call. A draft without
   * `freshApproval` may hold only the beginning of a long text.
   */
  readonly arguments?: string | undefined
  /** True when the call needed a decision of its own: its approval stores no allowance or charter grant, even when decided late. */
  readonly freshApproval?: boolean | undefined
  /** An allowance "for this session" ends with the job that asked. */
  readonly jobScoped?: boolean | undefined
  /** What a standing answer also allows; the asker stores that answer, so the mirror stores none for the whole tool. */
  readonly similar?: { readonly en: string; readonly [locale: string]: string } | undefined
}

/** What a human decided about the item of one described call; the autonomy gate stores the allowance this names. */
export interface ToolApprovalDecision {
  /** Reach of the approval; `once` when the decider named none. */
  readonly scope: InboxDecisionScope
  /** The deciding human. */
  readonly by: PrincipalId
  /** Id of the inbox item that holds the decision. */
  readonly itemId: string
  /** Epoch milliseconds when the human decided. */
  readonly at: number
}

/** Held by a tool policy while one described call waits for approval. */
export interface ToolApprovalClaim {
  /** Whether a human approved the inbox item posted for this call. */
  approved(): boolean
  /**
   * Read the human's decision on the call's item.
   * @returns the decision after a human approved the item; undefined before, after a rejection, and when a
   * non-human settled it.
   */
  decision(): ToolApprovalDecision | undefined
  /** Drop the description. */
  release(): void
}

/** What a host notice reports, one value per sentence a reader renders. */
export const INBOX_ACTIVITY_VERBS = [
  'taskCreated', 'taskCompleted', 'taskBlocked', 'taskReview', 'taskUpdated',
  'projectCreated', 'projectAtRisk', 'projectCompleted', 'projectUpdated', 'milestoneCreated', 'milestoneUpdated',
  'eventAdded', 'eventUpdated', 'scheduleCreated', 'scheduleUpdated',
  'goalCreated', 'goalUpdated', 'keyResultUpdated', 'goalCheckIn', 'agentChange',
  'waveGate', 'waveReview', 'waveRequest',
  'accessRequested', 'accessApproved', 'accessDeclined',
  'docMentioned', 'commentMentioned',
] as const

/** Verb of an {@link InboxActivity}. */
export type InboxActivityVerb = typeof INBOX_ACTIVITY_VERBS[number]

/**
 * Structured content of a host notice, so each reader renders it in their own language. `title` and `body` of the
 * item stay the English text of the same facts.
 */
export type InboxActivity = {
  readonly verb: InboxActivityVerb
  /** Display name of who acted, when the notice was written. */
  readonly actor: string
  /** Title of the changed record; empty for a Session without one. */
  readonly title: string
  /** Stored values of the changed record, unlocalized. */
  readonly meta?: {
    readonly status?: string | undefined
    readonly priority?: string | undefined
    readonly health?: string | undefined
    readonly summary?: string | undefined
  } | undefined
  /** Results a planned wave's request waited for. */
  readonly slices?: readonly {
    readonly who: string
    /** Result text; empty when a failed or stopped step left none. */
    readonly summary: string
    readonly state?: 'failed' | 'stopped' | undefined
  }[] | undefined
}

/** Text as a dictionary key and parameters, so each reader renders it in their own language. */
export type InboxText = {
  readonly key: string
  readonly params?: Readonly<Record<string, string | number | boolean>> | undefined
}

/**
 * What an agent asks a person to allow. `title` and `body` of the item keep the same keys and values as plain text.
 */
export type InboxRequest = {
  /** Registered name of the workspace action that runs after an approval. */
  readonly action: string
  /** The request itself. */
  readonly text: InboxText
  /** What the action takes with it. */
  readonly consequence?: InboxText | undefined
}

/**
 * Title and body of an item as keys with values, so that a page can show them in the reader's language. The item's
 * `title` and `body` say the same in English for readers without the keys.
 */
export type InboxWording = {
  readonly title: InboxText
  /** Absent when the body is content that is the same in every language. */
  readonly body?: InboxText | undefined
}

/** One stored inbox item. */
export interface HumanInboxItem {
  readonly id: InboxItemId
  readonly kind: InboxItemKind
  /** Humans who see the item and may decide it. */
  readonly to: readonly PrincipalId[]
  readonly from: MemberRef
  readonly title: string
  readonly body: string
  readonly basis: InboxBasis
  /** Inbox section the item is listed under. */
  readonly section: string
  /** Space that owns the item, when known. Absent on legacy records created before Space tagging. */
  readonly spaceId?: string | undefined
  /** Recipients who put this open item in their own Later queue. */
  readonly deferredFor?: readonly PrincipalId[] | undefined
  /** Timed Later entries. Each applies only to its named recipient and ends at `until`. */
  readonly snoozedFor?: readonly { readonly principal: PrincipalId; readonly until: number }[] | undefined
  /** Audit sequence of the current acknowledgement, when the item is done. */
  readonly completion?: number | undefined
  readonly state: InboxItemState
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Present on an `approval` item that decides one tool call. */
  readonly toolCall?: InboxToolCall | undefined
  /** Epoch milliseconds after which an open item becomes `expired`. */
  readonly expiresAt?: number | undefined
  /** Explicit read marks for open items. Closed items always count as read. */
  readonly readBy?: readonly PrincipalId[] | undefined
  /** The verdict, once a human decided or the mirrored Session call settled. */
  readonly decision?: InboxDecisionRecord | undefined
  /** Sandbox-derived risk of an `approval` item. */
  readonly risk?: InboxRisk | undefined
  /** Structured content of a `draft` item. */
  readonly draft?: InboxDraftPayload | undefined
  /** Content of a `question` item. */
  readonly question?: InboxQuestionPayload | undefined
  /** Task-review bridge of a `proposal` item. */
  readonly review?: InboxReviewBridge | undefined
  /** Actions a human can run from an `alert` item. */
  readonly actions?: readonly InboxAction[] | undefined
  /**
   * Set on an `approval` or `question` item that mirrors a request in an ordinary Session, or a `question` item that
   * carries an MCP task's mid-task input request.
   * A mirrored approval may be decided either in the Session or from the Inbox, keeping both in sync;
   * a mirrored question is answered through {@link HumanInboxService.answerQuestion} or in the Session.
   */
  readonly mirrored?: boolean | undefined
  /** Present on an `approval` item posted for a suspended unattended activation; see {@link InboxContinuation}. */
  readonly continuation?: InboxContinuation | undefined
  /** Computer-action crop and "what goes out" metadata of a CUA `approval` item, shared with the floating review bar. */
  readonly computerAct?: ComputerActApprovalPayload | undefined
  /** What made the requesting policy ask; present on approvals a policy described. */
  readonly askedBy?: ApprovalSource | undefined
  /** Present on a host notice about a changed record. */
  readonly activity?: InboxActivity | undefined
  /** Present on an `approval` item of a workspace action an agent asked for. */
  readonly request?: InboxRequest | undefined
  /** Present when Orsus itself wrote the title. */
  readonly wording?: InboxWording | undefined
}

/**
 * Read the current recipient's timed Later deadline, if it is still active.
 * @param item - a stored inbox item.
 * @param principal - recipient whose deferral is being projected.
 * @param now - current Host time in epoch milliseconds.
 * @returns the active deadline or undefined.
 */
export function inboxSnoozedUntil(item: HumanInboxItem, principal: PrincipalId, now: number): number | undefined {
  return item.state === 'open' ? item.snoozedFor?.find(entry => entry.principal === principal && entry.until > now)?.until : undefined
}

/**
 * Determine whether an item is currently in the recipient's personal Later queue.
 * @param item - a stored inbox item.
 * @param principal - recipient whose deferral is being projected.
 * @param now - current Host time in epoch milliseconds.
 * @returns whether a manual or timed deferral currently applies.
 */
export function isInboxDeferred(item: HumanInboxItem, principal: PrincipalId, now: number): boolean {
  return item.state === 'open' && (item.deferredFor?.includes(principal) === true || inboxSnoozedUntil(item, principal, now) !== undefined)
}

/**
 * Check the item conditions for restoring a personal acknowledgement.
 * @param item - a stored inbox item.
 * @param principal - recipient attempting to restore it.
 * @param now - current Host time in epoch milliseconds.
 * @returns whether the sole recipient may restore the current acknowledgement before expiry.
 */
export function isPersonalAcknowledgement(item: HumanInboxItem, principal: PrincipalId, now: number): boolean {
  return item.state === 'done' && !DECISION_KINDS.includes(item.kind) && item.kind !== 'question'
    && item.to.every(recipient => recipient === principal)
    && (item.expiresAt === undefined || item.expiresAt > now)
}

/**
 * Check the recipient's effective unread state, including items closed before read marks were recorded.
 * @param item - Item visible to the recipient.
 * @param principal - Recipient whose listing is being read.
 * @returns Whether this open item lacks a read mark.
 */
export function isInboxUnread(item: HumanInboxItem, principal: PrincipalId): boolean {
  return item.state === 'open' && item.readBy?.includes(principal) !== true
}

/** Fields the poster supplies; the inbox assigns `id`, `state`, and `createdAt`. */
export interface NewInboxItem {
  readonly kind: InboxItemKind
  /** Recipients; at least one human. */
  readonly to: readonly PrincipalId[]
  readonly from: MemberRef
  readonly title: string
  readonly body: string
  readonly basis?: InboxBasis | undefined
  /** Defaults to the item kind. */
  readonly section?: string | undefined
  /** Space that owns the item, when known; falls back to `review.spaceId`. */
  readonly spaceId?: string | undefined
  /** Epoch milliseconds; must lie after the posting time. */
  readonly expiresAt?: number | undefined
  /** The call an `approval` item decides. */
  readonly toolCall?: InboxToolCall | undefined
  /** Sandbox-derived risk of an `approval` item. */
  readonly risk?: InboxRisk | undefined
  /** Structured content of a `draft` item. */
  readonly draft?: InboxDraftPayload | undefined
  /** Content of a `question` item; its `answer` must be absent. */
  readonly question?: InboxQuestionPayload | undefined
  /** Task-review bridge of a `proposal` item. */
  readonly review?: InboxReviewBridge | undefined
  /** Actions a human can run from an `alert` item. */
  readonly actions?: readonly InboxAction[] | undefined
  /** Marks a mirrored Session request; see {@link HumanInboxItem.mirrored}. */
  readonly mirrored?: boolean | undefined
  /** Computer-action crop and "what goes out" metadata of a CUA `approval` item. */
  readonly computerAct?: ComputerActApprovalPayload | undefined
  /** What made the requesting policy ask; present on approvals a policy described. */
  readonly askedBy?: ApprovalSource | undefined
  /** Present on a host notice about a changed record. */
  readonly activity?: InboxActivity | undefined
  /** Present on an `approval` item of a workspace action an agent asked for. */
  readonly request?: InboxRequest | undefined
  /** Present when Orsus itself wrote the title. */
  readonly wording?: InboxWording | undefined
}

/**
 * Who performed an audited action: a member, the inbox itself for expiry and cancelled approval requests,
 * or a named system service that raised an alert.
 */
export type InboxAuditActor = MemberRef | { readonly kind: 'system'; readonly source?: string | undefined }

/** Every audited action. */
export const INBOX_AUDIT_ACTIONS = [
  'posted', 'approved', 'rejected', 'done', 'expired', 'deferred', 'restored', 'answered', 'acted',
] as const

/** What happened to an item. */
export type InboxAuditAction = (typeof INBOX_AUDIT_ACTIONS)[number]

/** One append-only audit record. */
export interface InboxAuditEntry {
  /** Position in the audit log, starting at 1. */
  readonly seq: number
  readonly itemId: InboxItemId
  readonly action: InboxAuditAction
  readonly actor: InboxAuditActor
  /** Epoch milliseconds. */
  readonly at: number
  /** The decider's note, or the reason the inbox expired the item. */
  readonly note?: string | undefined
  /** Original acknowledgement sequence when a restore reopens a done item. */
  readonly restoredCompletion?: number | undefined
  /** Reach of the approval this entry records. */
  readonly scope?: InboxDecisionScope | undefined
  /** True when a stored allowance approved the item; `actor` is then the person who granted it. */
  readonly storedAllowance?: boolean | undefined
}

/** Fields of a system alert; the inbox assigns the item id from `source` and `incidentId`. */
export interface NewSystemAlert {
  /** Service that raised the alert: lowercase letters, digits, and hyphens. It is recorded as the item author and audit source. */
  readonly source: string
  /** Id of the incident in the source's own records. One alert exists per `source` and `incidentId`. */
  readonly incidentId: string
  /** Recipients; at least one human. The recipients of the first post stay for every later call. */
  readonly to: readonly PrincipalId[]
  readonly title: string
  readonly body: string
  readonly basis?: InboxBasis | undefined
  /** Defaults to `alert`. */
  readonly section?: string | undefined
  /** Retry or re-authentication actions offered with the alert. */
  readonly actions?: readonly InboxAction[] | undefined
}

/** Result of {@link HumanInboxService.postSystemAlert}. */
export interface SystemAlertReceipt {
  /** The stored alert; the original item when this incident already had one. */
  readonly item: HumanInboxItem
  /** Whether this call stored the alert. False on a retry, which changes nothing. */
  readonly created: boolean
}

/** Page selection for {@link HumanInboxService.list}. */
export interface InboxPage {
  /** Items to skip; defaults to 0. */
  readonly offset?: number | undefined
  /** Most items to return. */
  readonly limit: number
  /** Restrict to these states; all states when absent. */
  readonly states?: readonly InboxItemState[] | undefined
  /** Filter by effective unread state. Closed items count as read. Omit for all items. */
  readonly unread?: boolean | undefined
}

/** One page of items, newest first. */
export interface InboxPageResult {
  readonly items: readonly HumanInboxItem[]
  /** Items matching the principal, section, and states before paging. */
  readonly total: number
}

/** A change that {@link HumanInboxService.onChange} listeners observe. */
export interface InboxChange {
  /**
   * `rerouted` means recipients were added to an open decision; its state did not change. `read` means a read flag
   * changed. `answered` is a question answered by a human. `acted` is a retry or re-authentication started from an alert.
   * `deferred` means a recipient moved the item to Later or snoozed it; `restored` means that recipient brought it back.
   */
  readonly type: 'posted' | 'decided' | 'expired' | 'reopened' | 'rerouted' | 'read' | 'answered' | 'acted' | 'deferred' | 'restored'
  /** The item after the change. */
  readonly item: HumanInboxItem
  /** The recipients a `rerouted` change added. */
  readonly added?: readonly PrincipalId[] | undefined
}

/**
 * Names humans who must also receive one open decision item, normally the current owners of the Space that decides it.
 * Recipients are only added. Being a recipient does not grant the authority to decide.
 */
export type InboxRecipientRouter = (item: HumanInboxItem) => readonly PrincipalId[]

/** Tells whether a principal may decide one `approval` item. */
export type InboxApproverPolicy = (item: HumanInboxItem, principal: PrincipalId) => boolean

/**
 * Names the one person whose approval the service that posted an item accepts, such as the member who authorized an
 * automation. Returns undefined for an item of another service.
 */
export type InboxApprovalOwner = (item: HumanInboxItem) => PrincipalId | undefined

/** Receives each committed inbox change. */
export type InboxChangeListener = (change: InboxChange) => void

/**
 * Human inbox Service Definition. Providers store items and the audit log; consumers post items
 * on behalf of agents and read or decide them on behalf of humans.
 */
export interface HumanInboxService {
  /**
   * Expire every open decision authored by a departing resident and retain its audit.
   * Repetition is harmless; settlement wakes approval waiters as rejected.
   * @param resident - author whose pending approval, draft, requisition and proposal to revoke.
   */
  revokeResident(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): Promise<void>

  /**
   * Expire every open decision whose trigger belongs to a request process that no longer runs, and retain its audit.
   * Repetition is harmless; settlement wakes approval waiters as rejected. Items of other kinds are untouched.
   * @param triggerPrefix - non-empty prefix of `basis.trigger` that identifies the process's requests.
   * @param reason - audit note that says why the requests were closed.
   * @throws InboxItemInvalid when the prefix is empty.
   */
  expireRetiredRequests(triggerPrefix: string, reason: string): Promise<void>

  /**
   * Describe a tool call before its policy asks for approval, so the approval item carries the whole call.
   * @param detail - identity and arguments of the call about to ask.
   * @returns the claim that reports whether a human approved the item of this call.
   * @throws InboxItemInvalid when the same Session and call id is already described.
   */
  describeToolApproval(detail: ToolApprovalDetail): ToolApprovalClaim

  /**
   * Hold a tool call of an unattended activation for a human decision without waiting for it. The activation ends
   * its wait; approving the item lets the identical call run once, also after a Host restart. A second call for the
   * same Session, tool, and arguments while its item is open returns that item. Providers without durable
   * continuations omit this method.
   * @param suspension - the approval item, activation, and complete call.
   * @returns the open item, which carries the continuation.
   * @throws InboxItemInvalid when the call has no arguments text.
   */
  suspendToolCall?(suspension: ToolSuspension): Promise<HumanInboxItem>

  /**
   * Admit one call through an approved continuation. At most one admission succeeds per approval, including
   * across Host restarts, because the single use is stored with the item. Providers without durable continuations omit this method.
   * @param query - Session, tool, and arguments hash of the call that asks to run.
   * @returns the consumed item, or undefined when no approved, unspent, unexpired continuation matches.
   */
  consumeContinuation?(query: ContinuationQuery): Promise<HumanInboxItem | undefined>

  /** Configured pressure phrases, when exposed by the provider, for consumers checking additional item kinds. */
  readonly urgencyPhrases?: readonly string[] | undefined

  /**
   * Queue an item for its recipients and append a `posted` audit entry in the same transaction.
   * @param item - the item to queue.
   * @param admit - records what the poster needs to judge a decision on this item. It runs with the item before
   * anyone can read or decide it; when it fails, nothing is posted. A later storage failure leaves its record behind.
   * It must not call an inbox method that changes items.
   * @returns the stored open item.
   * @throws InboxItemInvalid when the fields violate the stored item schema, the title is blank, or `expiresAt` is not in the future.
   * @throws InboxUrgencyRejected when an `approval` item's title or body contains a configured urgency phrase.
   */
  post(item: NewInboxItem, admit?: (posting: HumanInboxItem) => Promise<void>): Promise<HumanInboxItem>

  /**
   * Add recipients to open decision items. The router applies to each decision posted afterwards, to the stored open
   * decisions right after registration, and again whenever the provider reroutes after an ownership change.
   * @param router - names the additional recipients of one open decision item.
   * @returns disposer that removes the router; recipients already added remain.
   */
  registerRecipientRouter(router: InboxRecipientRouter): () => void

  /**
   * Queue the alert of a system service once per incident. The item is an `alert` addressed to the given humans,
   * attributed to `source`, and its `posted` audit entry names that source. A repeated call for the same
   * `source` and `incidentId` returns the stored item without a second item, audit entry, or change notification,
   * so a caller can retry after an unknown outcome.
   * @param alert - the alert and its incident identity.
   * @returns the stored item and whether this call created it.
   * @throws InboxItemInvalid when `source` or `incidentId` is malformed, a recipient is empty, or the title is blank.
   * @throws InboxClosed when the inbox is shutting down.
   */
  postSystemAlert(alert: NewSystemAlert): Promise<SystemAlertReceipt>

  /**
   * Settle an open item and append its audit entry in the same transaction.
   * Agents can never decide; the actor must be a human the item is addressed to.
   * @param id - item to settle.
   * @param decision - `approved` or `rejected` for decision kinds, `done` for the others.
   * @param actor - the deciding member.
   * @param note - optional explanation recorded in the audit entry.
   * @param authorize - optional synchronous check of the actor's current authority at transaction admission.
   * @param scope - reach of an approval; `once` when absent. Only an `approved` verdict on an `approval` item takes one.
   * The verdict and scope are stored as {@link HumanInboxItem.decision}. A non-empty note on an agent-authored item is also
   * delivered to that agent through a logged `agent.inject()`; a delivery failure is logged and does not undo the decision.
   * @returns the settled item.
   * @throws InboxItemNotFound when no item has that id.
   * @throws InboxDecisionForbidden when the authority check fails, the actor is not a human recipient, or the actor is
   * not an approver of an `approval` item (the org owner or an admin, the deciding Space's owners, or a human the charter names).
   * @throws InboxDecisionInvalid when the decision does not apply to the item kind, the item mirrors a Session request or
   * is a `question`, or the scope does not apply to the verdict.
   * @throws InboxItemNotOpen when the item is already final, including by expiry. A decided approval is final: it has no undo.
   */
  decide(
    id: InboxItemId, decision: InboxDecision, actor: MemberRef, note?: string, authorize?: () => boolean,
    scope?: InboxDecisionScope,
  ): Promise<HumanInboxItem>

  /**
   * Deliver the answer of a question item in process instead of through the Host's Session bridge: for a question
   * no Session call waits on, such as an MCP task input or the question of an agent that works on its own.
   * @param id - the question item the delivery answers.
   * @param deliver - receives the validated answer; returns false when nothing waits for it any more.
   * @returns disposer that detaches the delivery.
   */
  bindQuestionContinuation(id: InboxItemId, deliver: (answer: AskUserQuestionAnswer) => boolean): () => void

  /**
   * Close an open question without an answer, at a recipient's choice, and mark it read for them. Only a question that
   * no Session call waits on can be closed this way: not a mirrored one and not one of a tool call.
   * @param id - the question item.
   * @param actor - human recipient.
   * @returns the closed item.
   * @throws InboxDecisionInvalid when the item is not such a question.
   */
  closeQuestion(id: InboxItemId, actor: MemberRef): Promise<HumanInboxItem>

  /**
   * Answer an open `question` item through the Host's bridge to `userQuestions.answer`, then settle it as `done`.
   * The bridge accepts only a question the Session continued after its wait ended; an answer for a live wait is given
   * by the Session's own answer UI, and the mirror settles the item when that wait ends. A question that the provider bound to an
   * in-process continuation (an MCP task's mid-task input) delivers the answer there and ignores `bridge`.
   * @param id - the question item.
   * @param answer - one answer per question of the item.
   * @param actor - human recipient.
   * @param bridge - delivers the answer to the asking Session; returns false when no continued question matches.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the answered item.
   * @throws InboxDecisionInvalid when the item is not an answerable question.
   * @throws InboxItemNotOpen when the question has settled or reached its expiry time.
   * @throws InboxItemInvalid when the answer does not name each question of the item exactly once.
   * @throws InboxQuestionClosed when the bridge reports no continued question.
   */
  answerQuestion(
    id: InboxItemId, answer: AskUserQuestionAnswer, actor: MemberRef,
    bridge: (call: { readonly sessionId: SessionId; readonly callId: ToolCallId }, answer: AskUserQuestionAnswer) => boolean,
    authorize?: () => boolean,
  ): Promise<HumanInboxItem>

  /**
   * Run one action of an open `alert` item (a retry or a re-authentication) and audit it. The item stays open.
   * @param id - the alert.
   * @param index - position of the action in the item's `actions`.
   * @param actor - human recipient.
   * @param perform - the Host's execution of the action, for example `schedule.runNow`; a rejection is recorded and rethrown.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the item after the audit entry.
   * @throws InboxDecisionInvalid when the item is not an open alert.
   * @throws InboxItemInvalid when the item has no such action.
   */
  performAction(
    id: InboxItemId, index: number, actor: MemberRef, perform: (action: InboxAction) => Promise<void>, authorize?: () => boolean,
  ): Promise<HumanInboxItem>

  /**
   * Set only the actor's read flag on an open item without writing an audit entry. Closed items remain read.
   * @param id - existing inbox item.
   * @param read - whether the actor has read it.
   * @param actor - human recipient.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the item after the change.
   */
  setRead(id: InboxItemId, read: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

  /**
   * Mark every unread item of one human's listing as read in one transaction.
   * @param principal - verified recipient identity.
   * @param section - section to mark, or `undefined` for all.
   * @returns the number of items newly marked.
   */
  markAllRead(principal: PrincipalId, section?: string): Promise<number>

  /**
   * Add a check that every `approval` decision must pass. A decider who is not an approver is refused with
   * `InboxDecisionForbidden`. Without a policy any recipient may decide.
   * @param policy - returns whether the principal may decide the item.
   * @returns disposer that removes the policy.
   */
  registerApproverPolicy(policy: InboxApproverPolicy): () => void

  /**
   * Add a source that names the one person who may approve an item. That person decides the item like an approver.
   * Everybody else, approvers included, may only reject it and is refused with `InboxDecisionForbidden` otherwise.
   * @param owner - returns the person, or undefined when the item is not its own.
   * @returns disposer that removes the source.
   */
  registerApprovalOwner(owner: InboxApprovalOwner): () => void

  /**
   * Move an open item into or out of one human recipient's Later queue.
   * Repeated requests do not append another entry. The shared decision state and expiry stay intact.
   * @param id - existing inbox item.
   * @param later - whether the actor wants the item in Later.
   * @param actor - human recipient.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the item after the change.
   */
  setLater(id: InboxItemId, later: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

  /**
   * Place an open item in a human recipient's Later queue until a future host time.
   * Repeating the same deadline adds no audit entry. An item's expiry still applies.
   * @param id - existing inbox item.
   * @param until - epoch milliseconds when the item returns to its ordinary section.
   * @param actor - human recipient.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the item after the change.
   * @throws InboxItemInvalid when the deadline is out of range or has passed at admission.
   */
  snooze(id: InboxItemId, until: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

  /**
   * Reopen an unexpired personal acknowledgement, appending a restore audit entry.
   * @param id - existing inbox item.
   * @param completion - acknowledgement sequence observed by the caller.
   * @param actor - the sole human recipient who acknowledged the item.
   * @param authorize - current recipient authority check at transaction admission.
   * @returns the reopened item.
   * @throws InboxReopenInvalid when the acknowledgement is final, stale, or has passed its expiry.
   */
  reopen(id: InboxItemId, completion: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

  /**
   * Deliver a reply to the original human sender and link it to the original item.
   * The actor must be a recipient. The caller verifies both humans belong to the same active Space.
   * @param id - existing inbox item.
   * @param body - reply text.
   * @param actor - replying human recipient.
   * @param authorize - current actor and sender authority check at transaction admission.
   * @returns the new mention addressed to the sender.
   */
  reply(id: InboxItemId, body: string, actor: MemberRef, authorize: (sender: PrincipalId) => boolean): Promise<HumanInboxItem>

  /**
   * Read one item for trusted Host code. A caller serving a human must verify they are a recipient before disclosure.
   * @param id - item to read.
   * @returns the item, or `undefined` when none has that id.
   */
  get(id: InboxItemId): HumanInboxItem | undefined

  /**
   * List the items addressed to a human, newest first.
   * @param principal - verified recipient identity when serving a human.
   * @param section - section to list, or `undefined` for all sections.
   * @param page - paging and state selection.
   * @returns the requested page and the unpaged total.
   */
  list(principal: PrincipalId, section: string | undefined, page: InboxPage): InboxPageResult

  /**
   * Read the audit entries of one item in append order for trusted Host code. Verify recipient access before disclosure.
   * @param id - item whose entries to read.
   * @returns every entry for the item; empty when it has none.
   */
  audit(id: InboxItemId): readonly InboxAuditEntry[]

  /**
   * Append-only stream of approvals, egress decisions, capability installs, environment lifecycle, takeovers, and
   * control operations. Providers that predate the stream omit it; a consumer that must audit fails closed without it.
   */
  readonly auditStream?: AuditStreamService | undefined

  /**
   * Observe committed posts, decisions, reopens, and expirations. Verify recipient access before forwarding a change.
   * A listener that throws is logged and skipped.
   * @param listener - receives each change after it is stored.
   * @returns disposer that removes the listener.
   */
  onChange(listener: InboxChangeListener): () => void
}
