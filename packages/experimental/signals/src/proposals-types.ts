/**
 * Re-plan proposal records, the apply port, and the `ctx.replans` Service Definition.
 * @module @moonweaveai/dsh-experimental-signals/proposals-types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { MemberRef, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { SignalId, StoryId } from './types.ts'

/** Storage identity of one re-plan proposal. */
export type ProposalId = Branded<'ProposalId'>

/**
 * Brand a proposal id.
 * @param value - id minted by the proposal service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ProposalId(value: string): ProposalId {
  return brandString<ProposalId>(value)
}

/** Key result id. Same brand as the objectives package, so ids pass between the packages unchanged. */
export type KeyResultId = Branded<'KeyResultId'>

/**
 * Brand a key result id.
 * @param value - key result id issued by the objectives package.
 * @returns the same string with its compile-time brand.
 */
export function KeyResultId(value: string): KeyResultId {
  return brandString<KeyResultId>(value)
}

/** Circle id. Same brand as the org package. */
export type CircleId = Branded<'CircleId'>

/**
 * Brand a circle id.
 * @param value - circle id issued by the org package.
 * @returns the same string with its compile-time brand.
 */
export function CircleId(value: string): CircleId {
  return brandString<CircleId>(value)
}

/** Identity of the owner inbox item that carries a proposal. Same brand as the human inbox package. */
export type ProposalInboxItemId = Branded<'InboxItemId'>

/** What a change does to its target. */
export const REPLAN_OPS = ['create', 'update', 'cancel'] as const

/** Whether a change creates, updates, or cancels its target. */
export type ReplanOp = (typeof REPLAN_OPS)[number]

/** Project-graph record classes a re-plan may change. */
export const REPLAN_TARGET_KINDS = ['project', 'plan', 'phase', 'milestone', 'task'] as const

/** Record class of a change target. */
export type ReplanTargetKind = (typeof REPLAN_TARGET_KINDS)[number]

/**
 * The record a change addresses. For `create`, `id` is the id the new record takes and must not exist yet.
 * For `update` and `cancel`, it names an existing record.
 */
export interface ReplanTarget {
  readonly kind: ReplanTargetKind
  readonly id: string
}

/** One edit to the project graph. `cancel` carries an empty patch. */
export interface ReplanChange {
  readonly op: ReplanOp
  readonly target: ReplanTarget
  /** Fields to set. Required and non-empty for `create` and `update`. */
  readonly patch: Readonly<Record<string, JsonValue>>
}

/** What the author says the changes touch. The service raises the route when the changes contradict it. */
export interface ReplanImpact {
  /** Key results whose target or binding the changes affect. */
  readonly keyResults: readonly KeyResultId[]
  /** Project page ids the changes touch. At least one. */
  readonly projects: readonly string[]
  /** Signed shift of the latest affected date, in days. Zero when none moves. */
  readonly scheduleDeltaDays: number
}

/** Why the proposal exists. */
export interface ReplanEvidence {
  /** Signals that support it. Each must belong to the story when `storyId` is set. */
  readonly signals: readonly SignalId[]
  /** Author's explanation. It is flattened before an owner or coordinator sees it. */
  readonly summary: string
}

/** Lifecycle of a proposal. Only `proposed` changes through a decision; `applying` is a reservation. */
export const REPLAN_STATES = ['proposed', 'applying', 'applied', 'rejected', 'expired', 'failed'] as const

/**
 * `proposed`: awaiting a decision. `applying`: the apply port was called and its outcome is not yet stored.
 * `applied`, `rejected`, `expired`: final decisions. `failed`: apply threw or was interrupted; the outcome is unknown.
 */
export type ReplanState = (typeof REPLAN_STATES)[number]

/** Who may decide a proposal. */
export type ReplanRoute = 'coordinator' | 'owner'

/** Why a proposal took its route. */
export const REPLAN_ROUTE_REASONS = [
  'low-impact', 'key-result', 'milestone', 'schedule', 'size', 'untrusted', 'unverifiable', 'no-coordinator',
] as const

/**
 * `low-impact`: the circle coordinator decides. Every other value sends the proposal to the owner:
 * the changes affect a key result or a milestone, move the schedule past the limit, exceed the low-impact
 * change count, rest on untrusted evidence, contain unverifiable edits, or the circle has no coordinator.
 */
export type ReplanRouteReason = (typeof REPLAN_ROUTE_REASONS)[number]

/** Revisions the apply port wrote. */
export interface ReplanReceipt {
  /** Immutable revision ids carrying proposal metadata; empty for the default task-agreement adapter. */
  readonly revisions: readonly string[]
}

/** One stored proposal in domain `replan_proposal`. */
export interface ReplanProposal {
  readonly id: ProposalId
  /** Story the proposal answers. Absent for a proposal that has no story. */
  readonly storyId?: StoryId
  readonly author: ResidentId
  /** Circle whose coordinator may decide a low-impact proposal. */
  readonly circleId: CircleId
  readonly impact: ReplanImpact
  readonly changes: readonly ReplanChange[]
  readonly evidence: ReplanEvidence
  readonly state: ReplanState
  readonly route: ReplanRoute
  readonly routeReason: ReplanRouteReason
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds after which an undecided proposal expires. */
  readonly expiresAt: number
  /** Milliseconds from the earliest evidence signal's receipt to `createdAt`, never negative. */
  readonly latencyMs: number
  /** Owner inbox item. Absent on the coordinator route, and until delivery on the owner route. */
  readonly inboxItemId?: ProposalInboxItemId
  /** Who approved the apply. Set when the state leaves `proposed`. */
  readonly decidedBy?: MemberRef
  /** Epoch milliseconds of the decision. */
  readonly decidedAt?: number
  readonly receipt?: ReplanReceipt
  /** Failure text on `failed`; no provider payload. */
  readonly failure?: string
}

/** Fields an author supplies. The service assigns id, route, state, and times. */
export interface NewReplanProposal {
  /** Story the proposal answers. */
  readonly storyId?: StoryId
  /** Resident who proposes. Must be non-archived with `task` autonomy of at least 1. */
  readonly author: ResidentId
  /** Circle the changes belong to. */
  readonly circleId: CircleId
  readonly impact: ReplanImpact
  readonly changes: readonly ReplanChange[]
  readonly evidence: ReplanEvidence
}

/** What the apply port receives. The port must treat `proposalId` as an idempotency key. */
export interface ReplanApplyRequest {
  readonly proposalId: ProposalId
  readonly changes: readonly ReplanChange[]
  /** Member whose approval authorizes the write. Recorded in each revision's metadata. */
  readonly approvedBy: MemberRef
  readonly route: ReplanRoute
}

/**
 * Writes project-graph changes. Full providers persist `proposalId` and `approvedBy` in revision metadata
 * and use `proposalId` for idempotency. The default task-owner adapter is an accepted deviation:
 * `setTaskOwner` exposes agreement compare-and-set only, without revision metadata or immutable revision ids.
 * It returns an empty revision list, requires a human approver, and cannot recover an interrupted write.
 * A provider registers it with {@link ReplanService.registerApplier}.
 */
export interface ReplanApplier {
  /**
   * Write every change. Full providers put `proposalId` and `approvedBy` into each revision's metadata;
   * the default adapter has the documented task-agreement limitation above.
   * @param request - changes and the authority they carry.
   * @returns the revisions written.
   */
  apply(request: ReplanApplyRequest): Promise<ReplanReceipt>
}

/** Counts and rates over stored proposals. */
export interface ReplanMetrics {
  /** Every stored proposal. */
  readonly submitted: number
  readonly applied: number
  readonly rejected: number
  readonly expired: number
  readonly failed: number
  /** `applied / (applied + rejected + expired)`. Absent until one proposal is decided. `failed` is excluded. */
  readonly acceptanceRate?: number
  /** Proposals with a latency sample: every stored proposal. */
  readonly latencySamples: number
  /** Median of `latencyMs`, lower middle for an even count. Absent without proposals. */
  readonly latencyP50Ms?: number
  /** Largest `latencyMs`. Absent without proposals. */
  readonly latencyMaxMs?: number
}

/** Re-plan proposals provided at `ctx.replans`. */
export interface ReplanService {
  /**
   * Capture a deep-frozen copy before queuing validation and storage, then route it.
   * Owner-route proposals post an inbox item of kind `proposal`.
   * @param input - author, circle, impact, changes, and evidence.
   * @returns the stored proposal, with `inboxItemId` set on the owner route.
   * @throws ReplanInvalid when a field violates the rules.
   * @throws ReplanNotPermitted when the author is archived, unknown, or below autonomy level 1 for `task`.
   * @throws ReplanLimitExceeded when `maxOpenProposals` proposals already wait.
   * @throws ReplanInboxUndelivered when the owner item was not posted. The proposal stays stored; `recover()` retries.
   * @throws ReplanClosed when the service is shutting down.
   */
  submit(input: NewReplanProposal): Promise<ReplanProposal>

  /**
   * Apply a coordinator-route proposal. The actor must currently fill the circle's coordinator role.
   * Owner-route proposals are applied through {@link ReplanService.settle} after the owner approves.
   * @param id - proposal to apply.
   * @param actor - member requesting the apply.
   * @returns the proposal in state `applied`, or `failed` when the applier threw.
   * @throws ReplanNotFound when no proposal has that id.
   * @throws ReplanNotProposed when the state is not `proposed`.
   * @throws ReplanExpired when the proposal passed `expiresAt`; it is stored as `expired`.
   * @throws ReplanNotPermitted when the route is `owner`, the actor is not the coordinator, is the author,
   *   or is an agent below autonomy level 3 for `task`.
   * @throws ReplanApplierMissing when no applier is registered. The proposal stays `proposed`.
   * @throws ReplanClosed when the service is shutting down.
   */
  apply(id: ProposalId, actor: MemberRef): Promise<ReplanProposal>

  /**
   * Reject a coordinator-route proposal. Same permission rules as {@link ReplanService.apply}.
   * @param id - proposal to reject.
   * @param actor - member rejecting it.
   * @returns the proposal in state `rejected`.
   * @throws ReplanNotFound, ReplanNotProposed, ReplanExpired, ReplanNotPermitted, or ReplanClosed as for `apply`.
   */
  reject(id: ProposalId, actor: MemberRef): Promise<ReplanProposal>

  /**
   * Follow the owner's inbox decision on an owner-route proposal: approved applies it, rejected or expired
   * records that. An item still open changes nothing.
   * @param id - proposal whose inbox item to read.
   * @returns the proposal after the settlement.
   * @throws ReplanNotFound when no proposal has that id.
   * @throws ReplanNotProposed when the state is not `proposed`.
   * @throws ReplanNotPermitted when the route is `coordinator`, or the inbox has no item for it.
   * @throws ReplanApplierMissing when the owner approved and no applier is registered. The proposal stays `proposed`.
   * @throws ReplanClosed when the service is shutting down.
   */
  settle(id: ProposalId): Promise<ReplanProposal>

  /**
   * Read one proposal.
   * @param id - proposal id.
   * @returns an isolated, deep-frozen proposal, or `undefined` when none has that id.
   */
  proposal(id: ProposalId): ReplanProposal | undefined

  /**
   * Read every proposal.
   * @returns isolated, deep-frozen proposals ordered by `createdAt`, then id.
   */
  proposals(): readonly ReplanProposal[]

  /**
   * Compute acceptance and latency over stored proposals.
   * @returns the metrics recorded for gate G5.
   */
  metrics(): ReplanMetrics

  /**
   * Register the writer of project-graph changes and queue recovery of pending owner approvals.
   * @param applier - the explicit writer. One is allowed at a time and takes precedence over the default adapter.
   * @returns disposer that removes it and restores the default adapter, if available.
   * @throws ReplanInvalid when an explicit applier is already registered.
   */
  registerApplier(applier: ReplanApplier): () => void

  /**
   * Expire proposals past their deadline, mark interrupted applies `failed`, retry unposted owner items, and settle owner decisions.
   * @returns how many proposals changed.
   */
  recover(): Promise<number>

  /**
   * Reject later calls. The caller closes the domain after this resolves.
   * @returns when queued work has finished.
   */
  close(): Promise<void>
}
