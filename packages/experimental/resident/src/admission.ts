/**
 * Registered checks consulted before a resident opens a thread or uses a bound Session.
 * @module @moonweaveai/dsh-experimental-resident/src/admission
 */

import type { ResidentAdmissionPrecondition } from './service.ts'
import type { ResidentId } from './types.ts'

export type { ResidentAdmissionPrecondition } from './service.ts'

/** The checks {@link ResidentRegistry} consults. Registration after {@link ResidentAdmissionChecks.close} throws. */
export class ResidentAdmissionChecks {
  private closed = false
  private readonly checks: ResidentAdmissionPrecondition[] = []

  /**
   * Register one check.
   * @param check - the check. The first denial wins.
   * @returns a disposer that removes this registration.
   * @throws Error when the registry has disposed.
   */
  register(check: ResidentAdmissionPrecondition): () => void {
    if (this.closed) throw new Error('Resident admission checks are closed.')
    this.checks.push(check)
    return () => {
      const index = this.checks.indexOf(check)
      if (index !== -1) this.checks.splice(index, 1)
    }
  }

  /**
   * The first denial, or undefined when every check allows the resident.
   * @param residentId - resident to check.
   * @returns the denial reason. An empty reason becomes a fixed sentence.
   */
  deny(residentId: ResidentId): string | undefined {
    for (const check of this.checks) {
      const reason = check.deny(residentId)
      if (reason !== undefined) return reason === '' ? 'Admission was refused.' : reason
    }
    return undefined
  }

  /** Reject later registration and drop every check. */
  close(): void {
    this.closed = true
    this.checks.length = 0
  }
}
