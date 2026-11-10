/**
 * Remote namespace used by the resident profile page.
 * The Host controller `residentProfile` serves it; every method resolves to a Remote result instead of throwing.
 */

import type {
  CorrectFactRequest,
  CorrectFactResult,
  DraftCharterRequest,
  DraftCharterResult,
  GetProfileRequest,
  ListFactsRequest,
  ResidentFactPage,
  ResidentProfileView,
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
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Resident profile namespace, present when the Host mounts the resident profile controller. */
    residentProfile: ResidentProfilePort
  }
}
