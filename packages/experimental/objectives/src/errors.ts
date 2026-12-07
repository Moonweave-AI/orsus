/**
 * Typed failures raised by the objective service.
 * @module @moonweaveai/cantilune-experimental-objectives/errors
 */

import type { CheckInId, KeyResultId, ObjectiveId } from './types.ts'

/** Base of every failure the objective service raises. Switch on `code`. */
export abstract class ObjectivesError extends Error {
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

/** The service is shutting down and accepts no further reads or writes. */
export class ObjectivesClosed extends ObjectivesError {
  readonly code = 'closed'

  constructor() {
    super('The objective service is closed.')
  }
}

/** The caller supplied a field the service will not store. Nothing was written. */
export class ObjectivesInvalid extends ObjectivesError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Objective request rejected: ${reason}.`)
  }
}

/** No objective has the requested id. */
export class ObjectiveNotFound extends ObjectivesError {
  readonly code = 'objective-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: ObjectiveId) {
    super(`No objective has id '${id}'.`)
  }
}

/** No key result has the requested id. */
export class KeyResultNotFound extends ObjectivesError {
  readonly code = 'key-result-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: KeyResultId) {
    super(`No key result has id '${id}'.`)
  }
}

/** No check-in has the requested id. */
export class CheckInNotFound extends ObjectivesError {
  readonly code = 'check-in-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: CheckInId) {
    super(`No check-in has id '${id}'.`)
  }
}

/** A configured record bound would be exceeded. Nothing was written. */
export class ObjectivesLimitExceeded extends ObjectivesError {
  readonly code = 'limit-exceeded'

  /**
   * @param what - the bounded collection.
   * @param limit - the configured maximum.
   */
  constructor(readonly what: string, readonly limit: number) {
    super(`Cannot add to ${what}: the limit of ${String(limit)} is reached.`)
  }
}

/** The requested parent would make an objective its own ancestor. */
export class ObjectiveCycle extends ObjectivesError {
  readonly code = 'cycle'

  /**
   * @param id - the objective being placed.
   * @param ancestor - the ancestor on the requested parent chain that closes the cycle.
   */
  constructor(readonly id: ObjectiveId, readonly ancestor: ObjectiveId) {
    super(`Objective '${id}' cannot sit there: '${ancestor}' on the parent chain would close a cycle.`)
  }
}

/** The requested placement would exceed the configured tree depth. */
export class ObjectiveDepthExceeded extends ObjectivesError {
  readonly code = 'depth-exceeded'

  /**
   * @param id - the objective being placed.
   * @param limit - the configured maximum depth.
   */
  constructor(readonly id: ObjectiveId, readonly limit: number) {
    super(`Objective '${id}' would exceed the maximum tree depth of ${String(limit)}.`)
  }
}

/** An agent tried to change a record a human set. Nothing was written. */
export class ObjectivesAuthorityDenied extends ObjectivesError {
  readonly code = 'authority-denied'

  /**
   * @param field - the protected field or record.
   * @param target - the id of the protected record.
   */
  constructor(readonly field: string, readonly target: string) {
    super(`An agent cannot change the ${field} of '${target}': a human set it.`)
  }
}

/** A caller tried to write `current` of a key result whose value comes from a binding. */
export class KeyResultBound extends ObjectivesError {
  readonly code = 'key-result-bound'

  /** @param id - the bound key result. */
  constructor(readonly id: KeyResultId) {
    super(`Key result '${id}' follows a binding; only a refresh writes its value.`)
  }
}

/** A key result needs a resolver for its binding kind and none is registered. */
export class ObjectivesNoResolver extends ObjectivesError {
  readonly code = 'no-resolver'

  /** @param bindingKind - the binding kind without a resolver. */
  constructor(readonly bindingKind: string) {
    super(`No resolver is registered for '${bindingKind}' bindings.`)
  }
}

/** A resolver returned a value the service will not store. The key result kept its last value. */
export class BindingInvalidReading extends ObjectivesError {
  readonly code = 'binding-invalid-reading'

  /**
   * @param id - the key result being refreshed.
   * @param detail - what was wrong with the reading.
   */
  constructor(readonly id: KeyResultId, readonly detail: string) {
    super(`The reading for key result '${id}' was rejected: ${detail}.`)
  }
}

/** A resolver threw or ran past its time limit. The key result kept its last value. */
export class BindingResolveFailed extends ObjectivesError {
  readonly code = 'binding-resolve-failed'

  /**
   * @param id - the key result being refreshed.
   * @param cause - the resolver failure, or a timeout marker.
   */
  constructor(readonly id: KeyResultId, cause: unknown) {
    super(`Resolving the binding of key result '${id}' failed.`, { cause })
  }
}
