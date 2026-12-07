/**
 * Service Definition of `ctx.autonomyCaps`: a persistent level 1 cap on one resident and its release.
 * @module @moonweaveai/cantilune-experimental-autonomy/caps-types
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { ApprovalRef, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'

/** One stored cap, keyed by the capped resident. */
export interface AutonomyCapRecord {
  /** Capped resident. */
  readonly residentId: ResidentId
  /** Highest effective level while the cap stands. */
  readonly level: 1
  /** Why the resident was capped. */
  readonly reason: string
  /** Epoch milliseconds when the cap was stored. */
  readonly cappedAt: number
  /** Session the requester observed when it asked for the cap; bound to the resident at that time. */
  readonly observedSession: SessionId
  /** Incident that caused the cap, when a monitor supplied one. */
  readonly incidentId?: string | undefined
}

/** Input of {@link AutonomyCapService.lower}. */
export interface LowerAutonomyRequest {
  /** Resident to cap. */
  readonly residentId: ResidentId
  /** Session the requester observed acting for that resident. */
  readonly sessionId: SessionId
  /** Why the cap is requested. */
  readonly reason: string
  /** Incident that caused the request. */
  readonly incidentId?: string | undefined
}

/** Result of {@link AutonomyCapService.lower}. */
export interface AutonomyCapReceipt {
  /** The stored cap; the original record when the resident was already capped. */
  readonly cap: AutonomyCapRecord
  /** Whether the resident was capped before this call. */
  readonly alreadyCapped: boolean
}

/**
 * Persistent cap that limits every action class of one resident to level 1 (draft for human review).
 * The cap applies at every autonomy evaluation, so it also invalidates approvals granted before it.
 */
export interface AutonomyCapService {
  /**
   * Store a level 1 cap after rechecking the observed Session and resident. Repeating the call for a
   * capped resident changes nothing.
   * @param request - resident, observed Session, reason, and optional incident id.
   * @returns the stored cap and whether it already existed.
   * @throws AutonomyCapStale when the Session is not bound to that resident, or the resident is missing or archived.
   * @throws AutonomyCapsClosed when the autonomy plugin unloads.
   */
  lower(request: LowerAutonomyRequest): Promise<AutonomyCapReceipt>

  /**
   * Remove a cap after verifying that the approval comes from an editor of the resident's persona page.
   * @param residentId - capped resident.
   * @param approval - human approval judged against the resident's current persona page.
   * @returns the removed cap.
   * @throws AutonomyNotCapped when the resident has no cap.
   * @throws CharterApprovalRejected when the approval's principal may not approve; the cap stays.
   * @throws CharterVerificationFailed when the approval cannot be checked; the cap stays.
   * @throws AutonomyCapsClosed when the autonomy plugin unloads.
   */
  release(residentId: ResidentId, approval: ApprovalRef): Promise<AutonomyCapRecord>

  /**
   * Read a resident's cap.
   * @param residentId - resident to look up.
   * @returns the cap, or undefined when the resident is not capped.
   */
  capOf(residentId: ResidentId): AutonomyCapRecord | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Persistent level 1 caps on residents. */
    autonomyCaps: AutonomyCapService
  }
}
