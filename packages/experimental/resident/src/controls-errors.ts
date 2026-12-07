/**
 * Typed failures of resident thread controls.
 * @module @moonweaveai/cantilune-experimental-resident/src/controls-errors
 */

import { ResidentError } from './errors.ts'
import type { ResidentId } from './types.ts'

/** The Session is not bound to the observed resident, or that resident is missing or archived. Nothing was written. */
export class ThreadFreezeStale extends ResidentError {
  readonly code = 'freeze-stale'

  /**
   * @param sessionId - Session the caller observed.
   * @param residentId - resident the caller observed as its owner.
   */
  constructor(readonly sessionId: string, readonly residentId: string) {
    super(`Session '${sessionId}' is not a thread of live resident '${residentId}'; read the binding again.`)
  }
}

/** The Session has no freeze to release. */
export class ThreadNotFrozen extends ResidentError {
  readonly code = 'thread-not-frozen'

  /** @param sessionId - Session without a freeze. */
  constructor(readonly sessionId: string) {
    super(`Session '${sessionId}' is not frozen.`)
  }
}

/** The thread is frozen, so no Agent opens on it until a verified editor releases it. */
export class ResidentThreadFrozen extends ResidentError {
  readonly code = 'thread-frozen'

  /**
   * @param sessionId - frozen Session.
   * @param reason - why it was frozen.
   */
  constructor(readonly sessionId: string, readonly reason: string) {
    super(`Resident thread '${sessionId}' is frozen (${reason}); an editor of the persona page must release it.`)
  }
}

/** The resident plugin is unloading, so thread controls accept no further calls. */
export class ResidentControlsClosed extends ResidentError {
  readonly code = 'controls-closed'

  constructor() {
    super('Resident thread controls are closed because the resident plugin is unloading.')
  }
}

/** A different approved operation already owns the resident's offboarding fence. */
export class ResidentOffboardingFenceConflict extends ResidentError {
  readonly code = 'offboarding-fence-conflict'

  /** @param residentId - resident whose admission stays fenced. */
  constructor(readonly residentId: ResidentId) {
    super(`Resident '${residentId}' is fenced by another offboarding approval; resolve that approval before retrying.`)
  }
}
