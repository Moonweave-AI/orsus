/**
 * Typed failures raised by the ritual engine.
 * @module @moonweaveai/dsh-experimental-rituals/errors
 */

import type { CircleId, RitualId, RitualRunId } from './types.ts'

/** Base of every failure the ritual engine raises. Switch on `code`. */
export abstract class RitualError extends Error {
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

/** The engine is shutting down and accepts no further reads or writes. */
export class RitualClosed extends RitualError {
  readonly code = 'closed'

  constructor() {
    super('The ritual engine is closed.')
  }
}

/** The caller supplied a field the engine will not store. Nothing was written. */
export class RitualInvalid extends RitualError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Ritual request rejected: ${reason}.`)
  }
}

/** No ritual has the requested id. */
export class RitualNotFound extends RitualError {
  readonly code = 'ritual-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: RitualId) {
    super(`No ritual has id '${id}'.`)
  }
}

/** No circle has the requested id. */
export class RitualCircleNotFound extends RitualError {
  readonly code = 'circle-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: CircleId) {
    super(`No circle has id '${id}'.`)
  }
}

/** No run has the requested id. */
export class RitualRunNotFound extends RitualError {
  readonly code = 'run-not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: RitualRunId) {
    super(`No ritual run has id '${id}'.`)
  }
}

/** The run is closed and accepts no further decisions or items. */
export class RitualRunClosed extends RitualError {
  readonly code = 'run-closed'

  /** @param id - the closed run. */
  constructor(readonly id: RitualRunId) {
    super(`Ritual run '${id}' is closed.`)
  }
}

/** An item needs an action sink and none is registered. Nothing was stored. */
export class RitualNoActionSink extends RitualError {
  readonly code = 'no-action-sink'

  constructor() {
    super('No action sink is registered, so an item cannot become a task or charter proposal.')
  }
}

/** The action sink rejected an item. Nothing was stored on the run. */
export class RitualActionFailed extends RitualError {
  readonly code = 'action-failed'

  /**
   * @param id - run the item was recorded in.
   * @param cause - the sink failure.
   */
  constructor(readonly id: RitualRunId, cause: unknown) {
    super(`The action sink rejected an item of run '${id}'.`, { cause })
  }
}
