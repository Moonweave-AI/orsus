/**
 * Typed taint failures and the identity of tool denials.
 * @module @moonweaveai/dsh-experimental-taint/errors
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
