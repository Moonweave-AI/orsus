/**
 * Typed error classes for watchdog failures.
 * @module @moonweaveai/dsh-experimental-watchdog/errors
 */

/** Base class for all watchdog errors. */
export class WatchdogError extends Error {
  /**
   * @param message - descriptive error message.
   * @param code - machine-readable error code.
   * @param options - optional error options including cause.
   */
  constructor(message: string, readonly code: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WatchdogError'
  }
}

/** Error thrown when watchdog configuration is invalid. */
export class WatchdogConfigError extends WatchdogError {
  /**
   * @param message - descriptive configuration error message.
   * @param options - optional error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'WATCHDOG_CONFIG_INVALID', options)
    this.name = 'WatchdogConfigError'
  }
}

/** Error thrown when the monitor cannot complete a request to the Host. */
export class WatchdogTransportError extends WatchdogError {
  /**
   * @param method - control-interface method that failed.
   * @param message - detailed reason.
   * @param options - optional error options including cause.
   */
  constructor(readonly method: string, message: string, options?: ErrorOptions) {
    super(`Watchdog request "${method}" failed: ${message}`, 'WATCHDOG_TRANSPORT_FAILED', options)
    this.name = 'WatchdogTransportError'
  }
}
