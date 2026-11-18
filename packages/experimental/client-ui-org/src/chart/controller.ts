/**
 * Host controller of the organization chart: assembles circles, open assignments, heartbeat, and autonomy under the
 * `orgChart` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-org/chart/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-org'
import { CircleId, OrgInvalid, OrgCircleNotFound, type Assignment, type Circle, type Role } from '@moonweaveai/dsh-experimental-org'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { isOrganizationMember, organizationAccessConfig, type OrganizationAccessConfig } from '../organization-access.ts'
import { peakAutonomy, worseHeartbeat } from './status.ts'
import type {
  CreatedOrgCircle, CreateOrgCircleRequest, OrgAutonomyLevel, OrgChartView, OrgCircleView,
  OrgHeartbeat, OrgHeartbeatWarning, OrgMemberView, OrgRoleView,
} from './types.ts'

/** Tunables of the organization-chart data, set under `orgChart` in the plugin configuration. */
export interface OrgChartConfig {
  /** Most duty ledger records read per resident for today's cost. */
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
    for (const circle of this.ctx.org.circles()) {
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
      }, () => {
        signal.throwIfAborted()
        const current = this.authenticate()
        if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) {
          throw unauthenticated('authenticated Space member peer changed')
        }
      })
      return { id: circle.id }
    } catch (error) {
      if (error instanceof OrgInvalid || error instanceof OrgCircleNotFound) {
        throw new RemoteError('org-chart/invalid-circle', 'Invalid circle fields.', {})
      }
      throw error
    }
  }

  private refreshCircleAccess(row: OrgCircleView, viewer: VerifiedSpaceMember): OrgCircleView[] {
    const circle = this.ctx.org.circle(CircleId(row.id))
    if (circle === undefined) return []
    const parent = circle.parent === undefined ? undefined : this.ctx.org.circle(circle.parent)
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
    const { autonomyLevel: _previousLevel, parentName: _previousParent, parentId: _previousParentId, ...visible } = row
    return [{
      ...visible, members, heartbeat,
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
    if (!isOrganizationMember(this.ctx.spaceRegistry, this.config, member) || !this.ctx.org.isOwner(member.principalId)) {
      throw new RemoteError('org-chart/forbidden', 'Organization access is unavailable for this Space member.', {})
    }
    return member
  }

  private async circleView(circle: Circle, viewer: VerifiedSpaceMember, dayStart: Date): Promise<OrgCircleView> {
    const roles = this.ctx.org.roles(circle.id)
    const parent = circle.parent === undefined ? undefined : this.ctx.org.circle(circle.parent)
    const members: OrgMemberView[] = []
    const roleViews: OrgRoleView[] = []
    for (const role of roles) {
      const open = openAssignment(this.ctx.org.assignments(role.id))
      roleViews.push({ id: role.id, name: role.name, purpose: role.purpose, filled: open !== undefined })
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
      name: circle.name,
      purpose: circle.purpose,
      domains: [...circle.domains],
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
  }> {
    const records = await this.ctx.duties.ledger(resident.id, { since: dayStart, limit: this.config.orgChart.ledgerReadLimit })
    const spentUsd = records.reduce((sum, record) => sum + (record.cost ?? 0), 0)
    const threads = this.ctx.residents.threads(resident.id)
    const running = threads.some(thread => this.ctx.agents.get(thread.sessionId)?.status === 'running')
    const warning = this.warning(resident, spentUsd)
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
    }
  }

  private warning(resident: ResidentView, spentUsd: number): OrgHeartbeatWarning | undefined {
    if (this.ctx.duties.isPaused(resident.id)) return 'paused'
    const limitUsd = resident.charter.budget.dailyCostLimitUsd
    if (limitUsd === undefined || limitUsd <= 0) return undefined
    if (spentUsd >= limitUsd) return 'budget-exceeded'
    return spentUsd * 100 >= limitUsd * this.config.orgChart.budgetNearPercent ? 'budget-near' : undefined
  }
}

function openAssignment(rows: readonly Assignment[]): Assignment | undefined {
  return rows.find(row => row.until === undefined)
}

function unauthenticated(reason: string): RemoteError<'org-chart/unauthenticated'> {
  return new RemoteError('org-chart/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

export default OrgChartController
