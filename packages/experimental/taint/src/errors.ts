/**
 * Typed taint failures and the identity of tool denials.
 * @module @moonweaveai/cantilune-experimental-taint/errors
 */

/** Error name carried by every taint sink refusal in a tool result. */
export const TAINT_DENIAL_NAME = 'TaintSinkRefused'

/** Code of a sink call refused because its policy is `refuse`. */
export const TAINT_SINK_REFUSED = 'TAINT_SINK_REFUSED'

/** Base of every failure the taint plugin raises on purpose. */
export abstract class TaintError extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  abstract readonly code: string

  /**
   * @param message - display text naming the operation and the safe next step.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** A configured value is invalid. Nothing was loaded. */
export class TaintConfigInvalid extends TaintError {
  readonly code = 'config-invalid'

  /**
   * @param field - the offending `Config` field.
   * @param detail - what is wrong and what is accepted.
   */
  constructor(readonly field: string, detail: string) {
    super(`Invalid taint config '${field}': ${detail}`)
  }
}

/** A sink call reached dispatch without this plugin's approval decision, so it was not run. */
export class TaintSinkUngated extends TaintError {
  readonly code = 'sink-ungated'

  /**
   * @param tool - the tool that was not dispatched.
   * @param sink - the sink class the call belongs to under the Session's taint.
   */
  constructor(readonly tool: string, readonly sink: string) {
    super(
      `Not executed: '${tool}' (${sink}) needs a human approval of this call alone, and another listener answered before the taint gate decided. `
      + 'Ask the user to send a new message before retrying.',
    )
  }
}
