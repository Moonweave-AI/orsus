/**
 * Base of the typed failures raised by Workforce enforcement.
 * @module @moonweaveai/cantilune-experimental-workforce/errors
 */

/** Base of every typed Workforce failure. Switch on `code`. */
export abstract class WorkforceError extends Error {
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
