/**
 * Typed failures raised by the task market.
 * @module @moonweaveai/dsh-experimental-task-market/errors
 */

import type { TaskCallFailure, TaskCallId } from './types.ts'

/** Base of every failure the task market raises. Switch on `code`. */
export abstract class TaskMarketError extends Error {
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

/** The market is shutting down and accepts no further reads or writes. */
export class TaskMarketClosed extends TaskMarketError {
  readonly code = 'closed'

  constructor() {
    super('The task market is closed.')
  }
}

/** The caller supplied a field the market will not store. Nothing was written. */
export class TaskMarketInvalid extends TaskMarketError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Task market rejected: ${reason}.`)
  }
}

/** The actor is not the current coordinator of the call's circle. */
export class TaskMarketNotCoordinator extends TaskMarketError {
  readonly code = 'not-coordinator'

  constructor() {
    super('Only the circle coordinator may post or award a call for proposals.')
  }
}

/** No call has the requested id. */
export class TaskMarketCallNotFound extends TaskMarketError {
  readonly code = 'call-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: TaskCallId) {
    super(`No task call has id '${id}'.`)
  }
}

/** The call is not open, so bids and award do not apply. */
export class TaskMarketCallNotOpen extends TaskMarketError {
  readonly code = 'call-not-open'

  /**
   * @param id - the call.
   * @param state - its current state.
   */
  constructor(readonly id: TaskCallId, readonly state: string) {
    super(`Task call '${id}' is ${state} and is not open.`)
  }
}

/** Award ran with no usable bid. */
export class TaskMarketNoBids extends TaskMarketError {
  readonly code = 'no-bids'

  /** @param id - the open call. */
  constructor(readonly id: TaskCallId) {
    super(`Task call '${id}' has no bids to award.`)
  }
}

/** The call's task already has an open call. */
export class TaskMarketCallOpen extends TaskMarketError {
  readonly code = 'call-open'

  /** @param taskRef - task that already has an open call. */
  constructor(readonly taskRef: string) {
    super(`Task '${taskRef}' already has an open call for proposals.`)
  }
}

/** A call operation failed. Inspect `recorded` before trusting the stored state or retrying. */
export class TaskMarketCallFailed extends TaskMarketError {
  readonly code = 'call-failed'

  /**
   * @param id - the failed call.
   * @param failure - failure reason.
   * @param options - underlying cause.
   * @param recorded - whether the failed state was persisted. False requires storage repair before retry.
   */
  constructor(readonly id: TaskCallId, readonly failure: TaskCallFailure, options?: ErrorOptions, readonly recorded = true) {
    super(`Task call '${id}' failed (${failure.code}): ${failure.detail}`, options)
  }
}

/** A market tool ran without the calling Agent. */
export class TaskMarketNoAgent extends TaskMarketError {
  readonly code = 'no-agent'

  /** @param tool - tool that needs a calling Agent. */
  constructor(readonly tool: string) {
    super(`${tool} requires a calling Agent.`)
  }
}

/** The calling Session is not bound to a resident. */
export class TaskMarketNotResident extends TaskMarketError {
  readonly code = 'not-resident'

  constructor() {
    super('This session does not belong to a resident, so it cannot use the task market.')
  }
}
