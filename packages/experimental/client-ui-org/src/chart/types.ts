/**
 * Wire types of the organization-chart Remote namespace. The file has no value imports, so the browser bundle
 * and the Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-org/types
 */

/** Running is a live Agent. Warning is paused admission or a daily budget that is exhausted or near the limit. */
export type OrgHeartbeat = 'running' | 'idle' | 'warning'

/** Why a resident is in the `warning` heartbeat state. */
export type OrgHeartbeatWarning = 'paused' | 'budget-exceeded' | 'budget-near'

/** L0 observe through L4 autonomous. */
export type OrgAutonomyLevel = 0 | 1 | 2 | 3 | 4

/** One role stored on a circle. */
export interface OrgRoleView {
  /** Role id. */
  readonly id: string
  /** Role name. */
  readonly name: string
  /** Role purpose. */
  readonly purpose: string
  /** Accountabilities shown in the role detail and editor. */
  readonly accountabilities?: readonly string[]
  /** Whether a member currently fills the role. */
  readonly filled: boolean
}

/** One open assignment shown as a member row. */
export interface OrgMemberView {
  /** `agent` opens the resident profile. `human` has no profile on this page. */
  readonly kind: 'agent' | 'human'
  /** Resident id or human principal id. */
  readonly id: string
  /** Display name when the Host can resolve it; otherwise the id. */
  readonly name: string
  /** Role this assignment fills. */
  readonly role: string
  /** Role id. */
  readonly roleId: string
  /** Whether this assignment fills the circle's coordinator role. */
  readonly coordinator: boolean
  /** Present for residents the viewer may read. */
  readonly heartbeat?: OrgHeartbeat
  /** Present exactly when `heartbeat` is `warning`. */
  readonly warning?: OrgHeartbeatWarning
  /** Epoch milliseconds of the most recent thread activity. */
  readonly lastActivityAt?: number
  /** Model spend recorded on the resident’s payer account for the current Host-local day. */
  readonly dailySpendUsd?: number
  /** The resident’s daily budget in USD, when configured. */
  readonly dailyBudgetUsd?: number
  /** Highest charter autonomy level across action categories. */
  readonly autonomyLevel?: OrgAutonomyLevel
}

/** One circle with its current members and roles. */
export interface OrgCircleView {
  /** Circle id. */
  readonly id: string
  /** Monotonic circle version used to detect concurrent edits. */
  readonly revision?: number
  /** Epoch milliseconds when the circle was archived. */
  readonly archivedAt?: number
  /** Circle name. */
  readonly name: string
  /** Circle purpose. */
  readonly purpose: string
  /** Responsibility labels. */
  readonly domains: readonly string[]
  /** Stable id of the parent in the visible chart. */
  readonly parentId?: string
  /** Parent circle name when the circle has a parent. */
  readonly parentName?: string
  /** Roles of the circle in insertion order. */
  readonly roles: readonly OrgRoleView[]
  /** Open assignments the viewer may see. */
  readonly members: readonly OrgMemberView[]
  /** Worst heartbeat among visible resident members; `idle` when none. */
  readonly heartbeat: OrgHeartbeat
  /** Highest autonomy among visible resident members. */
  readonly autonomyLevel?: OrgAutonomyLevel
}

/** Everything the organization chart shows for the signed-in member. */
export interface OrgChartView {
  /** Epoch milliseconds when the Host assembled the view. */
  readonly generatedAt: number
  /** Circles in registry insertion order. */
  readonly circles: readonly OrgCircleView[]
}

/** The fields an owner may submit to create a circle. */
export interface CreateOrgCircleRequest {
  /** Name shown in the chart. */
  readonly name: string
  /** The circle's purpose. */
  readonly purpose: string
  /** Distinct responsibility labels. */
  readonly domains: readonly string[]
  /** Parent's current circle id, absent for a root. */
  readonly parentId?: string
}

/** Identity of the stored circle. */
export interface CreatedOrgCircle {
  /** Newly assigned id. */
  readonly id: string
  /** Current revision on Hosts with persisted circle history. */
  readonly revision?: number
}

/** The fields an owner may submit to update an existing circle. */
export interface UpdateOrgCircleRequest {
  /** Circle id to update. */
  readonly circleId: string
  /** Revision displayed by the caller, when available. */
  readonly expectedRevision?: number
  /** Updated circle name. */
  readonly name?: string
  /** Updated circle purpose. */
  readonly purpose?: string
  /** Updated distinct responsibility labels. */
  readonly domains?: readonly string[]
  /** Updated parent circle id, or `null` to make it a root circle. */
  readonly parentId?: string | null
}

/** Lifecycle mutation with a required revision guard. */
export interface OrgCircleMutationRequest {
  readonly circleId: string
  readonly expectedRevision: number
}

/** Restore the editable fields of one retained version to the current circle. */
export interface RestoreOrgCircleRevisionRequest extends OrgCircleMutationRequest {
  readonly revision: number
}

/** Page request for recorded circle changes. */
export interface OrgCircleHistoryRequest {
  readonly circleId: string
  readonly beforeRevision?: number
}

/** Exact circle fields recorded for one revision. */
export interface OrgCircleRevisionView {
  readonly revision: number
  readonly name: string
  readonly purpose: string
  readonly domains: readonly string[]
  readonly parentId?: string
  readonly archivedAt?: number
}

/** One committed circle mutation. */
export interface OrgCircleHistoryEntry {
  readonly revision: number
  readonly action: 'created' | 'updated' | 'archived' | 'restored' | 'restored-revision'
  readonly at: number
  readonly actorName?: string
  readonly before?: OrgCircleRevisionView
  readonly after: OrgCircleRevisionView
}

/** Recorded mutations in reverse revision order with an exclusive cursor. */
export interface OrgCircleHistoryPage {
  readonly entries: readonly OrgCircleHistoryEntry[]
  readonly nextBeforeRevision?: number
}

/** The fields an owner may submit to create a role in a circle. */
export interface CreateOrgRoleRequest {
  /** Circle that owns the role. */
  readonly circleId: string
  /** Role display name. */
  readonly name: string
  /** Role purpose statement. */
  readonly purpose: string
  /** Distinct accountability statements. */
  readonly accountabilities: readonly string[]
  /** Optional workforce template reference. */
  readonly templateRef?: string
}

/** Fields of an existing role edited by the organization owner. */
export interface UpdateOrgRoleRequest extends Omit<CreateOrgRoleRequest, 'circleId' | 'templateRef'> {
  /** Role to update. */
  readonly roleId: string
}

/** Identity of the stored role. */
export interface CreatedOrgRole {
  /** Newly assigned role id. */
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
