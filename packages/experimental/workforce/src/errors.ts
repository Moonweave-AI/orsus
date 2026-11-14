/**
 * Typed failures raised by the workforce service.
 * @module @moonweaveai/dsh-experimental-workforce/errors
 */

import type { ResidentId, RequisitionId, WorkforceProposalId, WorkforceState } from './types.ts'

/** Base of every failure the workforce service raises. Switch on `code`. */
export abstract class WorkforceError extends Error {
  /** Stable discriminant. Switch on it instead of the message. */
  abstract readonly code: string

  /**
   * @param message - description of the failure.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** The service is shutting down and accepts no further work. */
export class WorkforceClosed extends WorkforceError {
  readonly code = 'closed'

  constructor() {
    super('The workforce service is closed.')
  }
}

/** The caller supplied a value the service will not store. Nothing was written. */
export class WorkforceInvalid extends WorkforceError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Workforce request rejected: ${reason}.`)
  }
}

/** The requisition content violates the stored schema or the temporary-resident limits. */
export class RequisitionInvalid extends WorkforceError {
  readonly code = 'requisition-invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Requisition rejected: ${reason}.`)
  }
}

/** No requisition has the requested id. */
export class RequisitionNotFound extends WorkforceError {
  readonly code = 'requisition-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: RequisitionId) {
    super(`No requisition has id '${id}'.`)
  }
}

/** The requisition was already approved or rejected, so no further decision or revision applies. */
export class RequisitionNotPending extends WorkforceError {
  readonly code = 'requisition-not-pending'

  /**
   * @param id - the requisition.
   * @param state - its current state.
   */
  constructor(readonly id: RequisitionId, readonly state: WorkforceState) {
    super(`Requisition '${id}' is ${state} and can no longer be decided or revised.`)
  }
}

/** Assembly needs an approved requisition. */
export class RequisitionNotApproved extends WorkforceError {
  readonly code = 'requisition-not-approved'

  /**
   * @param id - the requisition.
   * @param state - its current state.
   */
  constructor(readonly id: RequisitionId, readonly state: WorkforceState) {
    super(`Requisition '${id}' is ${state}; only an approved requisition can be assembled.`)
  }
}

/** A resident was already assembled from the requisition. */
export class RequisitionAlreadyAssembled extends WorkforceError {
  readonly code = 'requisition-already-assembled'

  /**
   * @param id - the requisition.
   * @param residentId - the resident assembled from it.
   */
  constructor(readonly id: RequisitionId, readonly residentId: ResidentId) {
    super(`Requisition '${id}' was already assembled as resident '${residentId}'.`)
  }
}

/** The transition is not in the closed transition table. */
export class IllegalWorkforceTransition extends WorkforceError {
  readonly code = 'illegal-transition'

  /**
   * @param from - current state.
   * @param to - requested state.
   */
  constructor(readonly from: WorkforceState, readonly to: WorkforceState) {
    super(`Workforce state '${from}' cannot move to '${to}'.`)
  }
}

/** No workforce record exists for the resident. */
export class WorkforceRecordNotFound extends WorkforceError {
  readonly code = 'record-not-found'

  /** @param residentId - the resident without a record. */
  constructor(readonly residentId: ResidentId) {
    super(`Resident '${residentId}' has no workforce record.`)
  }
}

/** Reviews apply to active and improving residents only. */
export class WorkforceReviewNotApplicable extends WorkforceError {
  readonly code = 'review-not-applicable'

  /**
   * @param residentId - the resident.
   * @param state - its current state.
   */
  constructor(readonly residentId: ResidentId, readonly state: WorkforceState) {
    super(`Resident '${residentId}' is ${state}; only active or improving residents are reviewed.`)
  }
}

/** No proposal has the requested id, or none matches the approval. */
export class WorkforceProposalNotFound extends WorkforceError {
  readonly code = 'proposal-not-found'

  /** @param id - the id or inbox item that matched nothing. */
  constructor(readonly id: string) {
    super(`No workforce proposal matches '${id}'.`)
  }
}

/** The requester tried to approve its own requisition. */
export class SelfApproval extends WorkforceError {
  readonly code = 'self-approval'

  /** @param id - the requisition. */
  constructor(readonly id: RequisitionId) {
    super(`The drafter of requisition '${id}' cannot approve it.`)
  }
}

/** The decider holds no authority over this requisition. */
export class WorkforceNotAuthorized extends WorkforceError {
  readonly code = 'not-authorized'

  /** @param reason - what authority is missing. */
  constructor(readonly reason: string) {
    super(`Not authorized: ${reason}.`)
  }
}

/** An agent asked for access beyond its own charter; widening authority needs a human drafter. */
export class WorkforceAuthorityWidened extends WorkforceError {
  readonly code = 'authority-widened'

  /** @param scope - the scope the agent does not hold at the requested access. */
  constructor(readonly scope: string) {
    super(`The requesting resident does not hold the requested access to '${scope}'.`)
  }
}

/** A resident tried to offboard the resident that reviews its work. */
export class ReviewerProtected extends WorkforceError {
  readonly code = 'reviewer-protected'

  /** @param reviewer - the protected reviewer. */
  constructor(readonly reviewer: ResidentId) {
    super(`Resident '${reviewer}' reviews the proposer's work and cannot be offboarded by it.`)
  }
}

/** The reason's precondition does not hold yet. */
export class OffboardingNotDue extends WorkforceError {
  readonly code = 'offboarding-not-due'

  /** @param reason - the unmet precondition. */
  constructor(readonly reason: string) {
    super(`Offboarding is not due: ${reason}.`)
  }
}

/** The weekly hire limit or the circle headcount cap is reached. */
export class HireLimitReached extends WorkforceError {
  readonly code = 'hire-limit-reached'

  /** @param limit - the limit that blocks the hire. */
  constructor(readonly limit: string) {
    super(`Hire limit reached: ${limit}.`)
  }
}

/** The approval answers an older revision, an older record, or another inbox item. */
export class StaleApproval extends WorkforceError {
  readonly code = 'stale-approval'

  /** @param reason - what changed. */
  constructor(readonly reason: string) {
    super(`Approval is stale: ${reason}.`)
  }
}

/** The approval is not a recorded human approval of the proposal's inbox item. */
export class ApprovalInvalid extends WorkforceError {
  readonly code = 'approval-invalid'

  /** @param reason - why the approval does not hold. */
  constructor(readonly reason: string) {
    super(`Approval rejected: ${reason}.`)
  }
}

/** The approval was already used. */
export class ApprovalReplayed extends WorkforceError {
  readonly code = 'approval-replayed'

  /** @param id - the proposal whose approval was used. */
  constructor(readonly id: WorkforceProposalId) {
    super(`The approval of proposal '${id}' was already used.`)
  }
}

/** No assembler is registered, so no resident can be provisioned. */
export class AssemblerUnavailable extends WorkforceError {
  readonly code = 'assembler-unavailable'

  constructor() {
    super('No workforce assembler is registered; load the assembly package.')
  }
}

/**
 * The assembler refused to provision an approved requisition, for example because the owner rejected the
 * provisioning approval. The service ends the requisition as `rejected` with this reason as its cancellation.
 */
export class AssemblyRefused extends WorkforceError {
  readonly code = 'assembly-refused'

  /**
   * @param id - requisition whose assembly was refused.
   * @param reason - why provisioning was refused; recorded as the cancellation reason.
   */
  constructor(readonly id: RequisitionId, readonly reason: string) {
    super(`Assembly of requisition '${id}' was refused: ${reason}.`)
  }
}

/** An offboarding step failed; the resident stays in `offboarding` until `resumeOffboarding` succeeds. */
export class OffboardingIncomplete extends WorkforceError {
  readonly code = 'offboarding-incomplete'

  /**
   * @param residentId - the resident left in `offboarding`.
   * @param step - the failed step.
   * @param cause - what the step threw.
   */
  constructor(readonly residentId: ResidentId, readonly step: string, cause: unknown) {
    super(`Offboarding of resident '${residentId}' stopped at step '${step}'; resume it after fixing the cause.`, { cause })
  }
}

/** No cleanup provider is available; leave the resident in offboarding until the deployment installs one. */
export class OffboardingProviderUnavailable extends WorkforceError {
  readonly code = 'offboarding-provider-unavailable'

  constructor() {
    super('No offboarding provider is registered; configure the offboarding dependencies before resuming.')
  }
}
