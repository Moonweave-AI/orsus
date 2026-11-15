/**
 * Admission precondition shared by resident thread opens and duty delivery.
 * Reconciliation refuses every resident. After it finishes, offboarding and archived workforce records stay refused.
 * @module @moonweaveai/dsh-experimental-workforce/admission
 */

import type { DutyLifecycleAdmission } from '@moonweaveai/dsh-experimental-duty'
import type { ResidentAdmissionPrecondition } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { WorkforceService } from './types.ts'

const PENDING = 'Workforce offboarding reconciliation has not finished.'

/**
 * The workforce admission precondition. One host calls {@link beginReconciliation} and {@link endReconciliation}.
 * A resident with no workforce record is allowed once reconciliation has finished.
 */
export class WorkforceAdmission implements ResidentAdmissionPrecondition, DutyLifecycleAdmission {
  private depth = 0

  /**
   * @param workforce - reader of the current workforce record. The record is read at each check.
   */
  constructor(private readonly workforce: Pick<WorkforceService, 'record'>) {}

  /** Count one startup reconciliation. Thread opens and duty delivery stay refused until the matching end. */
  beginReconciliation(): void {
    this.depth += 1
  }

  /** Finish one startup reconciliation. An extra end does not change a finished check. */
  endReconciliation(): void {
    if (this.depth > 0) this.depth -= 1
  }

  /**
   * Whether startup reconciliation is still in progress.
   * @returns true after begin and before the matching end.
   */
  reconciling(): boolean {
    return this.depth > 0
  }

  /**
   * Refuse every duty delivery while reconciliation is in progress.
   * @returns the pending reason, or undefined when delivery may continue to per-resident checks.
   */
  denyAll(): string | undefined {
    return this.depth > 0 ? PENDING : undefined
  }

  /**
   * Refuse one resident while reconciliation is in progress or the workforce record is offboarding or archived.
   * @param residentId - resident that would open a thread or receive a duty.
   * @returns the denial reason, or undefined when this check allows the resident.
   */
  deny(residentId: ResidentId): string | undefined {
    if (this.depth > 0) return PENDING
    const state = this.workforce.record(residentId)?.state
    if (state === 'offboarding') return 'Resident workforce state is offboarding.'
    if (state === 'archived') return 'Resident workforce state is archived.'
    return undefined
  }
}
