/**
 * Host controller of the Workforce page: requisitions, lifecycle states, probation results, scorecards, improvement
 * targets, offboarding, the archive, and rehire, under the `workforcePage` Remote namespace. It adapts `ctx.workforce`
 * and `ctx.humanInbox` to the signed-in Space member and adds no state of its own.
 * @module @moonweaveai/dsh-experimental-client-ui-org/workforce/controller
 */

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
  WorkforceError, WorkforceProposalId, RequisitionId, canTransition,
  type Requisition, type RequisitionDraft, type WorkforceProposal, type WorkforceRecord,
} from '@moonweaveai/dsh-experimental-workforce'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { canReadCircle, isOrganizationMember, organizationAccessConfig, type OrganizationAccessConfig } from '../organization-access.ts'
import type {
  WorkforceArchivedView, WorkforceCircleView, WorkforceDecideRequest, WorkforceHandoffTarget, WorkforceOffboardingPreview,
  WorkforceOffboardingRequest, WorkforceProposalDecision, WorkforceProposalOutcome, WorkforceProposalView,
  WorkforceRequisitionInput, WorkforceRequisitionState, WorkforceRequisitionView, WorkforceResidentView,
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

  private readonly draftSchema: ReturnType<typeof draftSchema>

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated Workforce tunables.
   */
  constructor(ctx: Context, private readonly config: WorkforceControllerConfig) {
    super(ctx, 'workforcePage')
    this.draftSchema = draftSchema(config.workforce)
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
    const views: WorkforceRequisitionView[] = []
    for (const row of rows) {
      if (views.length >= this.config.workforce.requisitionLimit) break
      if (this.canSee(row, member)) views.push(this.requisitionView(row, member))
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
    const draft = parse(this.draftSchema, input)
    if (this.visibleCircle(member, draft.circleId) === undefined) throw refused('circle-not-found')
    const created = await this.guard(() => this.ctx.workforce.draftRequisition(humanRef(member), draft))
    return this.requisitionView(created, member)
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
      views.push(this.residentView(record, resident, pending))
    }
    return views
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
      if (record.state !== 'archived' || this.visibleCircle(member, record.circleId) === undefined) continue
      const resident = this.visibleResident(member, record.residentId)
      if (resident === undefined) continue
      const rehire = pending.find(row => row.proposal.type === 'rehire' && row.proposal.residentId === record.residentId)
      views.push({
        residentId: record.residentId,
        name: resident.name,
        role: record.role,
        circleName: this.circleName(record.circleId),
        archivedAt: archivedAt(record),
        ...rehire === undefined ? {} : { rehire: proposalView(rehire) },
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
    const approved = this.pending(member, ['approved'], true).some(row => row.proposal.type === 'offboarding'
      && row.proposal.residentId === record.residentId)
    if (!approved) throw forbidden('no approved offboarding request addressed to the member')
    const archived = await this.guard(() => this.ctx.workforce.resumeOffboarding(record.residentId))
    return { result: 'executed', state: archived.state }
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
    return { result: 'executed', state: executed.state }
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
    if (!isOrganizationMember(registry, this.config, member)) throw forbidden('organization access is unavailable for this Space member')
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

  private visibleCircle(member: VerifiedSpaceMember, circleId: string): Circle | undefined {
    const circle = this.ctx.org.circle(CircleId(circleId))
    return circle !== undefined && canReadCircle(this.ctx.org, member, circle) ? circle : undefined
  }

  private circleName(circleId: string): string {
    return this.ctx.org.circle(CircleId(circleId))?.name ?? circleId
  }

  private isRecipient(row: Requisition, member: VerifiedSpaceMember): boolean {
    return this.ctx.humanInbox.get(InboxItemId(row.request.inboxItemId))?.to.includes(member.principalId) === true
  }

  /** A requisition is visible to its human drafter and to the recipients of its approval request. */
  private canSee(row: Requisition, member: VerifiedSpaceMember): boolean {
    if (this.visibleCircle(member, row.circleId) === undefined) return false
    const drafter = row.draftedBy.kind === 'human' && row.draftedBy.principal === member.principalId
    return drafter || this.isRecipient(row, member)
  }

  private requisitionView(row: Requisition, member: VerifiedSpaceMember): WorkforceRequisitionView {
    const item = this.ctx.humanInbox.get(InboxItemId(row.request.inboxItemId))
    return {
      id: row.id,
      state: row.state,
      role: row.role,
      circleId: row.circleId,
      circleName: this.circleName(row.circleId),
      kind: row.kind,
      purpose: row.purpose,
      accountabilities: [...row.accountabilities],
      skills: [...row.skills],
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
      state: record.state,
      kind: record.kind,
      since: record.since,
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
        improvement: { targets: [...record.improvement.targets], startedAt: record.improvement.startedAt },
      },
      ...offboarding === undefined ? {} : { offboarding: proposalView(offboarding) },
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
    expiresAt: z.number().step(1),
  })
}

function parse(schema: ReturnType<typeof draftSchema>, input: WorkforceRequisitionInput): RequisitionDraft {
  let parsed: ReturnType<ReturnType<typeof draftSchema>>
  try {
    parsed = schema(input)
  } catch (invalid: unknown) {
    throw badRequest(String(invalid))
  }
  return {
    role: parsed.role,
    circleId: CircleId(parsed.circleId),
    purpose: parsed.purpose,
    accountabilities: parsed.accountabilities,
    skills: parsed.skills,
    tools: parsed.tools,
    scopes: parsed.scopes.map(grant => ({ scope: { kind: grant.kind, id: grant.id }, access: grant.access })),
    kpis: parsed.kpis.map(kpi => ({ metric: kpi.metric, ...kpi.target === undefined ? {} : { target: kpi.target } })),
    budget: {
      ...parsed.budget.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: parsed.budget.dailyTokenLimit },
      ...parsed.budget.dailyCostLimitUsd === undefined ? {} : { dailyCostLimitUsd: parsed.budget.dailyCostLimitUsd },
    },
    justification: parsed.justification,
    kind: parsed.kind,
    ...parsed.expiresAt === undefined ? {} : { expiresAt: parsed.expiresAt },
  }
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
