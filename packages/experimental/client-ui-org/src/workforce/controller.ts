/**
 * Host controller of the Workforce page: requisitions, lifecycle states, probation results, scorecards, improvement
 * targets, offboarding, the archive, and rehire, under the `workforcePage` Remote namespace. It adapts `ctx.workforce`
 * and `ctx.humanInbox` to the signed-in Space member and adds no state of its own.
 * @module @moonweaveai/dsh-experimental-client-ui-org/workforce/controller
 */

import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-api-session-controller'
import { SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-session-persistence'
import { Context } from '@moonweaveai/cordis'
import {
  HumanInboxError, InboxItemId, type HumanInboxItem, type InboxItemState,
} from '@moonweaveai/dsh-experimental-human-inbox'
import type { Circle } from '@moonweaveai/dsh-experimental-org'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { MemberRef, ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type ApprovalRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import {
  IllegalWorkforceTransition, WorkforceError, WorkforceProposalId, RequisitionAlreadyAssembled, RequisitionId, canTransition,
  type Requisition, type RequisitionDraft, type WorkforceProposal, type WorkforceRecord,
} from '@moonweaveai/dsh-experimental-workforce'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { dailySpend } from '../daily-spend.ts'
import { canReadCircle, matchesOrganizationSpace, organizationAccessConfig, type OrganizationAccessConfig } from '../organization-access.ts'
import type {
  WorkforceArchivedView, WorkforceAssembleRequest, WorkforceCircleView, WorkforceCompleteProbationRequest,
  WorkforceExtendProbationRequest, WorkforceDecideRequest,
  WorkforceHandoffTarget, WorkforceMemberView, WorkforceOffboardingApprovalView, WorkforceOffboardingSession,
  WorkforceOffboardingPreview, WorkforceOffboardingProgress, WorkforceOffboardingRequest,
  WorkforceProposalDecision, WorkforceProposalOutcome, WorkforceProposalView, WorkforceRequisitionInput,
  WorkforceRequisitionReviewRequest, WorkforceRequisitionReviewSession, WorkforceRequisitionState,
  WorkforceRequisitionView, WorkforceResidentView, WorkforceReviseRequest,
  WorkforceSettleLifecycleRequest, WorkforceStartImprovementRequest,
  WorkforceRolePreset,
} from './types.ts'

/** Tunables of the Workforce page, set under `workforce` in the plugin configuration. */
export interface WorkforceConfig {
  /** Most inbox items scanned per call to find pending offboarding and rehire proposals. */
  inboxScanLimit: number
  /** Most requisitions returned by one list call. */
  requisitionLimit: number
  /** Longest accepted text field of a requisition or proposal, in UTF-16 code units. */
  maxTextLength: number
  /** Most entries accepted in one list field of a requisition. */
  maxListItems: number
}

/** Plugin configuration of this controller after defaults are applied. */
export interface WorkforceControllerConfig extends OrganizationAccessConfig {
  /** Workforce page tunables. */
  readonly workforce: WorkforceConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface WorkforceControllerConfigInput extends OrganizationAccessConfig {
  readonly workforce?: {
    readonly inboxScanLimit?: number | null
    readonly requisitionLimit?: number | null
    readonly maxTextLength?: number | null
    readonly maxListItems?: number | null
  } | null
}

/** Loader config validator of this controller. Absent fields use the defaults below. */
export const Config = z.intersect([organizationAccessConfig, z.object({
  workforce: z.object({
    inboxScanLimit: z.number().step(1).min(1).default(500),
    requisitionLimit: z.number().step(1).min(1).default(200),
    maxTextLength: z.number().step(1).min(1).default(2000),
    maxListItems: z.number().step(1).min(1).default(50),
  }).default({}),
})])

/** Host services the controller reads and changes. */
export const inject = ['workforce', 'humanInbox', 'org', 'residents', 'verifiedSpaceMember', 'spaceRegistry']

const TRIGGER = /^workforce:(offboarding|rehire):(.+)$/
const HUMAN_PRINCIPAL_KINDS: readonly string[] = ['local-user', 'account']

interface PendingProposal {
  readonly proposal: WorkforceProposal
  readonly item: HumanInboxItem
}

/**
 * Remote controller serving the Workforce page. Every call needs an active human Space member; a decision is
 * recorded in the inbox under that member, so the same decision is available in Inbox.
 */
export class WorkforceController extends TypertRemoteService {
  static readonly inject = inject

  private readonly approvalSessions = new Map<string, Promise<void>>()
  private readonly draftSchema: ReturnType<typeof draftSchema>
  private readonly capabilitySchema: ReturnType<typeof capabilitySchema>

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated Workforce tunables.
   */
  constructor(ctx: Context, private readonly config: WorkforceControllerConfig) {
    super(ctx, 'workforcePage')
    this.draftSchema = draftSchema(config.workforce)
    this.capabilitySchema = capabilitySchema(config.workforce)
  }

  /**
   * List the circles a requisition may name.
   * @param signal - cancels the call when the page unmounts.
   * @returns circle ids and names in registry order.
   */
  @Remote
  async listCircles(signal: AbortSignal): Promise<readonly WorkforceCircleView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    return this.ctx.org.circles().filter(circle => canReadCircle(this.ctx.org, member, circle))
      .map((circle: Circle) => ({ id: circle.id, name: circle.name }))
  }

  /**
   * List current role templates and their Agent presets for the hiring capability editor.
   * @param signal - cancels the read.
   * @returns role/preset pairs from the same registry that selects templates during assembly.
   */
  @Remote
  async listRolePresets(signal: AbortSignal): Promise<readonly WorkforceRolePreset[]> {
    signal.throwIfAborted()
    this.authenticate()
    return this.ctx.get('roleTemplates')?.list().map(template => ({ role: template.name, presetId: template.presetId })) ?? []
  }

  /**
   * List the requisitions the member drafted or may decide, newest first.
   * @param request - optional state filter.
   * @param signal - cancels the call when the page unmounts.
   * @returns the requisitions.
   */
  @Remote
  async listRequisitions(
    request: { readonly state?: WorkforceRequisitionState },
    signal: AbortSignal,
  ): Promise<readonly WorkforceRequisitionView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const rows = this.ctx.workforce.requisitions(request.state === undefined ? {} : { state: request.state })
    const records = rows.some(row => row.state === 'assembly') ? this.ctx.workforce.records() : []
    const assembled = new Set(records.filter(record => !initialAssembly(record)).map(record => record.requisitionId))
    const reachedActive = new Set(records.filter((record) => {
      if (record.state === 'active') return this.ctx.residents.get(record.residentId)?.state !== 'probation'
      return record.history.some(entry => entry.kind === 'transition' && entry.to === 'active')
    }).map(record => record.requisitionId))
    const views: WorkforceRequisitionView[] = []
    for (const row of rows) {
      if (views.length >= this.config.workforce.requisitionLimit) break
      if (this.canSee(row, member)) views.push({
        ...this.requisitionView(row, member, assembled.has(row.id)),
        reachedActive: reachedActive.has(row.id),
      })
    }
    return views
  }

  /**
   * Draft a requisition as the member. The workforce service posts the approval request to the inbox.
   * @param input - requisition fields.
   * @param signal - cancels the call when the page unmounts.
   * @returns the stored requisition at revision 1.
   */
  @Remote
  async createRequisition(input: WorkforceRequisitionInput, signal: AbortSignal): Promise<WorkforceRequisitionView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const draft = parse(this.draftSchema, this.capabilitySchema, input)
    if (this.visibleCircle(member, draft.circleId) === undefined) throw refused('circle-not-found')
    const created = await this.guard(() => this.ctx.workforce.draftRequisition(humanRef(member), draft))
    return this.requisitionView(created, member)
  }

  /**
   * Revise a pending requisition as the member.
   * @param request - requisition id and updated draft fields.
   * @param signal - cancels the call when the page unmounts.
   * @returns the revised requisition.
   */
  @Remote
  async reviseRequisition(request: WorkforceReviseRequest, signal: AbortSignal): Promise<WorkforceRequisitionView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    assertText(request.requisitionId, 'requisitionId', this.config.workforce.maxTextLength)
    if (request.revision !== undefined && (!Number.isSafeInteger(request.revision) || request.revision < 1)) {
      throw badRequest('revision must be a positive safe integer')
    }
    const draft = parse(this.draftSchema, this.capabilitySchema, request.draft)
    const current = this.ctx.workforce.requisition(RequisitionId(request.requisitionId))
    if (current === undefined || !this.canSee(current, member)) throw refused('requisition-not-found')
    if (this.visibleCircle(member, draft.circleId) === undefined) throw refused('circle-not-found')
    const revised = await this.guard(() =>
      this.ctx.workforce.reviseRequisition(current.id, humanRef(member), draft, request.revision ?? current.revision))
    return this.requisitionView(revised, member)
  }

  /**
   * Settle a resident's probation period.
   * @param request - resident id and probation result.
   * @param signal - cancels the call when the page unmounts.
   * @returns the updated resident view.
   */
  @Remote
  async completeProbation(
    request: WorkforceCompleteProbationRequest,
    signal: AbortSignal,
  ): Promise<WorkforceResidentView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    assertText(request.residentId, 'residentId', this.config.workforce.maxTextLength)
    const resident = this.lifecycleTarget(member, request.residentId)
    const result = request.result
    if (typeof result !== 'object' || result === null || !Number.isSafeInteger(result.evaluated)
      || result.evaluated < 0 || !Number.isFinite(result.passRate) || result.passRate < 0 || result.passRate > 1
      || typeof result.safetyPassed !== 'boolean') throw badRequest('invalid probation result')
    const { safetyPassed } = result
    const recorded = this.ctx.workforce.record(resident.id)
    const priorNote = recorded?.state === 'active' ? recorded.probation?.note : undefined
    const updated = await this.guard(() => this.ctx.workforce.completeProbation(resident.id, {
      evaluated: request.result.evaluated,
      passRate: request.result.passRate,
      safetyPassed,
      ...(priorNote === undefined ? {} : { note: priorNote }),
    }))
    const pending = this.pending(member, ['open', 'approved'], true)
    return this.residentView(updated, this.ctx.residents.get(resident.id) ?? resident, pending, member)
  }

  /**
   * Extend a probation deadline under the current organization owner's identity.
   * @param request - resident and old and new decision deadlines.
   * @param signal - cancellation before admission.
   * @returns the updated resident view.
   */
  @Remote
  async extendProbation(request: WorkforceExtendProbationRequest, signal: AbortSignal): Promise<WorkforceResidentView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const resident = this.lifecycleTarget(member, request.residentId)
    if (!Number.isSafeInteger(request.expectedAt) || !Number.isSafeInteger(request.until)) throw badRequest('valid probation deadlines required')
    const updated = await this.guard(() =>
      this.ctx.workforce.extendProbation(resident.id, request.expectedAt, request.until, humanRef(member)))
    return this.residentView(updated, resident, this.pending(member, ['open', 'approved'], true), member)
  }

  /**
   * Apply an explicit owner decision to end probation or mark improvement complete.
   * @param request - resident and the reviewed probation or improvement identity.
   * @param signal - cancellation before admission.
   * @returns the current resident view after settlement.
   */
  @Remote
  async settleLifecycle(request: WorkforceSettleLifecycleRequest, signal: AbortSignal): Promise<WorkforceResidentView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const resident = this.lifecycleTarget(member, request.residentId)
    const actor = humanRef(member)
    const record = await this.guard(() => {
      switch (request.kind) {
        case 'end-probation':
          if (!Number.isSafeInteger(request.probationSince)) throw badRequest('invalid probation identity')
          return this.ctx.workforce.endProbation(resident.id, request.probationSince, actor)
        case 'finish-improvement':
          if (!Number.isSafeInteger(request.planStartedAt)) throw badRequest('invalid improvement identity')
          return this.ctx.workforce.finishImprovement(resident.id, request.planStartedAt, actor)
        default: throw badRequest('invalid lifecycle decision')
      }
    })
    return this.residentView(record, resident, this.pending(member, ['open', 'approved'], true), member)
  }

  /**
   * Start improvement for an active resident or under an existing probation.
   * @param request - resident id and non-empty targets.
   * @param signal - cancels the call when the page unmounts.
   * @returns the updated resident view.
   */
  @Remote
  async startImprovement(
    request: WorkforceStartImprovementRequest,
    signal: AbortSignal,
  ): Promise<WorkforceResidentView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    assertText(request.residentId, 'residentId', this.config.workforce.maxTextLength)
    const resident = this.lifecycleTarget(member, request.residentId)
    if (!Array.isArray(request.targets) || request.targets.length === 0 || request.targets.length > this.config.workforce.maxListItems) {
      throw badRequest('targets must contain at least one non-empty item')
    }
    const targets = request.targets.map(item => text(item, 'target', this.config.workforce.maxTextLength).trim())
    const record = this.ctx.workforce.record(resident.id)
    const updated = await this.guard(() => record?.state === 'probation'
      ? this.ctx.workforce.startProbationImprovement(resident.id, targets, humanRef(member), request.dueAt)
      : this.ctx.workforce.startImprovement(resident.id, targets, request.dueAt))
    const pending = this.pending(member, ['open', 'approved'], true)
    return this.residentView(updated, resident, pending, member)
  }

  /**
   * Settle a pending requisition as the member.
   * @param request - requisition id, decision, and the revision the member reviewed.
   * @param signal - cancels the call when the page unmounts.
   * @returns the settled requisition.
   */
  @Remote
  async decideRequisition(request: WorkforceDecideRequest, signal: AbortSignal): Promise<WorkforceRequisitionView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    assertText(request.requisitionId, 'requisitionId', this.config.workforce.maxTextLength)
    assertDecision(request.decision)
    if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw badRequest('revision must be a positive safe integer')
    const note = optionalText(request.note, 'note', this.config.workforce.maxTextLength)
    const current = this.ctx.workforce.requisition(RequisitionId(request.requisitionId))
    if (current === undefined || !this.canSee(current, member)) throw refused('requisition-not-found')
    const settled = await this.guard(() => this.ctx.workforce.decide(
      current.id, request.decision, humanRef(member), note, request.revision,
    ))
    return this.requisitionView(settled, member)
  }

  /**
   * Provision a resident using the reviewed approval through the workforce assembler.
   * @param request - requisition id and approved revision.
   * @param signal - cancels until the operation begins.
   * @returns the requisition with its current assembly status.
   */
  @Remote
  async assembleRequisition(request: WorkforceAssembleRequest, signal: AbortSignal): Promise<WorkforceRequisitionView> {
    assertText(request.requisitionId, 'requisitionId', this.config.workforce.maxTextLength)
    if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw badRequest('revision must be a positive safe integer')
    const id = RequisitionId(request.requisitionId)
    signal.throwIfAborted()
    const admitted = this.authenticate()
    const authorize = () => {
      const member = this.authenticate()
      if (member.spaceId !== admitted.spaceId || member.principalId !== admitted.principalId) {
        throw unauthenticated('authenticated Space member peer changed')
      }
      if (!this.ctx.org.isOwner(member.principalId)) throw forbidden('only the organization owner may assemble a requisition')
      const current = this.ctx.workforce.requisition(id)
      if (current === undefined || !this.canSee(current, member)) throw refused('requisition-not-found')
      if (current.revision !== request.revision) throw refused('stale-approval')
      if (current.state !== 'assembly' || current.approval?.decision !== 'approved') throw refused('requisition-not-approved')
      return { current, member }
    }
    const authorizeWrite = () => {
      signal.throwIfAborted()
      return authorize()
    }
    authorizeWrite()
    await this.guard(async () => {
      let record: WorkforceRecord | undefined
      try {
        record = await this.ctx.workforce.assemble(id, authorizeWrite)
      } catch (error: unknown) {
        if (!(error instanceof RequisitionAlreadyAssembled)) throw error
        record = this.ctx.workforce.record(error.residentId)
      }
      if (record === undefined) throw refused('record-not-found')
      if (!initialAssembly(record)) return
      const residentId = record.residentId
      const authorizeProbation = () => {
        this.target(authorizeWrite().member, residentId)
      }
      try {
        await this.ctx.workforce.startProbation(residentId, authorizeProbation)
      } catch (error: unknown) {
        const latest = error instanceof IllegalWorkforceTransition ? this.ctx.workforce.record(residentId) : undefined
        if (latest === undefined || initialAssembly(latest)) throw error
      }
    })
    const { current, member } = authorize()
    return this.requisitionView(current, member,
      this.ctx.workforce.records().some(record => record.requisitionId === id && !initialAssembly(record)))
  }

  /**
   * List residents that are not archived with their probation result, scorecard, improvement targets, and any
   * pending offboarding proposal. Residents whose persona page the member cannot read are left out.
   * @param signal - cancels the call when the page unmounts.
   * @returns the residents in hire order.
   */
  @Remote
  async listResidents(signal: AbortSignal): Promise<readonly WorkforceResidentView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const pending = this.pending(member, ['open', 'approved'], true)
    const views: WorkforceResidentView[] = []
    for (const record of this.ctx.workforce.records()) {
      if (record.state === 'archived' || this.visibleCircle(member, record.circleId) === undefined) continue
      const resident = this.visibleResident(member, record.residentId)
      if (resident === undefined) continue
      views.push(this.residentView(record, resident, pending, member))
    }
    return views
  }

  /**
   * List human Space members and active agent residents in one unified directory.
   * @param signal - cancels the call when the page unmounts.
   * @returns combined human and resident directory entries.
   */
  @Remote
  async listMembers(signal: AbortSignal): Promise<readonly WorkforceMemberView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const agents = this.ctx.get('agents')
    const entries: WorkforceMemberView[] = []
    const circles = this.ctx.org.circles().filter(circle => canReadCircle(this.ctx.org, member, circle))
    const membershipCircles = new Map<string, WorkforceCircleView[]>()
    const humanAssignments = new Map<string, NonNullable<WorkforceMemberView['assignments']>[number][]>()
    for (const circle of circles) {
      const assigned = new Set<string>()
      for (const role of this.ctx.org.roles(circle.id)) {
        for (const assignment of this.ctx.org.assignments(role.id)) {
          if (assignment.until !== undefined) continue
          const target = assignment.member
          assigned.add(target.kind === 'human' ? `human:${target.principal}` : `resident:${target.resident}`)
          if (target.kind === 'human') {
            const roles = humanAssignments.get(target.principal) ?? []
            roles.push({ roleId: role.id, role: role.name, circle: circle.name })
            humanAssignments.set(target.principal, roles)
          }
        }
      }
      for (const id of assigned) {
        const rows = membershipCircles.get(id) ?? []
        rows.push({ id: circle.id, name: circle.name })
        membershipCircles.set(id, rows)
      }
    }
    for (const entry of this.ctx.spaceRegistry.listMembers(member.spaceId)) {
      if (entry.status !== 'active') continue
      const principal = this.ctx.spaceRegistry.getPrincipal(entry.principalId)
      if (principal?.kind !== 'local-user' && principal?.kind !== 'account') continue
      const assignments = humanAssignments.get(principal.id)
      entries.push({
        id: principal.id,
        kind: 'human',
        name: principal.displayName,
        role: entry.role,
        state: 'active',
        circles: membershipCircles.get(`human:${principal.id}`) ?? [],
        ...(assignments === undefined ? {} : { assignments }),
      })
    }
    const records = new Map(this.ctx.workforce.records().map(record => [record.residentId, record]))
    for (const row of this.ctx.residents.list()) {
      const record = records.get(row.id)
      const circle = record === undefined ? undefined : this.visibleCircle(member, record.circleId)
      if (row.state === 'archived' || record?.state === 'archived' || (record !== undefined && circle === undefined)) continue
      const resident = this.visibleResident(member, row.id)
      if (resident === undefined) continue
      const capabilities = resident.charter.capabilities
      const threads = this.ctx.residents.threads(resident.id)
      const lastActivityAt = threads.reduce<number | undefined>(
        (latest, thread) => latest === undefined || thread.lastActivityAt > latest ? thread.lastActivityAt : latest,
        undefined,
      )
      const heartbeat = agents === undefined ? undefined : threads.some(thread => agents.get(thread.sessionId)?.status === 'running')
        ? 'running' as const : 'idle' as const
      const assignments = membershipCircles.get(`resident:${resident.id}`) ?? []
      const residentCircles = circle === undefined || assignments.some(entry => entry.id === circle.id)
        ? assignments : [...assignments, { id: circle.id, name: circle.name }]
      entries.push({
        id: resident.id,
        kind: 'resident',
        name: resident.name,
        role: resident.charter.role?.title ?? '',
        state: record?.state === 'active' && resident.state === 'probation' ? resident.state : record?.state ?? resident.state,
        residentId: resident.id,
        circles: residentCircles,
        ...dailySpend(this.ctx, resident, dayStart.getTime()),
        ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
        ...(heartbeat === undefined ? {} : { heartbeat }),
        ...(capabilities === undefined ? {} : { capabilities: {
          model: capabilities.model, skills: capabilities.skills.length,
          mcpServers: capabilities.mcpServers.length, plugins: capabilities.plugins.length,
        } }),
      })
    }
    return entries
  }

  /**
   * List archived residents with their pending rehire proposal.
   * @param signal - cancels the call when the page unmounts.
   * @returns the archived residents in hire order.
   */
  @Remote
  async listArchived(signal: AbortSignal): Promise<readonly WorkforceArchivedView[]> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const pending = this.pending(member, ['open', 'approved'])
    const views: WorkforceArchivedView[] = []
    for (const record of this.ctx.workforce.records()) {
      if (record.state !== 'archived' || this.visibleCircle(member, record.circleId, true) === undefined) continue
      const resident = this.visibleResident(member, record.residentId)
      if (resident === undefined) continue
      const rehire = pending.find(row => row.proposal.type === 'rehire' && row.proposal.residentId === record.residentId)
      const archive = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'archived')
      const offboarding = archive?.kind === 'transition' && archive.from === 'offboarding'
        ? record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding') : undefined
      views.push({
        residentId: record.residentId,
        name: resident.name,
        role: record.role,
        circleName: this.circleName(record.circleId),
        archivedAt: archivedAt(record),
        ...rehire === undefined ? {} : { rehire: proposalView(rehire) },
        ...this.offboardingProgress(record.residentId, offboarding?.kind === 'transition' ? offboarding.approvalRequestId : undefined),
      })
    }
    return views
  }

  /**
   * Show what offboarding would hand off, export, and revoke. It changes nothing.
   * @param request - the resident.
   * @param signal - cancels the call when the page unmounts.
   * @returns the handoff target, the knowledge export, and the revocation summary.
   */
  @Remote
  async previewOffboarding(request: { readonly residentId: string }, signal: AbortSignal): Promise<WorkforceOffboardingPreview> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const { record, resident } = this.target(member, request.residentId)
    if (!canTransition(record.state, 'offboarding')) throw refused('illegal-transition')
    const charter = resident.charter
    return {
      residentId: record.residentId,
      name: resident.name,
      handoff: this.handoffTarget(record),
      knowledgeExport: {
        title: resident.name,
        accountabilities: [...charter.accountabilities],
        duties: charter.duties.length,
        kpis: charter.kpis.map(kpi => kpi.metric),
      },
      revocations: {
        scopes: charter.scopes.map(grant => ({ kind: grant.scope.kind, id: grant.scope.id, access: grant.access })),
        duties: charter.duties.length,
        budget: budgetView(charter.budget),
      },
    }
  }

  /**
   * Ask the owner to approve offboarding a resident. The record changes only after the approval executes.
   * @param request - resident, reason category, and explanation.
   * @param signal - cancels the call when the page unmounts.
   * @returns the pending proposal.
   */
  @Remote
  async startOffboarding(request: WorkforceOffboardingRequest, signal: AbortSignal): Promise<WorkforceProposalView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const detail = text(request.detail, 'detail', this.config.workforce.maxTextLength)
    const { record } = this.target(member, request.residentId)
    const proposal = await this.guard(() => this.ctx.workforce.proposeOffboarding(
      record.residentId, { kind: request.reason, detail }, humanRef(member),
    ))
    return this.fresh(proposal)
  }

  /**
   * Repeat the offboarding steps of a resident left in `offboarding`, then archive it. Only a member who is a
   * recipient of that resident's approved offboarding request may do so.
   * @param request - the resident.
   * @param signal - cancels the call when the page unmounts.
   * @returns the outcome with the resident's state.
   */
  @Remote
  async resumeOffboarding(request: { readonly residentId: string }, signal: AbortSignal): Promise<WorkforceProposalOutcome> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const { record } = this.target(member, request.residentId)
    const approved = this.pending(member, ['approved'], true).find(row => row.proposal.type === 'offboarding'
      && row.proposal.residentId === record.residentId)
    if (approved === undefined) throw forbidden('no approved offboarding request addressed to the member')
    const archived = await this.guard(() => this.ctx.workforce.resumeOffboarding(record.residentId))
    return { result: 'executed', state: archived.state, ...this.offboardingProgress(record.residentId, approved.proposal.inboxItemId) }
  }

  /**
   * Ask the owner to approve rehiring an archived resident.
   * @param request - the resident and why to rehire.
   * @param signal - cancels the call when the page unmounts.
   * @returns the pending proposal.
   */
  @Remote
  async proposeRehire(
    request: { readonly residentId: string; readonly detail: string },
    signal: AbortSignal,
  ): Promise<WorkforceProposalView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const detail = text(request.detail, 'detail', this.config.workforce.maxTextLength)
    const { record } = this.target(member, request.residentId)
    const proposal = await this.guard(() => this.ctx.workforce.proposeRehire(record.residentId, detail, humanRef(member)))
    return this.fresh(proposal)
  }

  /**
   * Open the durable native review for a requisition's drafter or Inbox recipient.
   * @param request - requisition or matching Inbox approval.
   * @param signal - optional cancellation before or after creating the Session.
   * @returns Session identity and its current requisition label.
   */
  @Remote
  async openRequisitionReview(request: WorkforceRequisitionReviewRequest, signal: AbortSignal): Promise<WorkforceRequisitionReviewSession> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const id = text(request.id, 'id', this.config.workforce.maxTextLength)
    if (request.kind !== 'inbox' && request.kind !== 'requisition') throw badRequest('kind must be inbox or requisition')
    const row = request.kind === 'requisition' ? this.ctx.workforce.requisition(RequisitionId(id))
      : this.ctx.workforce.requisitions().find(item => item.request.inboxItemId === id)
    if (row === undefined || !this.canSee(row, member)) throw refused('requisition-not-found')
    const authorize = (): void => {
      const current = this.authenticate()
      const requisition = this.ctx.workforce.requisition(row.id)
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId
        || requisition === undefined || !this.canSee(requisition, current)) throw forbidden('requisition review access changed')
    }
    const sessionId = SessionId(await this.guard(() => this.ctx.workforce.requisitionReviewSession(row.id, member.principalId)))
    await this.ensureReviewSession(sessionId, signal, authorize)
    return { sessionId, requisitionId: row.id, role: row.role }
  }

  /**
   * Read the current requisition under the active member's durable review-session binding.
   * @param request - native Session identity.
   * @param signal - cancellation of this read.
   * @returns review data, or null when the Session has no matching authorization.
   */
  @Remote
  async getRequisitionReview(request: { readonly sessionId: string }, signal: AbortSignal): Promise<WorkforceRequisitionView | null> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const sessionId = text(request.sessionId, 'sessionId', this.config.workforce.maxTextLength)
    const row = this.ctx.workforce.requisitionForReviewSession(sessionId, member.principalId)
    if (row === undefined || !this.canSee(row, member)) return null
    const assembled = row.state === 'assembly' && this.ctx.workforce.records().some(record => record.requisitionId === row.id && !initialAssembly(record))
    return this.requisitionView(row, member, assembled)
  }

  /**
   * Open the Workspace Session durably bound to this proposal and its current recipient.
   * @param request - offboarding proposal id.
   * @param signal - optional cancellation before Session creation or after it settles.
   * @returns the exact Session identity associated with the approval.
   */
  @Remote
  async openOffboardingApproval(request: { readonly proposalId: string }, signal: AbortSignal): Promise<WorkforceOffboardingSession> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const proposal = this.offboardingForMember(member, WorkforceProposalId(text(request.proposalId, 'proposalId', this.config.workforce.maxTextLength)))
    if (proposal === undefined) throw refused('proposal-not-found')
    const sessionId = SessionId(await this.guard(() => this.ctx.workforce.proposalSession(proposal.id, member.principalId)))
    signal.throwIfAborted()
    const authorize = (): void => {
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId
        || this.offboardingForMember(current, proposal.id) === undefined) throw forbidden('offboarding approval access changed')
    }
    await this.ensureReviewSession(sessionId, signal, authorize)
    return { sessionId }
  }

  private async ensureReviewSession(sessionId: SessionId, signal: AbortSignal, authorize: () => void): Promise<void> {
    signal.throwIfAborted()
    const controllers = this.ctx.get('sessionController')
    const persistence = this.ctx.get('sessionPersistence')
    const agents = this.ctx.get('agents')
    if (controllers === undefined || persistence === undefined || agents === undefined) throw refused('approval-session-unavailable')
    authorize()
    let opening = this.approvalSessions.get(sessionId)
    if (opening === undefined) {
      opening = (async () => {
        if (agents.get(sessionId) !== undefined || await persistence.stat(sessionId) !== undefined) return
        signal.throwIfAborted()
        authorize()
        const created = await controllers.create({ sessionId })
        if (created.sessionId !== sessionId) throw refused('approval-session-mismatch')
      })()
      this.approvalSessions.set(sessionId, opening)
    }
    try {
      await opening
      signal.throwIfAborted()
      authorize()
    } finally {
      if (this.approvalSessions.get(sessionId) === opening) this.approvalSessions.delete(sessionId)
    }
  }

  /**
   * Read a Session approval only when the durable binding and the current Inbox recipient match.
   * @param request - native Session identity.
   * @param signal - cancels the read.
   * @returns current proposal status, or null for an unrelated Session.
   */
  @Remote
  async getOffboardingApproval(
    request: { readonly sessionId: string }, signal: AbortSignal,
  ): Promise<WorkforceOffboardingApprovalView | null> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const sessionId = text(request.sessionId, 'sessionId', this.config.workforce.maxTextLength)
    const bound = this.ctx.workforce.proposalForSession(sessionId, member.principalId)
    if (bound === undefined || this.offboardingForMember(member, bound.id) === undefined) return null
    const item = this.ctx.humanInbox.get(InboxItemId(bound.inboxItemId))
    if (item === undefined) return null
    const { record, resident } = this.target(member, bound.residentId)
    const transition = record.history[bound.recordSeq]
    const canResume = item.state === 'approved' && record.state === 'offboarding'
      && record.history.length === bound.recordSeq + 1
      && transition?.kind === 'transition' && transition.approvalRequestId === bound.inboxItemId
      && transition.by.kind === 'human' && transition.by.principal === member.principalId
    return {
      proposalId: bound.id,
      name: resident.name,
      reason: bound.reason.detail,
      state: item.state,
      pending: bound.state === 'pending' || canResume,
      ...this.offboardingProgress(bound.residentId, bound.inboxItemId),
    }
  }

  /**
   * Decide an offboarding or rehire proposal as a recipient of its inbox item. Approval is recorded in the inbox
   * under the member and then executes the offboarding or rehire. Stale approvals leave the inbox unchanged.
   * Rejection dismisses a pending proposal even when its inbox item is already closed.
   * @param request - proposal id, decision, and optional note.
   * @param signal - cancels the call when the page unmounts.
   * @returns whether the proposal executed or was declined, and the resident's state.
   */
  @Remote
  async decideProposal(request: WorkforceProposalDecision, signal: AbortSignal): Promise<WorkforceProposalOutcome> {
    signal.throwIfAborted()
    const member = this.authenticate()
    assertText(request.proposalId, 'proposalId', this.config.workforce.maxTextLength)
    assertDecision(request.decision)
    const note = optionalText(request.note, 'note', this.config.workforce.maxTextLength)
    const proposal = this.ctx.workforce.proposal(WorkforceProposalId(request.proposalId))
    if (proposal === undefined) throw refused('proposal-not-found')
    const { record } = this.target(member, proposal.residentId)
    const itemId = InboxItemId(proposal.inboxItemId)
    const item = this.ctx.humanInbox.get(itemId)
    if (item === undefined || !item.to.includes(member.principalId)) throw forbidden('the proposal is not addressed to the member')
    const actor = humanRef(member)
    if (request.decision === 'rejected') {
      if (item.state === 'open') await this.guard(() => this.ctx.humanInbox.decide(itemId, 'rejected', actor, note))
      await this.guard(() => this.ctx.workforce.rejectProposal(proposal.id, actor))
      return { result: 'rejected', state: record.state }
    }
    if (proposal.state === 'pending' && (record.history.length !== proposal.recordSeq
      || (proposal.type === 'offboarding' ? !canTransition(record.state, 'offboarding') : record.state !== 'archived'))) {
      throw refused('stale-approval')
    }
    if (item.state === 'open') await this.guard(() => this.ctx.humanInbox.decide(itemId, 'approved', actor, note))
    const approval: ApprovalRef = { kind: 'human', principal: member.principalId, at: new Date(), requestId: itemId }
    const executed = await this.guard(() => proposal.type === 'offboarding'
      ? this.ctx.workforce.offboard(proposal.id, approval)
      : this.ctx.workforce.rehire(proposal.residentId, approval))
    return { result: 'executed', state: executed.state,
      ...this.offboardingProgress(proposal.residentId, proposal.type === 'offboarding' ? proposal.inboxItemId : undefined) }
  }

  private offboardingForMember(member: VerifiedSpaceMember, id: WorkforceProposal['id']): WorkforceProposal | undefined {
    const proposal = this.ctx.workforce.proposal(id)
    if (proposal?.type !== 'offboarding') return undefined
    const item = this.ctx.humanInbox.get(InboxItemId(proposal.inboxItemId))
    if (item === undefined || !item.to.includes(member.principalId)) return undefined
    this.target(member, proposal.residentId)
    return proposal
  }

  private offboardingProgress(residentId: ResidentView['id'], requestId: string | undefined): {
    readonly offboardingProgress?: WorkforceOffboardingProgress
  } {
    if (requestId === undefined) return {}
    const progress = this.ctx.get('workforceOffboarding')?.progress(residentId, requestId)
    if (progress === undefined) return {}
    const { failedAt, work, ...committed } = progress
    return { offboardingProgress: {
      ...committed, ...(failedAt === undefined ? {} : { failedAt }), ...(work === undefined ? {} : { work }),
    } }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    const registry = this.ctx.spaceRegistry
    const active = registry.listMembers(member.spaceId).some(row => row.principalId === member.principalId && row.status === 'active')
    if (!active) throw forbidden('caller is not an active member of this Space')
    const principal = registry.getPrincipal(member.principalId)
    if (principal === undefined || !HUMAN_PRINCIPAL_KINDS.includes(principal.kind)) {
      throw forbidden('caller is not an active human Space principal')
    }
    if (!matchesOrganizationSpace(this.ctx, this.config, member)) {
      throw forbidden('organization access is unavailable for this Space member')
    }
    return member
  }

  /** Run a service call and report its typed failures as Remote refusals. */
  private async guard<T>(run: () => T | Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      if (error instanceof WorkforceError) throw refused(error.code)
      if (error instanceof HumanInboxError) throw refused(`inbox-${error.code}`)
      throw error
    }
  }

  /**
   * Resolve a resident the member may see. An unknown resident, a resident of another Space, and one whose persona
   * page the member cannot read are indistinguishable, so callers cannot probe ids.
   */
  private visibleResident(member: VerifiedSpaceMember, residentId: string): ResidentView | undefined {
    const resident = this.ctx.residents.get(ResidentId(residentId))
    if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) return undefined
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, member.principalId, 'read')
      return resident
    } catch (denied: unknown) {
      if (denied instanceof Error && denied.name === 'SpaceStateError') return undefined
      throw denied
    }
  }

  private target(member: VerifiedSpaceMember, residentId: string): { readonly record: WorkforceRecord; readonly resident: ResidentView } {
    assertText(residentId, 'residentId', this.config.workforce.maxTextLength)
    const record = this.ctx.workforce.record(ResidentId(residentId))
    const resident = record === undefined ? undefined : this.visibleResident(member, residentId)
    if (record === undefined || resident === undefined || this.visibleCircle(member, record.circleId) === undefined) {
      throw refused('record-not-found')
    }
    return { record, resident }
  }

  private lifecycleTarget(member: VerifiedSpaceMember, id: string): ResidentView {
    const { resident } = this.target(member, id)
    if (!this.ctx.org.isOwner(member.principalId)) throw forbidden('only the organization owner may change probation or improvement')
    return resident
  }

  private visibleCircle(member: VerifiedSpaceMember, circleId: string, includeArchived = false): Circle | undefined {
    const circle = this.ctx.org.circle(CircleId(circleId), includeArchived)
    return circle !== undefined && canReadCircle(this.ctx.org, member, circle) ? circle : undefined
  }

  private circleName(circleId: string): string {
    return this.ctx.org.circle(CircleId(circleId), true)?.name ?? circleId
  }

  private isRecipient(row: Requisition, member: VerifiedSpaceMember): boolean {
    return this.ctx.humanInbox.get(InboxItemId(row.request.inboxItemId))?.to.includes(member.principalId) === true
  }

  /** A requisition is visible to its human drafter and to the recipients of its approval request. */
  private canSee(row: Requisition, member: VerifiedSpaceMember): boolean {
    if (this.visibleCircle(member, row.circleId, true) === undefined) return false
    const drafter = row.draftedBy.kind === 'human' && row.draftedBy.principal === member.principalId
    return drafter || this.isRecipient(row, member)
  }

  private requisitionView(row: Requisition, member: VerifiedSpaceMember, assembled = false): WorkforceRequisitionView {
    const item = this.ctx.humanInbox.get(InboxItemId(row.request.inboxItemId))
    return {
      id: row.id,
      state: row.state,
      role: row.role,
      circleId: row.circleId,
      circleName: this.circleName(row.circleId),
      kind: row.kind,
      ...(row.probationDays === undefined ? {} : { probationDays: row.probationDays }),
      purpose: row.purpose,
      accountabilities: [...row.accountabilities],
      skills: [...row.skills],
      ...(row.capabilities === undefined ? {} : { capabilities: row.capabilities }),
      tools: [...row.tools],
      scopes: row.scopes.map(grant => ({ kind: grant.scope.kind, id: grant.scope.id, access: grant.access })),
      kpis: row.kpis.map(kpi => ({ metric: kpi.metric, ...kpi.target === undefined ? {} : { target: kpi.target } })),
      budget: budgetView(row.budget),
      justification: row.justification,
      draftedBy: this.memberName(row.draftedBy),
      revision: row.revision,
      createdAt: row.createdAt,
      inboxItemId: row.request.inboxItemId,
      canDecide: row.state === 'requisition' && this.isRecipient(row, member) && item?.state === 'open',
      canAssemble: row.state === 'assembly' && row.approval?.decision === 'approved' && !assembled
        && this.ctx.org.isOwner(member.principalId),
      assembled,
      ...row.expiresAt === undefined ? {} : { expiresAt: row.expiresAt },
      ...row.approval === undefined ? {} : {
        decision: {
          decision: row.approval.decision,
          by: this.memberName(row.approval.by),
          at: row.approval.at,
          ...row.approval.note === undefined ? {} : { note: row.approval.note },
        },
      },
      ...row.state === 'requisition' || row.cancellation === undefined ? {} : { cancellation: { ...row.cancellation } },
    }
  }

  private memberName(ref: MemberRef): string {
    if (ref.kind === 'agent') return this.ctx.residents.get(ref.resident)?.name ?? ref.resident
    return this.ctx.spaceRegistry.getPrincipal(ref.principal)?.displayName ?? ref.principal
  }

  private handoffTarget(record: WorkforceRecord): WorkforceHandoffTarget {
    let coordinator: MemberRef
    try {
      coordinator = this.ctx.org.coordinatorOf(CircleId(record.circleId))
    } catch (unassigned: unknown) {
      // A circle without a coordinator has no handoff target; the wizard says so instead of failing.
      if (unassigned instanceof Error && unassigned.name.startsWith('Org')) return {}
      throw unassigned
    }
    if (coordinator.kind === 'agent' && coordinator.resident === record.residentId) return {}
    return { name: this.memberName(coordinator), kind: coordinator.kind }
  }

  private residentView(
    record: WorkforceRecord,
    resident: ResidentView,
    pending: readonly PendingProposal[],
    member: VerifiedSpaceMember,
  ): WorkforceResidentView {
    const offboarding = pending.find(row => row.proposal.type === 'offboarding' && row.proposal.residentId === record.residentId)
    const reviews = record.history.flatMap(entry => entry.kind === 'review' ? [entry] : [])
    const probationStart = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'probation')
    let consecutiveBelow = 0
    for (const entry of [...reviews].reverse()) {
      if (entry.outcome !== 'below') break
      consecutiveBelow += 1
    }
    return {
      residentId: record.residentId,
      name: resident.name,
      role: record.role,
      circleName: this.circleName(record.circleId),
      state: record.state === 'active' && resident.state === 'probation' ? resident.state : record.state,
      kind: record.kind,
      since: record.since,
      canManageLifecycle: this.ctx.org.isOwner(member.principalId),
      scorecard: {
        periods: reviews.map(entry => ({
          period: entry.period,
          outcome: entry.outcome,
          at: entry.at,
          ...entry.note === undefined ? {} : { note: entry.note },
        })),
        consecutiveBelow,
      },
      ...record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt },
      ...probationStart === undefined ? {} : { probationStartedAt: probationStart.at },
      ...record.probationDeadlineAt === undefined ? {} : { probationDueAt: record.probationDeadlineAt },
      ...record.probation === undefined ? {} : {
        probation: {
          passRate: record.probation.passRate,
          evaluated: record.probation.evaluated,
          passed: record.probation.passed,
          threshold: record.probation.threshold,
          ...record.probation.safetyPassed === undefined ? {} : { safetyPassed: record.probation.safetyPassed },
          ...record.probation.note === undefined ? {} : { note: record.probation.note },
        },
      },
      ...record.improvement === undefined ? {} : {
        improvement: {
          targets: [...record.improvement.targets], startedAt: record.improvement.startedAt,
          ...(record.improvement.dueAt === undefined ? {} : { dueAt: record.improvement.dueAt }),
        },
      },
      ...offboarding === undefined ? {} : { offboarding: {
        ...proposalView(offboarding),
        ...this.offboardingProgress(record.residentId, offboarding.proposal.inboxItemId),
        canOpenSession: this.ctx.get('sessionController') !== undefined
          && this.ctx.get('sessionPersistence') !== undefined && this.ctx.get('agents') !== undefined,
      } },
    }
  }

  /**
   * Proposals addressed to the member whose inbox item is in one of `states`. The proposal id is read from the
   * item's trigger; the workforce service holds no listing of its own. When requested, include executed
   * offboarding proposals whose resident is still in offboarding so the member can resume them.
   */
  private pending(member: VerifiedSpaceMember, states: readonly InboxItemState[], includeOffboarding = false): readonly PendingProposal[] {
    const page = this.ctx.humanInbox.list(member.principalId, undefined, { limit: this.config.workforce.inboxScanLimit, states })
    const rows: PendingProposal[] = []
    for (const item of page.items) {
      const match = TRIGGER.exec(item.basis.trigger ?? '')
      if (match?.[2] === undefined) continue
      const proposal = this.ctx.workforce.proposal(WorkforceProposalId(match[2]))
      if (proposal === undefined || proposal.inboxItemId !== item.id) continue
      const resuming = includeOffboarding && proposal.type === 'offboarding' && proposal.state === 'executed'
        && this.ctx.workforce.record(proposal.residentId)?.state === 'offboarding'
      if (proposal.state === 'pending' || resuming) rows.push({ proposal, item })
    }
    return rows
  }

  private fresh(proposal: WorkforceProposal): WorkforceProposalView {
    return {
      id: proposal.id,
      type: proposal.type,
      inboxItemId: proposal.inboxItemId,
      detail: proposal.reason.detail,
      state: 'open',
      canDecide: true,
    }
  }
}

function proposalView(row: PendingProposal): WorkforceProposalView {
  return {
    id: row.proposal.id,
    type: row.proposal.type,
    inboxItemId: row.proposal.inboxItemId,
    detail: row.proposal.reason.detail,
    state: row.item.state === 'approved' ? 'approved' : 'open',
    canDecide: row.proposal.state === 'pending',
  }
}

function archivedAt(record: WorkforceRecord): number {
  for (const entry of [...record.history].reverse()) {
    if (entry.kind === 'transition' && entry.to === 'archived') return entry.at
  }
  return record.since
}

function budgetView(budget: { readonly dailyTokenLimit?: number | undefined; readonly dailyCostLimitUsd?: number | undefined }) {
  return {
    ...budget.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: budget.dailyTokenLimit },
    ...budget.dailyCostLimitUsd === undefined ? {} : { dailyCostLimitUsd: budget.dailyCostLimitUsd },
  }
}

function humanRef(member: VerifiedSpaceMember): MemberRef {
  return { kind: 'human', principal: member.principalId }
}

function draftSchema(limits: WorkforceConfig) {
  const line = z.string().min(1).max(limits.maxTextLength)
  const lines = z.array(line).max(limits.maxListItems).default([])
  return z.object({
    role: line.required(),
    circleId: line.required(),
    purpose: line.required(),
    accountabilities: lines,
    skills: lines,
    tools: lines,
    scopes: z.array(z.object({
      kind: z.union(['space-page', 'project-object']).required(),
      id: line.required(),
      access: z.union(['read', 'write']).required(),
    })).max(limits.maxListItems).default([]),
    kpis: z.array(z.object({ metric: line.required(), target: z.number() })).max(limits.maxListItems).default([]),
    budget: z.object({ dailyTokenLimit: z.number().min(0), dailyCostLimitUsd: z.number().min(0) }).default({}),
    justification: line.required(),
    kind: z.union(['standing', 'temporary']).required(),
    probationDays: z.number().min(1).step(1),
    expiresAt: z.number().step(1),
  })
}

function capabilitySchema(limits: WorkforceConfig) {
  const ids = z.array(z.string().min(1).max(limits.maxTextLength)).max(limits.maxListItems).required()
  return z.object({
    model: z.string().min(1).max(limits.maxTextLength).required(),
    systemPrompt: z.string().max(limits.maxTextLength).required(),
    skills: ids,
    mcpServers: ids,
    plugins: ids,
  })
}

function parse(
  schema: ReturnType<typeof draftSchema>, catalog: ReturnType<typeof capabilitySchema>, input: WorkforceRequisitionInput,
): RequisitionDraft {
  let parsed: ReturnType<ReturnType<typeof draftSchema>>
  let capabilities: ReturnType<ReturnType<typeof capabilitySchema>> | undefined
  try {
    parsed = schema(input)
    if (input.capabilities !== undefined) {
      if (input.capabilities === null) throw new Error('capabilities must be an object')
      capabilities = catalog(input.capabilities as Parameters<typeof catalog>[0])
    }
  } catch (invalid: unknown) {
    throw badRequest(String(invalid))
  }
  return {
    role: parsed.role,
    circleId: CircleId(parsed.circleId),
    purpose: parsed.purpose,
    accountabilities: parsed.accountabilities,
    skills: parsed.skills,
    ...(capabilities === undefined ? {} : { capabilities }),
    tools: parsed.tools,
    scopes: parsed.scopes.map(grant => ({ scope: { kind: grant.kind, id: grant.id }, access: grant.access })),
    kpis: parsed.kpis.map(kpi => ({ metric: kpi.metric, ...kpi.target === undefined ? {} : { target: kpi.target } })),
    budget: {
      ...parsed.budget.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: parsed.budget.dailyTokenLimit },
      ...parsed.budget.dailyCostLimitUsd === undefined ? {} : { dailyCostLimitUsd: parsed.budget.dailyCostLimitUsd },
    },
    justification: parsed.justification,
    kind: parsed.kind,
    ...parsed.probationDays === undefined ? {} : { probationDays: parsed.probationDays },
    ...parsed.expiresAt === undefined ? {} : { expiresAt: parsed.expiresAt },
  }
}

function initialAssembly(record: WorkforceRecord): boolean {
  const entry = record.history[0]
  return record.state === 'assembly' && record.history.length === 1
    && entry?.kind === 'transition' && entry.from === 'requisition' && entry.to === 'assembly'
}

function assertText(value: unknown, field: string, max: number): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw badRequest(`${field} must be a non-empty string of at most ${String(max)} characters`)
  }
}

function text(value: unknown, field: string, max: number): string {
  assertText(value, field, max)
  return value
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  return value === undefined ? undefined : text(value, field, max)
}

function assertDecision(value: unknown): asserts value is 'approved' | 'rejected' {
  if (value !== 'approved' && value !== 'rejected') throw badRequest('decision must be approved or rejected')
}

function badRequest(message: string): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {})
}

function unauthenticated(reason: string): RemoteError<'workforce/unauthenticated'> {
  return new RemoteError('workforce/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function forbidden(reason: string): RemoteError<'workforce/forbidden'> {
  return new RemoteError('workforce/forbidden', `Workforce access forbidden: ${reason}`, { reason })
}

function refused(reason: string): RemoteError<'workforce/refused'> {
  return new RemoteError('workforce/refused', `The workforce service refused the operation: ${reason}`, { reason })
}

export default WorkforceController
