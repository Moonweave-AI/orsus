/** Failures of the environment browser runtime. @module */

/** Stable failure classes; messages carry no Host paths or credentials. */
export type BrowserEnvironmentErrorCode =
  | 'BROWSER_ENV_OWNER'
  | 'BROWSER_ENV_NOT_BOUND'
  | 'BROWSER_ENV_UNSUPPORTED'
  | 'BROWSER_ENV_POLICY'
  | 'BROWSER_ENV_START'
  | 'BROWSER_ENV_CONTEXT'
  | 'BROWSER_ENV_LISTEN'
  | 'BROWSER_ENV_CLOSED'
  | 'BROWSER_ENV_REBOUND'

/** A browser request that cannot be served. */
export class BrowserEnvironmentError extends Error {
  /**
   * @param message - actionable description without Host paths.
   * @param code - stable failure class.
   * @param options - underlying cause.
   */
  constructor(message: string, readonly code: BrowserEnvironmentErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'BrowserEnvironmentError'
  }
}
