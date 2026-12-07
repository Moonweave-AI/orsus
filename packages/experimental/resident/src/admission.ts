/**
 * Registered checks consulted before a resident opens a thread or uses a bound Session.
 * @module @moonweaveai/cantilune-experimental-resident/src/admission
 */

import type { ResidentAdmissionOwner, ResidentAdmissionPrecondition } from './service.ts'
import type { ResidentId } from './types.ts'

export type { ResidentAdmissionPrecondition } from './service.ts'

/** The checks {@link ResidentRegistry} consults. Registration after {@link ResidentAdmissionChecks.close} throws. */
export class ResidentAdmissionChecks {
  private closed = false
  private readonly checks: { readonly check: ResidentAdmissionPrecondition; readonly owner?: ResidentAdmissionOwner | undefined }[] = []

  /** @param required - owners whose absence refuses every resident. */
  constructor(private readonly required: readonly ResidentAdmissionOwner[] = []) {}

  /**
   * Register one check.
   * @param check - the check. The first denial wins.
   * @param owner - required owner this check stands for.
   * @returns a disposer that removes this registration.
   * @throws Error when the registry has disposed.
   */
  register(check: ResidentAdmissionPrecondition, owner?: ResidentAdmissionOwner): () => void {
    if (this.closed) throw new Error('Resident admission checks are closed.')
    const entry = { check, owner }
    this.checks.push(entry)
    return () => {
      const index = this.checks.indexOf(entry)
      if (index !== -1) this.checks.splice(index, 1)
    }
  }

  /**
   * The refusal that applies while a required owner has no registered check.
   * @returns the reason naming the first absent owner, or undefined when every required owner is registered.
   */
  missingOwner(): string | undefined {
    const absent = this.required.find(owner => !this.checks.some(entry => entry.owner === owner))
    return absent === undefined ? undefined : `Required ${absent} admission is not available.`
  }

  /**
   * The first denial, or undefined when every check allows the resident.
   * @param residentId - resident to check.
   * @returns the denial reason. An empty reason becomes a fixed sentence.
   */
  deny(residentId: ResidentId): string | undefined {
    const missing = this.missingOwner()
    if (missing !== undefined) return missing
    for (const { check } of this.checks) {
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
