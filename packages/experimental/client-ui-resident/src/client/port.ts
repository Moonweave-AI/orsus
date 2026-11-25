/**
 * Remote namespace used by the resident profile page.
 * The Host controller `residentProfile` serves it; every method resolves to a Remote result instead of throwing.
 */

import type {
  ApplyCharterProposalRequest,
  ApplyCharterProposalResult,
  CapabilityInventory,
  CorrectFactRequest,
  CorrectFactResult,
  DraftCharterRequest,
  DraftCharterResult,
  GetProfileRequest,
  ListFactsRequest,
  OpenResidentThreadRequest,
  OpenResidentThreadResult,
  ResidentFactPage,
  ResidentProfileView,
  SetResidentPausedRequest,
  SetResidentPausedResult,
} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** Client-side view of the `residentProfile` Remote namespace. */
export interface ResidentProfilePort {
  /**
   * Read the charter, duties, autonomy matrix, and current threads of a resident.
   * @param request - the resident to read.
   * @param signal - cancels the call when the page unmounts or switches resident.
   * @returns the profile, or the failure the controller reported.
   */
  getProfile(request: GetProfileRequest, signal?: AbortSignal): Promise<RemoteResult<ResidentProfileView>>
  /**
   * Pause or resume the resident's duty admission.
   * @param request - resident and desired pause.
   * @param signal - cancellation before admission changes.
   * @returns the effective admission pause or the controller's refusal.
   */
  setPaused?(request: SetResidentPausedRequest, signal?: AbortSignal): Promise<RemoteResult<SetResidentPausedResult>>
  /**
   * Read one page of current facts.
   * @param request - the resident, page size from 1 to 100, and the cursor after which to continue.
   * @param signal - cancels the call when the page unmounts or switches resident.
   * @returns one page, or the failure the controller reported.
   */
  listFacts(request: ListFactsRequest, signal?: AbortSignal): Promise<RemoteResult<ResidentFactPage>>
  /**
   * Mark one fact wrong; the Host supplies the time and the acting member.
   * @param request - the resident, the fact, and a non-empty reason of at most 500 characters.
   * @param signal - cancels the call.
   * @returns the confirmation, or the failure the controller reported.
   */
  correctFact(request: CorrectFactRequest, signal?: AbortSignal): Promise<RemoteResult<CorrectFactResult>>
  /**
   * Store a charter draft that leaves the active revision unchanged.
   * @param request - the resident, the base revision, the patch, and the reason.
   * @param signal - cancels the call.
   * @returns the stored draft, or the failure the controller reported.
   */
  draftCharter(request: DraftCharterRequest, signal?: AbortSignal): Promise<RemoteResult<DraftCharterResult>>
  /**
   * Read configured Host capabilities.
   * @param signal - cancels the call.
   * @returns selectable skills and MCP servers.
   */
  capabilityInventory?(signal?: AbortSignal): Promise<RemoteResult<CapabilityInventory>>
  /**
   * Resolve or create the resident's main native Session.
   * @param request - resident to contact.
   * @param signal - cancels the call before opening.
   * @returns the native Session id or the controller's refusal.
   */
  openThread?(request: OpenResidentThreadRequest, signal?: AbortSignal): Promise<RemoteResult<OpenResidentThreadResult>>

  /**
   * Apply a staged charter proposal under human approval.
   * @param request - the resident, the proposal id, and the approval reference id.
   * @param signal - cancels the call.
   * @returns the applied revision, or the failure the controller reported.
   */
  applyCharterProposal?(
    request: ApplyCharterProposalRequest,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ApplyCharterProposalResult>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Resident profile namespace, present when the Host mounts the resident profile controller. */
    residentProfile: ResidentProfilePort
  }
}
