/**
 * Provider of `ctx.experiments`: alternate two charter or skill versions on one duty, then keep the better scorecard.
 * @module @moonweaveai/dsh-experimental-workforce/experiments
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import type { CircleId, DecisionRecord, DecisionRecordId } from '@moonweaveai/dsh-experimental-org'
import { charterPatchSchema, residentIdentityFields } from '@moonweaveai/dsh-experimental-resident'
import type { ProtectedField } from '@moonweaveai/dsh-experimental-resident'
import type {
  ApprovalRecord, ApprovalRef, CharterPatch, ResidentId, ResidentView,
} from '@moonweaveai/dsh-experimental-resident/types'
import { assertExperimentLimits } from './experiments-config.ts'
import type { ExperimentLimits } from './experiments-config.ts'
import { errorText, raceClosed } from './experiments-async.ts'
import {
  baselineOf, charterMatches, keepsDuty, protectedFieldsChanged, sameJson, variantPatch,
} from './experiments-apply.ts'
import { assertWindow, compareSides, scoreWindows } from './experiments-compare.ts'
import type { SideScore } from './experiments-compare.ts'
import { decisionProposal, requireOutcome } from './experiments-decision.ts'
import {
  ExperimentApprovalRequired, ExperimentAssignmentLimit, ExperimentCharterRejected, ExperimentClosed,
  ExperimentConflict, ExperimentDecisionFailed, ExperimentInvalid, ExperimentMetricFailed, ExperimentNotFound,
} from './experiments-errors.ts'
import type { experimentDomainSpec } from './experiments-schema.ts'
import { experimentTrialSchema } from './experiments-schema.ts'
import type {
  Experiment, ExperimentAssignment, ExperimentRequest, ExperimentService, ExperimentTrigger, ExperimentVariant,
  NotedAssignment,
} from './experiments-types.ts'
import { ExperimentId } from './experiments-types.ts'
import type { DutyActivationPage } from './experiments-ledger.ts'
import type { MetricResult, ScorecardWindow } from './scorecard-types.ts'
import type { WorkforceRecord } from './types.ts'

const DAY_MS = 86_400_000
const CONTROL = /[\u0000-\u001f\u007f]/
const ID_TEXT = /^[A-Za-z0-9-]{1,80}$/

/** Readers and writers the trial service uses. Tests substitute them. */
export interface ExperimentProviderOptions {
  readonly clock: Clock
  readonly ids: () => string
  readonly limits: ExperimentLimits
  readonly logger: { warn(message: string): void }
  readonly workforce: { record(residentId: ResidentId): WorkforceRecord | undefined }
  readonly residents: {
    get(id: ResidentId): ResidentView | undefined
    /** Role titles the identity context renders, or undefined when the charter's `role` applies. */
    roleTitles(id: ResidentId): readonly string[] | undefined
    /**
     * Amend the charter. `signal` aborts when the trial service is closing.
     * Resolve after a commit. Reject without committing when stopping because `signal` aborted.
     */
    amendCharter(
      id: ResidentId,
      patch: CharterPatch,
      expectedRevision: number,
      approval: ApprovalRef | undefined,
      signal: AbortSignal,
    ): Promise<ResidentView>
  }
  readonly org: {
    /**
     * Open a decision. `signal` aborts when the trial service is closing.
     * Resolve after the record is stored. Reject without storing it when stopping because `signal` aborted.
     */
    openDecision(
      input: { readonly circleIds: readonly CircleId[]; readonly proposal: string },
      signal: AbortSignal,
    ): Promise<DecisionRecord>
    /**
     * Accept a decision. `signal` aborts when the trial service is closing.
     * Resolve after the accepted outcome is stored. Reject without accepting when stopping because `signal` aborted.
     */
    resolve(id: DecisionRecordId, outcome: 'accepted', signal: AbortSignal): Promise<DecisionRecord>
    decision(id: DecisionRecordId): DecisionRecord | undefined
  }
  readonly metrics: {
    read(residentId: ResidentId, window: ScorecardWindow): Promise<readonly MetricResult[]>
  }
  /** Admitted duty triggers. The plugin reads `ctx.duties` when that service is loaded. */
  readonly activations: (residentId: ResidentId, since: number, until: number) => Promise<DutyActivationPage>
}

/** Stores trials and applies the winning charter version once. */
export class ExperimentProvider implements ExperimentService {
  private readonly timer: TimerHandle
  private readonly cancellation = new AbortController()
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false
  private routineActive = false

  /**
   * @param domain - open `experiment` domain on an atomic backend, owned by the caller.
   * @param options - clock, limits, and the services the trial reads and writes.
   * @throws WorkforceInvalid when a limit is out of range.
   */
  constructor(
    private readonly domain: Domain<typeof experimentDomainSpec>,
    private readonly options: ExperimentProviderOptions,
  ) {
    assertExperimentLimits(options.limits)
    const delay = options.limits.experimentCheckMinutes * 60_000
    this.timer = options.clock.setInterval(() => this.routine(), delay)
  }

  /**
   * Stop the timer, signal in-flight reads to stop, and wait until charter amendments and decision writes
   * that already started have finished. A write that commits is stored with its assignment or decision
   * before this resolves. A write that rejects because the signal aborted leaves that commit unstored.
   */
  async close(): Promise<void> {
    this.closed = true
    this.options.clock.clearInterval(this.timer)
    this.cancellation.abort()
    await this.tail
  }

  /** @inheritDoc */
  start(request: ExperimentRequest): Promise<Experiment> {
    return this.serial(() => this.open(request))
  }

  /** @inheritDoc */
  noteTrigger(trigger: ExperimentTrigger): Promise<NotedAssignment | undefined> {
    return this.serial(() => this.note(trigger))
  }

  /** @inheritDoc */
  run(): Promise<void> {
    return this.serial(() => this.tick())
  }

  /** @inheritDoc */
  supplyApproval(id: ExperimentId, approval: ApprovalRef): Promise<Experiment> {
    return this.serial(async () => {
      const trial = this.must(id)
      if (trial.state === 'kept') return trial
      const stored = await this.save({ ...trial, approval: approvalRecord(approval) })
      if (stored.state === 'running' && this.now() < stored.endsAt) return stored
      return this.finish(stored.id)
    })
  }

  /** @inheritDoc */
  get(id: ExperimentId): Experiment | undefined {
    this.assertOpen()
    const found = this.domain.table('trials').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  list(residentId?: ResidentId): readonly Experiment[] {
    this.assertOpen()
    return this.stored().filter(trial => residentId === undefined || trial.residentId === residentId)
  }

  private async routine(): Promise<void> {
    if (this.routineActive || this.closed) return
    this.routineActive = true
    try {
      await this.run()
    } catch (error) {
      if (!this.closed) this.options.logger.warn(`experiment: routine failed: ${errorText(error)}`)
    } finally {
      this.routineActive = false
    }
  }

  private async tick(): Promise<void> {
    for (const trial of this.stored()) {
      if (trial.state === 'kept') continue
      await this.pull(this.must(trial.id))
      const latest = this.must(trial.id)
      if (latest.state !== 'running' || this.now() >= latest.endsAt) await this.finish(latest.id)
    }
  }

  private async open(request: ExperimentRequest): Promise<Experiment> {
    const record = this.workforceRecord(request.residentId)
    const resident = this.resident(request.residentId)
    const existing = this.stored().find(trial =>
      trial.state !== 'kept' && trial.residentId === request.residentId && trial.dutyId === request.dutyId)
    if (existing !== undefined) throw new ExperimentConflict(request.residentId, request.dutyId, existing.id)
    const subject = this.subject(resident.charter, request)
    const fields = this.protectedAtStart(resident.charter, subject)
    if (fields.length > 0 && request.approval === undefined) throw new ExperimentApprovalRequired(fields)
    const startedAt = this.now()
    const trial: Experiment = {
      id: this.mint(),
      residentId: request.residentId,
      dutyId: request.dutyId,
      circleId: record.circleId,
      subject,
      ...(request.approval === undefined ? {} : { approval: approvalRecord(request.approval) }),
      startedAt,
      endsAt: startedAt + this.options.limits.experimentDays * DAY_MS,
      state: 'running',
      assignments: [],
      truncated: false,
    }
    return this.save(trial)
  }

  private async note(trigger: ExperimentTrigger): Promise<NotedAssignment | undefined> {
    const triggerId = triggerText(trigger.triggerId, 'trigger id')
    const explicitAt = trigger.at === undefined ? undefined : this.wholeMillis(trigger.at)
    const checkedAt = explicitAt ?? this.wholeMillis(this.now())
    const sourceAt = trigger.occurredAt === undefined ? undefined : this.wholeMillis(trigger.occurredAt)
    const trial = this.stored().find(item =>
      item.state !== 'kept' && item.residentId === trigger.residentId && item.dutyId === trigger.dutyId)
    if (trial === undefined) return undefined
    const prior = trial.assignments.find(item => item.triggerId === triggerId)
    if (prior !== undefined) return this.withIdentity(trial, prior)
    if (checkedAt < trial.startedAt) throw new ExperimentInvalid('trigger application time is before the trial start')
    if (checkedAt >= trial.endsAt || this.now() >= trial.endsAt) {
      await this.finish(trial.id)
      return undefined
    }
    if (trial.truncated) return undefined
    if (trial.assignments.length >= this.options.limits.experimentMaxAssignments) {
      throw new ExperimentAssignmentLimit(trial.id, this.options.limits.experimentMaxAssignments)
    }
    return this.assign(trial, triggerId, sourceAt, explicitAt)
  }

  private wholeMillis(at: number): number {
    if (!Number.isInteger(at) || at < 0) throw new ExperimentInvalid('trigger time must be a non-negative whole number of milliseconds')
    return at
  }

  private withIdentity(trial: Experiment, assignment: ExperimentAssignment): NotedAssignment {
    const { identity } = assignment
    if (identity === undefined) {
      throw new ExperimentInvalid(
        `assignment of trigger '${assignment.triggerId}' in trial '${trial.id}' has no stored identity, so its version cannot be recovered`,
      )
    }
    return { ...assignment, identity }
  }

  /**
   * Commit the charter, then stamp `appliedAt` from the clock (or the caller's explicit time) and store the identity
   * that charter produced, in one trial-row write.
   */
  private async assign(
    trial: Experiment,
    triggerId: string,
    sourceAt: number | undefined,
    explicitAt: number | undefined,
  ): Promise<NotedAssignment> {
    const variant: ExperimentVariant = trial.assignments.length % 2 === 0 ? 'a' : 'b'
    const patch = variantPatch(this.resident(trial.residentId).charter, trial.dutyId, trial.subject, variant)
    if (patch === undefined) {
      throw new ExperimentCharterRejected(trial.id, new Error(`duty '${trial.dutyId}' is not on the charter`))
    }
    try {
      await this.commitPatch(trial, patch)
    } catch (error) {
      if (error instanceof ExperimentClosed) throw error
      throw new ExperimentCharterRejected(trial.id, error)
    }
    const identity = residentIdentityFields(
      this.resident(trial.residentId), this.options.residents.roleTitles(trial.residentId),
    )
    const appliedAt = explicitAt ?? this.wholeMillis(this.now())
    const assignment: ExperimentAssignment = { triggerId, variant, at: sourceAt ?? appliedAt, appliedAt, identity }
    const current = this.must(trial.id)
    await this.save({ ...current, assignments: [...current.assignments, assignment] })
    return { ...assignment, identity }
  }

  private async pull(trial: Experiment): Promise<void> {
    if (trial.state !== 'running' || trial.truncated) return
    const until = Math.min(this.now(), trial.endsAt - 1)
    const page = await raceClosed(this.cancellation.signal, () => new ExperimentClosed(),
      this.options.activations(trial.residentId, trial.startedAt, until))
    if (!page.truncated && !page.untrusted) return
    this.options.logger.warn(`experiment: trial '${trial.id}' ignored a partial duty-ledger page and will keep the starting charter.`)
    await this.save({ ...this.must(trial.id), truncated: true })
  }

  private async finish(id: ExperimentId): Promise<Experiment> {
    let trial = this.must(id)
    if (trial.state === 'running') {
      trial = await this.save({ ...trial, state: 'settling', outcome: await this.judgement(trial) })
    }
    trial = await this.applyOutcome(trial)
    if (trial.state === 'awaiting-approval') return trial
    return this.recordDecision(trial)
  }

  private async judgement(trial: Experiment): Promise<Experiment['outcome']> {
    if (trial.truncated) {
      return {
        comparison: 'inconclusive',
        kept: 'baseline',
        reason: 'the duty ledger page was full or contained a malformed activation, so the starting charter is kept',
        metrics: [],
      }
    }
    return compareSides(
      await this.sideScore(trial, 'a'),
      await this.sideScore(trial, 'b'),
      this.options.limits.experimentMinSample,
    )
  }

  private async sideScore(trial: Experiment, variant: ExperimentVariant): Promise<SideScore[]> {
    const ordered = [...trial.assignments].sort((left, right) =>
      left.appliedAt - right.appliedAt || (left.triggerId < right.triggerId ? -1 : 1))
    const windows: ScorecardWindow[] = []
    for (const [index, current] of ordered.entries()) {
      if (current.variant !== variant) continue
      const next = ordered[index + 1]?.appliedAt ?? trial.endsAt
      if (next > current.appliedAt) windows.push({ from: current.appliedAt, to: next })
    }
    const readings: MetricResult[][] = []
    for (const window of windows) {
      try {
        const results = await raceClosed(this.cancellation.signal, () => new ExperimentClosed(),
          this.options.metrics.read(trial.residentId, window))
        assertWindow(results)
        readings.push([...results])
      } catch (error) {
        if (error instanceof ExperimentClosed) throw error
        throw new ExperimentMetricFailed(trial.id, error)
      }
    }
    return scoreWindows(readings)
  }

  private async applyOutcome(trial: Experiment): Promise<Experiment> {
    const patch = variantPatch(this.resident(trial.residentId).charter, trial.dutyId, trial.subject, requireOutcome(trial).kept)
    if (patch === undefined) {
      throw new ExperimentCharterRejected(trial.id, new Error(`duty '${trial.dutyId}' is not on the charter`))
    }
    try {
      await this.commitPatch(trial, patch)
    } catch (error) {
      if (isApprovalBlock(error)) return this.markWaiting(trial)
      if (error instanceof ExperimentClosed) throw error
      throw new ExperimentCharterRejected(trial.id, error)
    }
    if (trial.state === 'settling') return trial
    return this.save({ ...this.must(trial.id), state: 'settling' })
  }

  private async markWaiting(trial: Experiment): Promise<Experiment> {
    if (trial.state === 'awaiting-approval') return trial
    this.options.logger.warn(`experiment: trial '${trial.id}' is waiting for a human approval of protected charter fields.`)
    return this.save({ ...trial, state: 'awaiting-approval' })
  }

  private async recordDecision(trial: Experiment): Promise<Experiment> {
    const decisionId = requireOutcome(trial).decisionId
    if (decisionId !== undefined) {
      const existing = this.readDecision(trial.id, decisionId)
      if (existing?.outcome === 'accepted') return this.markKept(trial, decisionId)
      if (existing?.outcome === 'open') {
        await this.resolveDecision(trial.id, decisionId)
        return this.markKept(trial, decisionId)
      }
      if (existing !== undefined) {
        throw new ExperimentDecisionFailed(trial.id, new Error(`decision '${decisionId}' is ${existing.outcome}`))
      }
    }
    const opened = await this.openDecision(trial)
    const current = this.must(trial.id)
    const stored = await this.save({
      ...current,
      outcome: { ...requireOutcome(current), decisionId: opened.id },
    })
    await this.resolveDecision(stored.id, opened.id)
    return this.markKept(stored, opened.id)
  }

  private async commitPatch(trial: Experiment, patch: CharterPatch): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = this.resident(trial.residentId)
      if (charterMatches(current.charter, patch)) return
      const fields = protectedFieldsChanged(current.charter, patch)
      const approval = fields.length === 0 ? undefined : this.approvalRef(trial)
      if (fields.length > 0 && approval === undefined) throw new ExperimentApprovalRequired(fields)
      try {
        await this.options.residents.amendCharter(
          trial.residentId, patch, current.charter.revision, approval, this.cancellation.signal,
        )
        return
      } catch (error) {
        if (this.cancellation.signal.aborted) throw new ExperimentClosed()
        if (error instanceof ExperimentClosed || attempt === 1 || !isConflict(error)) throw error
      }
    }
  }

  private subject(charter: ResidentView['charter'], request: ExperimentRequest): Experiment['subject'] {
    const duty = charter.duties.find(item => item.id === request.dutyId)
    if (duty === undefined) throw new ExperimentInvalid(`charter of '${request.residentId}' has no duty '${request.dutyId}'`)
    if (request.kind === 'skill') {
      const a = triggerText(request.a, 'skill name')
      const b = triggerText(request.b, 'skill name')
      if (a === b) throw new ExperimentInvalid('the two skill versions are the same')
      return { kind: 'skill', a, b, baseline: duty.procedure }
    }
    const a = parsePatch(request.a)
    const b = parsePatch(request.b)
    if (sameJson(a, b)) throw new ExperimentInvalid('the two charter versions are the same')
    if (!keepsDuty(charter, a, request.dutyId) || !keepsDuty(charter, b, request.dutyId)) {
      throw new ExperimentInvalid(`both charter versions must keep duty '${request.dutyId}'`)
    }
    return { kind: 'charter', a, b, baseline: baselineOf(charter, a, b) }
  }

  private protectedAtStart(charter: ResidentView['charter'], subject: Experiment['subject']): ProtectedField[] {
    if (subject.kind === 'skill') return []
    const fields = [...protectedFieldsChanged(charter, subject.a), ...protectedFieldsChanged(charter, subject.b)]
    return fields.filter((field, index) => fields.indexOf(field) === index)
  }

  private async openDecision(trial: Experiment): Promise<DecisionRecord> {
    try {
      return await this.options.org.openDecision({
        circleIds: [trial.circleId],
        proposal: decisionProposal(trial, requireOutcome(trial)),
      }, this.cancellation.signal)
    } catch (error) {
      if (error instanceof ExperimentClosed || this.cancellation.signal.aborted) throw new ExperimentClosed()
      throw new ExperimentDecisionFailed(trial.id, error)
    }
  }

  private async resolveDecision(id: ExperimentId, decisionId: DecisionRecordId): Promise<void> {
    try {
      const resolved = await this.options.org.resolve(decisionId, 'accepted', this.cancellation.signal)
      if (resolved.outcome !== 'accepted') {
        throw new ExperimentDecisionFailed(id, new Error(`decision '${decisionId}' is ${resolved.outcome}`))
      }
    } catch (error) {
      if (this.cancellation.signal.aborted) throw new ExperimentClosed()
      if (error instanceof ExperimentClosed || error instanceof ExperimentDecisionFailed) throw error
      throw new ExperimentDecisionFailed(id, error)
    }
  }

  private readDecision(id: ExperimentId, decisionId: DecisionRecordId): DecisionRecord | undefined {
    try {
      return this.options.org.decision(decisionId)
    } catch (error) {
      throw new ExperimentDecisionFailed(id, error)
    }
  }

  private async markKept(trial: Experiment, decisionId: DecisionRecordId): Promise<Experiment> {
    return this.save({ ...trial, state: 'kept', outcome: { ...requireOutcome(trial), decisionId } })
  }

  private approvalRef(trial: Experiment): ApprovalRef | undefined {
    const stored = trial.approval
    if (stored === undefined) return undefined
    return { kind: 'human', principal: stored.principal, at: new Date(stored.at), requestId: stored.requestId }
  }

  private workforceRecord(id: ResidentId): WorkforceRecord {
    const record = this.options.workforce.record(id)
    if (record === undefined) throw new ExperimentInvalid(`resident '${id}' has no workforce record`)
    if (record.state !== 'active' && record.state !== 'improvement') {
      throw new ExperimentInvalid(`resident '${id}' is ${record.state}; a trial needs active or improvement`)
    }
    return record
  }

  private resident(id: ResidentId): ResidentView {
    const view = this.options.residents.get(id)
    if (view === undefined) throw new ExperimentInvalid(`no resident has id '${id}'`)
    if (view.state === 'archived') throw new ExperimentInvalid(`resident '${id}' is archived`)
    return view
  }

  private mint(): ExperimentId {
    const raw = this.options.ids()
    if (!ID_TEXT.test(raw)) throw new ExperimentInvalid('minted id is not 1 to 80 letters, digits, or hyphens')
    const id = ExperimentId(raw)
    if (this.domain.table('trials').get(id) !== undefined) throw new ExperimentInvalid(`experiment id '${id}' already exists`)
    return id
  }

  private async save(trial: Experiment): Promise<Experiment> {
    const stored = experimentTrialSchema.parse(trial)
    await this.domain.transaction((tx) => { tx.table('trials').put(stored.id, stored) })
    return structuredClone(stored)
  }

  private must(id: ExperimentId): Experiment {
    const found = this.domain.table('trials').get(id)
    if (found === undefined) throw new ExperimentNotFound(id)
    return structuredClone(found)
  }

  private stored(): Experiment[] {
    return [...this.domain.table('trials').entries()]
      .map(([, row]) => structuredClone(row))
      .sort((left, right) => left.startedAt - right.startedAt || (left.id < right.id ? -1 : 1))
  }

  private now(): number {
    const at = this.options.clock.now().getTime()
    if (!Number.isFinite(at)) throw new ExperimentInvalid('the clock returned an invalid time')
    return at
  }

  private assertOpen(): void {
    if (this.closed) throw new ExperimentClosed()
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new ExperimentClosed())
    const run = this.tail.then(() => this.closed ? Promise.reject(new ExperimentClosed()) : work())
    this.tail = run.catch(() => undefined)
    return run
  }
}

function parsePatch(patch: CharterPatch): CharterPatch {
  const parsed = charterPatchSchema.safeParse(patch)
  if (!parsed.success) throw new ExperimentInvalid('charter patch is not valid')
  return parsed.data
}

function triggerText(value: string, label: string): string {
  if (value.length === 0 || value.length > 200 || CONTROL.test(value)) {
    throw new ExperimentInvalid(`${label} is empty, longer than 200 characters, or has a control character`)
  }
  return value
}

function approvalRecord(approval: ApprovalRef): ApprovalRecord {
  const at = approval.at.getTime()
  if (approval.principal.length === 0 || approval.requestId.length === 0 || !Number.isFinite(at) || at < 0) {
    throw new ExperimentInvalid('approval needs a principal, a request id, and a valid time')
  }
  return { kind: 'human', principal: approval.principal, at, requestId: approval.requestId }
}

function isConflict(error: unknown): boolean {
  return errorCode(error) === 'revision-conflict'
}

function isApprovalBlock(error: unknown): boolean {
  if (error instanceof ExperimentApprovalRequired) return true
  const code = errorCode(error)
  return code === 'approval-required' || code === 'approval-rejected'
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}
