/**
 * Typed failures raised by the organization registry.
 * @module @moonweaveai/cantilune-experimental-org/errors
 */

import type { CircleId, DecisionOutcome, DecisionRecordId, RoleId } from './types.ts'

/** Base of every failure the organization registry raises. Switch on `code`. */
export abstract class OrgError extends Error {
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

/** The registry is shutting down and accepts no further reads or writes. */
export class OrgClosed extends OrgError {
  readonly code = 'closed'

  constructor() {
    super('The organization registry is closed.')
  }
}

/** The caller supplied a field the registry will not store. Nothing was written. */
export class OrgInvalid extends OrgError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Organization record rejected: ${reason}.`)
  }
}

/** No circle has the requested id. */
export class OrgCircleNotFound extends OrgError {
  readonly code = 'circle-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: CircleId) {
    super(`No circle has id '${id}'.`)
  }
}

/** The circle change was refused without publishing a new revision. */
export class OrgCircleChangeRefused extends OrgError {
  readonly code = 'circle-change-refused'

  /**
   * @param reason - unmet precondition.
   */
  constructor(readonly reason: 'stale' | 'held-roles' | 'active-children' | 'open-decisions' | 'archived' | 'parent-unavailable' | 'revision-not-found') {
    super(`Circle change refused: ${reason}.`)
  }
}

/** No role has the requested id. */
export class OrgRoleNotFound extends OrgError {
  readonly code = 'role-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: RoleId) {
    super(`No role has id '${id}'.`)
  }
}

/** A role with that id is already stored. */
export class OrgRoleExists extends OrgError {
  readonly code = 'role-exists'

  /** @param id - the id that is already stored. */
  constructor(readonly id: RoleId) {
    super(`A role with id '${id}' is already stored.`)
  }
}

/** The assignment change cannot be stored. The assignment domain is unchanged. */
export class OrgAssignmentInvalid extends OrgError {
  readonly code = 'assignment-invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Assignment rejected: ${reason}.`)
  }
}

/** The circle's coordinator role id names a role that belongs to another circle. */
export class OrgCoordinatorMismatch extends OrgError {
  readonly code = 'coordinator-mismatch'

  /**
   * @param circleId - the circle whose coordinator was requested.
   * @param roleId - the role stored under the circle's coordinator role id.
   */
  constructor(readonly circleId: CircleId, readonly roleId: RoleId) {
    super(`Circle '${circleId}' names coordinator role '${roleId}', which belongs to another circle.`)
  }
}

/** The coordinator role exists and no member currently fills it. */
export class OrgCoordinatorUnassigned extends OrgError {
  readonly code = 'coordinator-unassigned'

  /** @param circleId - the circle whose coordinator role is vacant. */
  constructor(readonly circleId: CircleId) {
    super(`Circle '${circleId}' has no open assignment for its coordinator role.`)
  }
}

/** No decision has the requested id. */
export class OrgDecisionNotFound extends OrgError {
  readonly code = 'decision-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: DecisionRecordId) {
    super(`No decision has id '${id}'.`)
  }
}

/** The decision is no longer open, so rounds and resolution do not apply. */
export class OrgDecisionNotOpen extends OrgError {
  readonly code = 'decision-not-open'

  /**
   * @param id - the decision.
   * @param outcome - its current outcome.
   */
  constructor(readonly id: DecisionRecordId, readonly outcome: DecisionOutcome) {
    super(`Decision '${id}' is ${outcome} and is not open.`)
  }
}

/** Standing objections prevent the requested resolution. */
export class OrgObjectionsOutstanding extends OrgError {
  readonly code = 'objections-outstanding'

  /**
   * @param id - the decision.
   * @param unresolved - how many objection rounds still stand.
   */
  constructor(readonly id: DecisionRecordId, readonly unresolved: number) {
    super(`Decision '${id}' has ${unresolved} unresolved objection round(s).`)
  }
}

/**
 * The decision reached two unresolved objection rounds, and the inbox did not accept the escalation.
 * The decision stays `open` with the rounds stored. A later `addRound` retries delivery.
 */
export class OrgEscalationUndelivered extends OrgError {
  readonly code = 'escalation-undelivered'

  /**
   * @param id - the decision that still needs delivery.
   * @param cause - the inbox failure.
   */
  constructor(readonly id: DecisionRecordId, cause: unknown) {
    super(
      `Decision '${id}' reached two unresolved objection rounds, but the inbox did not accept the escalation.`,
      { cause },
    )
  }
}
