/**
 * Remote namespace used by the Workforce page. The Host controller `workforcePage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  WorkforceArchivedView, WorkforceAssembleRequest, WorkforceCircleView,
  WorkforceCompleteProbationRequest, WorkforceExtendProbationRequest, WorkforceDecideRequest,
  WorkforceMemberView, WorkforceOffboardingApprovalView, WorkforceOffboardingSession,
  WorkforceOffboardingPreview, WorkforceOffboardingRequest, WorkforceProposalDecision,
  WorkforceProposalOutcome, WorkforceProposalView, WorkforceRequisitionInput,
  WorkforceRequisitionReviewRequest, WorkforceRequisitionReviewSession, WorkforceRequisitionState,
  WorkforceRequisitionView, WorkforceResidentView, WorkforceReviseRequest,
  WorkforceRolePreset, WorkforceSettleLifecycleRequest, WorkforceStartImprovementRequest,
} from './types.ts'

/** Client-side view of the `workforcePage` Remote namespace. */
export interface WorkforcePort {
  /**
   * Create or reopen the recipient's native approval Session.
   * @param request - proposal to review.
   * @param signal - cancels the request before admission.
   * @returns the native Session identity.
   */
  openOffboardingApproval?(
    request: { readonly proposalId: string }, signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceOffboardingSession>>
  /**
   * Read the authenticated approval bound to a native Session.
   * @param request - native Session identity.
   * @param signal - cancels the read.
   * @returns the authorized approval, or null if the Session has no bound approval for the member.
   */
  getOffboardingApproval?(
    request: { readonly sessionId: string }, signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceOffboardingApprovalView | null>>
  /**
   * Open the same native Session for the authorized review and caller.
   * @param request - requisition or its Inbox item.
   * @param signal - cancels admission or opening.
   * @returns native Session and requisition identity.
   */
  openRequisitionReview?(
    request: WorkforceRequisitionReviewRequest, signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceRequisitionReviewSession>>
  /**
   * Read current requisition data for its bound native reviewer Session.
   * @param request - native Session identity.
   * @param signal - cancels the read.
   * @returns authorized current requisition, or null for an unrelated Session.
   */
  getRequisitionReview?(
    request: { readonly sessionId: string }, signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceRequisitionView | null>>
  /**
   * Read the circles a requisition may name.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the circles, or the failure the controller reported.
   */
  listCircles(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceCircleView[]>>
  /**
   * Read role templates and the Agent presets they declare.
   * @param signal - cancels the read.
   * @returns current role/preset pairs.
   */
  listRolePresets?(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceRolePreset[]>>
  /**
   * Read the requisitions the member drafted or may decide.
   * @param request - optional state filter.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the requisitions, or the failure the controller reported.
   */
  listRequisitions(
    request: { readonly state?: WorkforceRequisitionState },
    signal?: AbortSignal,
  ): Promise<RemoteResult<readonly WorkforceRequisitionView[]>>
  /**
   * Draft a requisition.
   * @param input - requisition fields.
   * @param signal - cancels the call.
   * @returns the stored requisition, or the failure.
   */
  createRequisition(input: WorkforceRequisitionInput, signal?: AbortSignal): Promise<RemoteResult<WorkforceRequisitionView>>
  /**
   * Revise a pending requisition, incrementing its revision.
   * @param request - requisition id and updated draft fields.
   * @param signal - cancels the call.
   * @returns the revised requisition, or the failure.
   */
  reviseRequisition?(request: WorkforceReviseRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceRequisitionView>>
  /**
   * Settle a pending requisition.
   * @param request - requisition id, decision, and reviewed revision.
   * @param signal - cancels the call.
   * @returns the settled requisition, or the failure.
   */
  decideRequisition(request: WorkforceDecideRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceRequisitionView>>
  /**
   * Provision the resident from an approved requisition or resume an interrupted assembly.
   * @param request - requisition and approved revision.
   * @param signal - cancels before the write begins.
   * @returns the updated requisition or the failure.
   */
  assembleRequisition?(request: WorkforceAssembleRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceRequisitionView>>
  /**
   * Settle a resident's probation period.
   * @param request - resident id and probation verdict.
   * @param signal - cancels the call.
   * @returns the updated resident view, or the failure.
   */
  completeProbation?(request: WorkforceCompleteProbationRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceResidentView>>
  /**
   * Extend the current scheduled probation decision.
   * @param request - resident and old and new deadlines.
   * @param signal - cancellation before admission.
   * @returns updated lifecycle or refusal.
   */
  extendProbation?(request: WorkforceExtendProbationRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceResidentView>>
  /**
   * End probation or mark the reviewed improvement plan complete.
   * @param request - lifecycle identity and owner decision.
   * @param signal - cancellation before admission.
   * @returns updated resident or refusal.
   */
  settleLifecycle?(request: WorkforceSettleLifecycleRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceResidentView>>
  /**
   * Start an improvement period for an active resident.
   * @param request - resident id and improvement targets.
   * @param signal - cancels the call.
   * @returns the updated resident view, or the failure.
   */
  startImprovement?(request: WorkforceStartImprovementRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceResidentView>>
  /**
   * Read residents that are not archived.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the residents with probation, scorecard, and improvement, or the failure.
   */
  listResidents(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceResidentView[]>>
  /**
   * Read the combined directory of human Space members and active agent residents.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns unified directory entries.
   */
  listMembers?(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceMemberView[]>>
  /**
   * Read archived residents.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the archived residents, or the failure.
   */
  listArchived(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceArchivedView[]>>
  /**
   * Read what offboarding would hand off, export, and revoke.
   * @param request - the resident.
   * @param signal - cancels the call.
   * @returns the preview, or the failure.
   */
  previewOffboarding(
    request: { readonly residentId: string },
    signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceOffboardingPreview>>
  /**
   * Ask the owner to approve offboarding.
   * @param request - resident, reason, and explanation.
   * @param signal - cancels the call.
   * @returns the pending proposal, or the failure.
   */
  startOffboarding(request: WorkforceOffboardingRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceProposalView>>
  /**
   * Repeat the offboarding steps of a resident left in `offboarding`.
   * @param request - the resident.
   * @param signal - cancels the call.
   * @returns the outcome, or the failure.
   */
  resumeOffboarding(
    request: { readonly residentId: string },
    signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceProposalOutcome>>
  /**
   * Ask the owner to approve rehiring an archived resident.
   * @param request - the resident and why to rehire.
   * @param signal - cancels the call.
   * @returns the pending proposal, or the failure.
   */
  proposeRehire(
    request: { readonly residentId: string; readonly detail: string },
    signal?: AbortSignal,
  ): Promise<RemoteResult<WorkforceProposalView>>
  /**
   * Decide an offboarding or rehire proposal.
   * @param request - proposal id, decision, and optional note.
   * @param signal - cancels the call.
   * @returns the outcome, or the failure.
   */
  decideProposal(request: WorkforceProposalDecision, signal?: AbortSignal): Promise<RemoteResult<WorkforceProposalOutcome>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Workforce page namespace when its owning Host and Client composition provides it. */
    workforcePage: WorkforcePort
  }
}
