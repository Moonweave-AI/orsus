/**
 * Typed failures raised by charter and skill trials.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-errors
 */

import type { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ProtectedField } from '@moonweaveai/dsh-experimental-resident'
import { WorkforceError } from './errors.ts'
import type { ExperimentId } from './experiments-types.ts'

/** The service is shutting down and accepts no further work. */
export class ExperimentClosed extends WorkforceError {
  readonly code = 'closed'

  constructor() {
    super('The experiment service is closed.')
  }
}

/** The request cannot be stored. Nothing new was written. */
export class ExperimentInvalid extends WorkforceError {
  readonly code = 'experiment-invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Experiment rejected: ${reason}.`)
  }
}

/** No trial has the requested id. */
export class ExperimentNotFound extends WorkforceError {
  readonly code = 'experiment-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: ExperimentId) {
    super(`No experiment has id '${id}'.`)
  }
}

/** The resident and duty already have a trial that has not been kept. */
export class ExperimentConflict extends WorkforceError {
  readonly code = 'experiment-conflict'

  /**
   * @param residentId - the resident.
   * @param dutyId - the duty.
   * @param existing - the trial that is still open.
   */
  constructor(readonly residentId: ResidentId, readonly dutyId: DutyId, readonly existing: ExperimentId) {
    super(`Resident '${residentId}' already has experiment '${existing}' on duty '${dutyId}'.`)
  }
}

/**
 * A charter version changes a protected field and the trial has no human approval.
 * Nothing was written when this is thrown from `start`.
 */
export class ExperimentApprovalRequired extends WorkforceError {
  readonly code = 'experiment-approval-required'

  /** @param fields - the protected fields a version would change. */
  constructor(readonly fields: readonly ProtectedField[]) {
    super(`Protected charter fields (${fields.join(', ')}) need a human approval.`)
  }
}

/** The trial has recorded as many triggers as `experimentMaxAssignments` allows. */
export class ExperimentAssignmentLimit extends WorkforceError {
  readonly code = 'experiment-assignment-limit'

  /**
   * @param id - the trial.
   * @param limit - the configured maximum.
   */
  constructor(readonly id: ExperimentId, readonly limit: number) {
    super(`Experiment '${id}' has reached ${String(limit)} trigger assignments.`)
  }
}

/**
 * The charter amendment failed. A trigger that failed is not recorded.
 * A trial that already froze its winner stays `settling` or `awaiting-approval`.
 */
export class ExperimentCharterRejected extends WorkforceError {
  readonly code = 'experiment-charter-rejected'

  /**
   * @param id - the trial.
   * @param cause - the amendment failure.
   */
  constructor(readonly id: ExperimentId, cause: unknown) {
    super(`Experiment '${id}' did not apply its charter change.`, { cause })
  }
}

/** Scorecard metrics for a due trial could not be read. The trial stays `running`. */
export class ExperimentMetricFailed extends WorkforceError {
  readonly code = 'experiment-metric-failed'

  /**
   * @param id - the trial.
   * @param cause - the source or reading failure.
   */
  constructor(readonly id: ExperimentId, cause: unknown) {
    super(`Experiment '${id}' could not read scorecard metrics.`, { cause })
  }
}

/** The decision log did not accept the result. The trial stays `settling` and a retry uses the same decision when one was stored. */
export class ExperimentDecisionFailed extends WorkforceError {
  readonly code = 'experiment-decision-failed'

  /**
   * @param id - the trial.
   * @param cause - the organization-registry failure.
   */
  constructor(readonly id: ExperimentId, cause: unknown) {
    super(`Experiment '${id}' could not record its decision.`, { cause })
  }
}

/** The duty ledger could not be read or did not return a list. The trial is unchanged. */
export class ExperimentLedgerFailed extends WorkforceError {
  readonly code = 'experiment-ledger-failed'

  /**
   * @param residentId - the resident whose ledger was read.
   * @param cause - the failure, when there was one.
   */
  constructor(readonly residentId: ResidentId, cause?: unknown) {
    super(`The duty ledger for resident '${residentId}' could not be read.`, cause === undefined ? {} : { cause })
  }
}
