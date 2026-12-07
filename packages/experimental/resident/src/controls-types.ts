/**
 * Service Definition of `ctx.residentControls`: persistent freezing of one exact resident thread and the
 * verification primitives other packages use to release restrictions they own.
 * @module @moonweaveai/cantilune-experimental-resident/src/controls-types
 */

import type { Branded } from '@moonweaveai/cantilune-brand'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { ApprovalRef, PrincipalId, ResidentId, TopicKey } from './types.ts'

/** Identifies the Workforce approval request that owns a resident's offboarding fence. */
export type OffboardingFenceOwner = Branded<'OffboardingFenceOwner'>

/** One stored thread freeze, keyed by the Session id of the frozen thread. */
export interface ThreadFreezeRecord {
  /** Session and Agent id of the frozen thread. */
  readonly sessionId: SessionId
  /** Resident that owned the thread when it was frozen. */
  readonly residentId: ResidentId
  /** Topic key of the frozen thread. */
  readonly topicKey: TopicKey
  /** Why the thread was frozen. */
  readonly reason: string
  /** Epoch milliseconds of the freeze. */
  readonly frozenAt: number
  /** Incident that caused the freeze, when a monitor supplied one. */
  readonly incidentId?: string | undefined
}

/** Input of {@link ResidentControlService.freezeThread}. */
export interface FreezeThreadRequest {
  /** Session of the exact thread to freeze. */
  readonly sessionId: SessionId
  /** Resident the caller observed as the thread's owner. */
  readonly residentId: ResidentId
  /** Why the thread is frozen. */
  readonly reason: string
  /** Incident that caused the freeze, kept on the record. */
  readonly incidentId?: string | undefined
}

/** Result of {@link ResidentControlService.freezeThread}. */
export interface FreezeReceipt {
  /** The stored freeze; the original record when the thread was already frozen. */
  readonly freeze: ThreadFreezeRecord
  /** Whether the thread was frozen before this call. */
  readonly alreadyFrozen: boolean
  /** Whether this call cancelled a running turn. Pending input stays in the Session inbox. */
  readonly turnCancelled: boolean
}

/**
 * Resident-owned restrictions on one resident thread plus approval and recipient checks that reuse the
 * resident's charter resolvers.
 *
 * While a thread is frozen no Agent opens or resumes on its Session, `execute-tool` is denied, and a
 * turn that starts on a live Agent is cancelled with its inbox kept. The freeze survives restart.
 */
export interface ResidentControlService {
  /**
   * Durably deny new threads and tool calls, cancel and drain every bound live Agent.
   * Repeating this operation retains the freeze, including for archived residents.
   * Failures after the freeze is committed keep admissions excluded; the caller must retry draining writers.
   * @param residentId - identity to exclude.
   * @param reason - nonempty operator explanation.
   */
  freezeResident(residentId: ResidentId, reason: string): Promise<void>
  /**
   * Release admission exclusion after verifying the persona editor.
   * The caller owns consumption of a fresh workflow approval and restoration of new grants.
   * Rejection keeps admission exclusion intact.
   * @param residentId - restored identity.
   * @param approval - approval judged against the current persona page.
   */
  releaseResident(residentId: ResidentId, approval: ApprovalRef): Promise<void>
  /**
   * Persist the approved operation's admission fence before draining its bound live Agents.
   * The same owner can retry; an existing fence belonging to another owner rejects.
   * @param residentId - identity to exclude.
   * @param owner - request identity resolved by the Workforce workflow.
   */
  fenceOffboarding(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void>
  /**
   * Remove only this workflow's exact fence after cancellation or completed restoration.
   * A missing or differently owned fence is unaffected, as are editor freezes.
   * @param residentId - identity whose workflow fence may be removed.
   * @param owner - request identity resolved by the Workforce workflow.
   */
  releaseOffboardingFence(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void>
  /**
   * Read durable admission exclusion.
   * @param residentId - identity to inspect.
   * @returns whether new work is denied.
   */
  isResidentFrozen(residentId: ResidentId): boolean

  /**
   * Freeze one exact thread and stop its running turn without discarding pending input.
   * The freeze is stored before the turn is cancelled, so a failed cancel leaves the freeze in force.
   * Repeating the call for a frozen thread changes nothing and reports `alreadyFrozen`.
   * @param request - exact Session, observed owner, reason, and optional incident id.
   * @returns the stored freeze and whether a turn was cancelled.
   * @throws ThreadFreezeStale when the Session is not bound to that resident or the resident is missing or archived.
   * @throws ResidentControlsClosed when the resident plugin unloads.
   */
  freezeThread(request: FreezeThreadRequest): Promise<FreezeReceipt>

  /**
   * Lift a freeze after verifying that the approval comes from an editor of the resident's persona page.
   * @param sessionId - Session of the frozen thread.
   * @param approval - human approval judged against the resident's current persona page.
   * @returns the removed freeze record.
   * @throws CharterApprovalRejected when the approval's principal may not approve; the freeze stays.
   * @throws CharterVerificationFailed when the approval cannot be checked; the freeze stays.
   * @throws ThreadNotFrozen when the Session has no freeze.
   * @throws ResidentControlsClosed when the resident plugin unloads.
   */
  releaseThread(sessionId: SessionId, approval: ApprovalRef): Promise<ThreadFreezeRecord>

  /**
   * Read the freezes of one resident.
   * @param residentId - resident whose frozen threads to list.
   * @returns freezes ordered by `frozenAt`, then Session id.
   */
  frozenThreads(residentId: ResidentId): readonly ThreadFreezeRecord[]

  /**
   * Whether a Session is frozen.
   * @param sessionId - Session to look up.
   * @returns true while its freeze record exists.
   */
  isFrozen(sessionId: SessionId): boolean

  /**
   * Verify that an approval comes from a human editor of the resident's persona page. Archived residents
   * are accepted so their restrictions can be released.
   * @param residentId - resident whose persona page judges the approval.
   * @param approval - approval to judge.
   * @throws ResidentNotFound when no resident has that id.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterVerificationFailed when the check cannot run.
   */
  verifyEditor(residentId: ResidentId, approval: ApprovalRef): Promise<void>

  /**
   * Keep the principals that the registered charter resolvers currently confirm as human members.
   * @param principals - candidate principals.
   * @returns the confirmed principals in input order.
   * @throws CharterVerificationFailed when no resolver implements the check or one fails.
   */
  authorizedHumans(principals: readonly PrincipalId[]): Promise<readonly PrincipalId[]>

  /**
   * The humans in the resident's current charter escalation that resolvers still confirm.
   * @param residentId - resident whose escalation to read.
   * @returns confirmed principals; empty when the escalation names no confirmed human.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   * @throws CharterVerificationFailed when no resolver implements the check or one fails.
   */
  escalationRecipients(residentId: ResidentId): Promise<readonly PrincipalId[]>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Persistent thread freezes and approval and recipient checks. */
    residentControls: ResidentControlService
  }
}
