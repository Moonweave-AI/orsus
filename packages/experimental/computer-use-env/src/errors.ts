/** Failures of the environment desktop runtime. @module */

/** Stable failure classes; messages carry no Host paths or credentials. */
export type ComputerEnvironmentErrorCode =
  | 'COMPUTER_ENV_NOT_BOUND'
  | 'COMPUTER_ENV_UNSUPPORTED'
  | 'COMPUTER_ENV_START'
  | 'COMPUTER_ENV_STOP'
  | 'COMPUTER_ENV_COMMAND'
  | 'COMPUTER_ENV_STALE'
  | 'COMPUTER_ENV_CLOSED'

/** A desktop request that cannot be served. */
export class ComputerEnvironmentError extends Error {
  /**
   * @param message - actionable description without Host paths.
   * @param code - stable failure class.
   * @param options - underlying cause.
   */
  constructor(message: string, readonly code: ComputerEnvironmentErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ComputerEnvironmentError'
  }
}
