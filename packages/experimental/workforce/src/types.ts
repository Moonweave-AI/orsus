/**
 * Stored Workforce vocabulary: lifecycle states, workforce records, the requisitions, proposals, and signals kept
 * beside them, and the read-only `ctx.workforce` Service Definition.
 * @module @moonweaveai/orsus-experimental-workforce/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import { brandString } from '@moonweaveai/orsus-brand'
import type { CircleId, RoleId } from '@moonweaveai/orsus-experimental-org'
import type {
  BudgetPolicy, CharterEnvironment, KpiBinding, MemberRef, ResidentId, ScopeGrant,
} from '@moonweaveai/orsus-experimental-resident/types'
import { DEFAULT_RESIDENT_CHARTER_ENVIRONMENT } from '@moonweaveai/orsus-experimental-resident/types'

export type {
  ApprovalRef, BudgetPolicy, CharterEnvironment, KpiBinding, MemberRef, PrincipalId, ResidentId, ScopeGrant,
} from '@moonweaveai/orsus-experimental-resident/types'
export type { CircleId } from '@moonweaveai/orsus-experimental-org'

/**
 * Default charter environment policy applied to newly hired residents when a requisition
 * omits an explicit `environment` override: isolated persistent virtual desktop with safe Host fallback.
 * @returns the canonical default {@link CharterEnvironment}.
 */
export function defaultWorkforceEnvironment(): CharterEnvironment {
  return DEFAULT_RESIDENT_CHARTER_ENVIRONMENT
}

/** Identifies one requisition. */
export type RequisitionId = Branded<'RequisitionId'>

/**
 * Brand a requisition id.
 * @param value - id read from storage.
 * @returns the same string with its compile-time brand.
 */
export function RequisitionId(value: string): RequisitionId {
  return brandString<RequisitionId>(value)
}

/** Identifies one offboarding or rehire proposal. */
export type WorkforceProposalId = Branded<'WorkforceProposalId'>

/**
 * Brand a workforce proposal id.
 * @param value - id read from storage.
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

/** Stored requisition kinds. */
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

/** Stored requisition content; `signalId` was only an input and is not part of a stored row. */
export interface RequisitionDraft {
  /** A portable roster entry the owner confirmed. */
  readonly portableImport?: PortableRequisitionImport | undefined
  /** Capability selections that accompany the approved hire into its charter. */
  readonly capabilities?: import('@moonweaveai/orsus-experimental-resident/types').AgentCapabilityConfig | undefined
  /** Optional environment override for the hired resident; absent defaults to {@link defaultWorkforceEnvironment}. */
  readonly environment?: CharterEnvironment | undefined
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

/** Who performed a recorded action; `system` marks an automated runner. */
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
 * One stored requisition. A `requisition` row was never decided; `rejected` and `assembly` (approved) rows carry
 * the settlement that decided them, and `cancellation` marks an approval the system withdrew.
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

/** Verdict recorded on a record after probation. */
export interface ProbationVerdict {
  /** Fraction of evaluation tasks passed, from 0 to 1. */
  readonly passRate: number
  /** Number of tasks evaluated; at least 1. */
  readonly evaluated: number
  /** Absent on a verdict stored before safety task results were recorded. */
  readonly safetyPassed?: boolean | undefined
  readonly note?: string | undefined
  readonly passed: boolean
  /** The threshold the pass rate was compared with. */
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

/** A stored request for a human to approve offboarding or rehiring one resident. */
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

/** A stored drafting signal: an unmet capability or an overloaded circle. */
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

/**
 * Read access to stored Workforce records. The records are history: nothing advances a lifecycle, and admission
 * keeps refusing what a stored state refuses.
 */
export interface WorkforceService {
  /**
   * Read one resident's stored record.
   * @param residentId - resident to read.
   * @returns a copy of the record, or undefined when the resident has none.
   */
  record(residentId: ResidentId): WorkforceRecord | undefined

  /**
   * Read every stored record.
   * @returns copies in hire order.
   */
  records(): readonly WorkforceRecord[]

  /**
   * Report whether an unfinished stored assembly had provisioned this resident, so it has no record yet.
   * @param residentId - resident to test.
   * @returns true when a pending assembly names the persona page of this resident.
   */
  assembling(residentId: ResidentId): boolean
}
