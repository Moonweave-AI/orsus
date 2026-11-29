/**
 * Host controller of the organization structure: teams, roles, and role assignments under the `orgChart` Remote
 * namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-org/chart/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-org'
import {
  CircleId, OrgAssignmentInvalid, OrgCircleChangeRefused, OrgCircleNotFound, OrgInvalid, OrgRoleNotFound, RoleId,
  type Assignment, type Circle, type MemberRef, type Role,
} from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { isActiveHumanSpaceMember, matchesOrganizationSpace, organizationAccessConfig, type OrganizationAccessConfig } from '../organization-access.ts'
import type {
  AssignOrgRoleRequest, CreatedOrgCircle, CreatedOrgRole, CreateOrgCircleRequest, CreateOrgRoleRequest,
  EndOrgAssignmentRequest, HandoffOrgAssignmentRequest, SetOrgCoordinatorRequest, OrgAssignmentCandidate,
  OrgAssignmentMemberRequest, OrgAssignmentView,
  OrgChartView, OrgCircleMutationRequest, OrgCircleView, OrgRoleHolder, OrgRoleView, UpdateOrgCircleRequest, UpdateOrgRoleRequest,
} from './types.ts'

/** Host services the controller reads. */
export const inject = ['org', 'residents', 'verifiedSpaceMember', 'spaceRegistry']

/** Name stored on a coordinator role the first time a team's coordinator is set. */
const COORDINATOR_ROLE_NAME = 'Coordinator'

/** Responsibility stored on a coordinator role the first time a team's coordinator is set. */
const COORDINATOR_ROLE_PURPOSE = 'Coordinates the team.'

/** Loader config validator. */
export const Config = organizationAccessConfig

/** Configuration accepted by the organization chart controller. */
export type OrgChartControllerConfig = OrganizationAccessConfig

/**
 * Remote controller serving the organization structure. Every call needs a verified Space member Peer.
 */
export class OrgChartController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated organization access configuration.
   */
  constructor(ctx: Context, private readonly config: OrgChartControllerConfig) {
    super(ctx, 'orgChart')
  }

  /**
   * Read teams, roles, and role holders for any active human member of the organization Space.
   * @param signal - cancels the call when the page unmounts.
   * @returns every team, with holders limited to members the viewer may read, and whether the viewer may edit.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getChart(signal: AbortSignal): Promise<OrgChartView> {
    signal.throwIfAborted()
    const viewer = this.authenticate(false)
    return {
      canEdit: this.ctx.org.isOwner(viewer.principalId),
      circles: this.ctx.org.circles(true).map(circle => this.circleView(circle, viewer)),
    }
  }

  /**
   * Commit a new circle while the same owner remains authorized.
   * @param input - name, responsibility and optional parent.
   * @param signal - cancels the queued write.
   * @returns the stored circle id.
   */
  @Remote
  async createCircle(input: CreateOrgCircleRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const name = input.name.trim()
    const responsibility = input.responsibility.trim()
    const parentId = input.parentId?.trim()
    if (name === '' || responsibility === '' || parentId === '') {
      throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    }
    try {
      const circle = await this.ctx.org.createCircle({
        name, purpose: responsibility, domains: [], ...(parentId === undefined ? {} : { parent: CircleId(parentId) }),
      }, this.authorizeWrite(member, signal), { actorId: member.principalId })
      return circleResult(circle)
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgCircleNotFound || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
      }
      throw error
    }
  }

  /**
   * Update an existing circle while the same owner remains authorized.
   * @param input - circle id and updated fields.
   * @param signal - cancels the queued write.
   * @returns the updated circle id.
   */
  @Remote
  async updateCircle(input: UpdateOrgCircleRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const circleId = input.circleId.trim()
    const name = input.name?.trim()
    const responsibility = input.responsibility?.trim()
    const parentId = input.parentId === null ? null : input.parentId?.trim()
    if (circleId.length === 0 || name === '' || responsibility === '' || parentId === ''
      || (input.expectedRevision !== undefined && !isRevision(input.expectedRevision))) {
      throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    }
    try {
      const circle = await this.ctx.org.updateCircle(CircleId(circleId), {
        ...(name === undefined ? {} : { name }),
        ...(responsibility === undefined ? {} : { purpose: responsibility }),
        ...(parentId === undefined ? {} : { parent: parentId === null ? null : CircleId(parentId) }),
      }, this.authorizeWrite(member, signal), { actorId: member.principalId, expectedRevision: input.expectedRevision })
      return circleResult(circle)
    } catch (error) {
      if (error instanceof OrgCircleChangeRefused) throw circleFailure(error)
      if (error instanceof OrgInvalid || error instanceof OrgCircleNotFound) {
        throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
      }
      throw error
    }
  }

  /**
   * Archive a circle after rechecking its current revision and dependents.
   * @param input - circle id and observed version.
   * @param signal - cancels the queued write.
   * @returns the archived circle's id and current revision.
   */
  @Remote
  async archiveCircle(input: OrgCircleMutationRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = checkedCircleMutation(input)
    try {
      const circle = await this.ctx.org.setCircleArchived(
        id, true, { actorId: member.principalId, expectedRevision: input.expectedRevision }, this.authorizeWrite(member, signal),
      )
      return circleResult(circle)
    } catch (error: unknown) {
      throw circleFailure(error)
    }
  }

  /**
   * Restore an archived circle whose parent is currently active.
   * @param input - circle id and observed version.
   * @param signal - cancels the queued write.
   * @returns the restored circle's id and current revision.
   */
  @Remote
  async restoreCircle(input: OrgCircleMutationRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = checkedCircleMutation(input)
    try {
      const circle = await this.ctx.org.setCircleArchived(
        id, false, { actorId: member.principalId, expectedRevision: input.expectedRevision }, this.authorizeWrite(member, signal),
      )
      return circleResult(circle)
    } catch (error: unknown) {
      throw circleFailure(error)
    }
  }

  /**
   * Commit a new role in an existing team as the organization owner.
   * @param input - team id, name and responsibility.
   * @param signal - cancels the queued write.
   * @returns the stored role id.
   */
  @Remote
  async createRole(input: CreateOrgRoleRequest, signal: AbortSignal): Promise<CreatedOrgRole> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const circleId = input.circleId.trim()
    const name = input.name.trim()
    const responsibility = input.responsibility.trim()
    if (circleId === '' || name === '' || responsibility === '') {
      throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
    }
    try {
      const role = await this.ctx.org.createRole(
        { circleId: CircleId(circleId), name, purpose: responsibility, accountabilities: [] },
        this.authorizeWrite(member, signal),
      )
      return { id: role.id }
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgCircleNotFound || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
      }
      throw error
    }
  }

  /**
   * Update a role's name and responsibility without changing its team, holder, or other stored fields.
   * @param input - role id and replacement fields.
   * @param signal - cancels the queued write.
   * @returns the updated role id.
   */
  @Remote
  async updateRole(input: UpdateOrgRoleRequest, signal: AbortSignal): Promise<CreatedOrgRole> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const roleId = input.roleId.trim()
    const name = input.name.trim()
    const responsibility = input.responsibility.trim()
    const existing = roleId === '' ? undefined : this.ctx.org.role(RoleId(roleId))
    if (existing === undefined || name === '' || responsibility === '') {
      throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
    }
    try {
      const role = await this.ctx.org.updateRole(
        existing.id, { name, purpose: responsibility, accountabilities: existing.accountabilities },
        this.authorizeWrite(member, signal),
      )
      return { id: role.id }
    } catch (error: unknown) {
      if (error instanceof OrgInvalid || error instanceof OrgRoleNotFound || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
      }
      throw error
    }
  }

  /**
   * List valid assignment candidates in the authenticated organization Space.
   * @param signal - cancels the picker request.
   * @returns active human members and visible residents.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async listAssignmentCandidates(signal: AbortSignal): Promise<readonly OrgAssignmentCandidate[]> {
    signal.throwIfAborted()
    const viewer = this.authenticate()
    const candidates: OrgAssignmentCandidate[] = []
    for (const member of this.ctx.spaceRegistry.listMembers(viewer.spaceId)) {
      const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
      if (principal !== undefined && this.isHumanMember(viewer, principal.id)) {
        candidates.push({ id: principal.id, kind: 'human', name: principal.displayName })
      }
    }
    for (const resident of this.ctx.residents.list()) {
      if (resident.state !== 'archived' && resident.charter.personaPage.spaceId === viewer.spaceId && this.canReadPersona(viewer, resident)) {
        candidates.push({ id: resident.id, kind: 'agent', name: resident.name })
      }
    }
    return candidates
  }

  /**
   * Assign a human or agent member to a role.
   * @param input - target role id and assignee reference.
   * @param signal - cancels the queued write.
   * @returns the opened assignment.
   */
  @Remote
  async assign(input: AssignOrgRoleRequest, signal: AbortSignal): Promise<OrgAssignmentView> {
    signal.throwIfAborted()
    const viewer = this.authenticate()
    const roleId = input.roleId.trim()
    const memberRef = this.assignmentMember(viewer, input.member)
    if (roleId.length === 0 || memberRef === undefined) {
      throw new RemoteError('org-chart/invalid-assignment', 'Invalid assignment fields.', {})
    }
    try {
      return toAssignmentView(await this.ctx.org.assign(RoleId(roleId), memberRef, this.authorizeWrite(viewer, signal, memberRef)))
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgRoleNotFound
        || error instanceof OrgAssignmentInvalid || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-assignment', 'Invalid assignment.', {})
      }
      throw error
    }
  }

  /**
   * End the current open assignment of a role, leaving it vacant.
   * @param input - target role id.
   * @param signal - cancels the queued write.
   * @returns the closed assignment.
   */
  @Remote
  async endAssignment(input: EndOrgAssignmentRequest, signal: AbortSignal): Promise<OrgAssignmentView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const roleId = input.roleId.trim()
    if (roleId.length === 0) {
      throw new RemoteError('org-chart/invalid-assignment', 'Invalid role id.', {})
    }
    try {
      return toAssignmentView(await this.ctx.org.endAssignment(RoleId(roleId), this.authorizeWrite(member, signal)))
    } catch (error) {
      if (error instanceof OrgRoleNotFound || error instanceof OrgAssignmentInvalid) {
        throw new RemoteError('org-chart/invalid-assignment', 'Assignment could not be ended.', {})
      }
      throw error
    }
  }

  /**
   * Transfer the current open assignment of a role to a successor member.
   * @param input - target role id and successor member.
   * @param signal - cancels the queued write.
   * @returns the successor assignment.
   */
  @Remote
  async handoffAssignment(input: HandoffOrgAssignmentRequest, signal: AbortSignal): Promise<OrgAssignmentView> {
    signal.throwIfAborted()
    const viewer = this.authenticate()
    const roleId = input.roleId.trim()
    const successor = this.assignmentMember(viewer, input.to)
    if (roleId.length === 0 || successor === undefined) {
      throw new RemoteError('org-chart/invalid-assignment', 'Invalid handoff fields.', {})
    }
    try {
      const current = openAssignment(this.ctx.org.assignments(RoleId(roleId)))
      if (current === undefined) {
        throw new RemoteError('org-chart/invalid-assignment', 'Role has no open assignment.', {})
      }
      return toAssignmentView(await this.ctx.org.handoffAssignment(current, successor, this.authorizeWrite(viewer, signal, successor)))
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgRoleNotFound
        || error instanceof OrgAssignmentInvalid || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-assignment', 'Assignment handoff failed.', {})
      }
      throw error
    }
  }

  /**
   * Set or clear the holder of a team's coordinator role, creating the role on first use.
   * @param input - team id and the new coordinator, absent to vacate the role.
   * @param signal - cancels the queued writes.
   * @returns the coordinator role id.
   */
  @Remote
  async setCoordinator(input: SetOrgCoordinatorRequest, signal: AbortSignal): Promise<CreatedOrgRole> {
    signal.throwIfAborted()
    const viewer = this.authenticate()
    const circle = this.ctx.org.circle(CircleId(input.circleId.trim()))
    const successor = input.member === undefined ? undefined : this.assignmentMember(viewer, input.member)
    if (circle === undefined || circle.archivedAt !== undefined || (input.member !== undefined && successor === undefined)) {
      throw new RemoteError('org-chart/invalid-assignment', 'Invalid coordinator fields.', {})
    }
    const roleId = circle.coordinatorRole
    const authorize = this.authorizeWrite(viewer, signal, successor)
    try {
      if (this.ctx.org.role(roleId) === undefined) {
        await this.ctx.org.createRole(
          { id: roleId, circleId: circle.id, name: COORDINATOR_ROLE_NAME, purpose: COORDINATOR_ROLE_PURPOSE, accountabilities: [] },
          authorize,
        )
      }
      const current = openAssignment(this.ctx.org.assignments(roleId))
      if (successor === undefined) {
        if (current !== undefined) await this.ctx.org.endAssignment(roleId, authorize)
      } else if (current === undefined) {
        await this.ctx.org.assign(roleId, successor, authorize)
      } else {
        await this.ctx.org.handoffAssignment(current, successor, authorize)
      }
      return { id: roleId }
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgRoleNotFound || error instanceof OrgAssignmentInvalid
        || error instanceof OrgCircleChangeRefused || error instanceof OrgCircleNotFound) {
        throw new RemoteError('org-chart/invalid-assignment', 'Coordinator could not be set.', {})
      }
      throw error
    }
  }

  private authorizeWrite(member: VerifiedSpaceMember, signal: AbortSignal, assignee?: MemberRef): () => void {
    return () => {
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
        throw unauthenticated('authenticated Space member peer changed')
      }
      if (assignee !== undefined && !this.canAssignMember(current, assignee)) {
        throw new RemoteError('org-chart/invalid-assignment', 'The proposed assignee is no longer eligible.', {})
      }
    }
  }

  private assignmentMember(viewer: VerifiedSpaceMember, input: OrgAssignmentMemberRequest): MemberRef | undefined {
    const member = toMemberRef(input)
    return member !== undefined && this.canAssignMember(viewer, member) ? member : undefined
  }

  private canAssignMember(viewer: VerifiedSpaceMember, member: MemberRef): boolean {
    if (member.kind === 'human') return this.isHumanMember(viewer, member.principal)
    const resident = this.ctx.residents.get(member.resident)
    return resident !== undefined && resident.state !== 'archived'
      && resident.charter.personaPage.spaceId === viewer.spaceId && this.canReadPersona(viewer, resident)
  }

  private isHumanMember(viewer: VerifiedSpaceMember, principalId: string): boolean {
    const principal = this.ctx.spaceRegistry.getPrincipal(principalId)
    return (principal?.kind === 'local-user' || principal?.kind === 'account')
      && this.ctx.spaceRegistry.listMembers(viewer.spaceId).some(row => row.principalId === principalId && row.status === 'active')
  }

  /**
   * @param requireOwner - whether the member must be the organization owner; reads pass `false`.
   * @returns the verified active human member of the organization Space.
   */
  private authenticate(requireOwner = true): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    if (!isActiveHumanSpaceMember(this.ctx.spaceRegistry, member)
      || !matchesOrganizationSpace(this.ctx, this.config, member) || (requireOwner && !this.ctx.org.isOwner(member.principalId))) {
      throw new RemoteError('org-chart/forbidden', 'Organization access is unavailable for this Space member.', {})
    }
    return member
  }

  private circleView(circle: Circle, viewer: VerifiedSpaceMember): OrgCircleView {
    return {
      id: circle.id,
      revision: circle.revision ?? 1,
      name: circle.name,
      responsibility: circle.purpose,
      ...(circle.parent === undefined ? {} : { parentId: circle.parent }),
      coordinatorRoleId: circle.coordinatorRole,
      ...(circle.archivedAt === undefined ? {} : { archivedAt: circle.archivedAt }),
      roles: this.ctx.org.roles(circle.id).map(role => this.roleView(role, viewer)),
    }
  }

  private roleView(role: Role, viewer: VerifiedSpaceMember): OrgRoleView {
    const open = openAssignment(this.ctx.org.assignments(role.id))
    const holder = open === undefined ? undefined : this.holderView(open.member, viewer)
    return {
      id: role.id, name: role.name, responsibility: role.purpose, filled: open !== undefined,
      ...(holder === undefined ? {} : { holder }),
    }
  }

  private holderView(member: MemberRef, viewer: VerifiedSpaceMember): OrgRoleHolder | undefined {
    if (!this.canAssignMember(viewer, member)) return undefined
    if (member.kind === 'human') {
      const principal = this.ctx.spaceRegistry.getPrincipal(member.principal)
      return { kind: 'human', id: member.principal, name: principal?.displayName ?? member.principal }
    }
    const resident = this.ctx.residents.get(member.resident)
    return resident === undefined ? undefined : { kind: 'agent', id: resident.id, name: resident.name }
  }

  private canReadPersona(member: VerifiedSpaceMember, resident: ResidentView): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, member.principalId, 'read')
      return true
    } catch (denied: unknown) {
      // A denied or missing persona page hides the resident, exactly as Home does.
      if (denied instanceof Error && denied.name === 'SpaceStateError') return false
      throw denied
    }
  }
}

function isRevision(revision: number): boolean {
  return Number.isSafeInteger(revision) && revision >= 1
}

function checkedCircleMutation(input: OrgCircleMutationRequest): CircleId {
  const id = input.circleId.trim()
  if (id === '' || !isRevision(input.expectedRevision)) {
    throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
  }
  return CircleId(id)
}

function circleResult(circle: Circle): CreatedOrgCircle {
  return { id: circle.id, ...(circle.revision === undefined ? {} : { revision: circle.revision }) }
}

function circleFailure(error: unknown): unknown {
  const reason = error instanceof OrgCircleChangeRefused ? error.reason
    : error instanceof OrgCircleNotFound ? 'not-found' : undefined
  return reason === undefined ? error : new RemoteError('org-chart/circle-change-refused', 'The circle change was refused.', { reason })
}

function openAssignment(rows: readonly Assignment[]): Assignment | undefined {
  return rows.find(row => row.until === undefined)
}

function toMemberRef(member: OrgAssignmentMemberRequest): MemberRef | undefined {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
  if (typeof member !== 'object' || member === null || typeof member.id !== 'string'
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    || (member.kind !== 'agent' && member.kind !== 'human')) return undefined
  const id = member.id.trim()
  if (id.length === 0) return undefined
  return member.kind === 'agent'
    ? { kind: 'agent', resident: ResidentId(id) }
    : { kind: 'human', principal: id }
}

function toAssignmentView(assignment: Assignment): OrgAssignmentView {
  return {
    roleId: assignment.roleId,
    memberKind: assignment.member.kind,
    memberId: assignment.member.kind === 'agent' ? assignment.member.resident : assignment.member.principal,
    since: assignment.since,
    ...(assignment.until === undefined ? {} : { until: assignment.until }),
  }
}

function unauthenticated(reason: string): RemoteError<'org-chart/unauthenticated'> {
  return new RemoteError('org-chart/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

export default OrgChartController
