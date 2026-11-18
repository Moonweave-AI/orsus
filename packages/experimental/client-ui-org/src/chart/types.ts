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
  /** Highest charter autonomy level across action categories. */
  readonly autonomyLevel?: OrgAutonomyLevel
}

/** One circle with its current members and roles. */
export interface OrgCircleView {
  /** Circle id. */
  readonly id: string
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
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The verified member cannot open this Host organization. */
    'org-chart/forbidden': {}
    /** The draft is incomplete or refers to an unavailable parent. */
    'org-chart/invalid-circle': {}
    /** The call lacked a verified Space member Peer. */
    'org-chart/unauthenticated': {
      readonly reason: string
    }
  }
}
