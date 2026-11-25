/**
 * Host controller of the organization chart: assembles circles, open assignments, heartbeat, and autonomy under the
 * `orgChart` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-org/chart/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-org'
import {
  CircleId, OrgAssignmentInvalid, OrgCircleChangeRefused, OrgCircleNotFound, OrgInvalid, OrgRoleNotFound, RoleId,
  type Assignment, type Circle, type MemberRef, type Role,
} from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { dailySpend } from '../daily-spend.ts'
import { isActiveHumanSpaceMember, matchesOrganizationSpace, organizationAccessConfig, type OrganizationAccessConfig } from '../organization-access.ts'
import { peakAutonomy, worseHeartbeat } from './status.ts'
import type {
  AssignOrgRoleRequest, CreatedOrgCircle, CreatedOrgRole, CreateOrgCircleRequest, CreateOrgRoleRequest,
  EndOrgAssignmentRequest, HandoffOrgAssignmentRequest, OrgAssignmentCandidate, OrgAssignmentMemberRequest, OrgAssignmentView,
  OrgAutonomyLevel, OrgChartView, OrgCircleHistoryPage, OrgCircleHistoryRequest, OrgCircleMutationRequest, OrgCircleRevisionView,
  OrgCircleView, OrgHeartbeat, OrgHeartbeatWarning, OrgMemberView, OrgRoleView, RestoreOrgCircleRevisionRequest,
  UpdateOrgCircleRequest, UpdateOrgRoleRequest,
} from './types.ts'

/** Tunables of the organization-chart data, set under `orgChart` in the plugin configuration. */
export interface OrgChartConfig {
  /** Most duty ledger records checked per resident when a payer account is unavailable. */
  ledgerReadLimit: number
  /** Percent of the daily cost limit at which a resident gets the `budget-near` warning. */
  budgetNearPercent: number
}

/** Plugin configuration after defaults are applied. */
export interface OrgChartControllerConfig extends OrganizationAccessConfig {
  /** Organization-chart data tunables. */
  readonly orgChart: OrgChartConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface OrgChartControllerConfigInput extends OrganizationAccessConfig {
  readonly orgChart?: {
    readonly ledgerReadLimit?: number | null
    readonly budgetNearPercent?: number | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.intersect([organizationAccessConfig, z.object({
  orgChart: z.object({
    ledgerReadLimit: z.number().step(1).min(1).default(1000),
    budgetNearPercent: z.number().step(1).min(1).max(100).default(90),
  }).default({}),
})])

/** Host services the controller reads. */
export const inject = ['org', 'residents', 'duties', 'agents', 'verifiedSpaceMember', 'spaceRegistry']

/**
 * Remote controller serving the organization chart. Every call needs a verified Space member Peer.
 */
export class OrgChartController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated chart tunables.
   */
  constructor(ctx: Context, private readonly config: OrgChartControllerConfig) {
    super(ctx, 'orgChart')
  }

  /**
   * Assemble the organization chart for the calling member.
   * @param signal - cancels the call when the page unmounts.
   * @returns circles with members, roles, heartbeat, and autonomy.
   */
  @Remote
  async getChart(signal: AbortSignal): Promise<OrgChartView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const now = new Date()
    const dayStart = new Date(now)
    dayStart.setHours(0, 0, 0, 0)
    const circles: OrgCircleView[] = []
    for (const circle of this.ctx.org.circles(true)) {
      signal.throwIfAborted()
      circles.push(await this.circleView(circle, member, dayStart))
    }
    signal.throwIfAborted()
    const current = this.authenticate()
    if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
      throw unauthenticated('authenticated Space member peer changed')
    }
    return {
      generatedAt: now.getTime(),
      circles: circles.flatMap(row => this.refreshCircleAccess(row, current)),
    }
  }

  /**
   * Commit a new circle while the same owner remains authorized.
   * @param input - title, purpose, responsibilities and optional parent.
   * @param signal - cancels the queued write.
   * @returns the stored circle id.
   */
  @Remote
  async createCircle(input: CreateOrgCircleRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const name = input.name.trim()
    const purpose = input.purpose.trim()
    const domains = input.domains.map(domain => domain.trim())
    const parentId = input.parentId?.trim()
    if (name.length === 0 || purpose.length === 0 || parentId === ''
      || domains.some(domain => domain.length === 0) || new Set(domains).size !== domains.length) {
      throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    }
    try {
      const circle = await this.ctx.org.createCircle({
        name, purpose, domains, ...(parentId === undefined ? {} : { parent: CircleId(parentId) }),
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
    const purpose = input.purpose?.trim()
    const domains = input.domains?.map(domain => domain.trim())
    const parentId = input.parentId === null ? null : input.parentId?.trim()
    if (circleId.length === 0 || name === '' || purpose === '' || parentId === ''
      || (input.expectedRevision !== undefined && !isRevision(input.expectedRevision))
      || (domains !== undefined && (domains.some(domain => domain.length === 0) || new Set(domains).size !== domains.length))) {
      throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    }
    try {
      const circle = await this.ctx.org.updateCircle(CircleId(circleId), {
        ...(name === undefined ? {} : { name }),
        ...(purpose === undefined ? {} : { purpose }),
        ...(domains === undefined ? {} : { domains }),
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
   * Read exact recorded circle revisions for the current organization owner.
   * @param input - circle id and optional exclusive revision cursor.
   * @param signal - cancels the read.
   * @returns a bounded page, newest first.
   */
  @Remote
  async circleHistory(input: OrgCircleHistoryRequest, signal: AbortSignal): Promise<OrgCircleHistoryPage> {
    signal.throwIfAborted()
    this.authenticate()
    const id = input.circleId.trim()
    if (id === '' || (input.beforeRevision !== undefined && !isRevision(input.beforeRevision))) {
      throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    }
    try {
      const read = this.ctx.org.circleHistory(CircleId(id), CIRCLE_HISTORY_PAGE_SIZE + 1, input.beforeRevision)
      const entries = read.slice(0, CIRCLE_HISTORY_PAGE_SIZE).map((row) => {
        const actorName = row.actorId === undefined ? undefined : this.ctx.spaceRegistry.getPrincipal(row.actorId)?.displayName
        return {
          revision: row.revision, action: row.action, at: row.at, after: circleRevision(row.after),
          ...(row.before === undefined ? {} : { before: circleRevision(row.before) }),
          ...(actorName === undefined ? {} : { actorName }),
        }
      })
      const nextBeforeRevision = read.length > CIRCLE_HISTORY_PAGE_SIZE ? entries.at(-1)?.revision : undefined
      return { entries, ...(nextBeforeRevision === undefined ? {} : { nextBeforeRevision }) }
    } catch (error: unknown) {
      throw circleFailure(error)
    }
  }

  /**
   * Restore the editable fields of an exact history revision as a new mutation.
   * @param input - circle, current displayed revision, and source revision.
   * @param signal - cancels the queued write.
   * @returns the updated circle's id and current revision.
   */
  @Remote
  async restoreCircleRevision(input: RestoreOrgCircleRevisionRequest, signal: AbortSignal): Promise<CreatedOrgCircle> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = checkedCircleMutation(input)
    if (!isRevision(input.revision)) throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
    try {
      const circle = await this.ctx.org.restoreCircleRevision(id, input.revision,
        { actorId: member.principalId, expectedRevision: input.expectedRevision }, this.authorizeWrite(member, signal))
      return circleResult(circle)
    } catch (error: unknown) {
      throw circleFailure(error)
    }
  }

  /**
   * Commit a new role in an existing circle as the organization owner.
   * @param input - circle id, name, purpose, accountabilities and optional template reference.
   * @param signal - cancels the queued write.
   * @returns the stored role id.
   */
  @Remote
  async createRole(input: CreateOrgRoleRequest, signal: AbortSignal): Promise<CreatedOrgRole> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const circleId = input.circleId.trim()
    const name = input.name.trim()
    const purpose = input.purpose.trim()
    const accountabilities = input.accountabilities.map(item => item.trim())
    const templateRef = input.templateRef?.trim()
    if (circleId.length === 0 || name.length === 0 || purpose.length === 0 || templateRef === ''
      || accountabilities.some(item => item.length === 0) || new Set(accountabilities).size !== accountabilities.length) {
      throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
    }
    try {
      const role = await this.ctx.org.createRole({
        circleId: CircleId(circleId),
        name,
        purpose,
        accountabilities,
        ...(templateRef === undefined ? {} : { templateRef }),
      }, this.authorizeWrite(member, signal))
      return { id: role.id }
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgCircleNotFound || error instanceof OrgCircleChangeRefused) {
        throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
      }
      throw error
    }
  }

  /**
   * Update a role's description without changing its identity or assignment.
   * @param input - role id and replacement fields.
   * @param signal - cancels the queued write.
   * @returns the updated role id.
   */
  @Remote
  async updateRole(input: UpdateOrgRoleRequest, signal: AbortSignal): Promise<CreatedOrgRole> {
    signal.throwIfAborted()
    const member = this.authenticate()
    if (typeof input.roleId !== 'string' || typeof input.name !== 'string' || typeof input.purpose !== 'string'
      || !Array.isArray(input.accountabilities) || input.accountabilities.some(item => typeof item !== 'string')) {
      throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
    }
    const roleId = input.roleId.trim()
    const name = input.name.trim()
    const purpose = input.purpose.trim()
    const accountabilities = input.accountabilities.map(item => item.trim())
    if (roleId === '' || name === '' || purpose === '' || accountabilities.includes('')
      || new Set(accountabilities).size !== accountabilities.length) {
      throw new RemoteError('org-chart/invalid-role', 'Invalid role fields.', {})
    }
    try {
      const role = await this.ctx.org.updateRole(RoleId(roleId), { name, purpose, accountabilities }, this.authorizeWrite(member, signal))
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
  async listAssignmentCandidates(signal: AbortSignal): Promise<readonly OrgAssignmentCandidate[]> {
    signal.throwIfAborted()
    const viewer = this.authenticate()
    const candidates: OrgAssignmentCandidate[] = []
    for (const member of this.ctx.spaceRegistry.listMembers(viewer.spaceId)) {
      if (!this.isHumanMember(viewer, member.principalId)) continue
      const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
      if (principal !== undefined) candidates.push({ id: principal.id, kind: 'human', name: principal.displayName })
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

  private refreshCircleAccess(row: OrgCircleView, viewer: VerifiedSpaceMember): OrgCircleView[] {
    const circle = this.ctx.org.circle(CircleId(row.id), true)
    if (circle === undefined) return []
    const parent = circle.parent === undefined ? undefined : this.ctx.org.circle(circle.parent, true)
    const roles = this.ctx.org.roles(circle.id)
    const assignments = new Map<string, Assignment | undefined>(roles.map(
      role => [role.id, openAssignment(this.ctx.org.assignments(role.id))],
    ))
    const members = row.members.filter((member) => {
      const assignment = assignments.get(member.roleId)?.member
      if (member.kind === 'human') {
        return assignment?.kind === 'human' && assignment.principal === member.id && this.isHumanMember(viewer, member.id)
      }
      if (assignment?.kind !== 'agent' || assignment.resident !== member.id) return false
      const resident = this.ctx.residents.get(assignment.resident)
      return resident !== undefined && resident.state !== 'archived' && resident.charter.personaPage.spaceId === viewer.spaceId
        && this.canReadPersona(viewer, resident)
    })
    const heartbeat = members.reduce<OrgHeartbeat>((worst, member) => worseHeartbeat(worst, member.heartbeat ?? 'idle'), 'idle')
    const levels = members.flatMap(member => member.autonomyLevel === undefined ? [] : [member.autonomyLevel])
    const {
      autonomyLevel: _previousLevel, parentName: _previousParent, parentId: _previousParentId, archivedAt: _archivedAt, ...visible
    } = row
    return [{
      ...visible, ...circleRevision(circle), members, heartbeat,
      roles: row.roles.map(role => ({ ...role, filled: assignments.get(role.id) !== undefined })),
      ...levels.length === 0 ? {} : { autonomyLevel: Math.max(...levels) as OrgAutonomyLevel },
      ...parent === undefined ? {} : { parentId: parent.id, parentName: parent.name },
    }]
  }

  private isHumanMember(viewer: VerifiedSpaceMember, principalId: string): boolean {
    const principal = this.ctx.spaceRegistry.getPrincipal(principalId)
    return (principal?.kind === 'local-user' || principal?.kind === 'account')
      && this.ctx.spaceRegistry.listMembers(viewer.spaceId).some(row => row.principalId === principalId && row.status === 'active')
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    if (!isActiveHumanSpaceMember(this.ctx.spaceRegistry, member)
      || !matchesOrganizationSpace(this.ctx, this.config, member) || !this.ctx.org.isOwner(member.principalId)) {
      throw new RemoteError('org-chart/forbidden', 'Organization access is unavailable for this Space member.', {})
    }
    return member
  }

  private async circleView(circle: Circle, viewer: VerifiedSpaceMember, dayStart: Date): Promise<OrgCircleView> {
    const roles = this.ctx.org.roles(circle.id)
    const parent = circle.parent === undefined ? undefined : this.ctx.org.circle(circle.parent, true)
    const members: OrgMemberView[] = []
    const roleViews: OrgRoleView[] = []
    for (const role of roles) {
      const open = openAssignment(this.ctx.org.assignments(role.id))
      roleViews.push({
        id: role.id, name: role.name, purpose: role.purpose, accountabilities: role.accountabilities, filled: open !== undefined,
      })
      if (open === undefined) continue
      const row = await this.memberView(circle, role, open, viewer, dayStart)
      if (row !== undefined) members.push(row)
    }
    const heartbeats = members.flatMap(row => row.heartbeat === undefined ? [] : [row.heartbeat])
    const levels = members.flatMap(row => row.autonomyLevel === undefined ? [] : [row.autonomyLevel])
    const heartbeat = heartbeats.reduce<OrgHeartbeat>((worst, next) => worseHeartbeat(worst, next), 'idle')
    const autonomyLevel = levels.length === 0 ? undefined : Math.max(...levels) as OrgAutonomyLevel
    return {
      id: circle.id,
      ...circleRevision(circle),
      roles: roleViews,
      members,
      heartbeat,
      ...parent === undefined ? {} : { parentId: parent.id, parentName: parent.name },
      ...autonomyLevel === undefined ? {} : { autonomyLevel },
    }
  }

  private async memberView(
    circle: Circle,
    role: Role,
    assignment: Assignment,
    viewer: VerifiedSpaceMember,
    dayStart: Date,
  ): Promise<OrgMemberView | undefined> {
    const coordinator = assignment.roleId === circle.coordinatorRole
    if (assignment.member.kind === 'human') {
      const principal = assignment.member.principal
      if (!this.isHumanMember(viewer, principal)) return undefined
      return {
        kind: 'human',
        id: assignment.member.principal,
        name: this.ctx.spaceRegistry.getPrincipal(assignment.member.principal)?.displayName ?? assignment.member.principal,
        role: role.name,
        roleId: role.id,
        coordinator,
      }
    }
    const resident = this.ctx.residents.get(assignment.member.resident)
    if (resident === undefined || resident.state === 'archived') return undefined
    if (resident.charter.personaPage.spaceId !== viewer.spaceId) return undefined
    if (!this.canReadPersona(viewer, resident)) return undefined
    const status = await this.residentStatus(resident, dayStart)
    return {
      kind: 'agent',
      id: resident.id,
      name: resident.name,
      role: role.name,
      roleId: role.id,
      coordinator,
      heartbeat: status.heartbeat,
      ...status.warning === undefined ? {} : { warning: status.warning },
      ...status.lastActivityAt === undefined ? {} : { lastActivityAt: status.lastActivityAt },
      ...status.autonomyLevel === undefined ? {} : { autonomyLevel: status.autonomyLevel },
      ...status.dailySpendUsd === undefined ? {} : { dailySpendUsd: status.dailySpendUsd },
      ...status.dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd: status.dailyBudgetUsd },
    }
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

  private async residentStatus(resident: ResidentView, dayStart: Date): Promise<{
    readonly heartbeat: OrgHeartbeat
    readonly warning?: OrgHeartbeatWarning
    readonly lastActivityAt?: number
    readonly autonomyLevel?: OrgAutonomyLevel
    readonly dailySpendUsd?: number
    readonly dailyBudgetUsd?: number
  }> {
    const spend = dailySpend(this.ctx, resident, dayStart.getTime())
    const spentUsd = spend.dailySpendUsd ?? (await this.ctx.duties.ledger(resident.id, {
      since: dayStart, limit: this.config.orgChart.ledgerReadLimit,
    })).reduce((sum, record) => sum + (record.cost ?? 0), 0)
    const threads = this.ctx.residents.threads(resident.id)
    const running = threads.some(thread => this.ctx.agents.get(thread.sessionId)?.status === 'running')
    const warning = this.warning(resident, spentUsd, spend.dailyBudgetUsd)
    const lastActivityAt = threads.reduce<number | undefined>(
      (latest, thread) => latest === undefined || thread.lastActivityAt > latest ? thread.lastActivityAt : latest,
      undefined,
    )
    const autonomyLevel = peakAutonomy(resident.charter.autonomy)
    return {
      heartbeat: warning !== undefined ? 'warning' : running ? 'running' : 'idle',
      ...warning === undefined ? {} : { warning },
      ...lastActivityAt === undefined ? {} : { lastActivityAt },
      ...autonomyLevel === undefined ? {} : { autonomyLevel },
      ...spend,
    }
  }

  private warning(resident: ResidentView, spentUsd: number, limitUsd: number | undefined): OrgHeartbeatWarning | undefined {
    if (this.ctx.duties.isPaused(resident.id)) return 'paused'
    if (limitUsd === undefined || limitUsd <= 0) return undefined
    if (spentUsd >= limitUsd) return 'budget-exceeded'
    return spentUsd * 100 >= limitUsd * this.config.orgChart.budgetNearPercent ? 'budget-near' : undefined
  }
}

const CIRCLE_HISTORY_PAGE_SIZE = 50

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

function circleRevision(circle: Circle): OrgCircleRevisionView {
  return {
    revision: circle.revision ?? 1,
    name: circle.name,
    purpose: circle.purpose,
    domains: [...circle.domains],
    ...(circle.parent === undefined ? {} : { parentId: circle.parent }),
    ...(circle.archivedAt === undefined ? {} : { archivedAt: circle.archivedAt }),
  }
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
  if (typeof member !== 'object' || member === null || typeof member.id !== 'string'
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
