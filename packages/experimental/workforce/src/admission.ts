/**
 * Workforce eligibility, shared by resident thread opens, duty delivery, and agent restore. Reconciliation refuses
 * every resident. Offboarding and archived records are refused every use; a record that never finished hiring or
 * probation allows the resident's own threads but no outside work.
 * @module @moonweaveai/cantilune-experimental-workforce/admission
 */

import type { DutyLifecycleAdmission } from '@moonweaveai/cantilune-experimental-duty'
import type { ResidentAdmissionPrecondition } from '@moonweaveai/cantilune-experimental-resident'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { WorkforceService, WorkforceState } from './types.ts'

const PENDING = 'Workforce offboarding reconciliation has not finished.'

/** `thread` is the resident's own threads and duties; `assignment` is work another party gives it. */
export type WorkforceAdmissionUse = 'thread' | 'assignment'

/** The uses each record state allows. */
const ALLOWED: Readonly<Record<WorkforceState, readonly WorkforceAdmissionUse[]>> = {
  requisition: ['thread'],
  rejected: [],
  assembly: ['thread'],
  probation: ['thread'],
  active: ['thread', 'assignment'],
  improvement: ['thread', 'assignment'],
  dormant: ['thread', 'assignment'],
  offboarding: [],
  archived: [],
}

/**
 * The workforce admission precondition. One host calls {@link beginReconciliation} and {@link endReconciliation}.
 * Once reconciliation has finished, a resident with no workforce record is allowed unless a pending assembly may have
 * provisioned it, which refuses outside work.
 */
export class WorkforceAdmission implements ResidentAdmissionPrecondition, DutyLifecycleAdmission {
  private depth = 0

  /**
   * @param workforce - reader of the current workforce record and pending assemblies, both read at each check.
   */
  constructor(private readonly workforce: Pick<WorkforceService, 'record' | 'assembling'>) {}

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
   * Refuse one resident's thread or duty.
   * @param residentId - resident that would open a thread or receive a duty.
   * @returns the denial reason, or undefined when this check allows the resident.
   */
  deny(residentId: ResidentId): string | undefined {
    return this.refusal(residentId, 'thread')
  }

  /**
   * The one eligibility decision over reconciliation, the workforce record, and pending assembly.
   * @param residentId - resident that would be used.
   * @param use - what the caller would give the resident.
   * @returns the refusal reason, or undefined when Workforce allows the use.
   */
  refusal(residentId: ResidentId, use: WorkforceAdmissionUse): string | undefined {
    if (this.depth > 0) return PENDING
    const state = this.workforce.record(residentId)?.state
    if (state === undefined) {
      return use === 'assignment' && this.workforce.assembling(residentId)
        ? 'Resident workforce assembly has not finished.' : undefined
    }
    return ALLOWED[state].includes(use) ? undefined : `Resident workforce state is ${state}.`
  }
}
