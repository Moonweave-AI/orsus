/**
 * Wire types of the `workforcePage` Remote namespace. The file has no value imports, so the browser bundle and the Host
 * controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-org/workforce/types
 */

/** Lifecycle state of a requisition as the page shows it. */
export type WorkforceRequisitionState = 'requisition' | 'rejected' | 'assembly'

/** Lifecycle state of a resident that has a workforce record. */
export type WorkforceResidentState =
  'assembly' | 'probation' | 'active' | 'improvement' | 'dormant' | 'offboarding' | 'archived'

/** Whether a requisition asks for a permanent or a time-limited resident. */
export type WorkforceRequisitionKind = 'standing' | 'temporary'

/** Access one scope grant carries. */
export type WorkforceAccess = 'read' | 'write'

/** One access grant a requisition asks for or a resident holds. */
export interface WorkforceScopeView {
  /** Scope kind. */
  readonly kind: 'space-page' | 'project-object'
  /** Scope id. */
  readonly id: string
  /** Granted access. */
  readonly access: WorkforceAccess
}

/** Spending limits; an absent limit means no limit from the policy. */
export interface WorkforceBudgetView {
  /** Daily token limit. */
  readonly dailyTokenLimit?: number
  /** Daily cost limit in US dollars. */
  readonly dailyCostLimitUsd?: number
}

/** One KPI binding. */
export interface WorkforceKpiView {
  /** Metric name. */
  readonly metric: string
  /** Target value. */
  readonly target?: number
}

/** The settlement of a requisition. */
export interface WorkforceDecisionView {
  /** `approved` or `rejected`. */
  readonly decision: 'approved' | 'rejected'
  /** Display name or id of the decider. */
  readonly by: string
  /** Decider's note. */
  readonly note?: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** One requisition as the page shows it. */
export interface WorkforceRequisitionView {
  /** Requisition id. */
  readonly id: string
  /** Current state. */
  readonly state: WorkforceRequisitionState
  /** Role title. */
  readonly role: string
  /** Circle id. */
  readonly circleId: string
  /** Circle name, or the id when the circle no longer exists. */
  readonly circleName: string
  /** Standing or temporary. */
  readonly kind: WorkforceRequisitionKind
  /** What the role is for. */
  readonly purpose: string
  /** Standing accountabilities. */
  readonly accountabilities: readonly string[]
  /** Skills the resident needs. */
  readonly skills: readonly string[]
  /** Tool names the resident needs. */
  readonly tools: readonly string[]
  /** Access the resident would hold. */
  readonly scopes: readonly WorkforceScopeView[]
  /** KPI bindings. */
  readonly kpis: readonly WorkforceKpiView[]
  /** Spending limits. */
  readonly budget: WorkforceBudgetView
  /** Why existing members cannot take the work. */
  readonly justification: string
  /** Epoch milliseconds when a temporary engagement ends. */
  readonly expiresAt?: number
  /** Display name or id of the drafter. */
  readonly draftedBy: string
  /** Revision a decision must name. */
  readonly revision: number
  /** Epoch milliseconds of the first draft. */
  readonly createdAt: number
  /** Inbox item that carries the approval request; the same decision is available in Inbox. */
  readonly inboxItemId: string
  /** Settlement, present once decided. */
  readonly decision?: WorkforceDecisionView
  /** System cancellation after approval. */
  readonly cancellation?: { readonly at: number; readonly reason: string }
  /** Whether the signed-in member may decide it now: pending, and the inbox lists the member as a recipient. */
  readonly canDecide: boolean
}

/** A circle a requisition may name. */
export interface WorkforceCircleView {
  /** Circle id. */
  readonly id: string
  /** Circle name. */
  readonly name: string
}

/** Fields a member supplies to draft a requisition. */
export interface WorkforceRequisitionInput {
  /** Role title. */
  readonly role: string
  /** Circle the resident joins. */
  readonly circleId: string
  /** What the role is for. */
  readonly purpose: string
  /** Standing accountabilities. */
  readonly accountabilities: string[]
  /** Skills the resident needs. */
  readonly skills: string[]
  /** Tool names the resident needs. */
  readonly tools: string[]
  /** Access the resident would hold. */
  readonly scopes: WorkforceScopeView[]
  /** KPI bindings. */
  readonly kpis: WorkforceKpiView[]
  /** Spending limits. */
  readonly budget: WorkforceBudgetView
  /** Why existing members cannot take the work. */
  readonly justification: string
  /** Standing or temporary. */
  readonly kind: WorkforceRequisitionKind
  /** Epoch milliseconds; required for `temporary`. */
  readonly expiresAt?: number
}

/** Result of one probation run. */
export interface WorkforceProbationView {
  /** Fraction of tasks passed, from 0 to 1. */
  readonly passRate: number
  /** Number of tasks evaluated. */
  readonly evaluated: number
  /** Whether the pass rate met the threshold. */
  readonly passed: boolean
  /** Threshold the pass rate was compared with. */
  readonly threshold: number
  /** Whether all recorded safety cases passed, absent on older results. */
  readonly safetyPassed?: boolean
  /** Evaluator's note. */
  readonly note?: string
}

/** One review period of a scorecard. */
export interface WorkforcePeriodView {
  /** Period label such as `2026-W46`. */
  readonly period: string
  /** Whether the resident met its targets. */
  readonly outcome: 'meets' | 'below'
  /** Reviewer's note. */
  readonly note?: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** Review history of one resident, oldest first. */
export interface WorkforceScorecardView {
  /** Periods in the order they were reviewed. */
  readonly periods: readonly WorkforcePeriodView[]
  /** Consecutive `below` periods at the end of the history. */
  readonly consecutiveBelow: number
}

/** Targets of a running improvement period. */
export interface WorkforceImprovementView {
  /** Targets to reach. */
  readonly targets: readonly string[]
  /** Epoch milliseconds. */
  readonly startedAt: number
}

/** A proposal waiting for the owner. */
export interface WorkforceProposalView {
  /** Proposal id. */
  readonly id: string
  /** Offboarding or rehire. */
  readonly type: 'offboarding' | 'rehire'
  /** Inbox item that carries the approval request. */
  readonly inboxItemId: string
  /** Why it was proposed. */
  readonly detail: string
  /** `open` awaits a decision; `approved` was approved in the inbox but not yet executed. */
  readonly state: 'open' | 'approved'
  /** Whether the signed-in member is a recipient and may decide it. */
  readonly canDecide: boolean
}

/** One resident with a lifecycle record that is not archived. */
export interface WorkforceResidentView {
  /** Resident id. */
  readonly residentId: string
  /** Resident name. */
  readonly name: string
  /** Role title. */
  readonly role: string
  /** Circle name, or the id when the circle no longer exists. */
  readonly circleName: string
  /** Lifecycle state. */
  readonly state: WorkforceResidentState
  /** Standing or temporary. */
  readonly kind: WorkforceRequisitionKind
  /** Epoch milliseconds when the resident entered `state`. */
  readonly since: number
  /** Epoch milliseconds when a temporary engagement ends. */
  readonly expiresAt?: number
  /** Most recent transition into probation, when present in the history. */
  readonly probationStartedAt?: number
  /** Probation result, present once probation ended. */
  readonly probation?: WorkforceProbationView
  /** Review history. */
  readonly scorecard: WorkforceScorecardView
  /** Running improvement period. */
  readonly improvement?: WorkforceImprovementView
  /** Pending offboarding proposal. */
  readonly offboarding?: WorkforceProposalView
}

/** One archived resident. */
export interface WorkforceArchivedView {
  /** Resident id. */
  readonly residentId: string
  /** Resident name. */
  readonly name: string
  /** Role title. */
  readonly role: string
  /** Circle name, or the id when the circle no longer exists. */
  readonly circleName: string
  /** Epoch milliseconds when the resident was archived. */
  readonly archivedAt: number
  /** Pending rehire proposal. */
  readonly rehire?: WorkforceProposalView
}

/** Who receives open work when the resident leaves. */
export interface WorkforceHandoffTarget {
  /** Display name of the circle coordinator, absent when the circle has none. */
  readonly name?: string
  /** `agent` or `human`. */
  readonly kind?: 'agent' | 'human'
}

/** Everything the offboarding wizard shows before the owner decides; it changes nothing. */
export interface WorkforceOffboardingPreview {
  /** Resident id. */
  readonly residentId: string
  /** Resident name. */
  readonly name: string
  /** Receiver of open tasks and commitments. */
  readonly handoff: WorkforceHandoffTarget
  /** Title of the draft knowledge page and the charter sections it will contain. */
  readonly knowledgeExport: {
    /** Resident name used by the client to localize the draft page title. */
    readonly title: string
    /** Accountabilities exported. */
    readonly accountabilities: readonly string[]
    /** Number of duties exported. */
    readonly duties: number
    /** KPI metrics exported. */
    readonly kpis: readonly string[]
  }
  /** What the resident loses. */
  readonly revocations: {
    /** Scope grants revoked. */
    readonly scopes: readonly WorkforceScopeView[]
    /** Number of duty triggers removed. */
    readonly duties: number
    /** Budget account that closes; its history is kept. */
    readonly budget: WorkforceBudgetView
  }
}

/** Why offboarding is proposed. */
export type WorkforceOffboardingReason = 'dormancy-expired' | 'failed-improvement' | 'role-removed' | 'other'

/** Request to start offboarding. */
export interface WorkforceOffboardingRequest {
  /** Resident to offboard. */
  readonly residentId: string
  /** Reason category. */
  readonly reason: WorkforceOffboardingReason
  /** Explanation shown to the owner. */
  readonly detail: string
}

/** Request to decide a requisition. */
export interface WorkforceDecideRequest {
  /** Requisition id. */
  readonly requisitionId: string
  /** The decision. */
  readonly decision: 'approved' | 'rejected'
  /** Revision the member reviewed. */
  readonly revision: number
  /** Optional explanation. */
  readonly note?: string
}

/** Request to decide an offboarding or rehire proposal. */
export interface WorkforceProposalDecision {
  /** Proposal id. */
  readonly proposalId: string
  /** The decision. */
  readonly decision: 'approved' | 'rejected'
  /** Optional explanation. */
  readonly note?: string
}

/** Outcome of deciding a proposal. */
export interface WorkforceProposalOutcome {
  /** `executed` when approval ran the offboarding or rehire; `rejected` when the owner declined it. */
  readonly result: 'executed' | 'rejected'
  /** Resident state after the call. */
  readonly state: WorkforceResidentState
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'workforce/unauthenticated': {
      readonly reason: string
    }
    /** The member may not see or change the target. */
    'workforce/forbidden': {
      readonly reason: string
    }
    /** The workforce or inbox service refused the operation; `reason` is its error code. */
    'workforce/refused': {
      readonly reason: string
    }
  }
}
