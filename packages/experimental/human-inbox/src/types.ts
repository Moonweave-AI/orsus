/**
 * Browser-safe human inbox vocabulary: branded ids, item records, audit
 * entries, and the `ctx.humanInbox` Service Definition.
 * @module @moonweaveai/dsh-experimental-human-inbox/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { FactId } from '@moonweaveai/dsh-experimental-memory/types'
import type { MemberRef, PrincipalId } from '@moonweaveai/dsh-experimental-resident/types'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { ToolCallId } from '@moonweaveai/dsh-llm/brand'

export type { MemberRef, PrincipalId } from '@moonweaveai/dsh-experimental-resident/types'
export type { FactId } from '@moonweaveai/dsh-experimental-memory/types'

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
  'approval', 'draft', 'requisition', 'proposal', 'mention', 'assignment', 'reminder', 'brief', 'alert',
] as const

/**
 * What an item asks of its recipients. `approval`, `draft`, `requisition`, and `proposal` need an approve or
 * reject decision; the others are acknowledged with `done`.
 */
export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number]

/** Kinds that a human settles with `approved` or `rejected`. */
export const DECISION_KINDS: readonly InboxItemKind[] = ['approval', 'draft', 'requisition', 'proposal']

/** Every item state. */
export const INBOX_ITEM_STATES = ['open', 'approved', 'rejected', 'done', 'expired'] as const

/** Lifecycle state. Only a personal `done` acknowledgement can return to `open`. */
export type InboxItemState = (typeof INBOX_ITEM_STATES)[number]

/** What a human can decide on an item. */
export const INBOX_DECISIONS = ['approved', 'rejected', 'done'] as const

/** A human's verdict on an open item. */
export type InboxDecision = (typeof INBOX_DECISIONS)[number]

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
  readonly sessionId: SessionId
  readonly callId: ToolCallId
  readonly toolName: string
  /** Plugin whose permission requires the approval. */
  readonly pluginId?: string | undefined
  /** Complete JSON text of the call's arguments. */
  readonly arguments: string
}

/** The one tool call an `approval` item decides. The decision applies to no other call. */
export interface InboxToolCall {
  readonly sessionId: SessionId
  /** Absent when the approval request carried no call id. */
  readonly callId?: ToolCallId | undefined
  readonly toolName: string
  /** Absent when the requesting policy did not describe the call. */
  readonly pluginId?: string | undefined
  /** Complete JSON text of the call's arguments; absent when the requesting policy did not describe the call. */
  readonly arguments?: string | undefined
}

/** Held by a tool policy while one described call waits for approval. */
export interface ToolApprovalClaim {
  /** Whether a human approved the inbox item posted for this call. */
  approved(): boolean
  /** Drop the description. */
  release(): void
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
  return item.state === 'done' && !DECISION_KINDS.includes(item.kind)
    && item.to.every(recipient => recipient === principal)
    && (item.expiresAt === undefined || item.expiresAt > now)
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
  /** Epoch milliseconds; must lie after the posting time. */
  readonly expiresAt?: number | undefined
  /** The call an `approval` item decides. */
  readonly toolCall?: InboxToolCall | undefined
}

/**
 * Who performed an audited action: a member, the inbox itself for expiry and cancelled approval requests,
 * or a named system service that raised an alert.
 */
export type InboxAuditActor = MemberRef | { readonly kind: 'system'; readonly source?: string | undefined }

/** Every audited action. */
export const INBOX_AUDIT_ACTIONS = ['posted', 'approved', 'rejected', 'done', 'expired', 'deferred', 'restored'] as const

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
}

/** One page of items, newest first. */
export interface InboxPageResult {
  readonly items: readonly HumanInboxItem[]
  /** Items matching the principal, section, and states before paging. */
  readonly total: number
}

/** A change that {@link HumanInboxService.onChange} listeners observe. */
export interface InboxChange {
  /** `rerouted` means recipients were added to an open decision; its state did not change. */
  readonly type: 'posted' | 'decided' | 'expired' | 'reopened' | 'rerouted'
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
  revokeResident(resident: import('@moonweaveai/dsh-experimental-resident/types').ResidentId): Promise<void>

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
   * @returns the settled item.
   * @throws InboxItemNotFound when no item has that id.
   * @throws InboxDecisionForbidden when the authority check fails or the actor is not a human recipient.
   * @throws InboxDecisionInvalid when the decision does not apply to the item kind.
   * @throws InboxItemNotOpen when the item is already final, including by expiry.
   */
  decide(id: InboxItemId, decision: InboxDecision, actor: MemberRef, note?: string, authorize?: () => boolean): Promise<HumanInboxItem>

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
   * Observe committed posts, decisions, reopens, and expirations. Verify recipient access before forwarding a change.
   * A listener that throws is logged and skipped.
   * @param listener - receives each change after it is stored.
   * @returns disposer that removes the listener.
   */
  onChange(listener: InboxChangeListener): () => void
}
