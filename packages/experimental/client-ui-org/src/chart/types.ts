/**
 * Wire types of the organization-chart Remote namespace. The file has no value imports, so the browser bundle
 * and the Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-org/types
 */

/** One open assignment of a role. */
export interface OrgRoleHolder {
  /** `agent` is a resident; `human` is a Space principal. */
  readonly kind: 'agent' | 'human'
  /** Resident id or human principal id. */
  readonly id: string
  /** Display name when the Host can resolve it; otherwise the id. */
  readonly name: string
}

/** One role stored on a team. */
export interface OrgRoleView {
  /** Role id. */
  readonly id: string
  /** Role name. */
  readonly name: string
  /** What the role answers for. */
  readonly responsibility: string
  /** Whether a member currently holds the role. */
  readonly filled: boolean
  /** Absent for a vacant role and for a holder the viewer may not read. */
  readonly holder?: OrgRoleHolder
}

/** One team with its roles. */
export interface OrgCircleView {
  /** Team id. */
  readonly id: string
  /** Monotonic version used to detect concurrent edits. */
  readonly revision: number
  /** Epoch milliseconds when the team was archived. */
  readonly archivedAt?: number
  /** Team name. */
  readonly name: string
  /** What the team answers for. */
  readonly responsibility: string
  /** Parent team id, absent for a top-level team. */
  readonly parentId?: string
  /** Id of the team's coordinator role, which is one of {@link OrgCircleView.roles}. */
  readonly coordinatorRoleId: string
  /** Roles of the team in insertion order. */
  readonly roles: readonly OrgRoleView[]
}

/** The organization structure visible to any active human Space member. */
export interface OrgChartView {
  /** Whether the viewer is the organization owner and may change teams, roles, and assignments. */
  readonly canEdit: boolean
  /** Teams in registry insertion order, archived teams included. */
  readonly circles: readonly OrgCircleView[]
}

/** The fields an owner submits to create a team. */
export interface CreateOrgCircleRequest {
  /** Team name. */
  readonly name: string
  /** What the team answers for. */
  readonly responsibility: string
  /** Parent team id, absent for a top-level team. */
  readonly parentId?: string
}

/** Identity of the stored team. */
export interface CreatedOrgCircle {
  /** Team id. */
  readonly id: string
  /** Current revision on Hosts with persisted team history. */
  readonly revision?: number
}

/** The fields an owner submits to update a team. */
export interface UpdateOrgCircleRequest {
  /** Team to update. */
  readonly circleId: string
  /** Revision displayed by the caller. */
  readonly expectedRevision?: number
  /** Replacement name. */
  readonly name?: string
  /** Replacement responsibility. */
  readonly responsibility?: string
  /** Replacement parent id, or `null` for a top-level team. */
  readonly parentId?: string | null
}

/** Archive or restore request with a required revision guard. */
export interface OrgCircleMutationRequest {
  /** Team to change. */
  readonly circleId: string
  /** Revision displayed by the caller. */
  readonly expectedRevision: number
}

/** The fields an owner submits to create a role in a team. */
export interface CreateOrgRoleRequest {
  /** Team that owns the role. */
  readonly circleId: string
  /** Role name. */
  readonly name: string
  /** What the role answers for. */
  readonly responsibility: string
}

/** Fields of an existing role edited by the organization owner. */
export interface UpdateOrgRoleRequest extends Omit<CreateOrgRoleRequest, 'circleId'> {
  /** Role to update. */
  readonly roleId: string
}

/** Identity of the stored role. */
export interface CreatedOrgRole {
  /** Role id. */
  readonly id: string
}

/** Member target for assigning or handing off a role. */
export interface OrgAssignmentMemberRequest {
  /** Whether the assignee is a resident agent or a human Space principal. */
  readonly kind: 'agent' | 'human'
  /** Resident id when `kind` is `agent`, or principal id when `kind` is `human`. */
  readonly id: string
}

/** One valid assignee shown in the Host-backed member picker. */
export interface OrgAssignmentCandidate extends OrgAssignmentMemberRequest {
  /** Name shown in the picker. */
  readonly name: string
}

/** Request to assign a member to a role. */
export interface AssignOrgRoleRequest {
  /** Role id to fill. */
  readonly roleId: string
  /** Member who fills the role. */
  readonly member: OrgAssignmentMemberRequest
}

/** Request to end the current open assignment of a role. */
export interface EndOrgAssignmentRequest {
  /** Role id to vacate. */
  readonly roleId: string
}

/** Request to transfer an open role assignment to a successor member. */
export interface HandoffOrgAssignmentRequest {
  /** Role id whose current open assignment is transferred. */
  readonly roleId: string
  /** Successor member who takes over the role. */
  readonly to: OrgAssignmentMemberRequest
}

/** Request to set or clear the holder of a team's coordinator role. */
export interface SetOrgCoordinatorRequest {
  /** Team whose coordinator changes. */
  readonly circleId: string
  /** New coordinator, or absent to leave the coordinator role vacant. */
  readonly member?: OrgAssignmentMemberRequest
}

/** Wire view of one role assignment returned by role assignment writes. */
export interface OrgAssignmentView {
  /** Role id. */
  readonly roleId: string
  /** Assigned member kind. */
  readonly memberKind: 'agent' | 'human'
  /** Assigned resident id or human principal id. */
  readonly memberId: string
  /** Epoch milliseconds when the assignment opened. */
  readonly since: number
  /** Epoch milliseconds when the assignment closed, when ended. */
  readonly until?: number
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The circle change was refused before storing a new revision. */
    'org-chart/circle-change-refused': {
      readonly reason: 'stale' | 'held-roles' | 'active-children' | 'open-decisions' | 'archived' | 'parent-unavailable' | 'revision-not-found' | 'not-found'
    }
    /** The verified member cannot open this Host organization. */
    'org-chart/forbidden': {}
    /** The draft is incomplete or refers to an unavailable parent. */
    'org-chart/invalid-circle': {}
    /** The role draft is incomplete or refers to an unavailable circle. */
    'org-chart/invalid-role': {}
    /** The role assignment request failed validation or concurrency checks. */
    'org-chart/invalid-assignment': {}
    /** The call lacked a verified Space member Peer. */
    'org-chart/unauthenticated': {
      readonly reason: string
    }
  }
}
