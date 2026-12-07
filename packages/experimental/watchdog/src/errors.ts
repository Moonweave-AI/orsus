/**
 * Typed error classes for watchdog failures.
 * @module @moonweaveai/cantilune-experimental-watchdog/errors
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

/** Watchdog storage is draining and accepts no new mutations. */
export class WatchdogClosed extends WatchdogError {
  constructor() {
    super('Watchdog is unloading; retry the request after the Host restarts.', 'WATCHDOG_CLOSED')
  }
}

/** Alert delivery cannot establish an authorized inbox destination. The incident stays pending. */
export class WatchdogAlertUnavailable extends WatchdogError {
  /** @param reason - unavailable dependency or recipient authority. */
  constructor(readonly reason: 'services-unavailable' | 'no-authorized-recipient') {
    super(`Watchdog alert stays pending (${reason}); restore inbox and recipient authorization.`, 'WATCHDOG_ALERT_UNAVAILABLE')
  }
}

/** The environment service or the inbox audit stream is not mounted, so no environment can be suspended. */
export class WatchdogEnvironmentControlUnavailable extends WatchdogError {
  /** @param missing - the service that is absent. */
  constructor(readonly missing: 'environments' | 'audit-stream') {
    super(`Watchdog cannot suspend environments without ${missing}; mount it before enabling environment control.`,
      'WATCHDOG_ENVIRONMENT_CONTROL_UNAVAILABLE')
    this.name = 'WatchdogEnvironmentControlUnavailable'
  }
}

/** The audit stream refused or failed to store a record, so the operation was not performed. */
export class WatchdogAuditFailed extends WatchdogError {
  /**
   * @param operation - operation that needed the record.
   * @param options - error options carrying the audit stream failure.
   */
  constructor(readonly operation: string, options?: ErrorOptions) {
    super(`Watchdog did not ${operation}: its audit record could not be stored.`, 'WATCHDOG_AUDIT_FAILED', options)
    this.name = 'WatchdogAuditFailed'
  }
}
