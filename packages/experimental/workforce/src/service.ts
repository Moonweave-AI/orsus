/**
 * Provider of `ctx.workforce`: requisitions, approval guards, resident lifecycle records, proposals, and signal intake.
 * @module @moonweaveai/dsh-experimental-workforce/service
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@moonweaveai/dsh-brand'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { DEFAULT_URGENCY_PHRASES, InboxUrgencyRejected, InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type { HumanInboxService, NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import type { OffboardingFenceOwner, ResidentControlService, ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { z } from 'zod'
import {
  ApprovalInvalid, ApprovalReplayed, AssemblerUnavailable, AssemblyRefused, HireLimitReached, IllegalWorkforceTransition,
  OffboardingIncomplete, OffboardingProviderUnavailable, OffboardingNotDue, RequisitionAlreadyAssembled, RequisitionInvalid,
  RequisitionNotApproved,
  RequisitionNotFound, RequisitionNotPending, ReviewerProtected, SelfApproval, StaleApproval,
  WorkforceAuthorityWidened, WorkforceClosed, WorkforceInvalid, WorkforceNotAuthorized, WorkforceProposalNotFound,
  WorkforceRecordNotFound, WorkforceReviewNotApplicable,
} from './errors.ts'
import { loadDayKey, requisitionContent } from './schema.ts'
import type { requisitionDomainSpec, workforceRecordDomainSpec, workforceReviewSessionDomainSpec } from './schema.ts'
import {
  RequisitionId, WorkforceProposalId, canTransition,
} from './types.ts'
import type {
  ApprovalRef, CircleId, IntakeResult, MemberRef, ProbationResult, ProposalReason, Requisition, RequisitionDraft,
  RequisitionFilter, ResidentId, ReviewPeriod, TransitionListener, WorkforceActor, WorkforceAssembler,
  WorkforceHistoryEntry, WorkforceOffboarder, WorkforceProposal, WorkforceRecord, WorkforceService, WorkforceSignal,
  WorkforceTransition,
} from './types.ts'

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS

/** Tunables of the service; the plugin fills them from validated `Config`. */
export interface WorkforceLimits {
  /** Human principal who decides standing requisitions and every offboarding and rehire. */
  readonly ownerPrincipal: string
  /** Days a resident may stay dormant before `dormancy-expired` offboarding is due. */
  readonly dormancyRetentionDays: number
  /** Longest engagement of a temporary resident, in days. */
  readonly temporaryMaxDays: number
  /** Highest daily cost limit a temporary requisition may request, in US dollars. */
  readonly temporaryMaxDailyCostUsd: number
  /** Lowest probation pass rate that activates a resident. */
  readonly probationPassRate: number
  /** Hires and rehires allowed in any 7 days. */
  readonly maxHiresPerWeek: number
  /** Non-archived residents allowed in one circle. */
  readonly maxHeadcountPerCircle: number
  /** Active threads per member above which a circle counts as loaded for the day. */
  readonly overloadThreadsPerMember: number
  /** Consecutive loaded days that raise an overload signal. */
  readonly overloadDays: number
  /** Minutes between capability-gap scans when a gap source is present. */
  readonly gapScanMinutes: number
  /** Below-target review periods an improvement lasts before `failed-improvement` offboarding is due. */
  readonly scorecardImprovementPeriods: number
}

/** A task call without bids, as the task market reports it. */
export interface CapabilityGapSource {
  /**
   * Read the capability gaps recorded so far.
   * @returns one entry per expired call without bids.
   */
  capabilityGaps(): readonly {
    readonly id: string
    readonly taskRef: string
    readonly circleId: CircleId
    readonly skills: readonly string[]
  }[]
}

/** Options of {@link WorkforceProvider}. */
export interface WorkforceProviderOptions {
  readonly clock: Clock
  /** Mints raw id text. */
  readonly ids: () => string
  readonly limits: WorkforceLimits
  readonly org: Pick<OrgService, 'circle' | 'coordinatorOf' | 'roles' | 'role'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'get' | 'decide' | 'audit' | 'urgencyPhrases'>
  readonly residents: Pick<ResidentService, 'get' | 'activateProbation'>
  /** Resolve the currently mounted owner of the durable Resident admission freeze. */
  readonly getResidentControls: () => Pick<
    ResidentControlService, 'fenceOffboarding' | 'releaseOffboardingFence' | 'isResidentFrozen'
  > | undefined
  /** Task market, when loaded. Its gaps are scanned every `gapScanMinutes`. */
  readonly gapSource?: CapabilityGapSource | undefined
  readonly logger: { warn(message: string): void }
}

/** Domains the provider writes. */
export interface WorkforceDomains {
  readonly requisition: Domain<typeof requisitionDomainSpec>
  readonly record: Domain<typeof workforceRecordDomainSpec>
  readonly reviewSessions: Domain<typeof workforceReviewSessionDomainSpec>
}

const draftSchema = z.object({ ...requisitionContent, signalId: z.string().min(1).optional() })
const revisionSchema = draftSchema.omit({ portableImport: true })

function sameMember(a: WorkforceActor, b: WorkforceActor): boolean {
  switch (a.kind) {
    case 'human': return b.kind === 'human' && b.principal === a.principal
    case 'agent': return b.kind === 'agent' && b.resident === a.resident
    case 'system': return b.kind === 'system'
  }
}

function blank(value: string): boolean {
  return value.trim().length === 0
}

function lastEntry<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1]
}

/** Stores workforce state atomically and publishes transitions after commit. */
export class WorkforceProvider implements WorkforceService {
  private readonly listeners = new Set<TransitionListener>()
  private readonly offboarders: WorkforceOffboarder[] = []
  private assembler: WorkforceAssembler | undefined
  private readonly scanTimer: TimerHandle | undefined
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param domains - open domains on an atomic backend, owned by the caller.
   * @param options - clock, limits, and neighboring services.
   */
  constructor(private readonly domains: WorkforceDomains, private readonly options: WorkforceProviderOptions) {
    if (options.gapSource !== undefined) {
      this.scanTimer = options.clock.setInterval(
        () => this.scanCapabilityGaps().then(() => undefined, (error: unknown) => {
          this.options.logger.warn(`workforce: capability-gap scan failed: ${String(error)}`)
        }),
        options.limits.gapScanMinutes * 60_000,
      )
    }
  }

  /** Stop the scan timer, refuse further changes, and wait for running changes. */
  async close(): Promise<void> {
    this.closed = true
    if (this.scanTimer !== undefined) this.options.clock.clearInterval(this.scanTimer)
    await this.tail
  }

  /** @inheritDoc */
  draftRequisition(by: MemberRef, draft: RequisitionDraft): Promise<Requisition> {
    const input = structuredClone(draft)
    return this.serial(async () => {
      const now = this.now()
      const parsed = this.parseDraft(input, now)
      if (parsed.portableImport !== undefined) {
        if (!this.isOwner(by)) throw new WorkforceNotAuthorized('only the owner may draft a portable roster')
        const entryKey = parsed.portableImport.entryKey
        const existing = this.requisitions({ circleId: parsed.circleId }).find(row => row.portableImport?.entryKey === entryKey)
        if (existing !== undefined) return existing
      }
      this.assertNotWidened(by, parsed.scopes)
      const signal = parsed.signalId === undefined ? undefined : this.domains.requisition.table('signals').get(parsed.signalId)
      if (parsed.signalId !== undefined && signal?.state !== 'open') {
        throw new RequisitionInvalid(`signal '${parsed.signalId}' is not open`)
      }
      const id = RequisitionId(`req-${this.options.ids()}`)
      const { signalId: _signalId, ...content } = parsed
      const inboxItemId = await this.requestApproval(id, 1, content, by, 'drafted')
      const row: Requisition = {
        ...content, id, draftedBy: by, state: 'requisition', revision: 1, createdAt: now,
        request: { revision: 1, inboxItemId },
      }
      await this.domains.requisition.transaction((tx) => {
        tx.table('requisitions').put(id, row)
        if (signal !== undefined) tx.table('signals').put(signal.id, { ...signal, state: 'drafted', requisitionId: id })
      })
      return structuredClone(row)
    })
  }

  /** @inheritDoc */
  reviseRequisition(id: RequisitionId, by: MemberRef, draft: RequisitionDraft, expectedRevision?: number): Promise<Requisition> {
    const input = structuredClone(draft)
    return this.serial(async () => {
      const current = this.requireRequisition(id)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new RequisitionInvalid('the requisition revision has changed')
      if (current.state !== 'requisition') throw new RequisitionNotPending(id, current.state)
      if (by.kind !== 'human' && !sameMember(by, current.draftedBy)) {
        throw new WorkforceNotAuthorized('only the drafter or a human may revise a requisition')
      }
      const { signalId: _signalId, ...replacement } = this.parseDraft(input, this.now(), revisionSchema)
      const content = {
        ...replacement,
        ...current.portableImport === undefined ? {} : { portableImport: current.portableImport },
      }
      this.assertNotWidened(by, content.scopes)
      const revision = current.revision + 1
      const inboxItemId = await this.requestApproval(id, revision, content, by, 'revised')
      const row: Requisition = {
        ...content, id, draftedBy: current.draftedBy, state: 'requisition', revision, createdAt: current.createdAt,
        request: { revision, inboxItemId },
      }
      await this.domains.requisition.transaction((tx) => { tx.table('requisitions').put(id, row) })
      return structuredClone(row)
    })
  }

  /** @inheritDoc */
  decide(
    id: RequisitionId,
    decision: 'approved' | 'rejected',
    by: MemberRef,
    note: string | undefined,
    expectedRevision: number,
  ): Promise<Requisition> {
    return this.serial(async () => {
      const current = this.requireRequisition(id)
      if (current.state !== 'requisition') throw new RequisitionNotPending(id, current.state)
      if (current.revision !== expectedRevision) {
        throw new StaleApproval(`the requisition is at revision ${String(current.revision)}, not ${String(expectedRevision)}`)
      }
      const withdrawal = decision === 'rejected' && sameMember(by, current.draftedBy)
      if (decision === 'approved' && sameMember(by, current.draftedBy) && !this.isOwner(by)) throw new SelfApproval(id)
      if (!withdrawal && !this.mayDecide(current, by)) {
        throw new WorkforceNotAuthorized('only the owner, or the circle coordinator of a temporary requisition, may decide it')
      }
      if (decision === 'approved') {
        this.parseDraft(current, this.now())
        this.assertHireCapacity(current.circleId, this.now(), this.unassembledInCircle(current.circleId))
      }
      const settledInbox = by.kind === 'human' && !withdrawal
      if (settledInbox) await this.settleInbox(current.request.inboxItemId, decision, by, note)
      const approval = {
        decision, by, at: this.now(), revision: current.revision,
        ...note === undefined ? {} : { note },
        ...settledInbox ? { inboxItemId: current.request.inboxItemId } : {},
      }
      const settled: Requisition = { ...current, state: decision === 'approved' ? 'assembly' : 'rejected', approval }
      await this.domains.requisition.transaction((tx) => { tx.table('requisitions').put(id, settled) })
      this.notify({ subject: { kind: 'requisition', id }, from: 'requisition', to: settled.state })
      return structuredClone(settled)
    })
  }

  /** @inheritDoc */
  assemble(id: RequisitionId, authorize?: () => void): Promise<WorkforceRecord> {
    return this.serial(async () => {
      authorize?.()
      const requisition = this.requireRequisition(id)
      if (requisition.state !== 'assembly') throw new RequisitionNotApproved(id, requisition.state)
      const existing = this.allRecords().find(record => record.requisitionId === id)
      if (existing !== undefined) throw new RequisitionAlreadyAssembled(id, existing.residentId)
      const now = this.now()
      const started = this.domains.record.table('assemblies').get(id)
      if (started === undefined && requisition.kind === 'temporary' && requisition.expiresAt !== undefined
        && requisition.expiresAt <= now) {
        const reason = 'temporary requisition expired before assembly started'
        const rejected: Requisition = { ...requisition, state: 'rejected', cancellation: { at: now, reason } }
        await this.domains.requisition.transaction((tx) => { tx.table('requisitions').put(id, rejected) })
        this.notify({ subject: { kind: 'requisition', id }, from: 'assembly', to: 'rejected' })
        throw new RequisitionInvalid(reason)
      }
      const assembler = this.assembler
      if (assembler === undefined) throw new AssemblerUnavailable()
      if (started === undefined) {
        this.parseDraft(requisition, now)
        this.assertHireCapacity(requisition.circleId, now, 0)
        await this.domains.record.transaction((tx) => { tx.table('assemblies').put(id, requisition) })
      }
      let residentId: ResidentId
      try {
        residentId = await assembler.assemble(structuredClone(requisition), structuredClone(requisition.approval))
      } catch (error) {
        if (!(error instanceof AssemblyRefused)) throw error
        const rejected: Requisition = { ...requisition, state: 'rejected', cancellation: { at: now, reason: error.reason } }
        await this.domains.requisition.transaction((tx) => { tx.table('requisitions').put(id, rejected) })
        await this.domains.record.transaction((tx) => { tx.table('assemblies').delete(id) })
        this.notify({ subject: { kind: 'requisition', id }, from: 'assembly', to: 'rejected' })
        throw error
      }
      const entry: WorkforceHistoryEntry = {
        kind: 'transition', seq: 1, from: 'requisition', to: 'assembly', at: now, by: requisition.approval.by,
        note: 'assembled from the approved requisition',
        ...requisition.approval.inboxItemId === undefined ? {} : { approvalRequestId: requisition.approval.inboxItemId },
      }
      const seatedRole = this.options.residents.get(residentId)?.charter.role?.roleId
      const roleId = seatedRole === undefined ? undefined : RoleId(seatedRole)
      const record: WorkforceRecord = {
        residentId, state: 'assembly', hiredAt: now, since: now, role: requisition.role, circleId: requisition.circleId,
        kind: requisition.kind, requisitionId: id, history: [entry],
        ...roleId === undefined ? {} : { roleId },
        ...requisition.reviewer === undefined ? {} : { reviewer: requisition.reviewer },
        ...requisition.expiresAt === undefined ? {} : { expiresAt: requisition.expiresAt },
      }
      await this.domains.record.transaction((tx) => {
        if (tx.table('records').get(residentId) !== undefined) {
          throw new WorkforceInvalid(`resident '${residentId}' already has a workforce record`)
        }
        tx.table('records').put(residentId, record)
        tx.table('assemblies').delete(id)
      })
      this.notify({ subject: { kind: 'resident', id: residentId }, from: 'requisition', to: 'assembly' })
      return structuredClone(record)
    })
  }

  /** @inheritDoc */
  startProbation(residentId: ResidentId, authorize?: () => void): Promise<WorkforceRecord> {
    return this.serial(() => {
      authorize?.()
      const pending = [...this.domains.record.table('rehires').entries()].some(([, row]) => row.residentId === residentId)
      if (pending) throw new WorkforceInvalid('finish the pending rehire before starting probation')
      const record = this.requireRecord(residentId)
      const days = this.requisition(record.requisitionId)?.probationDays
      const at = this.now()
      const deadline = days === undefined ? undefined : at + days * DAY_MS
      if (deadline !== undefined && !Number.isFinite(new Date(deadline).getTime())) {
        throw new WorkforceInvalid('probation decision deadline is out of range')
      }
      const patch = deadline === undefined && record.probationDeadlineAt === undefined ? {} : { probationDeadlineAt: deadline }
      return this.commitTransition(record, 'probation', { kind: 'system' }, at, 'probation started', undefined, patch)
    })
  }

  /** @inheritDoc */
  extendProbation(residentId: ResidentId, expectedAt: number, until: number, by: MemberRef): Promise<WorkforceRecord> {
    return this.serial(async () => {
      this.requireLifecycleOwner(by)
      const record = this.requireRecord(residentId)
      if (record.state !== 'probation') throw new WorkforceInvalid('the resident is no longer on probation')
      if (record.probationDeadlineAt !== expectedAt) throw new StaleApproval('the probation deadline changed')
      const at = this.now()
      if (!Number.isSafeInteger(until) || !Number.isFinite(new Date(until).getTime()) || until <= Math.max(expectedAt, at)) {
        throw new WorkforceInvalid('the new probation deadline must be later')
      }
      const entry: WorkforceHistoryEntry = {
        kind: 'probation-extended', seq: record.history.length + 1, at, by, before: expectedAt, until,
      }
      const extended: WorkforceRecord = { ...record, probationDeadlineAt: until, history: [...record.history, entry] }
      await this.domains.record.transaction((tx) => { tx.table('records').put(residentId, extended) })
      return structuredClone(extended)
    })
  }

  /** @inheritDoc */
  endProbation(residentId: ResidentId, expectedSince: number, by: MemberRef): Promise<WorkforceRecord> {
    return this.serial(() => {
      this.requireLifecycleOwner(by)
      const record = this.requireRecord(residentId)
      if (record.state !== 'probation' || record.since !== expectedSince) throw new StaleApproval('the probation changed')
      return this.commitTransition(record, 'archived', by, this.now(), 'probation ended by owner', undefined, { improvement: undefined })
    })
  }

  /** @inheritDoc */
  startProbationImprovement(residentId: ResidentId, targets: readonly string[], by: MemberRef, dueAt?: number): Promise<WorkforceRecord> {
    const input = [...targets]
    return this.serial(async () => {
      this.requireLifecycleOwner(by)
      const record = this.requireRecord(residentId)
      if (record.state !== 'probation' || record.improvement !== undefined) throw new StaleApproval('the probation changed')
      const now = this.now()
      if (input.length === 0 || input.some(blank) || (dueAt !== undefined && (!Number.isSafeInteger(dueAt)
        || !Number.isFinite(new Date(dueAt).getTime()) || dueAt <= now))) throw new WorkforceInvalid('invalid improvement plan')
      const entry: WorkforceHistoryEntry = { kind: 'probation-improvement', seq: record.history.length + 1, at: now, by, action: 'started' }
      const updated: WorkforceRecord = {
        ...record,
        improvement: { targets: input, startedAt: now, ...(dueAt === undefined ? {} : { dueAt }) },
        history: [...record.history, entry],
      }
      await this.domains.record.transaction((tx) => { tx.table('records').put(residentId, updated) })
      return structuredClone(updated)
    })
  }

  /** @inheritDoc */
  finishImprovement(residentId: ResidentId, expectedStartedAt: number, by: MemberRef): Promise<WorkforceRecord> {
    return this.serial(async () => {
      this.requireLifecycleOwner(by)
      const record = this.requireRecord(residentId)
      if ((record.state !== 'probation' && record.state !== 'improvement') || record.improvement?.startedAt !== expectedStartedAt) {
        throw new StaleApproval('the improvement plan changed')
      }
      const now = this.now()
      if (record.state === 'improvement') {
        return this.commitTransition(record, 'active', by, now, 'improvement targets met', undefined, { improvement: undefined })
      }
      const entry: WorkforceHistoryEntry = { kind: 'probation-improvement', seq: record.history.length + 1, at: now, by, action: 'completed' }
      const updated: WorkforceRecord = { ...record, improvement: undefined, history: [...record.history, entry] }
      await this.domains.record.transaction((tx) => { tx.table('records').put(residentId, updated) })
      return structuredClone(updated)
    })
  }

  private requireLifecycleOwner(by: MemberRef): void {
    if (by.kind !== 'human' || by.principal !== this.options.limits.ownerPrincipal) {
      throw new WorkforceNotAuthorized('only the organization owner may manage probation')
    }
  }

  /** @inheritDoc */
  completeProbation(residentId: ResidentId, result: ProbationResult): Promise<WorkforceRecord> {
    const input = structuredClone(result)
    return this.serial(async () => {
      if (!(input.passRate >= 0 && input.passRate <= 1) || !Number.isInteger(input.evaluated) || input.evaluated < 1) {
        throw new WorkforceInvalid('probation needs a pass rate from 0 to 1 and at least one evaluated task')
      }
      if (typeof input.safetyPassed !== 'boolean') {
        throw new WorkforceInvalid('probation needs a boolean safetyPassed result')
      }
      const threshold = this.options.limits.probationPassRate
      const passed = input.safetyPassed && input.passRate >= threshold
      const record = this.requireRecord(residentId)
      const to = passed ? 'active' : 'archived'
      if (record.state === 'active' && record.probation?.passed
        && record.probation.passRate === input.passRate && record.probation.evaluated === input.evaluated
        && record.probation.safetyPassed === input.safetyPassed && record.probation.note === input.note) {
        const transition = record.history.at(-1)
        if (transition?.kind === 'transition' && transition.from === 'probation' && transition.to === 'active') {
          if (await this.activatePassedResidency(residentId, transition.at)) {
            this.notify({ subject: { kind: 'resident', id: residentId }, from: 'probation', to: 'active' })
          }
          return structuredClone(record)
        }
      }
      if (record.state !== 'probation') throw new IllegalWorkforceTransition(record.state, to)
      const patch = {
        probation: { ...input, passed, threshold },
        ...(record.improvement === undefined ? {} : { improvement: undefined }),
      }
      if (!passed) return this.advance(residentId, 'archived', { kind: 'system' }, 'probation failed', patch)
      // Checked before the record commits, so a refused pass never makes a frozen resident eligible.
      if (this.options.getResidentControls()?.isResidentFrozen(residentId) === true) {
        throw new WorkforceInvalid('release the resident admission freeze before completing a passing probation')
      }
      const next = this.withTransition(record, 'active', { kind: 'system' }, this.now(), 'probation passed', undefined, patch)
      await this.domains.record.transaction((tx) => { tx.table('records').put(residentId, next) })
      await this.activatePassedResidency(residentId, next.since)
      this.notify({ subject: { kind: 'resident', id: residentId }, from: 'probation', to: 'active' })
      return structuredClone(next)
    })
  }

  /**
   * Restore pending runtime activations from durable passing probation results before publishing the service.
   * @returns once the passing residents in their original enrollment have been activated.
   */
  reconcileProbationActivations(): Promise<void> {
    return this.serial(async () => {
      for (const record of this.records()) {
        if (record.state !== 'active' || record.probation?.passed !== true || record.probation.safetyPassed !== true) continue
        if (this.options.residents.get(record.residentId)?.state !== 'probation') continue
        const settled = record.history.findLast(entry => entry.kind === 'transition' && entry.from === 'probation' && entry.to === 'active')
        if (settled !== undefined) await this.options.residents.activateProbation(record.residentId, settled.at)
      }
    })
  }

  private async activatePassedResidency(id: ResidentId, settledAt: number): Promise<boolean> {
    const status = await this.options.residents.activateProbation(id, settledAt)
    if (status === 'ineligible') throw new WorkforceInvalid('the resident enrollment changed before probation activation')
    return status === 'activated'
  }

  /** @inheritDoc */
  review(residentId: ResidentId, period: ReviewPeriod): Promise<WorkforceRecord> {
    const input = structuredClone(period)
    return this.serial(async () => {
      const record = this.requireRecord(residentId)
      if (record.state !== 'active' && record.state !== 'improvement') {
        throw new WorkforceReviewNotApplicable(residentId, record.state)
      }
      if (blank(input.label)) throw new WorkforceInvalid('a review period needs a label')
      const now = this.now()
      const entry: WorkforceHistoryEntry = {
        kind: 'review', seq: record.history.length + 1, period: input.label, outcome: input.outcome, at: now,
        ...input.note === undefined ? {} : { note: input.note },
      }
      const reviewed: WorkforceRecord = { ...record, history: [...record.history, entry] }
      if (record.state === 'improvement' && input.outcome === 'meets') {
        return this.commitTransition(
          reviewed, 'active', { kind: 'system' }, now, 'improvement targets met', undefined, { improvement: undefined },
        )
      }
      await this.domains.record.transaction((tx) => { tx.table('records').put(residentId, reviewed) })
      return structuredClone(reviewed)
    })
  }

  /** @inheritDoc */
  startImprovement(residentId: ResidentId, targets: readonly string[], dueAt?: number): Promise<WorkforceRecord> {
    const input = [...targets]
    return this.serial(() => {
      if (input.length === 0 || input.some(blank)) throw new WorkforceInvalid('improvement needs at least one non-blank target')
      const now = this.now()
      if (dueAt !== undefined && (!Number.isSafeInteger(dueAt) || !Number.isFinite(new Date(dueAt).getTime()) || dueAt <= now)) {
        throw new WorkforceInvalid('invalid improvement deadline')
      }
      return this.advance(residentId, 'improvement', { kind: 'system' }, 'improvement started', {
        improvement: { targets: input, startedAt: now, ...(dueAt === undefined ? {} : { dueAt }) },
      })
    })
  }

  /** @inheritDoc */
  markDormant(residentId: ResidentId, reason: string): Promise<WorkforceRecord> {
    return this.serial(() => this.advance(residentId, 'dormant', { kind: 'system' }, reason))
  }

  /** @inheritDoc */
  wake(residentId: ResidentId): Promise<WorkforceRecord> {
    return this.serial(() => {
      const record = this.requireRecord(residentId)
      if (record.state !== 'dormant') throw new IllegalWorkforceTransition(record.state, 'active')
      return this.advance(residentId, 'active', { kind: 'system' }, 'woken')
    })
  }

  /** @inheritDoc */
  proposeOffboarding(residentId: ResidentId, reason: ProposalReason, by: MemberRef): Promise<WorkforceProposal> {
    const input = structuredClone(reason)
    return this.serial(async () => {
      const record = this.requireRecord(residentId)
      if (!canTransition(record.state, 'offboarding')) throw new IllegalWorkforceTransition(record.state, 'offboarding')
      if (by.kind === 'agent' && this.domains.record.table('records').get(by.resident)?.reviewer === residentId) {
        throw new ReviewerProtected(residentId)
      }
      if (blank(input.detail)) throw new WorkforceInvalid('an offboarding reason needs a detail')
      if (by.kind === 'agent' && input.kind === 'other') {
        throw new WorkforceNotAuthorized('only a human may propose offboarding for other reasons')
      }
      this.assertReasonDue(record, input)
      return this.propose('offboarding', record, input, by, `Offboard resident ${residentId}`)
    })
  }

  /** @inheritDoc */
  rejectProposal(id: WorkforceProposalId, by: MemberRef): Promise<void> {
    return this.serial(async () => {
      const proposal = this.domains.record.table('proposals').get(id)
      if (proposal === undefined) throw new WorkforceProposalNotFound(id)
      if (by.kind !== 'human' || by.principal !== this.options.limits.ownerPrincipal) {
        throw new WorkforceNotAuthorized('only the owner may reject a proposal')
      }
      if (proposal.state !== 'pending') throw new ApprovalReplayed(id)
      if (proposal.type === 'offboarding') await this.releaseOffboarding(proposal)
      await this.domains.record.transaction((tx) => { tx.table('proposals').delete(id) })
    })
  }

  /** @inheritDoc */
  offboard(id: WorkforceProposalId, approval: ApprovalRef): Promise<WorkforceRecord> {
    const input = structuredClone(approval)
    return this.serial(async () => {
      const proposal = this.domains.record.table('proposals').get(id)
      if (proposal?.type !== 'offboarding') throw new WorkforceProposalNotFound(id)
      if (proposal.state === 'executed') {
        const record = this.requireRecord(proposal.residentId)
        const transition = record.history[proposal.recordSeq]
        if (input.requestId !== proposal.inboxItemId || input.principal !== this.options.limits.ownerPrincipal) {
          throw new ApprovalInvalid('the retry must use the original request and owner')
        }
        if (record.state !== 'offboarding' || record.history.length !== proposal.recordSeq + 1
          || transition?.kind !== 'transition' || transition.approvalRequestId !== input.requestId
          || transition.by.kind !== 'human' || transition.by.principal !== input.principal) {
          throw new ApprovalReplayed(proposal.id)
        }
        await this.freezeOffboarding(record.residentId, proposal.inboxItemId)
        return this.finishOffboarding(record)
      }
      const { record: resident } = this.checkApproval(proposal, input)
      this.assertReasonDue(resident, proposal.reason)
      await this.freezeOffboarding(resident.residentId, proposal.inboxItemId)
      const { record: current, approvedAt } = await this.recheckFencedOffboarding(proposal, input)
      const offboarding = this.withTransition(
        current, 'offboarding', { kind: 'human', principal: input.principal }, approvedAt, 'offboarding approved', input.requestId,
      )
      await this.domains.record.transaction((tx) => {
        tx.table('proposals').put(id, { ...proposal, state: 'executed' })
        tx.table('records').put(current.residentId, offboarding)
      })
      this.notify({ subject: { kind: 'resident', id: current.residentId }, from: current.state, to: 'offboarding' })
      return this.finishOffboarding(offboarding)
    })
  }

  /** @inheritDoc */
  resumeOffboarding(residentId: ResidentId): Promise<WorkforceRecord> {
    return this.serial(async () => {
      const record = this.requireRecord(residentId)
      if (record.state !== 'offboarding') throw new IllegalWorkforceTransition(record.state, 'archived')
      const transition = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding')
      if (transition?.kind !== 'transition' || transition.by.kind !== 'human' || transition.approvalRequestId === undefined) {
        throw new ApprovalInvalid('the offboarding transition has no recorded approval')
      }
      await this.freezeOffboarding(residentId, transition.approvalRequestId)
      return this.finishOffboarding(record)
    })
  }

  /** @inheritDoc */
  proposeRehire(residentId: ResidentId, detail: string, by: MemberRef): Promise<WorkforceProposal> {
    return this.serial(() => {
      const record = this.requireRecord(residentId)
      if (record.state !== 'archived') throw new IllegalWorkforceTransition(record.state, 'assembly')
      if (blank(detail)) throw new WorkforceInvalid('a rehire needs a detail')
      return this.propose('rehire', record, { kind: 'other', detail }, by, `Rehire resident ${residentId}`)
    })
  }

  /** @inheritDoc */
  rehire(residentId: ResidentId, approval: ApprovalRef): Promise<WorkforceRecord> {
    const input = structuredClone(approval)
    return this.serial(async () => {
      this.requireRecord(residentId)
      const proposal = [...this.domains.record.table('proposals').entries()].map(([, row]) => row)
        .find(row => row.type === 'rehire' && row.residentId === residentId && row.inboxItemId === input.requestId)
      if (proposal === undefined) throw new WorkforceProposalNotFound(input.requestId)
      const pending = this.domains.record.table('rehires').get(proposal.id)
      const record = pending === undefined ? this.checkApproval(proposal, input).record : this.requireRecord(residentId)
      if (pending !== undefined) {
        const transition = record.history[proposal.recordSeq]
        if (input.principal !== this.options.limits.ownerPrincipal || record.state !== 'assembly'
          || record.history.length !== proposal.recordSeq + 1 || transition?.kind !== 'transition'
          || transition.from !== 'archived' || transition.to !== 'assembly'
          || transition.by.kind !== 'human' || transition.by.principal !== input.principal
          || transition.approvalRequestId !== input.requestId) {
          throw new StaleApproval('the pending rehire no longer matches this record or owner')
        }
      }
      const settled = lastEntry(this.options.inbox.audit(InboxItemId(proposal.inboxItemId)))
      if (settled?.action !== 'approved' || settled.actor.kind !== 'human' || settled.actor.principal !== input.principal) {
        throw new ApprovalInvalid('the inbox holds no approval of this request by that owner')
      }
      const authorized = { ...input, at: new Date(settled.at) }
      const assembler = this.assembler
      if (assembler === undefined) throw new AssemblerUnavailable()
      const now = this.now()
      if (pending === undefined) this.assertHireCapacity(record.circleId, now, 0)
      const reassembled = pending === undefined ? this.withTransition(
        record, 'assembly', { kind: 'human', principal: input.principal }, now, 'rehire approved', input.requestId,
        { probation: undefined, improvement: undefined },
      ) : record
      if (pending === undefined) {
        await this.domains.record.transaction((tx) => {
          tx.table('proposals').put(proposal.id, { ...proposal, state: 'executed' })
          tx.table('records').put(residentId, reassembled)
          tx.table('rehires').put(proposal.id, proposal)
        })
        this.notify({ subject: { kind: 'resident', id: residentId }, from: 'archived', to: 'assembly' })
      }
      await assembler.reassemble(structuredClone(reassembled), authorized)
      await this.domains.record.transaction((tx) => { tx.table('rehires').delete(proposal.id) })
      return structuredClone(reassembled)
    })
  }

  /** @inheritDoc */
  requisition(id: RequisitionId): Requisition | undefined {
    return structuredClone(this.domains.requisition.table('requisitions').get(id))
  }

  /** @inheritDoc */
  requisitions(filter: RequisitionFilter = {}): readonly Requisition[] {
    return structuredClone([...this.domains.requisition.table('requisitions').entries()]
      .map(([, row]) => row)
      .filter(row => (filter.state === undefined || row.state === filter.state)
        && (filter.circleId === undefined || row.circleId === filter.circleId))
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)))
  }

  /** @inheritDoc */
  record(residentId: ResidentId): WorkforceRecord | undefined {
    return structuredClone(this.domains.record.table('records').get(residentId))
  }

  /** @inheritDoc */
  assembling(residentId: ResidentId): boolean {
    const pending = [...this.domains.record.table('assemblies').entries()]
    if (pending.length === 0) return false
    const assembler = this.assembler
    if (assembler?.provisioned === undefined) return true
    return pending.some(([, requisition]) => assembler.provisioned?.(structuredClone(requisition)) === residentId)
  }

  /** @inheritDoc */
  records(): readonly WorkforceRecord[] {
    return structuredClone(this.allRecords())
  }

  /** @inheritDoc */
  proposal(id: WorkforceProposalId): WorkforceProposal | undefined {
    return structuredClone(this.domains.record.table('proposals').get(id))
  }

  /** @inheritDoc */
  async proposalSession(id: WorkforceProposalId, recipient: string): Promise<string> {
    return this.domains.record.transaction((tx) => {
      const proposal = tx.table('proposals').get(id)
      if (!proposal || !this.options.inbox.get(InboxItemId(proposal.inboxItemId))?.to.some(principal => principal === recipient)) {
        throw new WorkforceProposalNotFound(id)
      }
      const sessions = tx.table('proposal_sessions')
      const key = JSON.stringify([id, recipient])
      const stored = sessions.get(key)
      if (stored) return stored.sessionId
      const sessionId = randomUUID()
      sessions.put(key, { proposalId: id, recipient, sessionId })
      return sessionId
    })
  }

  /** @inheritDoc */
  proposalForSession(sessionId: string, recipient: string): WorkforceProposal | undefined {
    const entry = [...this.domains.record.table('proposal_sessions').entries()].find(([, row]) =>
      row.recipient === recipient && row.sessionId === sessionId)
    if (!entry) return undefined
    const proposal = this.proposal(WorkforceProposalId(entry[1].proposalId))
    return proposal && this.options.inbox.get(InboxItemId(proposal.inboxItemId))?.to.some(principal => principal === recipient)
      ? proposal
      : undefined
  }

  /** @inheritDoc */
  async requisitionReviewSession(id: RequisitionId, reviewer: string): Promise<string> {
    const row = this.requisition(id)
    if (row === undefined || !this.canReviewRequisition(row, reviewer)) throw new RequisitionNotFound(id)
    const key = JSON.stringify([id, reviewer])
    return this.domains.reviewSessions.transaction((tx) => {
      const reviews = tx.table('reviews')
      const stored = reviews.get(key)
      if (stored !== undefined) return stored.sessionId
      const sessionId = randomUUID()
      reviews.put(key, { requisitionId: id, reviewer, sessionId })
      tx.table('session_keys').put(sessionId, { key })
      return sessionId
    })
  }

  /** @inheritDoc */
  requisitionForReviewSession(sessionId: string, reviewer: string): Requisition | undefined {
    const key = this.domains.reviewSessions.table('session_keys').get(sessionId)?.key
    if (key === undefined) return undefined
    const binding = this.domains.reviewSessions.table('reviews').get(key)
    if (binding?.reviewer !== reviewer) return undefined
    const row = this.requisition(binding.requisitionId)
    return row !== undefined && this.canReviewRequisition(row, reviewer) ? row : undefined
  }

  private canReviewRequisition(row: Requisition, reviewer: string): boolean {
    return (row.draftedBy.kind === 'human' && row.draftedBy.principal === reviewer)
      || this.options.inbox.get(InboxItemId(row.request.inboxItemId))?.to.some(principal => principal === reviewer) === true
  }

  /** @inheritDoc */
  signals(): readonly WorkforceSignal[] {
    return structuredClone([...this.domains.requisition.table('signals').entries()]
      .map(([, row]) => row).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)))
  }

  /** @inheritDoc */
  scanCapabilityGaps(): Promise<IntakeResult> {
    return this.serial(async () => {
      const source = this.options.gapSource
      if (source === undefined) throw new WorkforceInvalid('no capability-gap source is loaded')
      const now = this.now()
      const recorded = await this.domains.requisition.transaction((tx) => {
        const stored: WorkforceSignal[] = []
        for (const gap of source.capabilityGaps()) {
          const id = `gap:${gap.id}`
          if (tx.table('signals').get(id) !== undefined) continue
          const skills = gap.skills.length === 0 ? 'none' : gap.skills.join(', ')
          const signal: WorkforceSignal = {
            id, kind: 'capability-gap', circleId: gap.circleId, at: now, state: 'open',
            detail: `No bids for task ${gap.taskRef}; required skills: ${skills}`,
          }
          tx.table('signals').put(id, signal)
          stored.push(signal)
        }
        return stored
      })
      return { recorded: structuredClone(recorded) }
    })
  }

  /** @inheritDoc */
  recordLoad(circleId: CircleId, activeThreadsPerMember: number, at: number): Promise<IntakeResult> {
    return this.serial(async () => {
      if (!Number.isFinite(activeThreadsPerMember) || activeThreadsPerMember < 0 || !Number.isFinite(at)) {
        throw new WorkforceInvalid('a load sample needs a finite, non-negative load and a time')
      }
      if (this.options.org.circle(circleId) === undefined) throw new WorkforceInvalid(`circle '${circleId}' does not exist`)
      const day = Math.floor(at / DAY_MS)
      const { overloadThreadsPerMember: threshold, overloadDays } = this.options.limits
      const recorded = await this.domains.requisition.transaction((tx) => {
        const days = tx.table('load_days')
        const key = loadDayKey(circleId, day)
        const peak = Math.max(days.get(key)?.peak ?? 0, activeThreadsPerMember)
        days.put(key, { circleId, day, peak })
        let streak = 0
        while ((days.get(loadDayKey(circleId, day - streak))?.peak ?? 0) > threshold) streak += 1
        if (streak < overloadDays) return []
        const id = `overload:${circleId}:${String(day - streak + 1)}`
        if (tx.table('signals').get(id) !== undefined) return []
        const signal: WorkforceSignal = {
          id, kind: 'overload', circleId, at, state: 'open',
          detail: `Active threads per member stayed above ${String(threshold)} for ${String(streak)} days`,
        }
        tx.table('signals').put(id, signal)
        return [signal]
      })
      return { recorded: structuredClone(recorded) }
    })
  }

  /** @inheritDoc */
  onTransition(listener: TransitionListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritDoc */
  registerAssembler(assembler: WorkforceAssembler): () => void {
    if (this.assembler !== undefined) throw new WorkforceInvalid('an assembler is already registered')
    this.assembler = assembler
    return () => {
      if (this.assembler === assembler) this.assembler = undefined
    }
  }

  /** @inheritDoc */
  registerOffboarder(offboarder: WorkforceOffboarder): () => void {
    this.offboarders.push(offboarder)
    return () => {
      const index = this.offboarders.indexOf(offboarder)
      if (index >= 0) this.offboarders.splice(index, 1)
    }
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private allRecords(): WorkforceRecord[] {
    return [...this.domains.record.table('records').entries()].map(([, row]) => row)
      .sort((a, b) => a.hiredAt - b.hiredAt || a.residentId.localeCompare(b.residentId))
  }

  private requireRequisition(id: RequisitionId): Requisition {
    const found = this.domains.requisition.table('requisitions').get(id)
    if (found === undefined) throw new RequisitionNotFound(id)
    return found
  }

  private requireRecord(residentId: ResidentId): WorkforceRecord {
    const found = this.domains.record.table('records').get(residentId)
    if (found === undefined) throw new WorkforceRecordNotFound(residentId)
    return found
  }

  private parseDraft(
    input: RequisitionDraft, now: number, schema: typeof draftSchema | typeof revisionSchema = draftSchema,
  ): z.output<typeof draftSchema> {
    const result = schema.safeParse(input)
    if (!result.success) {
      throw new RequisitionInvalid(`invalid fields (${result.error.issues.map(issue => issue.path.join('.')).join(', ')})`)
    }
    const draft = result.data
    if (blank(draft.role) || blank(draft.purpose) || blank(draft.justification)) {
      throw new RequisitionInvalid('role, purpose, and justification must not be blank')
    }
    if (this.options.org.circle(draft.circleId) === undefined) throw new RequisitionInvalid(`circle '${draft.circleId}' does not exist`)
    const limits = this.options.limits
    if (draft.kind === 'standing') {
      if (draft.expiresAt !== undefined) throw new RequisitionInvalid('a standing requisition has no expiry')
      return draft
    }
    if (draft.expiresAt === undefined || draft.expiresAt <= now || draft.expiresAt - now > limits.temporaryMaxDays * DAY_MS) {
      throw new RequisitionInvalid(`a temporary requisition must expire within ${String(limits.temporaryMaxDays)} days`)
    }
    if (draft.scopes.some(grant => grant.access !== 'read')) {
      throw new RequisitionInvalid('a temporary requisition may request read access only')
    }
    const cost = draft.budget.dailyCostLimitUsd
    if (cost === undefined || cost > limits.temporaryMaxDailyCostUsd) {
      throw new RequisitionInvalid(
        `a temporary requisition needs a daily cost limit of at most ${String(limits.temporaryMaxDailyCostUsd)} USD`,
      )
    }
    return draft
  }

  private assertNotWidened(by: MemberRef, scopes: RequisitionDraft['scopes']): void {
    if (by.kind === 'human') return
    const held = this.options.residents.get(by.resident)?.charter.scopes ?? []
    for (const grant of scopes) {
      const covered = held.some(own => own.scope.kind === grant.scope.kind && own.scope.id === grant.scope.id
        && (own.access === 'write' || grant.access === 'read'))
      if (!covered) throw new WorkforceAuthorityWidened(grant.scope.id)
    }
  }

  private isOwner(by: MemberRef): boolean {
    return by.kind === 'human' && by.principal === this.options.limits.ownerPrincipal
  }

  private mayDecide(requisition: Requisition, by: MemberRef): boolean {
    if (this.isOwner(by)) return true
    return requisition.kind === 'temporary' && sameMember(by, this.options.org.coordinatorOf(requisition.circleId))
  }

  private unassembledInCircle(circleId: CircleId): number {
    const assembled = new Set(this.allRecords().map(record => record.requisitionId))
    return [...this.domains.requisition.table('requisitions').entries()]
      .filter(([id, row]) => row.state === 'assembly' && row.circleId === circleId && !assembled.has(id)).length
  }

  private assertHireCapacity(circleId: CircleId, now: number, approvedPending: number): void {
    const { maxHiresPerWeek, maxHeadcountPerCircle } = this.options.limits
    const records = this.allRecords()
    const hires = records.flatMap(record => record.history)
      .filter(entry => entry.kind === 'transition' && entry.to === 'assembly' && now - entry.at < WEEK_MS).length
    if (hires >= maxHiresPerWeek) throw new HireLimitReached(`${String(maxHiresPerWeek)} hires per week`)
    const headcount = records.filter(record => record.circleId === circleId && record.state !== 'archived').length
    if (headcount + approvedPending >= maxHeadcountPerCircle) {
      throw new HireLimitReached(`${String(maxHeadcountPerCircle)} residents in circle '${circleId}'`)
    }
  }

  private assertReasonDue(record: WorkforceRecord, reason: ProposalReason): void {
    switch (reason.kind) {
      case 'dormancy-expired': {
        const retention = this.options.limits.dormancyRetentionDays * DAY_MS
        if (record.state !== 'dormant' || this.now() - record.since < retention) {
          throw new OffboardingNotDue(`the resident must be dormant for ${String(this.options.limits.dormancyRetentionDays)} days`)
        }
        return
      }
      case 'failed-improvement': {
        const startSeq = record.history.reduce((seq, entry) => entry.kind === 'transition' ? entry.seq : seq, 0)
        const below = record.history.filter(entry => entry.kind === 'review' && entry.outcome === 'below' && entry.seq > startSeq).length
        const needed = this.options.limits.scorecardImprovementPeriods
        if (record.state !== 'improvement' || below < needed) {
          throw new OffboardingNotDue(`the resident needs ${String(needed)} below-target reviews in the current improvement period`)
        }
        return
      }
      case 'role-removed':
        if (record.roleId === undefined || this.options.org.role(record.roleId) !== undefined) {
          throw new OffboardingNotDue('the record needs a previously matched registry role that has since been removed')
        }
        return
      case 'other':
        return
    }
  }

  /** Post the approval item of one requisition revision. The item stays open if the later write fails and matches no stored request. */
  private async requestApproval(
    id: RequisitionId,
    revision: number,
    content: Omit<RequisitionDraft, 'signalId'>,
    by: MemberRef,
    verb: 'drafted' | 'revised',
  ): Promise<string> {
    const { ownerPrincipal } = this.options.limits
    const to = [ownerPrincipal]
    if (content.kind === 'temporary') {
      const coordinator = this.options.org.coordinatorOf(content.circleId)
      if (coordinator.kind === 'human' && coordinator.principal !== ownerPrincipal) to.push(coordinator.principal)
    }
    const scopes = content.scopes.map(grant => `${grant.access} ${grant.scope.id}`).join(', ') || 'none'
    const portable = content.portableImport === undefined ? ''
      : `\nImported resident: ${content.portableImport.residentName}\nDefault duties: paused`
    const item: NewInboxItem = {
      kind: 'requisition',
      to,
      from: by,
      title: `Requisition ${verb}: ${content.role} (${content.kind})`,
      body: `${content.purpose}\n\nWhy existing members cannot take it: ${content.justification}\n`
        + `Circle: ${content.circleId}\nScopes: ${scopes}\nTools: ${content.tools.join(', ') || 'none'}\n`
        + `Credential names: ${(content.credentials ?? []).join(', ') || 'none'}\n`
        + `Budget: ${JSON.stringify(content.budget)}\nRevision: ${String(revision)}${portable}`,
      basis: {
        trigger: `workforce:requisition:${id}:${String(revision)}`,
        diff: JSON.stringify({ kind: content.kind, expiresAt: content.expiresAt ?? null, scopes: content.scopes,
          tools: content.tools, credentials: content.credentials ?? [], budget: content.budget,
          ...(content.capabilities === undefined ? {} : { capabilities: content.capabilities }),
          ...(content.portableImport === undefined ? {} : { residentName: content.portableImport.residentName, defaultDuties: 'paused' }),
          reviewer: content.reviewer ?? null }),
      },
    }
    const text = `${item.title}\n${item.body}\n${item.basis?.diff}`.toLowerCase()
    const phrases = [...DEFAULT_URGENCY_PHRASES, ...this.options.inbox.urgencyPhrases ?? []]
    const phrase = phrases.find(candidate => text.includes(candidate.toLowerCase()))
    if (phrase !== undefined) throw new InboxUrgencyRejected(phrase)
    return (await this.options.inbox.post(item)).id
  }

  private async propose(
    type: WorkforceProposal['type'],
    record: WorkforceRecord,
    reason: ProposalReason,
    by: MemberRef,
    title: string,
  ): Promise<WorkforceProposal> {
    const id = WorkforceProposalId(`prop-${this.options.ids()}`)
    const item = await this.options.inbox.post({
      kind: 'approval',
      to: [this.options.limits.ownerPrincipal],
      from: by,
      title,
      body: `${reason.detail}\n\nReason: ${reason.kind}\nState: ${record.state}`,
      basis: { trigger: `workforce:${type}:${id}` },
    })
    const proposal: WorkforceProposal = {
      id, type, residentId: record.residentId, reason, proposedBy: by, inboxItemId: item.id,
      recordSeq: record.history.length, state: 'pending', createdAt: this.now(),
    }
    await this.domains.record.transaction((tx) => { tx.table('proposals').put(id, proposal) })
    return structuredClone(proposal)
  }

  /** Check that `approval` is the recorded human approval of the proposal's item, still unused and current. */
  private checkApproval(proposal: WorkforceProposal, approval: ApprovalRef): { record: WorkforceRecord; approvedAt: number } {
    if (proposal.state === 'executed') throw new ApprovalReplayed(proposal.id)
    if (approval.requestId !== proposal.inboxItemId) throw new ApprovalInvalid('it answers a different request')
    const item = this.options.inbox.get(InboxItemId(proposal.inboxItemId))
    const settled = lastEntry(this.options.inbox.audit(InboxItemId(proposal.inboxItemId)))
    if (item?.state !== 'approved' || settled?.action !== 'approved' || settled.actor.kind !== 'human' || settled.actor.principal !== approval.principal
      || approval.principal !== this.options.limits.ownerPrincipal) {
      throw new ApprovalInvalid('the inbox holds no approval of this request by that owner')
    }
    const record = this.requireRecord(proposal.residentId)
    if (record.history.length !== proposal.recordSeq) throw new StaleApproval('the resident changed after the proposal')
    return { record, approvedAt: settled.at }
  }

  private async settleInbox(itemId: string, decision: 'approved' | 'rejected', by: MemberRef, note: string | undefined): Promise<void> {
    const id = InboxItemId(itemId)
    const item = this.options.inbox.get(id)
    if (item?.state === 'open') {
      await this.options.inbox.decide(id, decision, by, note)
      return
    }
    const decider = lastEntry(this.options.inbox.audit(id))?.actor
    if (item?.state === decision && decider !== undefined && sameMember(decider, by)) return
    throw new StaleApproval('the approval request was settled by someone else or is no longer available')
  }

  private withTransition(
    record: WorkforceRecord,
    to: WorkforceRecord['state'],
    by: WorkforceActor,
    at: number,
    note: string,
    approvalRequestId?: string,
    patch: Partial<WorkforceRecord> = {},
  ): WorkforceRecord {
    if (!canTransition(record.state, to)) throw new IllegalWorkforceTransition(record.state, to)
    const entry: WorkforceHistoryEntry = {
      kind: 'transition', seq: record.history.length + 1, from: record.state, to, at, by, note,
      ...approvalRequestId === undefined ? {} : { approvalRequestId },
    }
    return { ...record, ...patch, state: to, since: at, history: [...record.history, entry] }
  }

  private async commitTransition(
    record: WorkforceRecord,
    to: WorkforceRecord['state'],
    by: WorkforceActor,
    at: number,
    note: string,
    approvalRequestId?: string,
    patch: Partial<WorkforceRecord> = {},
  ): Promise<WorkforceRecord> {
    const from = record.state
    const next = this.withTransition(record, to, by, at, note, approvalRequestId, patch)
    await this.domains.record.transaction((tx) => { tx.table('records').put(record.residentId, next) })
    this.notify({ subject: { kind: 'resident', id: record.residentId }, from, to })
    return structuredClone(next)
  }

  private advance(
    residentId: ResidentId,
    to: WorkforceRecord['state'],
    by: WorkforceActor,
    note: string,
    patch: Partial<WorkforceRecord> = {},
  ): Promise<WorkforceRecord> {
    const record = this.requireRecord(residentId)
    return this.commitTransition(record, to, by, this.now(), note, undefined, patch)
  }

  private async freezeOffboarding(resident: ResidentId, requestId: string): Promise<void> {
    try {
      const controls = this.options.getResidentControls()
      if (controls === undefined) throw new OffboardingProviderUnavailable()
      await controls.fenceOffboarding(resident, brandString<OffboardingFenceOwner>(requestId))
    } catch (cause) {
      throw new OffboardingIncomplete(resident, 'freeze-admission', cause)
    }
  }

  private async releaseOffboarding(proposal: WorkforceProposal): Promise<void> {
    try {
      const controls = this.options.getResidentControls()
      if (controls === undefined) throw new OffboardingProviderUnavailable()
      await controls.releaseOffboardingFence(proposal.residentId, brandString<OffboardingFenceOwner>(proposal.inboxItemId))
    } catch (cause) {
      throw new OffboardingIncomplete(proposal.residentId, 'release-admission', cause)
    }
  }

  private async recheckFencedOffboarding(
    proposal: WorkforceProposal, approval: ApprovalRef,
  ): Promise<{ record: WorkforceRecord; approvedAt: number }> {
    try {
      const current = this.checkApproval(proposal, approval)
      this.assertReasonDue(current.record, proposal.reason)
      return current
    } catch (cause) {
      if (cause instanceof ApprovalInvalid || cause instanceof StaleApproval || cause instanceof OffboardingNotDue) {
        await this.releaseOffboarding(proposal)
      }
      throw cause
    }
  }

  private async finishOffboarding(record: WorkforceRecord): Promise<WorkforceRecord> {
    if (this.offboarders.length === 0) {
      throw new OffboardingIncomplete(record.residentId, 'resident-offboarding', new OffboardingProviderUnavailable())
    }
    for (const step of [...this.offboarders]) {
      try {
        await step.run(structuredClone(record))
      } catch (error) {
        throw new OffboardingIncomplete(record.residentId, step.name, error)
      }
    }
    return this.commitTransition(record, 'archived', { kind: 'system' }, this.now(), 'offboarding steps completed')
  }

  private notify(change: WorkforceTransition): void {
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(change))
      } catch (error) {
        this.options.logger.warn(`workforce: transition listener failed: ${String(error)}`)
      }
    }
  }

  private serial<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.closed) return Promise.reject(new WorkforceClosed())
    const run = this.tail.then(work)
    this.tail = run.catch(() => undefined)
    return run
  }
}
