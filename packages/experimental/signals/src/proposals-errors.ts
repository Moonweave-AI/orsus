/**
 * Typed failures raised by re-plan proposals. Switch on `code`.
 * @module @moonweaveai/dsh-experimental-signals/proposals-errors
 */

import type { ProposalId, ReplanState } from './proposals-types.ts'

/** Base of every failure the proposal service raises. */
export abstract class ReplanError extends Error {
  /** Stable discriminant. Switch on it instead of the message. */
  abstract readonly code: string

  /**
   * @param message - actionable description of the failure.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** The service is shutting down and accepts no further reads or writes. */
export class ReplanClosed extends ReplanError {
  readonly code = 'closed'

  constructor() {
    super('The re-plan proposal service is closed.')
  }
}

/** A field violates the proposal rules. Nothing was stored. */
export class ReplanInvalid extends ReplanError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Re-plan proposal rejected: ${reason}. Nothing new was written.`)
  }
}

/** No proposal has the requested id. */
export class ReplanNotFound extends ReplanError {
  readonly code = 'not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: ProposalId) {
    super(`No re-plan proposal has id '${id}'.`)
  }
}

/** The proposal is no longer waiting for a decision. */
export class ReplanNotProposed extends ReplanError {
  readonly code = 'not-proposed'

  /**
   * @param id - the proposal.
   * @param state - its current state.
   */
  constructor(readonly id: ProposalId, readonly state: ReplanState) {
    super(`Re-plan proposal '${id}' is ${state}, not proposed.`)
  }
}

/** The proposal passed its deadline. It was stored as `expired`. */
export class ReplanExpired extends ReplanError {
  readonly code = 'expired'

  /** @param id - the expired proposal. */
  constructor(readonly id: ProposalId) {
    super(`Re-plan proposal '${id}' expired before it was decided.`)
  }
}

/** The caller may not take this action. Nothing changed. */
export class ReplanNotPermitted extends ReplanError {
  readonly code = 'not-permitted'

  /** @param reason - why the action is refused. */
  constructor(readonly reason: string) {
    super(`Re-plan action refused: ${reason}.`)
  }
}

/** A configured limit is reached. Nothing was stored. */
export class ReplanLimitExceeded extends ReplanError {
  readonly code = 'limit-exceeded'

  /**
   * @param limit - config field that bounds the count.
   * @param max - its value.
   */
  constructor(readonly limit: string, readonly max: number) {
    super(`Re-plan proposals reached ${limit} (${max}). Decide or expire a waiting proposal first.`)
  }
}

/** No applier is registered, so a decided proposal cannot be written. The proposal stays `proposed`. */
export class ReplanApplierMissing extends ReplanError {
  readonly code = 'applier-missing'

  constructor() {
    super('No re-plan applier is registered. Start the project-graph writer before applying a proposal.')
  }
}

/**
 * The owner inbox item was not posted. The proposal is stored; `recover()` retries the post.
 * A repeated post after an unknown outcome can create a second item.
 */
export class ReplanInboxUndelivered extends ReplanError {
  readonly code = 'inbox-undelivered'

  /**
   * @param id - the stored proposal.
   * @param detail - message from the inbox, with no provider payload.
   * @param cause - the inbox failure when it is an `Error`.
   */
  constructor(readonly id: ProposalId, readonly detail: string, cause?: Error) {
    super(
      `Re-plan proposal '${id}' is stored but its owner item was not posted (${detail}). Call recover to retry.`,
      cause === undefined ? undefined : { cause },
    )
  }
}
