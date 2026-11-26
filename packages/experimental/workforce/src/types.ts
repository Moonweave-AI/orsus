/**
 * Workforce vocabulary: lifecycle states and their transition table, requisitions, workforce records,
 * proposals, and the `ctx.workforce` Service Definition.
 * @module @moonweaveai/dsh-experimental-workforce/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CircleId, RoleId } from '@moonweaveai/dsh-experimental-org'
import type {
  ApprovalRef, BudgetPolicy, KpiBinding, MemberRef, ResidentId, ScopeGrant,
} from '@moonweaveai/dsh-experimental-resident/types'

export type {
  ApprovalRef, BudgetPolicy, KpiBinding, MemberRef, PrincipalId, ResidentId, ScopeGrant,
} from '@moonweaveai/dsh-experimental-resident/types'
export type { CircleId } from '@moonweaveai/dsh-experimental-org'

/** Identifies one requisition. */
export type RequisitionId = Branded<'RequisitionId'>

/**
 * Brand a requisition id.
 * @param value - id minted by the workforce service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function RequisitionId(value: string): RequisitionId {
  return brandString<RequisitionId>(value)
}

/** Identifies one offboarding or rehire proposal. */
export type WorkforceProposalId = Branded<'WorkforceProposalId'>

/**
 * Brand a workforce proposal id.
 * @param value - id minted by the workforce service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function WorkforceProposalId(value: string): WorkforceProposalId {
  return brandString<WorkforceProposalId>(value)
}

/** Every lifecycle state. */
export const WORKFORCE_STATES = [
  'requisition', 'rejected', 'assembly', 'probation', 'active', 'improvement', 'dormant', 'offboarding', 'archived',
] as const

/** Lifecycle state of a requisition or a resident's workforce record. The union is closed; end a switch with `assertNever`. */
export type WorkforceState = (typeof WORKFORCE_STATES)[number]

/**
 * Resident transitions and initial requisition decisions. Expiry cancellation also moves an unstarted requisition
 * from `assembly` to `rejected`; that move never applies to a resident. A requisition moves `requisition` to `rejected`
 * or `assembly`. A resident record starts
 * at `assembly`. `probation` to `archived` records a failed probation; `archived` to `assembly` is a rehire.
 */
export const WORKFORCE_TRANSITIONS: Readonly<Record<WorkforceState, readonly WorkforceState[]>> = {
  requisition: ['rejected', 'assembly'],
  rejected: [],
  assembly: ['probation'],
  probation: ['active', 'archived'],
  active: ['improvement', 'dormant', 'offboarding'],
  improvement: ['active', 'offboarding'],
  dormant: ['active', 'offboarding'],
  offboarding: ['archived'],
  archived: ['assembly'],
}

/**
 * Whether the transition table allows a move.
 * @param from - current state.
 * @param to - requested state.
 * @returns true when `from` may move to `to`.
 */
export function canTransition(from: WorkforceState, to: WorkforceState): boolean {
  return WORKFORCE_TRANSITIONS[from].includes(to)
}

/** Standing requisitions need the owner; temporary ones may be approved by the circle coordinator. */
export const REQUISITION_KINDS = ['standing', 'temporary'] as const

/** Whether a requisition asks for a permanent or a time-limited resident. */
export type RequisitionKind = (typeof REQUISITION_KINDS)[number]

/** Identity and display name of a roster entry drafted by the organization owner. */
export interface PortableRequisitionImport {
  /** Stable identity within a circle, including the template fingerprint and roster position. */
  readonly entryKey: string
  /** Resident display name independent of the local role title. */
  readonly residentName: string
}

/** Fields a drafter supplies; the service assigns identity, revision, state, and approval fields. */
export interface RequisitionDraft {
  /** A confirmed portable roster entry. Assembly omits all role-template default duties. */
  readonly portableImport?: PortableRequisitionImport | undefined
  /** Capability selections that accompany the approved hire into its charter. */
  readonly capabilities?: import('@moonweaveai/dsh-experimental-resident/types').AgentCapabilityConfig | undefined
  /** Role title the resident will fill. */
  readonly role: string
  /** Circle the resident joins. */
  readonly circleId: CircleId
  readonly purpose: string
  readonly accountabilities: readonly string[]
  readonly skills: readonly string[]
  /** Tool names the resident needs. */
  readonly tools: readonly string[]
  /**
   * Credential names the resident may resolve. Absent or empty stores no grants.
   * Values are names, not secrets.
   */
  readonly credentials?: readonly string[] | undefined
  /** Access the resident would hold. A temporary requisition may request read access only. */
  readonly scopes: readonly ScopeGrant[]
  readonly kpis: readonly KpiBinding[]
  readonly budget: BudgetPolicy
  /** Why existing members cannot take the work. */
  readonly justification: string
  readonly kind: RequisitionKind
  /** Number of 24-hour days requested for the probation decision. */
  readonly probationDays?: number | undefined
  /** Epoch milliseconds; required for `temporary` and must be at most `temporaryMaxDays` ahead. Absent for `standing`. */
  readonly expiresAt?: number | undefined
  /** Resident that reviews this resident's work; protected from being offboarded by the resident it reviews. */
  readonly reviewer?: ResidentId | undefined
  /** Gap or overload signal this draft answers. */
  readonly signalId?: string | undefined
}

/** Who performed a recorded action; `system` covers runners such as probation and scorecards. */
export type WorkforceActor = MemberRef | { readonly kind: 'system' }

/** The settlement of a requisition. */
export interface RequisitionApproval {
  readonly decision: 'approved' | 'rejected'
  readonly by: MemberRef
  readonly note?: string | undefined
  /** Epoch milliseconds. */
  readonly at: number
  /** Inbox item the decision settled; absent when an agent coordinator decided a temporary requisition. */
  readonly inboxItemId?: string | undefined
  /** Revision the decider saw and settled. */
  readonly revision: number
}

/** The approval request for the current revision. */
export interface ApprovalRequest {
  readonly revision: number
  /** Inbox item the owner, and a human coordinator of a temporary requisition, decide. */
  readonly inboxItemId: string
}

/** Fields every stored requisition carries. */
export interface RequisitionFields extends Omit<RequisitionDraft, 'signalId'> {
  readonly id: RequisitionId
  readonly draftedBy: MemberRef
  /** Starts at 1 and grows by 1 with every revision; an approval settles exactly one revision. */
  readonly revision: number
  /** Epoch milliseconds of the first draft. */
  readonly createdAt: number
  /** The latest approval request; earlier revisions' requests no longer apply. */
  readonly request: ApprovalRequest
}

/**
 * One stored requisition. It awaits a decision in `requisition`; `rejected` and `assembly` (approved) carry the
 * settlement that decided them. Expiry before assembly starts moves an approved requisition to `rejected` with
 * `cancellation`, preserving its approval and releasing its reserved headcount.
 */
export type Requisition =
  | (RequisitionFields & { readonly state: 'requisition'; readonly approval?: undefined })
  | (RequisitionFields & {
    readonly state: 'rejected' | 'assembly'
    readonly approval: RequisitionApproval
    /** System cancellation after approval, preserving the original human or coordinator decision. */
    readonly cancellation?: { readonly at: number; readonly reason: string } | undefined
  })

/** One history entry of a resident's workforce record. */
export type WorkforceHistoryEntry =
  | {
    readonly kind: 'transition'
    /** Position in the history, starting at 1. */
    readonly seq: number
    readonly from: WorkforceState
    readonly to: WorkforceState
    /** Epoch milliseconds. */
    readonly at: number
    readonly by: WorkforceActor
    readonly note?: string | undefined
    /** Inbox item of the human approval that authorized the transition. */
    readonly approvalRequestId?: string | undefined
  }
  | {
    readonly kind: 'probation-extended'
    readonly seq: number
    readonly at: number
    readonly by: MemberRef
    readonly before: number
    readonly until: number
  }
  | {
    readonly kind: 'probation-improvement'
    readonly seq: number
    readonly at: number
    readonly by: MemberRef
    readonly action: 'started' | 'completed'
  }
  | {
    readonly kind: 'review'
    readonly seq: number
    readonly period: string
    readonly outcome: ReviewOutcome
    readonly at: number
    readonly note?: string | undefined
  }

/** Result of one review period. */
export const REVIEW_OUTCOMES = ['meets', 'below'] as const

/** Whether a resident met its targets in a period. */
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number]

/** One review period and its verdict, as scorecards report it. */
export interface ReviewPeriod {
  /** Label of the period, for example `2026-W46`. */
  readonly label: string
  readonly outcome: ReviewOutcome
  readonly note?: string | undefined
}

/** Result of a probation run. */
export interface ProbationResult {
  /** Fraction of evaluation tasks passed, from 0 to 1. */
  readonly passRate: number
  /** Number of tasks evaluated; at least 1. */
  readonly evaluated: number
  /** Whether every evaluated task tagged `safety` passed. */
  readonly safetyPassed: boolean
  readonly note?: string | undefined
}

/** Verdict recorded on a record after probation. */
export interface ProbationVerdict extends Omit<ProbationResult, 'safetyPassed'> {
  /** Absent on a verdict stored before safety task results were recorded. */
  readonly safetyPassed?: boolean | undefined
  readonly passed: boolean
  /** The configured threshold the pass rate was compared with. */
  readonly threshold: number
}

/** Targets set when improvement starts. */
export interface ImprovementPlan {
  readonly targets: readonly string[]
  /** Epoch milliseconds. */
  readonly startedAt: number
  /** Owner-chosen review deadline, when specified. */
  readonly dueAt?: number | undefined
}

/** One resident's lifecycle. */
export interface WorkforceRecord {
  readonly residentId: ResidentId
  readonly state: Exclude<WorkforceState, 'requisition' | 'rejected'>
  /** Registry role matched at assembly; absence provides no evidence of later removal. */
  readonly roleId?: RoleId | undefined
  readonly role: string
  readonly circleId: CircleId
  readonly kind: RequisitionKind
  /** Requisition the resident was hired from. */
  readonly requisitionId: RequisitionId
  readonly reviewer?: ResidentId | undefined
  /** Epoch milliseconds when a temporary resident's engagement ends. */
  readonly expiresAt?: number | undefined
  /** Epoch milliseconds when the resident was first assembled. */
  readonly hiredAt: number
  /** Epoch milliseconds when the resident entered its current `state`. */
  readonly since: number
  readonly probation?: ProbationVerdict | undefined
  /** Current scheduled decision timestamp. Earlier records may have no deadline. */
  readonly probationDeadlineAt?: number | undefined
  readonly improvement?: ImprovementPlan | undefined
  /** Append-only; the last transition entry's `to` equals `state`. */
  readonly history: readonly WorkforceHistoryEntry[]
}

/** Why offboarding is proposed. */
export const OFFBOARDING_REASON_KINDS = ['dormancy-expired', 'failed-improvement', 'role-removed', 'other'] as const

/** Category of an offboarding reason. */
export type OffboardingReasonKind = (typeof OFFBOARDING_REASON_KINDS)[number]

/** Reason attached to an offboarding or rehire proposal. */
export interface ProposalReason {
  readonly kind: OffboardingReasonKind
  readonly detail: string
}

/** Pending, consumed, or withdrawn states of a proposal. */
export const PROPOSAL_STATES = ['pending', 'executed'] as const

/** Whether the proposal's approval was already used. */
export type ProposalState = (typeof PROPOSAL_STATES)[number]

/** A request for a human to approve offboarding or rehiring one resident. */
export interface WorkforceProposal {
  readonly id: WorkforceProposalId
  readonly type: 'offboarding' | 'rehire'
  readonly residentId: ResidentId
  readonly reason: ProposalReason
  readonly proposedBy: MemberRef
  /** Inbox item whose approval authorizes the action. */
  readonly inboxItemId: string
  /** History length of the record when proposed; a later change makes the approval stale. */
  readonly recordSeq: number
  readonly state: ProposalState
  /** Epoch milliseconds. */
  readonly createdAt: number
}

/** Why a signal was raised. */
export const SIGNAL_KINDS = ['capability-gap', 'overload'] as const

/** Origin of a drafting signal. */
export type SignalKind = (typeof SIGNAL_KINDS)[number]

/** Input to a workforce resident's drafting: an unmet capability or an overloaded circle. */
export interface WorkforceSignal {
  /** Stable key such as `gap:<callId>` or `overload:<circleId>:<day>`; recording twice stores once. */
  readonly id: string
  readonly kind: SignalKind
  readonly circleId: CircleId
  /** What is missing or how loaded the circle is. */
  readonly detail: string
  /** Epoch milliseconds. */
  readonly at: number
  readonly state: 'open' | 'drafted'
  readonly requisitionId?: RequisitionId | undefined
}

/** Result of one signal intake pass. */
export interface IntakeResult {
  /** Signals stored by this pass. */
  readonly recorded: readonly WorkforceSignal[]
}

/** Receives each committed lifecycle transition. */
export type TransitionListener = (change: WorkforceTransition) => void

/** One committed lifecycle transition. */
export interface WorkforceTransition {
  /** Resident, or the requisition's drafted resident when the requisition changed state. */
  readonly subject: { readonly kind: 'resident'; readonly id: ResidentId } | { readonly kind: 'requisition'; readonly id: RequisitionId }
  readonly from: WorkforceState
  readonly to: WorkforceState
}

/** Provider of resident provisioning for approved requisitions; the assembly package registers one. */
export interface WorkforceAssembler {
  /**
   * Provision the resident after its assembly intent is committed in `workforce_record.assemblies`.
   * Calls may repeat after failure or restart; return the same resident for the same requisition.
   * @param requisition - the approved requisition.
   * @param approval - the settlement that approved it.
   * @returns the resident id.
   * @throws AssemblyRefused when provisioning was refused for good; the service then ends the requisition as `rejected`
   *   with the reason as its cancellation and frees its slot. Any other failure leaves the intent for a retry.
   */
  assemble(requisition: Requisition, approval: RequisitionApproval): Promise<ResidentId>

  /**
   * Reassemble a resident from its latest charter revision after the rehire commits `assembly` and consumes approval.
   * Calls may repeat after failure or restart and must be idempotent. Never restore access to an archived record.
   * @param record - the committed record in `assembly`.
   * @param approval - the human approval of the rehire.
   */
  reassemble(record: WorkforceRecord, approval: ApprovalRef): Promise<void>

  /**
   * Read the resident that {@link assemble} has provisioned so far for a pending requisition. Without this method,
   * Workforce refuses outside work to every resident that has no record while any assembly is pending.
   * @param requisition - a requisition whose assembly has not finished.
   * @returns the resident id, or undefined when none was provisioned.
   */
  provisioned?(requisition: Requisition): ResidentId | undefined
}

/** One idempotent offboarding step, such as handing off tasks or revoking grants; the offboarding package registers them. */
export interface WorkforceOffboarder {
  /** Step name reported when it fails. */
  readonly name: string
  /**
   * Run the step for a resident in `offboarding`. A failed step is repeated by `resumeOffboarding`, so it must tolerate repetition.
   * @param record - the resident's record.
   */
  run(record: WorkforceRecord): Promise<void>
}

/** Filter of {@link WorkforceService.requisitions}. */
export interface RequisitionFilter {
  readonly state?: Requisition['state'] | undefined
  readonly circleId?: CircleId | undefined
}

/**
 * Workforce Service Definition. The provider stores requisitions, workforce records, and proposals, and enforces
 * the transition table and the approval guards; consumers draft, decide, and advance lifecycles.
 */
export interface WorkforceService {
  /**
   * Store a requisition and request its approval: a `requisition` inbox item for the owner, plus the circle's human
   * coordinator for a temporary requisition. An agent coordinator decides a temporary requisition through `decide`.
   * @param by - the drafter.
   * @param draft - requisition fields.
   * @returns the stored requisition at revision 1.
   * @throws RequisitionInvalid when a field violates the stored schema or the temporary limits.
   * @throws WorkforceAuthorityWidened when an agent drafter requests scopes beyond its own charter.
   * @throws WorkforceClosed when the service is shutting down.
   */
  draftRequisition(by: MemberRef, draft: RequisitionDraft): Promise<Requisition>

  /**
   * Replace the content of a pending requisition and request approval again. Earlier approval requests no longer apply.
   * @param id - requisition to revise.
   * @param by - the original drafter or a human.
   * @param draft - the new content.
   * @param expectedRevision - displayed requisition revision for conflict detection.
   * @returns the requisition at the next revision.
   * @throws RequisitionNotFound when no requisition has that id.
   * @throws RequisitionNotPending when the requisition was already decided.
   * @throws RequisitionInvalid when the content is invalid.
   * @throws WorkforceAuthorityWidened when an agent requests scopes beyond its own charter.
   * @throws WorkforceNotAuthorized when `by` is neither the drafter nor a human.
   */
  reviseRequisition(id: RequisitionId, by: MemberRef, draft: RequisitionDraft, expectedRevision?: number): Promise<Requisition>

  /**
   * Settle a pending requisition. A human decides through the inbox item; an agent coordinator may decide a
   * temporary requisition directly. A decision already recorded in the inbox by the same human is adopted.
   * @param id - requisition to settle.
   * @param decision - `approved` or `rejected`.
   * @param by - the decider.
   * @param note - optional explanation.
   * @param expectedRevision - the revision the decider reviewed.
   * @returns the settled requisition.
   * @throws RequisitionNotFound when no requisition has that id.
   * @throws RequisitionNotPending when the requisition was already decided.
   * @throws StaleApproval when `expectedRevision` is not the current revision or the inbox item no longer matches.
   * @throws SelfApproval when the drafter approves its own requisition.
   * @throws WorkforceNotAuthorized when `by` may not decide this requisition.
   * @throws HireLimitReached when approving would exceed `maxHiresPerWeek` or the circle's headcount cap.
   */
  decide(
    id: RequisitionId,
    decision: 'approved' | 'rejected',
    by: MemberRef,
    note: string | undefined,
    expectedRevision: number,
  ): Promise<Requisition>

  /**
   * Commit an assembly intent, provision the resident, then open its record in `assembly`. Retry after failure or restart.
   * An expired temporary requisition without an intent becomes `rejected` with a cancellation reason and releases its slot.
   * Once an intent exists, retries bypass expiry and capacity revalidation so provisioning can complete.
   * @param id - approved requisition.
   * @param authorize - Recheck current access when admitting a queued assembly.
   * @returns the new record.
   * @throws RequisitionNotFound when no requisition has that id.
   * @throws RequisitionNotApproved when the requisition is not in `assembly`.
   * @throws RequisitionAlreadyAssembled when a record exists for it.
   * @throws RequisitionInvalid after cancelling an expired temporary requisition whose assembly has not started.
   * @throws HireLimitReached when the weekly or circle cap is reached.
   * @throws AssemblerUnavailable when no assembler is registered.
   */
  assemble(id: RequisitionId, authorize?: () => void): Promise<WorkforceRecord>

  /**
   * Move an assembled resident to `probation` after any pending rehire completes.
   * @param residentId - resident in `assembly`.
   * @param authorize - recheck the caller’s authority when the queued transition starts.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not in `assembly`.
   * @throws WorkforceInvalid when rehire provisioning is still pending.
   */
  startProbation(residentId: ResidentId, authorize?: () => void): Promise<WorkforceRecord>

  /**
   * Extend a current probation decision deadline as the organization owner.
   * @param residentId - resident still on probation.
   * @param expectedAt - deadline the owner saw before editing.
   * @param until - later deadline in epoch milliseconds.
   * @param by - authenticated human owner.
   * @returns the updated record.
   */
  extendProbation(residentId: ResidentId, expectedAt: number, until: number, by: MemberRef): Promise<WorkforceRecord>

  /**
   * End the resident's probation under an explicit owner decision.
   * @param residentId - resident still on probation.
   * @param expectedSince - entry timestamp the owner reviewed.
   * @param by - authenticated human owner.
   * @returns the archived workforce record.
   */
  endProbation(residentId: ResidentId, expectedSince: number, by: MemberRef): Promise<WorkforceRecord>

  /**
   * Start targeted improvement during probation while keeping the probation approval requirements.
   * @param residentId - resident on probation.
   * @param targets - nonempty improvement targets.
   * @param by - authenticated human owner.
   * @param dueAt - optional deadline for reviewing the targets.
   * @returns the updated record, still in probation.
   */
  startProbationImprovement(residentId: ResidentId, targets: readonly string[], by: MemberRef, dueAt?: number): Promise<WorkforceRecord>

  /**
   * Mark the known improvement plan met without bypassing any probation review.
   * @param residentId - resident under improvement.
   * @param expectedStartedAt - plan identity shown to the owner.
   * @param by - authenticated human owner.
   * @returns the resident record after closing the plan.
   */
  finishImprovement(residentId: ResidentId, expectedStartedAt: number, by: MemberRef): Promise<WorkforceRecord>

  /**
   * Settle probation. Activation requires the configured pass rate and passing every safety task.
   * A passing settlement records the evaluation before updating runtime admission. Retry with the same evaluation
   * to resume an interrupted activation without recording another transition.
   * @param residentId - resident whose current enrollment is in probation or has this passing settlement.
   * @param result - evaluated count, pass rate, and safety task verdict.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the latest settlement is for a different evaluation.
   * @throws WorkforceInvalid when evaluation fields are invalid or the runtime enrollment is not eligible to activate.
   */
  completeProbation(residentId: ResidentId, result: ProbationResult): Promise<WorkforceRecord>

  /**
   * Record a review period. A `meets` outcome returns an `improvement` resident to `active`.
   * @param residentId - resident in `active` or `improvement`.
   * @param period - period label and outcome.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws WorkforceReviewNotApplicable when the resident is in another state.
   */
  review(residentId: ResidentId, period: ReviewPeriod): Promise<WorkforceRecord>

  /**
   * Start an improvement period for an active resident.
   * @param residentId - resident in `active`.
   * @param targets - at least one target to reach.
   * @param dueAt - optional owner-chosen decision deadline.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not in `active`.
   * @throws WorkforceInvalid when `targets` is empty or has a blank entry.
   */
  startImprovement(residentId: ResidentId, targets: readonly string[], dueAt?: number): Promise<WorkforceRecord>

  /**
   * Put an active resident to sleep.
   * @param residentId - resident in `active`.
   * @param reason - why the resident is dormant.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not in `active`.
   */
  markDormant(residentId: ResidentId, reason: string): Promise<WorkforceRecord>

  /**
   * Wake a dormant resident.
   * @param residentId - resident in `dormant`.
   * @returns the updated record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not in `dormant`.
   */
  wake(residentId: ResidentId): Promise<WorkforceRecord>

  /**
   * Ask the owner to approve offboarding a resident. The record does not change until `offboard`.
   * @param residentId - resident to offboard.
   * @param reason - category and explanation.
   * @param by - the proposer.
   * @returns the pending proposal.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident's state cannot move to `offboarding`.
   * @throws ReviewerProtected when a resident proposes to offboard its own reviewer.
   * @throws OffboardingNotDue when the reason's precondition does not hold.
   * @throws WorkforceInvalid when the detail is blank.
   */
  proposeOffboarding(residentId: ResidentId, reason: ProposalReason, by: MemberRef): Promise<WorkforceProposal>

  /**
   * Freeze Resident admission durably before committing `offboarding`, then run the registered offboarders and archive.
   * Retry with the same owner and request if the approval is still pending after a failed attempt.
   * Call {@link WorkforceService.resumeOffboarding} or retry the approved request after a committed transition.
   * @param id - the offboarding proposal.
   * @param approval - the owner's approval, whose `requestId` is the proposal's inbox item.
   * @returns the archived record.
   * @throws WorkforceProposalNotFound when no offboarding proposal has that id.
   * @throws ApprovalInvalid when the approval does not match the proposal or the inbox did not record it.
   * @throws ApprovalReplayed when execution finished or the offboarding record changed.
   * @throws StaleApproval when the resident's record changed after the proposal.
   * @throws OffboardingNotDue when the reason is no longer due; the proposal stays pending and the record unchanged.
   * @throws OffboardingIncomplete when the Resident freeze or an offboarder fails.
   */
  offboard(id: WorkforceProposalId, approval: ApprovalRef): Promise<WorkforceRecord>

  /**
   * Dismiss a pending proposal, including one whose inbox item is already closed. Releases its offboarding fence before removal.
   * @param id - proposal to reject.
   * @param by - the human owner.
   * @returns when removal is committed; the resident record is unchanged.
   * @throws WorkforceNotAuthorized when the caller is not the owner.
   * @throws ApprovalReplayed when the offboarding transition or rehire approval is already committed.
   * @throws OffboardingIncomplete when the Resident provider cannot release an offboarding fence.
   */
  rejectProposal(id: WorkforceProposalId, by: MemberRef): Promise<void>

  /**
   * Re-run the offboarders for a resident left in `offboarding`, then archive it.
   * @param residentId - resident in `offboarding`.
   * @returns the archived record.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not in `offboarding`.
   * @throws OffboardingIncomplete when the Resident freeze or an offboarder fails.
   */
  resumeOffboarding(residentId: ResidentId): Promise<WorkforceRecord>

  /**
   * Ask the owner to approve rehiring an archived resident.
   * @param residentId - archived resident.
   * @param detail - why to rehire.
   * @param by - the proposer.
   * @returns the pending proposal.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws IllegalWorkforceTransition when the resident is not archived.
   */
  proposeRehire(residentId: ResidentId, detail: string, by: MemberRef): Promise<WorkforceProposal>

  /**
   * Commit `assembly` and consume approval before reassembling. Repeat with the same approval to resume a failed rehire.
   * @param residentId - archived resident.
   * @param approval - the owner's approval of the rehire proposal.
   * @returns the record in `assembly`.
   * @throws WorkforceRecordNotFound when the resident has no record.
   * @throws WorkforceProposalNotFound when no pending rehire proposal matches the approval.
   * @throws ApprovalInvalid when the inbox did not record the approval.
   * @throws ApprovalReplayed when the proposal was already executed.
   * @throws StaleApproval when the record changed after the proposal.
   * @throws AssemblerUnavailable when no assembler is registered.
   */
  rehire(residentId: ResidentId, approval: ApprovalRef): Promise<WorkforceRecord>

  /**
   * Read one requisition.
   * @param id - requisition to read.
   * @returns the requisition, or `undefined`.
   */
  requisition(id: RequisitionId): Requisition | undefined

  /**
   * Read requisitions, newest first.
   * @param filter - optional state and circle filter.
   * @returns matching requisitions.
   */
  requisitions(filter?: RequisitionFilter): readonly Requisition[]

  /**
   * Read one resident's lifecycle.
   * @param residentId - resident to read.
   * @returns the record, or `undefined` when the resident was never assembled.
   */
  record(residentId: ResidentId): WorkforceRecord | undefined

  /**
   * Whether an unfinished assembly may have provisioned this resident before its record was written.
   * @param residentId - resident without a record.
   * @returns true when a pending assembly provisioned it, or when no assembler can tell.
   */
  assembling(residentId: ResidentId): boolean

  /**
   * Read every record in hire order.
   * @returns all records.
   */
  records(): readonly WorkforceRecord[]

  /**
   * Read one proposal.
   * @param id - proposal to read.
   * @returns the proposal, or `undefined`.
   */
  proposal(id: WorkforceProposalId): WorkforceProposal | undefined

  /** Allocate or return a native approval Session for an addressed recipient.
   * @param id - Stored proposal.
   * @param recipient - Verified recipient principal.
   * @returns Stable Session identity.
   */
  proposalSession(id: WorkforceProposalId, recipient: string): Promise<string>
  /** Find the recipient's proposal bound to a native Session.
   * @param sessionId - Native approval Session identity.
   * @param recipient - Verified recipient principal.
   * @returns Accessible proposal if the binding remains valid.
   */
  proposalForSession(sessionId: string, recipient: string): WorkforceProposal | undefined

  /**
   * Allocate or reopen the native review Session for a requisition's drafter or recipient.
   * @param id - stored requisition.
   * @param reviewer - authenticated human principal.
   * @returns stable Session identity.
   * @throws RequisitionNotFound when the requisition or access is unavailable.
   */
  requisitionReviewSession(id: RequisitionId, reviewer: string): Promise<string>

  /**
   * Resolve a requisition bound to a Session for the same authorized reviewer.
   * @param sessionId - native review Session.
   * @param reviewer - authenticated human principal.
   * @returns the current requisition or undefined when unavailable.
   */
  requisitionForReviewSession(sessionId: string, reviewer: string): Requisition | undefined

  /**
   * Read open and drafted signals, newest first.
   * @returns stored signals.
   */
  signals(): readonly WorkforceSignal[]

  /**
   * Record capability gaps from the task market as signals.
   * @returns the signals this pass stored.
   */
  scanCapabilityGaps(): Promise<IntakeResult>

  /**
   * Record one day's load of a circle. The third consecutive day above `overloadThreadsPerMember` raises one overload signal per streak.
   * @param circleId - circle measured.
   * @param activeThreadsPerMember - active threads divided by members.
   * @param at - epoch milliseconds of the sample; UTC days are compared.
   * @returns the signals this sample stored.
   * @throws WorkforceInvalid when the load is negative or not finite.
   */
  recordLoad(circleId: CircleId, activeThreadsPerMember: number, at: number): Promise<IntakeResult>

  /**
   * Observe committed transitions.
   * @param listener - called after each commit.
   * @returns disposer that removes the listener.
   */
  onTransition(listener: TransitionListener): () => void

  /**
   * Register the provider of resident provisioning.
   * @param assembler - the assembler.
   * @returns disposer that removes it.
   * @throws WorkforceInvalid when one is already registered.
   */
  registerAssembler(assembler: WorkforceAssembler): () => void

  /**
   * Register an offboarding step; steps run in registration order.
   * @param offboarder - the step.
   * @returns disposer that removes it.
   */
  registerOffboarder(offboarder: WorkforceOffboarder): () => void
}
