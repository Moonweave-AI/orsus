/**
 * Typed failures raised by the signal pipeline. Switch on `code`.
 * @module @moonweaveai/dsh-experimental-signals/errors
 */

import type { SignalId, StoryId } from './types.ts'

/** Base of every failure the signal pipeline raises. */
export abstract class SignalsError extends Error {
  /** Stable discriminant. Switch on it instead of the message. */
  abstract readonly code: string

  /**
   * @param message - actionable description of the failure.
   * @param options - standard error options. `cause` is set when a lower write failed.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** The pipeline is shutting down and accepts no further reads or writes. */
export class SignalsClosed extends SignalsError {
  readonly code = 'closed'

  constructor() {
    super('The signals service is closed.')
  }
}

/**
 * The caller supplied a field the pipeline will not store.
 * No new signal or story row is written for this call.
 */
export class SignalsInvalid extends SignalsError {
  readonly code = 'invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Signals rejected the input: ${reason}. Nothing new was written.`)
  }
}

/**
 * The raw text is over `maxSignalChars`.
 * Nothing was stored. Shorten the source item and submit it again.
 */
export class SignalsPayloadTooLarge extends SignalsError {
  readonly code = 'payload-too-large'

  /**
   * @param chars - code-point length of the raw text.
   * @param limit - configured `maxSignalChars`.
   */
  constructor(readonly chars: number, readonly limit: number) {
    super(`Signal text is ${chars} characters; the limit is ${limit}. Shorten it before ingest. Nothing was stored.`)
  }
}

/**
 * No non-archived resident charter grants read or write on the message
 * account or conversation. The observation was not stored.
 */
export class SignalsNotPermitted extends SignalsError {
  readonly code = 'not-permitted'

  /**
   * @param accountId - message account that was checked.
   * @param conversationId - conversation that was checked.
   */
  constructor(readonly accountId: string, readonly conversationId: string) {
    super(
      `No resident charter grants read or write on message account '${accountId}' `
      + `or conversation '${conversationId}'. The observation was not stored.`,
    )
  }
}

/** No story has the requested id. */
export class SignalsNotFound extends SignalsError {
  readonly code = 'not-found'

  /** @param id - the id that matched nothing. */
  constructor(readonly id: StoryId) {
    super(`No signal story has id '${id}'.`)
  }
}

/**
 * The signal row and its dedupe row are stored, and the story row is not.
 * `recover()` attaches the signal. Do not treat the story as current until then.
 */
export class SignalsAttachFailed extends SignalsError {
  readonly code = 'attach-failed'

  /**
   * @param signalId - the signal that was stored.
   * @param detail - message from the story write, with no provider payload.
   * @param cause - the story-domain failure when it is an `Error`.
   */
  constructor(readonly signalId: SignalId, readonly detail: string, cause?: Error) {
    super(
      `Signal '${signalId}' is stored but its story was not written (${detail}). Call recover before using the story.`,
      cause === undefined ? undefined : { cause },
    )
  }
}
