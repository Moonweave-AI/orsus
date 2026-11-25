/**
 * Wire types of the `workforcePage` Remote namespace. The file has no value imports, so the browser bundle and the Host
 * controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-org/workforce/types
 */

import type { AgentCapabilityConfig } from '@moonweaveai/dsh-experimental-resident/types'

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
  /** Configured model, prompt, and enabled capabilities. */
  readonly capabilities?: AgentCapabilityConfig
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
  /** Requested number of days before the probation decision. */
  readonly probationDays?: number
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
  /** Whether the organization owner can provision this approved requisition. */
  readonly canAssemble?: boolean
  /** Whether this requisition already produced a resident. */
  readonly assembled?: boolean
  /** Whether the resident produced by this requisition has ever reached active service. */
  readonly reachedActive?: boolean
}

/** Requisition to open from Workforce or its approval in Inbox. */
export interface WorkforceRequisitionReviewRequest {
  /** Whether id names the requisition or its Inbox item. */
  readonly kind: 'requisition' | 'inbox'
  /** Exact id from the active Space. */
  readonly id: string
}

/** Existing or newly created native Session for the authorized reviewer. */
export interface WorkforceRequisitionReviewSession {
  /** Session identity durably bound to the reviewer. */
  readonly sessionId: string
  /** Requisition identity for returning to Workforce. */
  readonly requisitionId: string
  /** Role title for the local Conversation breadcrumb. */
  readonly role: string
}

/** Start or retry assembly of the reviewed revision. */
export interface WorkforceAssembleRequest {
  /** Approved requisition id. */
  readonly requisitionId: string
  /** Revision approved by the human decision. */
  readonly revision: number
}

/** A circle a requisition may name. */
export interface WorkforceCircleView {
  /** Circle id. */
  readonly id: string
  /** Circle name. */
  readonly name: string
}

/** Vacancy details copied into the hiring draft for the member to review. */
export interface WorkforceHiringRole {
  /** Title to prefill in the requisition. */
  readonly name: string
  /** Circle targeted by the requisition if it is still available to the member. */
  readonly circleId: string
  /** Circle display name for the initial conversation draft. */
  readonly circleName: string
  /** Purpose to prefill in the requisition. */
  readonly purpose: string
  /** Role accountabilities to prefill in the requisition. */
  readonly accountabilities: readonly string[]
}

/** Agent preset of a role template used to assemble new residents. */
export interface WorkforceRolePreset {
  /** Role title matched to the requisition. */
  readonly role: string
  /** Exact Agent preset id from the template. */
  readonly presetId: string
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
  /** Configured model, prompt, and enabled capabilities. */
  readonly capabilities?: AgentCapabilityConfig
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
  /** Requested number of days before the probation decision. */
  readonly probationDays?: number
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
  /** Owner-chosen review deadline, when recorded. */
  readonly dueAt?: number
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
  /** Whether this recipient can open the proposal in a native Session. */
  readonly canOpenSession?: boolean
  /** Durable execution progress for the approved offboarding, where available. */
  readonly offboardingProgress?: WorkforceOffboardingProgress
}

/** Verified execution stages and work inventory for an approved offboarding. */
export interface WorkforceOffboardingProgress {
  readonly startedAt: number
  readonly updatedAt: number
  readonly completed: readonly ('freeze' | 'handoff' | 'knowledge-draft' | 'revocation' | 'budget-close' | 'archive')[]
  readonly failedAt?: string
  readonly work?: { readonly tasks: number; readonly commitments: number; readonly seats: number }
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
  /** Scheduled probation decision timestamp, when requested. */
  readonly probationDueAt?: number
  /** Probation result, present once probation ended. */
  readonly probation?: WorkforceProbationView
  /** Review history. */
  readonly scorecard: WorkforceScorecardView
  /** Whether the current member may settle probation or start improvement. */
  readonly canManageLifecycle?: boolean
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
  /** Offboarding receipt for the transition that archived the resident, when recorded. */
  readonly offboardingProgress?: WorkforceOffboardingProgress
}

/** One bound Workspace Session for the authenticated offboarding recipient. */
export interface WorkforceOffboardingSession {
  /** Native Session identity reserved for this proposal and Inbox recipient. */
  readonly sessionId: string
}

/** An existing offboarding proposal shown inside its bound Workspace Session. */
export interface WorkforceOffboardingApprovalView {
  /** Proposal whose decision is recorded through Workforce. */
  readonly proposalId: string
  /** Display name of the resident being offboarded. */
  readonly name: string
  /** Explanation recorded in the proposal. */
  readonly reason: string
  /** Current state of its Inbox approval. */
  readonly state: 'open' | 'approved' | 'rejected' | 'done' | 'expired'
  /** Whether a decision or an authorized retry can still finish the offboarding. */
  readonly pending: boolean
  /** Durable execution progress for the approved offboarding, where available. */
  readonly offboardingProgress?: WorkforceOffboardingProgress
}

/** Input to revise a pending requisition. */
export interface WorkforceReviseRequest {
  /** Pending requisition id to revise. */
  readonly requisitionId: string
  /** Revision the editor opened. */
  readonly revision?: number
  /** Replacement draft fields. */
  readonly draft: WorkforceRequisitionInput
}

/** Input to settle a resident's probation period. */
export interface WorkforceCompleteProbationRequest {
  /** Resident id currently in probation. */
  readonly residentId: string
  /** Evaluated task count, pass rate, and safety task verdict. */
  readonly result: {
    readonly evaluated: number
    readonly passRate: number
    readonly safetyPassed: boolean
  }
}

/** Settle the probation or improvement plan that the owner reviewed. */
export type WorkforceSettleLifecycleRequest =
  | { readonly kind: 'end-probation'; readonly residentId: string; readonly probationSince: number }
  | { readonly kind: 'finish-improvement'; readonly residentId: string; readonly planStartedAt: number }

/** Request to extend an existing probation deadline. */
export interface WorkforceExtendProbationRequest {
  /** Resident whose probation is extended. */
  readonly residentId: string
  /** Decision deadline the owner reviewed. */
  readonly expectedAt: number
  /** New decision deadline in epoch milliseconds. */
  readonly until: number
}

/** Input to start an improvement period for an active resident. */
export interface WorkforceStartImprovementRequest {
  /** Active resident id. */
  readonly residentId: string
  /** Non-empty list of targets to reach. */
  readonly targets: readonly string[]
  /** Optional deadline when improving during probation. */
  readonly dueAt?: number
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
  /** Durable execution progress after the offboarding operation. */
  readonly offboardingProgress?: WorkforceOffboardingProgress
}

/** One human member or active resident shown in the unified Members & Agents directory. */
export interface WorkforceMemberView {
  /** Principal or resident identifier. */
  readonly id: string
  /** Whether this entry is a human Space member or an agent resident. */
  readonly kind: 'human' | 'resident'
  /** Display name. */
  readonly name: string
  /** Role title or Space membership role. */
  readonly role: string
  /** Lifecycle status of the resident, or active Space membership for a person. */
  readonly state: WorkforceResidentState
  /** Linked resident id when `kind === 'resident'`. */
  readonly residentId?: string
  /** Model spend recorded on the resident’s payer account for the current Host-local day. */
  readonly dailySpendUsd?: number
  /** The resident’s daily budget in USD, when configured. */
  readonly dailyBudgetUsd?: number
  /** Last recorded activity across this resident's threads. */
  readonly lastActivityAt?: number
  /** Whether the Host currently has a running thread for this resident. */
  readonly heartbeat?: 'running' | 'idle'
  /** Visible circles in which the member holds a role. */
  readonly circles: readonly WorkforceCircleView[]
  /** Current role assignments from circles visible to the requesting member. */
  readonly assignments?: readonly { readonly roleId: string; readonly role: string; readonly circle: string }[]
  /** Model and enabled capability counts. */
  readonly capabilities?: { readonly model: string; readonly skills: number; readonly mcpServers: number; readonly plugins: number }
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
