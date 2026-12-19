/**
 * Organization registry records: circles, roles, assignments, and integrative decisions.
 * @module @moonweaveai/orsus-experimental-org/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'

export type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'

/** Identifies one circle. */
export type CircleId = Branded<'CircleId'>

/**
 * Brand a circle id.
 * @param value - id minted by the registry or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function CircleId(value: string): CircleId {
  return value as CircleId
}

/** Identifies one role. */
export type RoleId = Branded<'RoleId'>

/**
 * Brand a role id.
 * @param value - id minted by the registry or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function RoleId(value: string): RoleId {
  return value as RoleId
}

/** Identifies one integrative decision record. */
export type DecisionRecordId = Branded<'DecisionRecordId'>

/**
 * Brand a decision record id.
 * @param value - id minted by the registry or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function DecisionRecordId(value: string): DecisionRecordId {
  return value as DecisionRecordId
}

/** Identifies one role assignment seat, distinct from role, circle, resident, Space, and org ids. */
export type SeatId = Branded<'SeatId'>

/**
 * Brand a seat id.
 * @param value - canonical seat identifier.
 * @returns the same string with its compile-time brand.
 */
export function SeatId(value: string): SeatId {
  return value as SeatId
}

/**
 * Derive the stable typed seat identity of one assignment period.
 * @param assignment - assignment whose seat period is addressed.
 * @returns branded {@link SeatId} distinguishing this tenure from the role id and holder id.
 */
export function seatIdOf(assignment: Pick<Assignment, 'roleId' | 'since'>): SeatId {
  return SeatId(`${assignment.roleId}@${assignment.since}`)
}

/** A circle: purpose, responsibility domains, optional parent, and its coordinator role. */
export interface Circle {
  readonly id: CircleId
  /** Space id owning this circle; absent on legacy unscoped records. */
  readonly spaceId?: string | undefined
  readonly name: string
  readonly purpose: string
  /** Responsibility labels for the circle, such as product or operations. */
  readonly domains: readonly string[]
  readonly parent?: CircleId | undefined
  /** Role id minted with the circle. The role row is stored separately. */
  readonly coordinatorRole: RoleId
  /** Monotonic revision. Legacy records start at revision 1. */
  readonly revision?: number | undefined
  /** Epoch milliseconds when this circle was archived, when archived. */
  readonly archivedAt?: number | undefined
}

/** Versioned circle mutation receipt, committed with the circle. */
export interface CircleHistoryEntry {
  readonly revision: number
  readonly action: 'created' | 'updated' | 'archived' | 'restored' | 'restored-revision'
  readonly at: number
  readonly actorId?: string | undefined
  readonly before?: Circle | undefined
  readonly after: Circle
}

/** Current actor and optional revision guard for a circle edit. */
export interface CircleWriteOptions {
  readonly actorId?: string | undefined
  readonly expectedRevision?: number | undefined
}

/** Fields the caller supplies when creating a circle. The registry mints `id` and `coordinatorRole`. */
export interface NewCircle {
  /** Space id owning this circle; defaults to the active organization Space when omitted. */
  readonly spaceId?: string | undefined
  readonly name: string
  readonly purpose: string
  /** Responsibility labels. Blank and repeated labels are rejected. */
  readonly domains: readonly string[]
  /** Parent circle. Absent for a root circle. The parent must already exist. */
  readonly parent?: CircleId | undefined
}

/** Partial update applied to an existing circle. Pass `parent: null` to promote a circle to root. */
export interface CirclePatch {
  readonly name?: string | undefined
  readonly purpose?: string | undefined
  readonly domains?: readonly string[] | undefined
  readonly parent?: CircleId | null | undefined
}

/** A role inside one circle. `templateRef` names a workforce template when one is assigned. */
export interface Role {
  readonly id: RoleId
  readonly circleId: CircleId
  /** Space id inherited from the owning circle; absent on legacy unscoped records. */
  readonly spaceId?: string | undefined
  readonly name: string
  readonly purpose: string
  readonly accountabilities: readonly string[]
  readonly templateRef?: string | undefined
  /** Epoch milliseconds when the role was deleted. A deleted role keeps its assignment history and is hidden from reads. */
  readonly deletedAt?: number | undefined
}

/** Fields the caller supplies when creating a role. Pass `id` to fill the circle's minted coordinator role. */
export interface NewRole {
  /** Stored id. Omit it to mint a new role id. */
  readonly id?: RoleId | undefined
  readonly circleId: CircleId
  readonly name: string
  readonly purpose: string
  readonly accountabilities: readonly string[]
  readonly templateRef?: string | undefined
}

/** One period during which a member fills a role. `until` is absent while the assignment is open. */
export interface Assignment {
  readonly roleId: RoleId
  readonly member: MemberRef
  /** Epoch milliseconds when the assignment started. */
  readonly since: number
  /** Epoch milliseconds when the assignment ended. Absent while it is open. */
  readonly until?: number | undefined
}

/** Every integrative round kind. */
export const DECISION_ROUND_KINDS = ['clarify', 'react', 'amend', 'object'] as const

/** Clarifying questions, reactions, amendment, or objections. */
export type DecisionRoundKind = (typeof DECISION_ROUND_KINDS)[number]

/** One statement in a decision round. `resolved` is stored only on objection entries. */
export interface DecisionEntry {
  readonly member: MemberRef
  readonly text: string
  /**
   * Objection rounds only. `true` withdraws the objection.
   * Omitted or `false` leaves the objection standing.
   */
  readonly resolved?: boolean | undefined
}

/** One recorded round. */
export interface DecisionRound {
  readonly kind: DecisionRoundKind
  readonly entries: readonly DecisionEntry[]
  /** Epoch milliseconds when the round was recorded. */
  readonly at: number
}

/** Every stored decision outcome. */
export const DECISION_OUTCOMES = ['open', 'accepted', 'rejected', 'escalated'] as const

/** `open` accepts rounds. `accepted` and `rejected` are final. `escalated` is with the owner. */
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number]

/** Outcomes {@link OrgService.resolve} can record. Escalation is not one of them. */
export const DECISION_RESOLUTIONS = ['accepted', 'rejected'] as const

/** A caller's choice when closing an open decision that has not been escalated. */
export type DecisionResolution = (typeof DECISION_RESOLUTIONS)[number]

/** One integrative decision across one or more circles. */
export interface DecisionRecord {
  readonly id: DecisionRecordId
  readonly circleIds: readonly CircleId[]
  readonly proposal: string
  readonly rounds: readonly DecisionRound[]
  readonly outcome: DecisionOutcome
  /** The human owner, set when two unresolved objection rounds have been delivered to the inbox. */
  readonly escalatedTo?: MemberRef | undefined
}

/** Fields the caller supplies when opening a decision. */
export interface NewDecision {
  /** At least one existing circle. Repeated ids are rejected. */
  readonly circleIds: readonly CircleId[]
  readonly proposal: string
}

/** One post-commit organization change event allowing schedulers and directories to invalidate caches immediately. */
export type OrgChange =
  | { readonly kind: 'circle-created' | 'circle-updated' | 'circle-archived' | 'circle-restored' | 'circle-restored-revision'; readonly circle: Circle }
  | { readonly kind: 'role-created' | 'role-updated' | 'role-deleted' | 'role-restored' | 'role-moved'; readonly role: Role }
  | { readonly kind: 'assignment-opened'; readonly assignment: Assignment }
  | { readonly kind: 'assignment-handed-off'; readonly previous: Assignment; readonly assignment: Assignment }
  | { readonly kind: 'assignment-ended'; readonly assignment: Assignment }

/** Receives committed {@link OrgChange} events. */
export type OrgChangeListener = (change: OrgChange) => void

/**
 * Organization registry. The provider stores each record kind in its own domain.
 * Consumers create circles, roles, and assignments, and run integrative decisions.
 */
export interface OrgService {
  /**
   * Subscribe to post-commit circle, role, and assignment changes for immediate dispatch or permission invalidation.
   * @param listener - callback invoked after each committed mutation.
   * @returns disposer removing the listener.
   * @throws OrgClosed when the registry is shutting down.
   */
  onChange(listener: OrgChangeListener): () => void

  /**
   * Match the exact human principal configured as organization owner.
   * @param principal - verified human principal.
   * @returns whether this principal owns the organization.
   */
  isOwner(principal: string): boolean

  /**
   * Store a circle and mint its coordinator role id. The role row is not written here.
   * @param input - name, purpose, responsibility labels, and optional parent.
   * @param authorize - optional guard that runs inside the transaction before writing.
   * @param options - optional actor to retain in history.
   * @returns the stored circle.
   * @throws OrgInvalid when a required field is blank or a label is blank or repeated.
   * @throws OrgCircleNotFound when `parent` does not name a circle.
   * @throws OrgClosed when the registry is shutting down.
   */
  createCircle(input: NewCircle, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle>

  /**
   * Update an existing circle's name, purpose, domains, or parent.
   * @param id - circle to update.
   * @param patch - fields to update; pass `parent: null` to clear the parent.
   * @param authorize - optional authorization check run inside the serialized transaction.
   * @param options - expected current revision and actor to retain in history.
   * @returns the updated circle.
   * @throws OrgCircleNotFound when `id` or a specified parent does not exist.
   * @throws OrgInvalid when any supplied field is invalid or reparenting would create a cycle.
   * @throws OrgClosed when the registry is shutting down.
   */
  updateCircle(id: CircleId, patch: CirclePatch, authorize?: () => void, options?: CircleWriteOptions): Promise<Circle>

  /**
   * Archive an empty leaf or restore a circle whose parent is active.
   * @param id - circle to change.
   * @param archived - whether to set the archive timestamp.
   * @param options - expected revision and actor to retain in history.
   * @param authorize - live guard evaluated in the write transaction.
   * @returns the stored circle.
   * @throws OrgCircleChangeRefused when the revision or lifecycle precondition has changed.
   */
  setCircleArchived(id: CircleId, archived: boolean, options: CircleWriteOptions, authorize?: () => void): Promise<Circle>

  /**
   * Restore descriptive fields and parent from a retained revision without restoring its lifecycle.
   * @param id - circle to change.
   * @param revision - retained historical revision to use.
   * @param options - expected current revision and actor to retain in history.
   * @param authorize - live guard evaluated in the write transaction.
   * @returns the stored circle at its current or next revision.
   */
  restoreCircleRevision(id: CircleId, revision: number, options: CircleWriteOptions, authorize?: () => void): Promise<Circle>

  /**
   * Read exact circle changes in descending revision order.
   * @param id - active or archived circle.
   * @param limit - maximum entries to return.
   * @param beforeRevision - optional exclusive revision cursor.
   * @returns the retained page of changes.
   */
  circleHistory(id: CircleId, limit: number, beforeRevision?: number): readonly CircleHistoryEntry[]

  /**
   * Read one circle.
   * @param id - circle to read.
   * @param includeArchived - whether to include an archived circle.
   * @param spaceId - optional Space filter; defaults to the active organization Space when available.
   * @returns the circle, or `undefined` when none has that id.
   * @throws OrgClosed when the registry is shutting down.
   */
  circle(id: CircleId, includeArchived?: boolean, spaceId?: string): Circle | undefined

  /**
   * Read circles in insertion order.
   * @param includeArchived - whether to include archived circles.
   * @param spaceId - optional Space filter; defaults to the active organization Space when available.
   * @returns the stored circles.
   * @throws OrgClosed when the registry is shutting down.
   */
  circles(includeArchived?: boolean, spaceId?: string): readonly Circle[]

  /**
   * Store a role in an existing circle.
   * @param input - circle, name, purpose, accountabilities, and optional id and template.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the stored role.
   * @throws OrgCircleNotFound when the circle does not exist.
   * @throws OrgInvalid when a required field or template is blank, or an accountability is blank or repeated.
   * @throws OrgRoleExists when `id` is already stored.
   * @throws OrgClosed when the registry is shutting down.
   */
  createRole(input: NewRole, authorize?: () => void): Promise<Role>

  /** Update a role in its original circle.
   * @param id - Role identity.
   * @param patch - Revised name, purpose and responsibilities.
   * @param authorize - Verify current editing authority at commit.
   * @returns The stored role.
   */
  updateRole(id: RoleId, patch: Pick<Role, 'name' | 'purpose' | 'accountabilities'>, authorize?: () => void): Promise<Role>

  /**
   * Mark a role deleted. Its assignment history stays readable through {@link OrgService.assignments}.
   * @param id - role to delete.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the stored tombstoned role.
   * @throws OrgRoleNotFound when no live role has the id.
   * @throws OrgInvalid when the role is the coordinator role of its circle.
   * @throws OrgAssignmentInvalid when a member still fills the role.
   * @throws OrgClosed when the registry is shutting down.
   */
  deleteRole(id: RoleId, authorize?: () => void): Promise<Role>

  /**
   * Bring a deleted role back.
   * @param id - deleted role.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the live role.
   * @throws OrgRoleNotFound when no deleted role has the id.
   * @throws OrgCircleChangeRefused with `parent-unavailable` when the role's circle is archived.
   * @throws OrgClosed when the registry is shutting down.
   */
  restoreRole(id: RoleId, authorize?: () => void): Promise<Role>

  /**
   * Move a role to another circle. Open and past assignments move with it.
   * @param id - role to move.
   * @param circleId - destination circle.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the moved role.
   * @throws OrgRoleNotFound when no live role has the id.
   * @throws OrgInvalid when the role is the coordinator role of its circle.
   * @throws OrgCircleNotFound when the destination does not exist.
   * @throws OrgCircleChangeRefused with `parent-unavailable` when the destination is archived.
   * @throws OrgClosed when the registry is shutting down.
   */
  moveRole(id: RoleId, circleId: CircleId, authorize?: () => void): Promise<Role>

  /**
   * Read one role.
   * @param id - role to read.
   * @param includeDeleted - whether to return a deleted role.
   * @param spaceId - optional Space filter; defaults to the active organization Space when available.
   * @returns the role, or `undefined` when none has that id.
   * @throws OrgClosed when the registry is shutting down.
   */
  role(id: RoleId, includeDeleted?: boolean, spaceId?: string): Role | undefined

  /**
   * Read the roles of one circle in insertion order.
   * @param circleId - circle whose roles to read.
   * @param includeDeleted - whether to include deleted roles.
   * @param spaceId - optional Space filter; defaults to the active organization Space when available.
   * @returns the circle's roles.
   * @throws OrgCircleNotFound when the circle does not exist.
   * @throws OrgClosed when the registry is shutting down.
   */
  roles(circleId: CircleId, includeDeleted?: boolean, spaceId?: string): readonly Role[]

  /**
   * Open an assignment, closing any open assignment of the same role in the same write.
   * @param roleId - role to fill.
   * @param member - member who fills it.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the open assignment.
   * @throws OrgRoleNotFound when the role does not exist.
   * @throws OrgInvalid when the member is incomplete.
   * @throws OrgAssignmentInvalid when the clock has not moved past the current open assignment.
   * @throws OrgClosed when the registry is shutting down.
   */
  assign(roleId: RoleId, member: MemberRef, authorize?: () => void): Promise<Assignment>

  /**
   * Transfer one seat only while its original assignment is still current.
   * A durable receipt returns the original result on replay, even after later seat changes.
   * A concurrent change before the first successful transfer, even away and back to the expected member, rejects without writing.
   * @param expected - exact open assignment that was approved for handoff.
   * @param member - successor of the assignment.
   * @param authorize - recheck admission inside the write transaction.
   * @returns successor assignment, with the previous assignment closed atomically.
   * @throws OrgAssignmentInvalid when the expected assignment is stale or the clock has not advanced.
   */
  handoffAssignment(expected: Assignment, member: MemberRef, authorize?: () => void): Promise<Assignment>

  /**
   * Assign a vacant role atomically, leaving an incumbent unchanged on failure.
   * @param roleId - role to fill.
   * @param member - member to seat.
   * @returns the opened assignment.
   * @throws OrgAssignmentInvalid when the role is occupied.
   * @throws OrgRoleNotFound when the role does not exist.
   * @throws OrgClosed when the registry is shutting down.
   */
  assignVacant(roleId: RoleId, member: MemberRef): Promise<Assignment>

  /**
   * Set `until` on the role's open assignment.
   * @param roleId - role to vacate.
   * @param authorize - recheck admission inside the write transaction.
   * @returns the assignment that was closed.
   * @throws OrgRoleNotFound when the role does not exist.
   * @throws OrgAssignmentInvalid when the role has no open assignment, or the clock has not moved past it.
   * @throws OrgClosed when the registry is shutting down.
   */
  endAssignment(roleId: RoleId, authorize?: () => void): Promise<Assignment>

  /**
   * Read every assignment of one role, oldest first.
   * @param roleId - role whose assignments to read.
   * @returns the role's assignments.
   * @throws OrgRoleNotFound when the role does not exist.
   * @throws OrgClosed when the registry is shutting down.
   */
  assignments(roleId: RoleId): readonly Assignment[]

  /**
   * Read the member who currently fills the circle's coordinator role.
   * @param circleId - circle whose coordinator to resolve.
   * @returns the member on the open assignment.
   * @throws OrgCircleNotFound when the circle does not exist.
   * @throws OrgRoleNotFound when the coordinator role row does not exist.
   * @throws OrgCoordinatorMismatch when that role belongs to another circle.
   * @throws OrgCoordinatorUnassigned when the role has no open assignment.
   * @throws OrgClosed when the registry is shutting down.
   */
  coordinatorOf(circleId: CircleId): MemberRef

  /**
   * Open an integrative decision for one or more circles.
   * @param input - circles and the proposal text.
   * @returns the open decision.
   * @throws OrgInvalid when the proposal is blank, no circle is named, or a circle id is repeated.
   * @throws OrgCircleNotFound when a named circle does not exist.
   * @throws OrgClosed when the registry is shutting down.
   */
  openDecision(input: NewDecision): Promise<DecisionRecord>

  /**
   * Append a round. The second unresolved objection round is delivered to the owner's inbox.
   * A later call while delivery is still outstanding retries delivery and does not append.
   * @param id - decision to extend.
   * @param kind - clarifying questions, reactions, amendment, or objections.
   * @param entries - statements in the round. An empty objection round records consent.
   * @returns the decision after the round or after a retried escalation.
   * @throws OrgDecisionNotFound when no decision has that id.
   * @throws OrgDecisionNotOpen when the decision is accepted, rejected, or already escalated.
   * @throws OrgInvalid when the round or an entry violates the round rules.
   * @throws OrgEscalationUndelivered when the inbox does not accept the escalation. The round stays stored.
   * @throws OrgClosed when the registry is shutting down.
   */
  addRound(id: DecisionRecordId, kind: DecisionRoundKind, entries: readonly DecisionEntry[]): Promise<DecisionRecord>

  /**
   * Record acceptance or rejection of an open decision that has not reached escalation.
   * Acceptance requires zero unresolved objection rounds. Rejection is refused once escalation is due.
   * @param id - decision to close.
   * @param outcome - `accepted` or `rejected`.
   * @returns the closed decision.
   * @throws OrgDecisionNotFound when no decision has that id.
   * @throws OrgDecisionNotOpen when the decision is no longer open.
   * @throws OrgObjectionsOutstanding when acceptance still has a standing objection, or rejection is called after escalation is due.
   * @throws OrgInvalid when `outcome` is not a resolution.
   * @throws OrgClosed when the registry is shutting down.
   */
  resolve(id: DecisionRecordId, outcome: DecisionResolution): Promise<DecisionRecord>

  /**
   * Read one decision.
   * @param id - decision to read.
   * @returns the decision, or `undefined` when none has that id.
   * @throws OrgClosed when the registry is shutting down.
   */
  decision(id: DecisionRecordId): DecisionRecord | undefined
}

/** Inbox operations the registry uses to escalate a decision. Tests can substitute this surface. */
export type OrgInbox = Pick<HumanInboxService, 'post'>
