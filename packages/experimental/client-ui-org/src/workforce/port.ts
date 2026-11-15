/**
 * Remote namespace used by the Workforce page. The Host controller `workforcePage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  WorkforceArchivedView, WorkforceCircleView, WorkforceDecideRequest, WorkforceOffboardingPreview,
  WorkforceOffboardingRequest, WorkforceProposalDecision, WorkforceProposalOutcome, WorkforceProposalView,
  WorkforceRequisitionInput, WorkforceRequisitionState, WorkforceRequisitionView, WorkforceResidentView,
} from './types.ts'

/** Client-side view of the `workforcePage` Remote namespace. */
export interface WorkforcePort {
  /**
   * Read the circles a requisition may name.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the circles, or the failure the controller reported.
   */
  listCircles(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceCircleView[]>>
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
   * Settle a pending requisition.
   * @param request - requisition id, decision, and reviewed revision.
   * @param signal - cancels the call.
   * @returns the settled requisition, or the failure.
   */
  decideRequisition(request: WorkforceDecideRequest, signal?: AbortSignal): Promise<RemoteResult<WorkforceRequisitionView>>
  /**
   * Read residents that are not archived.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the residents with probation, scorecard, and improvement, or the failure.
   */
  listResidents(signal?: AbortSignal): Promise<RemoteResult<readonly WorkforceResidentView[]>>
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
