/**
 * Remote namespace used by the organization chart. The Host controller `orgChart` serves it; every method resolves
 * to a Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  AssignOrgRoleRequest, CreatedOrgCircle, CreatedOrgRole, CreateOrgCircleRequest, CreateOrgRoleRequest,
  EndOrgAssignmentRequest, HandoffOrgAssignmentRequest, OrgAssignmentCandidate, OrgAssignmentView, OrgChartView,
  OrgCircleHistoryPage, OrgCircleHistoryRequest, OrgCircleMutationRequest, RestoreOrgCircleRevisionRequest,
  UpdateOrgCircleRequest, UpdateOrgRoleRequest,
} from './types.ts'

/** Client-side view of the `orgChart` Remote namespace. */
export interface OrgChartPort {
  /**
   * Read the calling member's circles, members, heartbeat, and autonomy.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getChart(signal?: AbortSignal): Promise<RemoteResult<OrgChartView>>
  /**
   * Create a circle as the current organization owner.
   * @param request - the draft fields.
   * @param signal - cancels a queued write.
   * @returns the stored circle id.
   */
  createCircle?(request: CreateOrgCircleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Update an existing circle's name, purpose, domains, or parent as the organization owner.
   * @param request - target circle id and updated fields.
   * @param signal - cancels a queued write.
   * @returns the updated circle id.
   */
  updateCircle?(request: UpdateOrgCircleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /** Archive a circle with no active dependents. */
  archiveCircle?(request: OrgCircleMutationRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /** Restore an archived circle under its active parent. */
  restoreCircle?(request: OrgCircleMutationRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /** Read one page of recorded changes. */
  circleHistory?(request: OrgCircleHistoryRequest, signal?: AbortSignal): Promise<RemoteResult<OrgCircleHistoryPage>>
  /** Restore descriptive fields from a retained revision. */
  restoreCircleRevision?(request: RestoreOrgCircleRevisionRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Create a role in an existing circle as the current organization owner.
   * @param request - the role fields.
   * @param signal - cancels a queued write.
   * @returns the stored role id.
   */
  createRole?(request: CreateOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgRole>>
  /**
   * Update the role's descriptive fields as the organization owner.
   * @param request - target role and saved fields.
   * @param signal - cancels a queued write.
   * @returns the updated role id.
   */
  updateRole?(request: UpdateOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgRole>>
  /**
   * List eligible humans and residents for an assignment.
   * @param signal - cancels the picker request.
   * @returns visible eligible candidates in directory order.
   */
  listAssignmentCandidates?(signal?: AbortSignal): Promise<RemoteResult<readonly OrgAssignmentCandidate[]>>
  /**
   * Assign a human or agent member to a role.
   * @param request - target role and member.
   * @param signal - cancels a queued write.
   * @returns the opened assignment.
   */
  assign?(request: AssignOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
  /**
   * End the current open assignment of a role, leaving it vacant.
   * @param request - target role id.
   * @param signal - cancels a queued write.
   * @returns the closed assignment.
   */
  endAssignment?(request: EndOrgAssignmentRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
  /**
   * Hand off the current open assignment of a role to a successor member.
   * @param request - target role id and successor member.
   * @param signal - cancels a queued write.
   * @returns the successor assignment.
   */
  handoffAssignment?(request: HandoffOrgAssignmentRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
}
