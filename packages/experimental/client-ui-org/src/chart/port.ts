/**
 * Remote namespace used by the organization chart. The Host controller `orgChart` serves it; every method resolves
 * to a Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  AssignOrgRoleRequest, CreatedOrgCircle, CreatedOrgRole, CreateOrgCircleRequest, CreateOrgRoleRequest,
  EndOrgAssignmentRequest, HandoffOrgAssignmentRequest, SetOrgCoordinatorRequest, OrgAssignmentCandidate, OrgAssignmentView, OrgChartView,
  OrgCircleMutationRequest, UpdateOrgCircleRequest, UpdateOrgRoleRequest,
} from './types.ts'

/** Client-side view of the `orgChart` Remote namespace. */
export interface OrgChartPort {
  /**
   * Read the organization's teams, roles, and role holders.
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
  createCircle(request: CreateOrgCircleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Update a team's name, responsibility, or parent as the organization owner.
   * @param request - target team id and updated fields.
   * @param signal - cancels a queued write.
   * @returns the updated team id.
   */
  updateCircle(request: UpdateOrgCircleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Archive a team with no active sub-teams, held roles, or open decisions.
   * @param request - team id and observed revision.
   * @param signal - cancels a queued write.
   * @returns the archived team id.
   */
  archiveCircle(request: OrgCircleMutationRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Restore an archived team under its active parent.
   * @param request - team id and observed revision.
   * @param signal - cancels a queued write.
   * @returns the restored team id.
   */
  restoreCircle(request: OrgCircleMutationRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgCircle>>
  /**
   * Create a role in an existing circle as the current organization owner.
   * @param request - the role fields.
   * @param signal - cancels a queued write.
   * @returns the stored role id.
   */
  createRole(request: CreateOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgRole>>
  /**
   * Update the role's descriptive fields as the organization owner.
   * @param request - target role and saved fields.
   * @param signal - cancels a queued write.
   * @returns the updated role id.
   */
  updateRole(request: UpdateOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgRole>>
  /**
   * List eligible humans and residents for an assignment.
   * @param signal - cancels the picker request.
   * @returns visible eligible candidates in directory order.
   */
  listAssignmentCandidates(signal?: AbortSignal): Promise<RemoteResult<readonly OrgAssignmentCandidate[]>>
  /**
   * Assign a human or agent member to a role.
   * @param request - target role and member.
   * @param signal - cancels a queued write.
   * @returns the opened assignment.
   */
  assign(request: AssignOrgRoleRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
  /**
   * End the current open assignment of a role, leaving it vacant.
   * @param request - target role id.
   * @param signal - cancels a queued write.
   * @returns the closed assignment.
   */
  endAssignment(request: EndOrgAssignmentRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
  /**
   * Hand off the current open assignment of a role to a successor member.
   * @param request - target role id and successor member.
   * @param signal - cancels a queued write.
   * @returns the successor assignment.
   */
  handoffAssignment(request: HandoffOrgAssignmentRequest, signal?: AbortSignal): Promise<RemoteResult<OrgAssignmentView>>
  /**
   * Set or clear the holder of a team's coordinator role.
   * @param request - team id and the new coordinator, absent to vacate the role.
   * @param signal - cancels a queued write.
   * @returns the coordinator role id.
   */
  setCoordinator(request: SetOrgCoordinatorRequest, signal?: AbortSignal): Promise<RemoteResult<CreatedOrgRole>>
}
