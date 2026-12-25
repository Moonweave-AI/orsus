/**
 * Typed failures raised by the automation service.
 * @module @moonweaveai/orsus-experimental-automations/errors
 */

import type { AutomationId, ExternalAction } from './types.ts'

/** Base of every failure the automation service raises. Switch on `code`. */
export abstract class AutomationError extends Error {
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

/** The service is shutting down and accepts no further writes or events. */
export class AutomationClosed extends AutomationError {
  readonly code = 'closed'

  constructor() {
    super('The automation service is closed.')
  }
}

/** The caller supplied a rule or event the service will not accept. Nothing was written. */
export class AutomationInvalid extends AutomationError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Automation request rejected: ${reason}.`)
  }
}

/** The supplied or observed rule revision lost a concurrent edit. Nothing was written. */
export class AutomationRevisionConflict extends AutomationInvalid {
  constructor() {
    super('the rule changed while it was being edited; read it again')
  }
}

/** No stored rule has the requested id. */
export class AutomationNotFound extends AutomationError {
  readonly code = 'not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: AutomationId) {
    super(`No automation rule has id '${id}'.`)
  }
}

/** The editor may not change the rule: they are not its authorizer, or they lack write access to its scope. */
export class AutomationForbidden extends AutomationError {
  readonly code = 'forbidden'

  /**
   * @param principal - the editing principal.
   * @param reason - why the edit is refused.
   */
  constructor(readonly principal: string, readonly reason: string) {
    super(`Principal '${principal}' cannot change this automation: ${reason}.`)
  }
}

/** A configured count would be exceeded. Nothing was written. */
export class AutomationLimitExceeded extends AutomationError {
  readonly code = 'limit-exceeded'

  /**
   * @param what - the bounded collection.
   * @param limit - the configured maximum.
   */
  constructor(readonly what: string, readonly limit: number) {
    super(`Cannot add to ${what}: the limit of ${String(limit)} is reached.`)
  }
}

/** An external action needs an executor and none is registered for its kind. */
export class AutomationNoExecutor extends AutomationError {
  readonly code = 'no-executor'

  /** @param actionKind - the external action kind without an executor. */
  constructor(readonly actionKind: string) {
    super(`No executor is registered for '${actionKind}' actions.`)
  }
}

/** An external executor's required service is unavailable. The action was not sent. */
export class AutomationServiceUnavailable extends AutomationError {
  readonly code = 'service-unavailable'

  /**
   * @param actionKind - the action that needs the service.
   * @param service - the missing Cordis service key.
   */
  constructor(readonly actionKind: ExternalAction['kind'], readonly service: string) {
    super(`ctx.${service} is not available for '${actionKind}' actions.`)
  }
}

/** An external executor ran past its time limit or the service closed during the call. */
export class AutomationExternalFailed extends AutomationError {
  readonly code = 'external-failed'

  /**
   * @param actionKind - the external action kind.
   * @param detail - what the run should record about the failure.
   */
  constructor(readonly actionKind: string, readonly detail: string) {
    super(`The ${actionKind} action failed: ${detail}.`)
  }
}
