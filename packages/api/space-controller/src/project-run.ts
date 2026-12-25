/** Durable native project execution and scoped runtime admission. @module orsus-api-space-controller/project-run */

import { createHash } from 'node:crypto'
import { Context, Service } from '@moonweaveai/cordis'
import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import type { KvTable } from '@moonweaveai/orsus-storage-domain'
import { ProjectRunId, advanceProjectRun, projectTaskOperationKey, createNativeAgencyExecution } from '@moonweaveai/orsus-workspace-tools'
import type { ProjectRunRecord, ProjectRunTask, ProjectRunLimits } from '@moonweaveai/orsus-workspace-tools'
import { SpaceStateError, AcceptanceConsumerId, currentRunArtifacts, pageMutationRevision,
  phaseTaskEvidencePrerequisites, acceptanceRequirementDigest } from '@moonweaveai/orsus-space'
import type { AcceptanceEvent, SpaceSnapshot, TaskEvidenceInputBinding } from '@moonweaveai/orsus-space'
import { SessionId } from '@moonweaveai/orsus-session'
import type { TurnEndReason } from '@moonweaveai/orsus-session'
import type {} from './index.ts'
import type { NativeReviewRecord } from './native-review.ts'
import { intersectPreset } from './gates.ts'
import { notifyProjectRun } from './project-run-notify.ts'
import { NativeProducerContinuations } from './native-producer-continuation.ts'
import type { ProducerContinuationAuthority } from './native-producer-continuation.ts'
import { automaticVerificationRecord, automaticVerificationSource } from './native-project-auto-verify.ts'
import type { AutomaticVerificationSource, NativeAutoVerificationState } from './native-project-auto-verify.ts'

const unresolvedReview = (review: Pick<NativeReviewRecord, 'pendingDecision' | 'failureDetail'>): boolean =>
  review.pendingDecision !== null || review.failureDetail?.code === 'TOOL_OUTCOME_UNKNOWN'

const string = z.string().min(1)
const projectRunSchema = z.object({
  id: string.transform(ProjectRunId), projectId: string, spaceId: string, authorizer: string,
  initiatorSessionId: string.nullable(), initiatorRequestId: string.nullable(), workSetId: string,
  cwd: string.nullable(), toolPreset: string, reviewerAgentId: string, deliveryAgentId: string,
  planVersion: z.number().int().positive(), taskIds: z.array(string),
  sourceRepairReceipts: z.array(string).default([]),
  taskAttemptBaselines: z.record(string, z.number().int().nonnegative()).default({}), contractDigests: z.record(string, string),
  verificationOnly: z.boolean().default(false), verificationSourceDigest: string.nullable().default(null),
  verificationSources: z.record(string, string).default({}),
  deliveryTaskId: string.nullable(), milestoneTasks: z.record(string, string).default({}),
  limits: z.object({ maxParallel: z.number().int().positive(),
    maxAttemptsPerTask: z.number().int().positive(), maxTasks: z.number().int().positive() }),
  phase: z.enum(['running', 'waiting', 'paused', 'blocked', 'completed', 'cancelled']),
  revision: z.number().int().positive(), reason: z.string().nullable(),
  pending: z.object({ taskId: string, kind: z.enum(['execute', 'repair', 'review', 'delivery', 'complete', 'milestone_create', 'milestone_accept']), key: string }).nullable(),
  createdAt: string, updatedAt: string,
})
const domainSpec = defineDomain({ name: 'native_project_runs', version: 1,
  tables: { runs: domainTable<string, ProjectRunRecord>(projectRunSchema),
    automatic_verifications: domainTable(automaticVerificationRecord) } })

/** Trusted authorization captured when a user asks the ordinary conversation to execute a project. */
export interface NativeProjectAuthorization {
  readonly authorizer: string
  readonly initiatorSessionId: string | null
  readonly initiatorRequestId: string | null
  readonly workSetId: string
  readonly toolPreset: string
  readonly cwd: string | null
}

declare module '@moonweaveai/cordis' {
  interface Context { /** Project execution owner, independent of the initiating chat turn. */ nativeProjectRuns: NativeProjectRuns }
}

/** Event-driven project scheduler; startup reuses retained authority, while status reads never admit work. */
export class NativeProjectRuns extends Service {
  static inject = ['spaceRegistry', 'storageDomain', 'spaceController', 'nativeReviews', 'permissionPresets', 'agents', 'sessionProjections']
  private table?: KvTable<string, ProjectRunRecord>
  private automatic?: KvTable<string, NativeAutoVerificationState>
  private readonly automaticDirty = new Set<string>()
  private readonly writes = new Map<string, Promise<unknown>>()
  private readonly dirty = new Set<string>()
  private closing = false
  private schedulingReady = false
  private readonly producerContinuations: NativeProducerContinuations

  /**
   * @param ctx - durable domain, current authority, native execution and independent review services.
   * @param limits - deployment admission bounds fixed into new runs.
   */
  constructor(ctx: Context, private readonly limits: ProjectRunLimits & { readonly autoVerifyCompletedProjects?: boolean
    readonly maxProducerContinuations?: number }) {
    super(ctx, 'nativeProjectRuns')
    this.producerContinuations = new NativeProducerContinuations(ctx, limits.maxProducerContinuations ?? 0,
      runId => this.producerAuthority(runId), sessionId => ctx.spaceController.restoreProducerSession(sessionId))
    ctx.on('space/changed', ({ spaceId, reason }) => {
      if (reason === 'project-execution-state') return
      if (this.table === undefined || !this.accepting()) return
      if (reason !== 'automatic-verification-state') this.enqueueAutomatic(spaceId)
      for (const [id, record] of this.table.entries()) if (record.spaceId === spaceId
        && (record.phase === 'running' || record.phase === 'waiting'
          || this.limits.autoVerifyCompletedProjects === true && record.phase === 'blocked' && record.pending === null
          && record.verificationOnly !== true)) this.enqueue(id)
    })
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(domainSpec)
    this.table = domain.table('runs')
    this.automatic = domain.table('automatic_verifications')
    this.ctx.effect(() => async () => {
      this.closing = true; await this.producerContinuations.close()
      await Promise.allSettled(this.writes.values()); await domain.close()
    })
    const retainedRuns = [...this.table.entries()].sort(([, a], [, b]) => b.createdAt.localeCompare(a.createdAt))
    for (const [, retained] of retainedRuns) await this.markGeneratedTasks(retained)
    for (const [id, retained] of this.table.entries()) {
      await this.serial(id, () => this.reconcileHistoricalTasks(retained))
    }
    // Required self-injection starts autonomous work only after Cordis publishes this service as active.
    this.ctx.inject(['nativeProjectRuns'], async (readyCtx) => {
      this.schedulingReady = true
      readyCtx.effect(() => () => { this.schedulingReady = false })
      await this.producerContinuations.open()
      for (const [id] of this.records().entries()) await this.serial(id, async () => {
        await this.reconcileVerificationCreation(this.get(id))
        await this.reconcileReviewAdmission(this.get(id))
        await this.reconcileCommittedCompletion(this.get(id))
        await this.reconcileCommittedMilestone(this.get(id))
      })
      for (const [id, record] of this.records().entries()) {
        if (record.phase === 'running' || record.phase === 'waiting'
          || this.limits.autoVerifyCompletedProjects === true && record.phase === 'blocked'
            && record.pending === null && record.verificationOnly !== true) this.enqueue(id)
      }
      for (const space of this.ctx.spaceRegistry.listSpaces()) this.enqueueAutomatic(space.id)
      readyCtx.effect(() => this.ctx.spaceRegistry.registerAcceptanceConsumer(AcceptanceConsumerId('native-project-runs'),
        async (event) => {
          await this.ctx.nativeReviews.reconcileCommittedAcceptance(event)
          await this.advanceAcceptance(event)
        }))
    })
  }

  private async reconcileReviewAdmission(record: ProjectRunRecord): Promise<void> {
    const pending = record.pending
    if (pending?.kind !== 'review' || record.phase === 'completed' || record.phase === 'cancelled' || record.phase === 'paused') return
    if (this.ctx.nativeReviews.list(pending.taskId).some(unresolvedReview)) return
    try {
      let task = this.inspect(record).find(item => item.id === pending.taskId)
      if (task === undefined || pending.key !== projectTaskOperationKey(record.id, task, 'review', task.attemptCount)) return
      if (this.reviewSource(record, pending.taskId)?.endedAt != null
        && !this.revalidationDependenciesSatisfied(record, pending.taskId)) return
      const rejected = this.ctx.nativeReviews.list(pending.taskId).find(review => review.authorizationId === record.id
        && review.authorizer === record.authorizer && review.requestId.startsWith(`${pending.key}:`)
        && review.phase === 'failed' && review.failureCode === 'decision_rejected' && review.predecessorDecisionId !== null
        && review.pendingDecision === null && review.versionDigest !== null
        && (review.versionDigest === this.ctx.nativeReviews.baselineVersion(pending.taskId, review.sourceRunId,
          record.authorizer, record.projectId) || this.ctx.nativeReviews.reviewMatchesSelectedCandidate(review.id)))
      if (rejected !== undefined) {
        const authorize = (): void => {
          this.assertReviewRecoveryAuthorization(record.id, pending.taskId, rejected.reviewerAgentId, rejected.id)
        }
        authorize()
        await this.ctx.nativeReviews.resumeRejectedDecision(rejected.id, `${pending.key}:decision-recovery:${rejected.id}:v1`, authorize)
        task = this.inspect(this.get(record.id)).find(item => item.id === pending.taskId)
        if (task === undefined) return
      }
      if (task.state === 'accepted') {
        const snapshot = this.ctx.spaceRegistry.snapshot(record.spaceId, record.authorizer)
        const meta = snapshot.taskMeta.find(item => item.pageId === pending.taskId)
        const decision = meta?.acceptedRunId == null ? undefined : this.ctx.spaceRegistry.getAcceptanceDecision(meta.acceptedRunId)
        const approved = this.ctx.nativeReviews.list(pending.taskId).some(review => review.authorizationId === record.id
          && review.authorizer === record.authorizer && review.requestId.startsWith(`${pending.key}:`)
          && review.sourceRunId === meta?.acceptedRunId && review.phase === 'approved' && review.ruleId === decision?.ruleId)
        if (!approved) return
        await this.put({ ...record, pending: null, phase: 'running', reason: null,
          revision: record.revision + 1, updatedAt: new Date().toISOString() })
        return
      }
      const defect = task.state === 'repair' ? this.sourceRepairReview(record, pending.taskId) : undefined
      if (defect !== undefined && defect.requestId.startsWith(`${pending.key}:`)) {
        await this.put({ ...record, pending: null, phase: 'running', reason: null,
          revision: record.revision + 1, updatedAt: new Date().toISOString() })
        return
      }
      if (task.state !== 'submitted' && task.state !== 'reviewing') return
      await this.put({ ...record, phase: 'running', reason: null, revision: record.revision + 1, updatedAt: new Date().toISOString() })
      await this.review(this.get(record.id), pending.taskId, pending.key)
      const current = this.get(record.id)
      if (current.pending?.kind !== 'review' || current.pending.key !== pending.key || current.pending.taskId !== pending.taskId) return
      await this.put({ ...current, pending: null, phase: 'running', reason: null,
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    } catch (error) {
      const current = this.get(record.id)
      await this.put({ ...current, phase: 'blocked', reason: error instanceof Error ? error.message : 'Review admission needs attention.',
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    }
  }

  private async reconcileCommittedMilestone(record: ProjectRunRecord): Promise<void> {
    const pending = record.pending
    if (pending?.kind !== 'milestone_accept' || pending.key !== `${record.id}:milestone:${pending.taskId}:accept`
      || record.phase === 'completed' || record.phase === 'cancelled' || record.phase === 'paused') return
    try {
      this.assert(record)
      const registry = this.ctx.spaceRegistry, taskId = record.milestoneTasks[pending.taskId]
      if (taskId === undefined) return
      const receipt = registry.structuredPlanRequestReceipt(record.projectId, record.authorizer, pending.key)
      const state = registry.structuredPlan(record.projectId, record.authorizer)
      const basis = `Independently accepted milestone verification task ${taskId}; project execution ${record.id}.`
      if (receipt === undefined || receipt.revision < 1 || receipt.revision > state.revision
        || !state.milestoneAcceptances.some(item => item.version === record.planVersion && item.milestoneId === pending.taskId
          && item.acceptedBy === record.authorizer && item.basis === basis)) return
      // A milestone acceptance advances the plan once; its receipt retains the original expected revision.
      await registry.applyPlan({ ownerPageId: record.projectId, actorId: record.authorizer, action: 'accept_milestone',
        milestoneId: pending.taskId, expectedRevision: receipt.revision - 1, basis, requestId: pending.key },
      () => { this.assert(this.get(record.id)) })
      const current = this.get(record.id)
      await this.put({ ...current, pending: null, phase: 'running', reason: null,
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    } catch (error) {
      const current = this.get(record.id)
      await this.put({ ...current, phase: 'blocked', reason: error instanceof Error ? error.message : 'Milestone acceptance needs inspection.',
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    }
  }

  private async reconcileCommittedCompletion(record: ProjectRunRecord): Promise<void> {
    const pending = record.pending
    if (pending?.kind !== 'complete' || record.deliveryTaskId === null || pending.taskId !== record.deliveryTaskId
      || pending.key !== `${record.id}:complete` || record.phase === 'completed' || record.phase === 'cancelled' || record.phase === 'paused') return
    try {
      this.assert(record)
      const registry = this.ctx.spaceRegistry, delivery = registry.deliveryBaselineState(record.projectId, record.authorizer)
      const receipt = delivery.accepted
      const baseline = delivery.baselines.find(item => item.id === receipt?.baselineId)
      if (receipt === null || baseline === undefined || delivery.candidate?.id !== receipt.baselineId
        || receipt.deliveryTaskId !== record.deliveryTaskId || baseline.planVersion !== record.planVersion
        || JSON.stringify([...baseline.businessTaskIds].sort()) !== JSON.stringify([...record.taskIds].sort())) return
      const authorize = (): void => {
        const current = this.get(record.id), tasks = this.inspect(current)
        const meta = registry.snapshot(record.spaceId, record.authorizer).taskMeta.find(item => item.pageId === record.deliveryTaskId)
        if (current.pending?.kind !== 'complete' || current.pending.key !== pending.key || !tasks.every(task => task.state === 'accepted')
          || meta?.acceptedRunId !== receipt.deliveryRunId
          || registry.getAcceptanceDecision(receipt.deliveryRunId)?.id !== receipt.deliveryDecisionId) {
          throw new SpaceStateError('page/revision-conflict', 'The committed delivery no longer proves this interrupted completion.')
        }
      }
      authorize()
      const retained = await registry.acceptDeliveryBaseline(baseline.id, record.deliveryTaskId, record.authorizer, authorize)
      if (retained.id !== receipt.id) throw new SpaceStateError('page/revision-conflict', 'The committed delivery decision changed.')
      await this.put({ ...record, phase: 'running', reason: null, revision: record.revision + 1, updatedAt: new Date().toISOString() })
      await this.complete(this.get(record.id), pending.key, false)
      const current = this.get(record.id)
      await this.put({ ...current, phase: 'completed', pending: null, reason: null,
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    } catch (error) {
      const current = this.get(record.id)
      await this.put({ ...current, phase: 'blocked', reason: error instanceof Error ? error.message : 'Committed delivery needs inspection.',
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    }
  }

  private async advanceAcceptance(event: AcceptanceEvent): Promise<void> {
    const { spaceId } = event
    if (!this.accepting()) throw new SpaceStateError('page/forbidden', 'Project execution is not active; acceptance delivery remains pending.')
    this.enqueueAutomatic(spaceId)
    for (const [id, record] of this.records().entries()) {
      if (record.spaceId !== spaceId) continue
      if (record.phase === 'blocked' && record.pending === null
        && [...record.taskIds, ...this.generatedTaskIds(record)].includes(event.taskId)) {
        await this.serial(id, async () => {
          const current = this.get(id)
          if (current.phase !== 'blocked' || current.pending !== null) return
          try {
            const tasks = this.inspect(current)
            if (tasks.some(task => (task.state === 'ready' || task.state === 'repair')
              && task.attemptCount >= current.limits.maxAttemptsPerTask)) return
            const meta = this.ctx.spaceRegistry.snapshot(spaceId, current.authorizer).taskMeta.find(item => item.pageId === event.taskId)
            if (meta?.acceptedRunId !== event.runId || meta.currentAcceptance?.current !== true
              || this.ctx.spaceRegistry.getAcceptanceDecision(event.runId)?.id !== event.decisionId) return
            await this.put({ ...current, phase: 'running', reason: null, revision: current.revision + 1,
              updatedAt: new Date().toISOString() })
          } catch (error) {
            if (!(error instanceof SpaceStateError)) throw error
            if (current.reason !== error.message) await this.put({ ...current, reason: error.message,
              revision: current.revision + 1, updatedAt: new Date().toISOString() })
          }
        })
      }
      const current = this.get(id)
      if (current.phase === 'running' || current.phase === 'waiting'
        || this.limits.autoVerifyCompletedProjects === true && current.phase === 'blocked'
          && current.pending === null && current.verificationOnly !== true) this.enqueue(id)
    }
    for (;;) {
      const pending = [...this.writes.entries()].filter(([key]) => key === `automatic-space:${spaceId}`
        || key.startsWith('project:') && this.ctx.spaceRegistry.getPage(key.slice('project:'.length))?.spaceId === spaceId
        || this.records().get(key)?.spaceId === spaceId).map(([, write]) => write)
      if (pending.length === 0) return
      await Promise.all(pending)
      if (!this.accepting()) throw new SpaceStateError('page/forbidden', 'Project execution closed before acceptance advancement settled.')
    }
  }

  /**
   * Read retained automatic verification admission without starting work.
   * @param projectId - logical project identity.
   * @returns current admission facts; a valid delivery receipt takes precedence over execution admission failures.
   */
  autoState(projectId: string): NativeAutoVerificationState | null {
    const retained = this.automatic?.get(projectId) ?? null
    const completed = this.completedAutomatic(projectId)
    if (completed !== null) return completed
    return retained?.phase === 'completed' ? { ...retained, phase: 'pending', reason: 'The selected delivery evidence is no longer currently accepted.' } : retained
  }

  private completedAutomatic(projectId: string): NativeAutoVerificationState | null {
    const records = [...this.table?.entries() ?? []].map(([, record]) => record)
      .filter(record => record.projectId === projectId && record.deliveryTaskId !== null)
      .sort((a, b) => Number(b.phase === 'completed') - Number(a.phase === 'completed') || b.updatedAt.localeCompare(a.updatedAt))
    for (const record of records) {
      try {
        const accepted = this.ctx.spaceRegistry.currentDeliveryAcceptance(projectId, record.authorizer)
        if (accepted?.deliveryTaskId !== record.deliveryTaskId) continue
        return { spaceId: record.spaceId, projectId, planVersion: record.planVersion, phase: 'completed', reason: null,
          projectRunId: record.id, sourceDigest: record.verificationSourceDigest ?? null,
          updatedAt: accepted.acceptedAt }
      } catch (error) {
        if (!(error instanceof SpaceStateError)) throw error
        // An inaccessible retained execution cannot establish current delivery for its authorizer.
      }
    }
    return null
  }

  /**
   * Reserve a bounded continuation of the exact project-owned producer after a truncated model response.
   * @param runId - actual native attempt.
   * @param turn - durable Session terminal turn.
   * @param reason - actual terminal reason.
   * @returns true when continuation delivery or its visible failure was handled durably.
   */
  continueProducerTurn(runId: string, turn: number, reason: TurnEndReason): Promise<boolean> {
    return this.producerContinuations.handle(runId, turn, reason)
  }

  private producerAuthority(runId: string): ProducerContinuationAuthority | null {
    const registry = this.ctx.spaceRegistry, run = registry.getRun(runId)
    const caseOwner = registry.verificationAttemptOwner(runId)
    const record = [...this.records().entries()].map(([, row]) => row).find(row =>
      (caseOwner === undefined || row.id === caseOwner.projectRunId && row.authorizer === caseOwner.actorId) &&
      (row.verificationOnly === true ? this.generatedTaskIds(row)
        : [...row.taskIds, ...this.generatedTaskIds(row)]).includes(run.taskPageId)
      && row.phase !== 'completed' && row.phase !== 'cancelled')
    if (record === undefined) return null
    if (record.phase !== 'running' && record.phase !== 'waiting') {
      throw new SpaceStateError('page/forbidden', 'The project execution no longer permits automatic producer continuation.')
    }
    this.assert(record)
    if (run.endedAt !== null || run.phase !== 'running' || run.sessionId === null) {
      throw new SpaceStateError('page/forbidden', 'Only the same active unsubmitted producer attempt can continue.')
    }
    const set = registry.getRunWorkSet(run.id), member = registry.getAgent(run.ownerPrincipalId)
    const agent = this.ctx.agents.get(SessionId(run.sessionId))
    if (set.authorizedBy !== record.authorizer || member === undefined || member.status !== 'active'
      || registry.getPage(run.taskPageId)?.assigneeAgentId !== member.id) {
      throw new SpaceStateError('page/forbidden', 'The original producer authorization is unavailable.')
    }
    this.assertExecutor(record.spaceId, member.id, record.toolPreset)
    registry.assertWorkSetPage(set.id, run.taskPageId, 'write')
    for (const input of run.inputPins) {
      if (registry.resolveWorkSetRevision(set.id, input.pageId, input.revisionId) === undefined) {
        throw new SpaceStateError('page/forbidden', 'A retained producer input is outside its current exact delegation.')
      }
    }
    for (const pageId of set.writablePageIds) {
      registry.assertWorkSetPage(set.id, pageId, 'write'); registry.assertPageAction(pageId, record.authorizer, 'write')
    }
    const preset = agent === undefined ? set.toolPreset : this.ctx.permissionPresets.current(agent.session)
    if (preset !== set.toolPreset || this.ctx.permissionPresets.resolve(preset).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'The producer Session permissions changed; inspect before resuming.')
    }
    return { projectRunId: record.id, spaceId: record.spaceId, projectId: record.projectId, taskId: run.taskPageId,
      sessionId: SessionId(run.sessionId), authorizer: record.authorizer,
      digest: createHash('sha256').update(JSON.stringify({ plan: record.planVersion, contract: record.contractDigests[run.taskPageId],
        workSet: set.revision, inputs: run.inputPins, resource: run.executionResource,
        producer: member.id, instructions: member.instructionsRevision,
        model: member.modelId, preset, memberPreset: member.toolPreset })).digest('hex') }
  }

  private enqueueAutomatic(spaceId: string): void {
    if (this.limits.autoVerifyCompletedProjects !== true || !this.accepting() || this.table === undefined) return
    this.automaticDirty.add(spaceId)
    const key = `automatic-space:${spaceId}`
    if (this.writes.has(key)) return
    void this.serial(key, async () => {
      while (this.automaticDirty.delete(spaceId) && this.accepting()) {
        for (const page of this.ctx.spaceRegistry.listPages(spaceId)) {
          if (!this.accepting()) break
          if (page.lifecycle === 'active' && page.organizationRole === 'project') {
            await this.serial(`project:${page.id}`, () => this.admitAutomatic(page.id, spaceId))
          }
        }
      }
    }).catch((error: unknown) => {
      this.ctx.logger.error('Automatic project verification admission failed; inspect its retained state.', error)
    }).finally(() => {
      if (this.automaticDirty.has(spaceId) && this.accepting()) this.enqueueAutomatic(spaceId)
    })
  }

  private accepting(): boolean { return this.schedulingReady && !this.closing }

  private async saveAutomatic(state: NativeAutoVerificationState): Promise<void> {
    const previous = this.automatic?.get(state.projectId)
    if (previous !== undefined && JSON.stringify({ ...previous, updatedAt: '' }) === JSON.stringify({ ...state, updatedAt: '' })) return
    if (this.automatic === undefined) throw new Error('Automatic project verification storage is unavailable.')
    await this.automatic.put(state.projectId, state)
    this.ctx.emit('space/changed', { spaceId: state.spaceId, reason: 'automatic-verification-state' })
  }

  private async markGeneratedTasks(record: ProjectRunRecord): Promise<void> {
    const registry = this.ctx.spaceRegistry
    if (registry.getPage(record.projectId) === undefined) return
    const tasks: { taskId: string; kind: 'milestone' | 'delivery'; milestoneId: string | null }[] =
      Object.entries(record.milestoneTasks).map(([milestoneId, taskId]) => ({ taskId, kind: 'milestone', milestoneId }))
    if (record.deliveryTaskId !== null) tasks.push({ taskId: record.deliveryTaskId, kind: 'delivery', milestoneId: null })
    const creation = this.generatedCreation(record)
    if (creation.kind === 'committed' && record.pending !== null) tasks.push({ taskId: creation.taskId,
      kind: record.pending.kind === 'delivery' ? 'delivery' : 'milestone',
      milestoneId: record.pending.kind === 'delivery' ? null : record.pending.taskId })
    for (const task of tasks) {
      if (registry.getPage(task.taskId) === undefined) continue
      if (!registry.isCanonicalVerificationTask(task.taskId)) {
        await registry.markVerificationTask(task.taskId, { projectRunId: record.id, projectId: record.projectId,
          kind: task.kind, milestoneId: task.milestoneId })
      }
      await registry.adoptLegacyVerification({ projectId: record.projectId, projectRunId: record.id, taskId: task.taskId,
        milestoneId: task.milestoneId, planVersion: record.planVersion, maxAttempts: record.limits.maxAttemptsPerTask,
        actorId: record.authorizer, state: record.phase === 'completed' || record.phase === 'cancelled' ? record.phase : 'active' })
    }
  }

  private async reconcileVerificationCreation(record: ProjectRunRecord, explicitResume = false): Promise<void> {
    const pending = record.pending
    if (pending === null || pending.kind !== 'milestone_create' && pending.kind !== 'delivery'
      || record.phase === 'completed' || record.phase === 'cancelled' || record.phase === 'paused' && !explicitResume) return
    const expected = pending.kind === 'delivery' ? `${record.id}:delivery` : `${record.id}:milestone:${pending.taskId}:create`
    const atomic = pending.key === `${expected}:space-v1`
    if (pending.key !== expected && !atomic) return
    try {
      let receipt = this.ctx.spaceRegistry.verificationAllocationReceipt(record.id, record.authorizer, pending.key)
      if (receipt === undefined && atomic
        && this.ctx.spaceRegistry.nativeCommandReceipt({ spaceId: record.spaceId, actorId: record.authorizer,
          requestId: pending.key }) === undefined) {
        this.assertAuthority(record)
        await this.createVerification(record, pending.key, pending.kind === 'delivery' ? undefined : pending.taskId)
        receipt = this.ctx.spaceRegistry.verificationAllocationReceipt(record.id, record.authorizer, pending.key)
      }
      if (receipt === undefined || receipt.state !== 'active') return
      this.assertAuthority(record)
      const registry = this.ctx.spaceRegistry, state = registry.snapshot(record.spaceId, record.authorizer)
      this.assertVerification(record, receipt.taskId, state, pending.kind === 'delivery' ? undefined : pending.taskId)
      await this.put({ ...record, pending: null, phase: 'running', reason: null,
        ...(pending.kind === 'delivery' ? { deliveryTaskId: receipt.taskId }
          : { milestoneTasks: { ...record.milestoneTasks, [pending.taskId]: receipt.taskId } }),
        contractDigests: { ...record.contractDigests, [receipt.taskId]: this.contract(receipt.taskId, record.authorizer, state) },
        revision: record.revision + 1, updatedAt: new Date().toISOString() })
    } catch (error) {
      const current = this.get(record.id)
      await this.put({ ...current, phase: 'blocked', reason: error instanceof Error ? error.message : 'Verification allocation needs inspection.',
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
    }
  }

  private allGeneratedIds(): Set<string> {
    return new Set([...this.records().entries()].flatMap(([, row]) => {
      const creation = this.generatedCreation(row)
      return [...this.generatedTaskIds(row), ...(creation.kind === 'committed' ? [creation.taskId] : [])]
    }))
  }

  private generatedCreation(record: ProjectRunRecord): { kind: 'none' } | { kind: 'unresolved' }
    | { kind: 'committed'; taskId: string } {
    const pending = record.pending
    if (pending === null || pending.kind !== 'milestone_create' && pending.kind !== 'delivery') return { kind: 'none' }
    const key = pending.kind === 'delivery' ? `${record.id}:delivery` : `${record.id}:milestone:${pending.taskId}:create`
    if (pending.key !== key && pending.key !== `${key}:space-v1`) return { kind: 'unresolved' }
    try {
      const allocation = this.ctx.spaceRegistry.verificationAllocationReceipt(record.id, record.authorizer, pending.key)
      if (allocation !== undefined) return { kind: 'committed', taskId: allocation.taskId }
    } catch (error) {
      if (!(error instanceof SpaceStateError)) throw error
      return { kind: 'unresolved' }
    }
    const receipt = this.ctx.spaceRegistry.nativeCommandReceipt({ spaceId: record.spaceId, actorId: record.authorizer,
      requestId: pending.key })
    if (receipt === undefined) return { kind: 'none' }
    if (receipt.state !== 'committed' || receipt.operation !== 'task.apply' || receipt.result === null
      || typeof receipt.result !== 'object' || Array.isArray(receipt.result) || typeof receipt.result['taskId'] !== 'string') {
      return { kind: 'unresolved' }
    }
    return { kind: 'committed', taskId: receipt.result['taskId'] }
  }

  private assertGeneratedCreations(projectId: string, executionId?: string): void {
    for (const [, record] of this.records().entries()) {
      if (record.projectId === projectId && record.id !== executionId && this.generatedCreation(record).kind === 'unresolved') {
        throw new SpaceStateError('page/revision-conflict',
          'An earlier verification task creation has an unknown outcome. Inspect its exact native command receipt before another execution.')
      }
    }
  }

  private async admitAutomatic(projectId: string, spaceId: string): Promise<void> {
    if (this.closing) return
    let history = [...this.records().entries()].map(([, row]) => row).filter(row => row.projectId === projectId)
    let owned = history.find(row => row.phase !== 'completed' && row.phase !== 'cancelled')
    const state: NativeAutoVerificationState = this.autoState(projectId) ?? { spaceId, projectId, planVersion: null,
      phase: 'pending', reason: null, projectRunId: null, sourceDigest: null, updatedAt: new Date().toISOString() }
    if (state.phase === 'completed') {
      await this.saveAutomatic(state)
      return
    }
    if (owned?.verificationOnly === true && owned.phase === 'blocked' && owned.pending === null
      && !this.generatedTaskIds(owned).some(id => this.ctx.nativeReviews.list(id).some(unresolvedReview))) {
      try {
        const source = automaticVerificationSource(this.ctx, projectId, this.allGeneratedIds())
        if (source.sourceDigest !== owned.verificationSourceDigest && source.authorizer === owned.authorizer
          && intersectPreset(this.ctx.permissionPresets, owned.toolPreset, source.toolPreset) === owned.toolPreset) {
          const candidate: ProjectRunRecord = { ...owned, verificationSources: source.sourceDigests,
            verificationSourceDigest: source.sourceDigest }
          this.assert(candidate)
          const predecessor = owned
          await this.serial(predecessor.id, () => this.applyControl(predecessor.id, 'cancel', predecessor.revision,
            () => { this.assert(candidate) }))
          history = [...this.records().entries()].map(([, row]) => row).filter(row => row.projectId === projectId)
          owned = history.find(row => row.phase !== 'completed' && row.phase !== 'cancelled')
        }
      } catch (error) {
        if (!(error instanceof SpaceStateError)) throw error
        // Changed authority, unresolved effects, or unreadable evidence retains the previous execution owner.
      }
    }
    if (owned !== undefined) {
      await this.saveAutomatic({ ...state, phase: 'active', projectRunId: owned.id, planVersion: owned.planVersion,
        sourceDigest: owned.verificationSourceDigest ?? null, reason: owned.reason, updatedAt: new Date().toISOString() })
      return
    }
    try {
      this.assertGeneratedCreations(projectId)
      const source = automaticVerificationSource(this.ctx, projectId, this.allGeneratedIds())
      const cancelled = history.filter(row => row.phase === 'cancelled' && row.planVersion === source.planVersion
        && row.verificationSourceDigest === source.sourceDigest)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      if (cancelled !== undefined) {
        await this.saveAutomatic({ ...state, phase: 'settled', projectRunId: cancelled.id, planVersion: source.planVersion,
          sourceDigest: source.sourceDigest,
          reason: 'Project execution was cancelled for this accepted evidence version. New independent acceptance is required before automatic verification.',
          updatedAt: new Date().toISOString() })
        return
      }
      const previous = history.find(row => row.planVersion === source.planVersion
        && row.verificationSourceDigest === source.sourceDigest)
      if (previous !== undefined) {
        await this.saveAutomatic({ ...state, phase: 'settled', projectRunId: previous.id, planVersion: previous.planVersion,
          sourceDigest: previous.verificationSourceDigest ?? null,
          reason: previous.reason,
          updatedAt: new Date().toISOString() })
        return
      }
      const registry = this.ctx.spaceRegistry
      const plan = registry.structuredPlan(projectId, source.authorizer).versions.find(version => version.version === source.planVersion)
      if (source.taskIds.length + (plan?.plan.milestones.length ?? 0) + 1 > this.limits.maxTasks) {
        throw new SpaceStateError('forbidden', 'Automatic verification exceeds the configured project task limit.')
      }
      await this.saveAutomatic({ ...state, phase: 'admitting', reason: null, planVersion: source.planVersion,
        sourceDigest: source.sourceDigest, updatedAt: new Date().toISOString() })
      const authorize = (): void => {
        if (this.closing) throw new SpaceStateError('page/forbidden', 'Automatic verification is closing.')
        if (automaticVerificationSource(this.ctx, projectId, this.allGeneratedIds()).sourceDigest !== source.sourceDigest) {
          throw new SpaceStateError('page/revision-conflict', 'Accepted business evidence or authority changed during verification admission.')
        }
      }
      authorize()
      const scope = await registry.bindWorkSet({ spaceId, authorizedBy: source.authorizer, runId: null,
        sessionId: null, aiMemberId: null, executionRootPageId: projectId, readablePageIds: source.readablePageIds,
        writablePageIds: [projectId], searchRootIds: [projectId], includeChildren: true, followReferences: false,
        toolPreset: source.toolPreset, maxTokens: null, instruction: 'Verify accepted project outputs only; never execute original business tasks.' })
      const record = await this.admit({ projectId, reviewerAgentId: source.reviewerAgentId, deliveryAgentId: source.deliveryAgentId,
        requestId: `automatic-verification:${projectId}:${source.planVersion}:${source.sourceDigest}` }, {
        authorizer: source.authorizer, initiatorSessionId: null, initiatorRequestId: null, workSetId: scope.id,
        toolPreset: source.toolPreset, cwd: null }, authorize, source.sourceDigest)
      await this.saveAutomatic({ ...state, phase: 'active', reason: record.reason, projectRunId: record.id,
        planVersion: source.planVersion, sourceDigest: source.sourceDigest, updatedAt: new Date().toISOString() })
    } catch (error) {
      await this.saveAutomatic({ ...state, phase: 'pending', reason: error instanceof Error ? error.message : 'Automatic verification needs attention.',
        updatedAt: new Date().toISOString() })
    }
  }

  private records(): KvTable<string, ProjectRunRecord> {
    if (this.table === undefined) throw new SpaceStateError('forbidden', 'project execution storage is not ready')
    return this.table
  }

  /**
   * Read one persisted project execution without starting work.
   * @param id - durable project execution identity.
   * @returns recorded execution state.
   */
  get(id: string): ProjectRunRecord {
    const record = this.records().get(id)
    if (record === undefined) throw new SpaceStateError('page/not-found', 'the project execution is unavailable')
    return record
  }

  /**
   * List project executions owned by the current reader.
   * @param projectId - readable logical project.
   * @param actorId - current reader and recorded authorizer.
   * @returns authorized execution history, newest first.
   */
  list(projectId: string, actorId: string): ProjectRunRecord[] {
    this.ctx.spaceRegistry.assertPageAction(projectId, actorId, 'read')
    return [...this.records().entries()].map(([, row]) => row).filter(row => row.projectId === projectId && row.authorizer === actorId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private async put(record: ProjectRunRecord): Promise<void> {
    const previous = this.records().get(record.id)
    await this.records().put(record.id, record)
    const automatic = this.autoState(record.projectId)
    if (automatic?.projectRunId === record.id) await this.saveAutomatic({ ...automatic,
      phase: automatic.phase === 'completed' ? 'completed' : record.phase === 'completed' || record.phase === 'cancelled' ? 'settled' : 'active',
      reason: automatic.phase === 'completed' ? null : record.reason,
      updatedAt: new Date().toISOString() })
    this.ctx.emit('space/changed', { spaceId: record.spaceId, reason: 'project-execution-state' })
    if (previous?.phase !== record.phase && (record.phase === 'completed' || record.phase === 'blocked')) {
      notifyProjectRun(this.ctx, record)
    }
    if (previous?.phase === record.phase || record.phase === 'waiting' || record.phase === 'running' && previous !== undefined) return
    try {
      await this.ctx.spaceRegistry.recordTeamActivity(record.spaceId, record.deliveryAgentId,
        `project-execution-${record.phase}`, record.projectId, `Project execution ${record.id}: ${record.reason ?? record.phase}.`)
    } catch (error) {
      this.ctx.logger.error('Project execution state was saved, but its activity entry failed.', error)
    }
  }

  private contract(taskId: string, actorId: string, state: SpaceSnapshot): string {
    const registry = this.ctx.spaceRegistry
    const task = registry.getPage(taskId)
    if (task === undefined) throw new SpaceStateError('page/not-found', 'a project task is unavailable')
    const agreement = state.taskMeta.find(item => item.pageId === taskId)
    const destinations = state.references.filter(ref => ref.fromPageId === taskId && ref.kind === 'output'
      && ref.pin === 'head' && ref.anchor === null).map(ref => ref.toPageId).sort()
    const dependencies = registry.taskRelations(taskId, actorId).dependencies
    return createHash('sha256').update(JSON.stringify({ objective: agreement?.objective, acceptanceCriteria: agreement?.acceptanceCriteria,
      expectedOutputs: agreement?.expectedOutputs, outputPageId: agreement?.outputPageId, owner: task.assigneeAgentId, dependencies,
      ...(destinations.length === 0 ? {} : { outputDestinationIds: destinations }) })).digest('hex')
  }

  private assertAuthority(record: ProjectRunRecord): void {
    const registry = this.ctx.spaceRegistry
    if (registry.getSpace(record.spaceId)?.archived !== false) {
      throw new SpaceStateError('page/forbidden', 'The project space is unavailable or archived.')
    }
    registry.assertPageAction(record.projectId, record.authorizer, 'write')
    registry.assertWorkSetPage(record.workSetId, record.projectId, 'write')
    const project = registry.projectOverview(record.projectId, record.authorizer)
    const plan = registry.structuredPlan(record.projectId, record.authorizer)
    if (project.status !== 'active' || plan.activeVersion !== record.planVersion) {
      throw new SpaceStateError('page/revision-conflict', 'The project or active plan changed. Inspect and start a new project execution.')
    }
    if (registry.getSpace(record.spaceId)?.settings.confirm.edit === 'confirm'
      || this.ctx.permissionPresets.resolve(record.toolPreset).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'The current project policy does not permit autonomous writes.')
    }
  }

  private assert(record: ProjectRunRecord): { state: SpaceSnapshot; source: AutomaticVerificationSource | null } {
    this.assertAuthority(record)
    this.assertGeneratedCreations(record.projectId, record.id)
    const source = record.verificationOnly === true
      ? automaticVerificationSource(this.ctx, record.projectId, this.allGeneratedIds()) : null
    if (source !== null) {
      const retained = record.verificationSources ?? {}
      if (source.authorizer !== record.authorizer
        || intersectPreset(this.ctx.permissionPresets, record.toolPreset, source.toolPreset) !== record.toolPreset
        || (Object.keys(retained).length === 0 ? source.sourceDigest !== record.verificationSourceDigest
          : Object.entries(retained).some(([id, digest]) => source.sourceDigests[id] !== digest))) {
        throw new SpaceStateError('page/revision-conflict', 'Verification-only execution cannot replace or execute its accepted business task cohort.')
      }
    }
    const registry = this.ctx.spaceRegistry
    const project = registry.projectOverview(record.projectId, record.authorizer)
    const state = registry.snapshot(record.spaceId, record.authorizer)
    const generated = this.allGeneratedIds()
    if (record.taskIds.some(id => generated.has(id))) {
      throw new SpaceStateError('page/revision-conflict',
        'The retained business task set includes generated verification tasks. Current authorization or project checks prevent automatic reconciliation.')
    }
    const currentIds = project.taskIds.filter(id => !generated.has(id)).slice().sort()
    if (JSON.stringify(currentIds) !== JSON.stringify([...record.taskIds].sort())) {
      throw new SpaceStateError('page/revision-conflict', 'The project task set changed. Inspect the plan before starting another execution.')
    }
    for (const taskId of [...record.taskIds, ...this.generatedTaskIds(record)]) {
      if (this.generatedTaskIds(record).includes(taskId)) registry.assertVerificationCase(record.id, taskId, record.authorizer)
      const executor = registry.getPage(taskId)?.assigneeAgentId
      if (record.verificationOnly !== true || this.generatedTaskIds(record).includes(taskId)) {
        if (executor === null || executor === undefined) throw new SpaceStateError('page/forbidden', 'The task needs an executor.')
        this.assertExecutor(record.spaceId, executor, record.toolPreset)
      }
      if (this.contract(taskId, record.authorizer, state) !== record.contractDigests[taskId]) {
        throw new SpaceStateError('page/revision-conflict', `Task ${taskId} changed its agreement, assignee, or prerequisites. Replan explicitly.`)
      }
    }
    if (record.deliveryTaskId !== null) this.assertDelivery(record, record.deliveryTaskId, state)
    for (const [milestoneId, taskId] of Object.entries(record.milestoneTasks)) this.assertVerification(record, taskId, state, milestoneId)
    return { state, source }
  }

  private withoutHistoricalTasks(record: ProjectRunRecord): ProjectRunRecord {
    if (record.phase === 'completed' || record.phase === 'cancelled') return record
    const own = new Set(this.generatedTaskIds(record))
    const historical = new Set([...this.allGeneratedIds()].filter(id => !own.has(id)))
    if (!record.taskIds.some(id => historical.has(id))) return record
    return { ...record, taskIds: record.taskIds.filter(id => !historical.has(id)),
      taskAttemptBaselines: Object.fromEntries(Object.entries(record.taskAttemptBaselines ?? {})
        .filter(([id]) => !historical.has(id))),
      contractDigests: Object.fromEntries(Object.entries(record.contractDigests)
        .filter(([id]) => !historical.has(id))),
      verificationSources: Object.fromEntries(Object.entries(record.verificationSources ?? {})
        .filter(([id]) => !historical.has(id))) }
  }

  private async reconcileHistoricalTasks(record: ProjectRunRecord): Promise<ProjectRunRecord> {
    const candidate = this.withoutHistoricalTasks(record)
    if (candidate === record) return record
    try { this.assert(candidate) } catch (error) {
      if (!(error instanceof SpaceStateError)) throw error
      // A failed current authorization or agreement check leaves the retained execution untouched.
      return record
    }
    const recover = record.phase === 'blocked' && record.pending === null
    const next: ProjectRunRecord = { ...candidate, ...(recover ? { phase: 'running', reason: null } : {}),
      revision: record.revision + 1, updatedAt: new Date().toISOString() }
    await this.put(next)
    return next
  }

  private generatedTaskIds(record: ProjectRunRecord): string[] {
    return [...Object.values(record.milestoneTasks), ...(record.deliveryTaskId === null ? [] : [record.deliveryTaskId])]
  }

  private reviewSource(record: ProjectRunRecord, taskId: string, state?: SpaceSnapshot) {
    const snapshot = state ?? this.ctx.spaceRegistry.snapshot(record.spaceId, record.authorizer)
    const open = snapshot.runs.find(run => run.taskPageId === taskId && run.endedAt === null)
    if (open !== undefined) return open
    const agreement = snapshot.taskMeta.find(item => item.pageId === taskId)
    return this.ctx.spaceRegistry.getPage(taskId)?.status === 'done' && agreement?.currentAcceptance?.current === false
      ? snapshot.runs.find(run => run.taskPageId === taskId && run.id === agreement.acceptedRunId) : undefined
  }

  private revalidationDependenciesSatisfied(record: ProjectRunRecord, taskId: string): boolean {
    const registry = this.ctx.spaceRegistry
    const accepted = (id: string): boolean => registry.isTaskDependencySatisfied({ taskId: id, requires: 'accepted' }, record.authorizer)
    if (!registry.taskRelations(taskId, record.authorizer).dependencies.every(dependency => accepted(dependency.taskId))) return false
    const state = registry.structuredPlan(record.projectId, record.authorizer)
    const plan = state.versions.find(item => item.version === record.planVersion)?.plan
    if (plan === undefined) return false
    const ownMilestone = Object.entries(record.milestoneTasks).find(([, id]) => id === taskId)?.[0]
    const currentMilestone = (id: string): boolean =>
      registry.isVerificationMilestoneCurrent(record.projectId, id, record.authorizer, record.id)
    return phaseTaskEvidencePrerequisites(plan, taskId, ownMilestone).every(phase => phase.taskIds.length > 0
      && phase.taskIds.every(accepted) && phase.milestoneIds.every(milestoneId => state.milestoneAcceptances.some(item =>
      item.version === record.planVersion && item.milestoneId === milestoneId)
      && currentMilestone(milestoneId)))
  }

  private reviewerFor(record: ProjectRunRecord, taskId: string): string {
    const task = this.ctx.spaceRegistry.getPage(taskId)
    const source = this.reviewSource(record, taskId)
    const eligible = [record.reviewerAgentId, record.deliveryAgentId].filter(id =>
      id !== task?.assigneeAgentId && id !== source?.ownerPrincipalId)
    const version = source === undefined ? null
      : this.ctx.nativeReviews.baselineVersion(taskId, source.id, record.authorizer, record.projectId)
    const history = this.ctx.nativeReviews.list(taskId).filter(review => review.sourceRunId === source?.id)
    if (history.some(review => review.phase === 'failed' && unresolvedReview(review))) {
      throw new SpaceStateError('page/revision-conflict', 'A prior independent decision has an unknown outcome; reconcile its retained receipt before another review.')
    }
    const reviews = history.filter(review => review.authorizationId === record.id && review.authorizer === record.authorizer
      && (review.versionDigest === version || review.versionDigest === null
        && (review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')))
    const active = reviews.find(review => review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')
    const candidate = active !== undefined && eligible.includes(active.reviewerAgentId) ? active.reviewerAgentId
      : eligible.find(id => !reviews.some(review => review.reviewerAgentId === id
        && (review.phase === 'failed' || review.phase === 'cancelled')))
    const member = candidate === undefined ? undefined : this.ctx.spaceRegistry.getAgent(candidate)
    if (member?.spaceId !== record.spaceId || member.status !== 'active') {
      throw new SpaceStateError('self-accept', `Task ${taskId} needs an active independent reviewer from the authorized review and delivery members.`)
    }
    return member.id
  }

  private milestoneTaskIds(record: ProjectRunRecord, milestoneId: string): string[] {
    const plan = this.ctx.spaceRegistry.structuredPlan(record.projectId, record.authorizer).versions
      .find(item => item.version === record.planVersion)?.plan
    const milestone = plan?.milestones.find(item => item.id === milestoneId)
    if (milestone === undefined) throw new SpaceStateError('page/not-found', 'The selected milestone is unavailable.')
    const mapped = milestone.taskIds.length > 0 ? [...milestone.taskIds]
      : [...(plan?.phases.find(item => item.id === milestone.phaseId)?.taskIds ?? [])]
    return mapped.length === 0 && record.verificationOnly === true ? [...record.taskIds] : mapped
  }

  private verificationAgreement(record: ProjectRunRecord, milestoneId?: string) {
    if (milestoneId === undefined) return this.deliveryAgreement(record)
    const plan = this.ctx.spaceRegistry.structuredPlan(record.projectId, record.authorizer).versions
      .find(item => item.version === record.planVersion)?.plan
    const milestone = plan?.milestones.find(item => item.id === milestoneId)
    if (milestone === undefined) throw new SpaceStateError('page/not-found', 'The milestone verification plan is unavailable.')
    return {
      objective: `Verify milestone ${milestone.id}: ${milestone.title}. Check the accepted linked task outputs against every phase and milestone criterion. Produce an evidence-based verification report with explicit limitations.${record.verificationOnly === true && milestone.taskIds.length === 0 && (plan?.phases.find(item => item.id === milestone.phaseId)?.taskIds.length ?? 0) === 0 ? ' This milestone has no explicit task mapping; the admitted evidence scope is every accepted business task and its exact artifacts in this project. Do not infer task mappings from titles.' : ''}`,
      acceptanceCriteria: [...(plan?.phases.find(item => item.id === milestone.phaseId)?.acceptance ?? []), ...milestone.acceptance],
      expectedOutputs: ['A versioned milestone verification report citing the accepted task outputs and evidence for each criterion.'],
    }
  }

  private assertVerification(record: ProjectRunRecord, taskId: string, state: SpaceSnapshot, milestoneId?: string): void {
    const expected = this.verificationAgreement(record, milestoneId)
    const task = this.ctx.spaceRegistry.getPage(taskId)
    const agreement = state.taskMeta.find(item => item.pageId === taskId)
    if (task?.assigneeAgentId !== record.deliveryAgentId || agreement?.objective !== expected.objective
      || agreement.acceptanceCriteria !== expected.acceptanceCriteria.join('\n')
      || JSON.stringify(agreement.expectedOutputs) !== JSON.stringify(expected.expectedOutputs)) {
      throw new SpaceStateError('page/revision-conflict', 'The verification task no longer matches its authorized project criteria.')
    }
  }

  private nextMilestone(record: ProjectRunRecord): { id: string; action: 'create' | 'accept' } | undefined {
    const tasks = this.inspect(record)
    const plan = this.ctx.spaceRegistry.structuredPlan(record.projectId, record.authorizer)
    const active = plan.versions.find(item => item.version === record.planVersion)
    const targets = this.ctx.spaceRegistry.verificationTargets(record.projectId, record.authorizer)
    const current = (milestoneId: string): boolean =>
      this.ctx.spaceRegistry.isVerificationMilestoneCurrent(record.projectId, milestoneId, record.authorizer, record.id)
    for (const milestone of active?.plan.milestones ?? []) {
      const attached = record.milestoneTasks[milestone.id] !== undefined
      const knownTarget = targets.some(target => target.milestoneId === milestone.id)
      if ((attached || !knownTarget) && current(milestone.id)
        && plan.milestoneAcceptances.some(item => item.version === record.planVersion && item.milestoneId === milestone.id)) continue
      const linked = this.milestoneTaskIds(record, milestone.id)
      if (linked.length === 0 || !linked.every(id => tasks.some(task => task.id === id && task.state === 'accepted'))) continue
      const dependencies = active?.plan.phases.find(phase => phase.id === milestone.phaseId)?.dependsOn ?? []
      if (!dependencies.every((phaseId) => {
        const milestones = active?.plan.milestones.filter(item => item.phaseId === phaseId
          && this.milestoneTaskIds(record, item.id).length > 0) ?? []
        if (milestones.length > 0) return milestones.every(item => plan.milestoneAcceptances.some(acceptance =>
          acceptance.version === record.planVersion && acceptance.milestoneId === item.id) && current(item.id))
        const taskIds = active?.plan.phases.find(phase => phase.id === phaseId)?.taskIds ?? []
        return taskIds.length > 0 && taskIds.every(id => tasks.some(task => task.id === id && task.state === 'accepted'))
      })) continue
      const verificationId = record.milestoneTasks[milestone.id]
      if (verificationId === undefined) return { id: milestone.id, action: 'create' }
      if (tasks.some(task => task.id === verificationId && task.state === 'accepted')) return { id: milestone.id, action: 'accept' }
    }
    if (tasks.every(task => task.state === 'accepted') && active?.plan.milestones.some(milestone =>
      this.milestoneTaskIds(record, milestone.id).length > 0 && !plan.milestoneAcceptances.some(item =>
        item.version === record.planVersion && item.milestoneId === milestone.id))) {
      throw new SpaceStateError('page/forbidden', 'Milestone phase prerequisites need explicit task mappings and independent acceptance before final delivery.')
    }
    return undefined
  }

  private async acceptMilestone(record: ProjectRunRecord, milestoneId: string, key: string): Promise<void> {
    const authorize = (): void => {
      this.assert(record)
      const next = this.nextMilestone(record)
      if (next?.id !== milestoneId || next.action !== 'accept') {
        throw new SpaceStateError('page/forbidden', 'Milestone acceptance requires independently accepted current verification evidence.')
      }
    }
    authorize()
    const state = this.ctx.spaceRegistry.structuredPlan(record.projectId, record.authorizer)
    const taskId = record.milestoneTasks[milestoneId]
    await this.ctx.spaceRegistry.applyPlan({ ownerPageId: record.projectId, actorId: record.authorizer,
      action: 'accept_milestone', milestoneId, expectedRevision: state.revision,
      basis: `Independently accepted milestone verification task ${taskId}; project execution ${record.id}.`, requestId: key },
    authorize)
  }

  private assertExecutor(spaceId: string, memberId: string, toolPreset: string): void {
    const member = this.ctx.spaceRegistry.getAgent(memberId)
    if (member?.spaceId !== spaceId || member.status !== 'active' || !member.mayOwnTasks
      || intersectPreset(this.ctx.permissionPresets, member.toolPreset, toolPreset) !== member.toolPreset) {
      throw new SpaceStateError('page/forbidden', 'The executor is unavailable or exceeds the authorized project permissions.')
    }
  }

  private deliveryAgreement(record: ProjectRunRecord) {
    const plan = this.ctx.spaceRegistry.structuredPlan(record.projectId, record.authorizer)
      .versions.find(item => item.version === record.planVersion)
    if (plan === undefined) throw new SpaceStateError('page/not-found', 'The delivery plan is unavailable.')
    return {
      objective: `Verify the project goal and all accepted outputs against the active plan. Read the original sources, check cross-task consistency, and produce a final delivery report with explicit remaining limitations. Goal: ${plan.plan.goal}`,
      acceptanceCriteria: [...plan.plan.acceptanceRules, ...plan.plan.phases.flatMap(item => item.acceptance),
        ...plan.plan.milestones.flatMap(item => item.acceptance)],
      expectedOutputs: ['A versioned final project report with source references and evidence for each project acceptance criterion.'],
    }
  }

  private assertDelivery(record: ProjectRunRecord, taskId: string, state: SpaceSnapshot): void {
    const registry = this.ctx.spaceRegistry
    const original = this.deliveryAgreement(record)
    const task = registry.getPage(taskId)
    const agreement = state.taskMeta.find(item => item.pageId === taskId)
    if (task?.assigneeAgentId !== record.deliveryAgentId || agreement?.objective !== original.objective
      || agreement.acceptanceCriteria !== original.acceptanceCriteria.join('\n')
      || JSON.stringify(agreement.expectedOutputs) !== JSON.stringify(original.expectedOutputs)) {
      throw new SpaceStateError('page/revision-conflict', 'The final delivery task no longer matches the authorized project plan.')
    }
  }

  /**
   * Authorize bounded resubmission only by an exact failed reviewer of the retained accepted source version.
   * @param id - original project execution and unchanged attempt budget.
   * @param taskId - task retained in that delegation's review scope.
   * @param reviewerAgentId - originally authorized independent member.
   * @param reviewId - exact rejected revalidation with no unknown pending decision.
   */
  assertReviewRecoveryAuthorization(id: string, taskId: string, reviewerAgentId: string, reviewId: string): void {
    const record = this.get(id), { state } = this.assert(record)
    const review = this.ctx.nativeReviews.get(reviewId), task = this.ctx.spaceRegistry.getPage(taskId)
    const member = this.ctx.spaceRegistry.getAgent(reviewerAgentId)
    const meta = state.taskMeta.find(item => item.pageId === taskId)
    const source = state.runs.find(run => run.id === review?.sourceRunId && run.taskPageId === taskId)
    const scope = record.verificationOnly === true ? this.generatedTaskIds(record) : [...record.taskIds, ...this.generatedTaskIds(record)]
    if ((record.phase !== 'running' && record.phase !== 'waiting' && record.phase !== 'blocked')
      || record.pending !== null && (record.pending.kind !== 'review' || record.pending.taskId !== taskId)
      || this.ctx.nativeReviews.list(taskId).some(unresolvedReview)
      || !this.revalidationDependenciesSatisfied(record, taskId)
      || !scope.includes(taskId) || review?.authorizationId !== record.id || review.authorizer !== record.authorizer
      || review.projectId !== record.projectId || review.taskId !== taskId || review.reviewerAgentId !== reviewerAgentId
      || review.phase !== 'failed' || review.failureCode !== 'decision_rejected' || review.pendingDecision !== null
      || review.predecessorDecisionId === null || source === undefined || source.endedAt === null
      || meta?.acceptedRunId !== source.id || this.ctx.spaceRegistry.getAcceptanceDecision(source.id)?.id !== review.predecessorDecisionId
      || ![record.reviewerAgentId, record.deliveryAgentId].includes(reviewerAgentId)
      || reviewerAgentId === source.ownerPrincipalId || reviewerAgentId === task?.assigneeAgentId
      || member?.spaceId !== record.spaceId || member.status !== 'active') {
      throw new SpaceStateError('page/forbidden', 'The exact rejected independent review no longer has its original project authority.')
    }
  }

  /**
   * Recheck the persisted project delegation before every independent decision.
   * @param id - project execution.
   * @param taskId - reviewed task.
   * @param reviewerAgentId - independently executing member.
   * @param admittedReviewId - exact retained review allowed to finish while a sibling blocks scheduling.
   */
  assertReviewAuthorization(id: string, taskId: string, reviewerAgentId: string, admittedReviewId?: string): void {
    const record = this.get(id)
    this.assert(record)
    const admitted = admittedReviewId === undefined ? undefined : this.ctx.nativeReviews.get(admittedReviewId)
    const source = admitted === undefined ? this.reviewSource(record, taskId) : this.ctx.spaceRegistry.getRun(admitted.sourceRunId)
    if (source?.endedAt != null && !this.revalidationDependenciesSatisfied(record, taskId)) {
      throw new SpaceStateError('dependency', 'Revalidation requires current independent acceptance of its declared prerequisites.')
    }
    const finishing = record.phase === 'blocked' && admitted?.authorizationId === record.id
      && admitted.authorizer === record.authorizer && admitted.projectId === record.projectId && admitted.taskId === taskId
      && admitted.reviewerAgentId === reviewerAgentId && (admitted.phase === 'starting' || admitted.phase === 'reviewing' || admitted.phase === 'deciding')
      && this.ctx.spaceRegistry.getRun(admitted.sourceRunId).taskPageId === taskId
    if ((!finishing && record.phase !== 'running' && record.phase !== 'waiting' && record.phase !== 'paused')
      || reviewerAgentId !== this.reviewerFor(record, taskId)
      || !(record.verificationOnly === true ? this.generatedTaskIds(record)
        : [...record.taskIds, ...this.generatedTaskIds(record)]).includes(taskId)) {
      throw new SpaceStateError('page/forbidden', 'This project execution no longer authorizes the review.')
    }
  }

  private inspect(record: ProjectRunRecord): ProjectRunTask[] {
    const { state } = this.assert(record)
    const registry = this.ctx.spaceRegistry
    return [...record.taskIds, ...this.generatedTaskIds(record)].map((id) => {
      const task = registry.getPage(id)
      if (task === undefined || task.lifecycle !== 'active') throw new SpaceStateError('page/not-found', 'A required project task is unavailable.')
      const runs = state.runs.filter(run => run.taskPageId === id)
      const open = runs.find(run => run.endedAt === null)
      const latest = runs.reduce<(typeof runs)[number] | undefined>((last, run) =>
        last === undefined || run.attempt > last.attempt ? run : last, undefined)
      const agreement = state.taskMeta.find(item => item.pageId === id)
      const acceptedEvidence = agreement?.currentAcceptance?.current === true
      const dependenciesSatisfied = registry.taskRelations(id, record.authorizer).dependencies
        .every(dependency => registry.isTaskDependencySatisfied(dependency, record.authorizer))
      const missingWorker = open !== undefined && (open.phase === 'running' || open.phase === 'starting')
        && (open.sessionId === null || this.ctx.agents.get(SessionId(open.sessionId)) === undefined
          // A finished worker can unload before the outcome of its last turn is stored.
          && !this.ctx.spaceController.isSettling(open.sessionId)
          && !this.producerContinuations.hasPendingDelivery(record.id, open.id, open.sessionId))
      const reviewSource = this.reviewSource(record, id, state)
      const reviewing = this.ctx.nativeReviews.list(id).some(review =>
        review.sourceRunId === reviewSource?.id && (review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')
        || review.sourceRunId === latest?.id && review.phase === 'deciding')
      let reviewFailure: string | null = this.ctx.nativeReviews.list(id).some(unresolvedReview)
        ? 'A retained independent review has an unknown outcome; reconcile its receipt before another review.' : null
      if (reviewFailure === null && reviewSource?.phase === 'submitted' && reviewSource.endedAt === null && !reviewing
        && !(record.verificationOnly === true && record.taskIds.includes(id))) {
        try { this.reviewerFor(record, id) } catch (error) {
          reviewFailure = error instanceof Error ? error.message : 'No independent reviewer remains for this submission.'
        }
      }
      const sourceRepair = this.sourceRepairReview(record, id) !== undefined
      const staleAcceptance = task.status === 'done' && agreement?.acceptedRunId != null && !acceptedEvidence
        && (record.verificationOnly !== true || this.generatedTaskIds(record).includes(id))
        && open === undefined && !reviewing
      const taskState: ProjectRunTask['state'] = sourceRepair ? 'repair' : acceptedEvidence ? 'accepted'
        : record.verificationOnly === true && record.taskIds.includes(id) ? 'awaiting_acceptance'
          : reviewing ? 'reviewing'
            : staleAcceptance ? !this.revalidationDependenciesSatisfied(record, id) ? 'awaiting_acceptance'
              : reviewFailure === null ? 'submitted' : 'blocked'
              : open?.phase === 'submitted' && task.status !== 'review' ? 'running'
                : open?.phase === 'submitted' ? reviewFailure === null ? 'submitted' : 'blocked'
                  : open !== undefined && (open.phase === 'running' || open.phase === 'starting') && !missingWorker ? 'running'
                    : (task.status === 'draft' || task.status === 'queued' || task.status === 'rework') && open === undefined ? 'ready' : 'blocked'
      const baseline = record.taskAttemptBaselines?.[id] ?? 0
      if (baseline > runs.length) throw new SpaceStateError('page/revision-conflict', 'The retained project attempt baseline exceeds task history.')
      const caseAttempts = this.generatedTaskIds(record).includes(id)
        ? registry.verificationAttemptCount(record.id, id, record.authorizer) : null
      const verificationCaseId = registry.activeVerificationCaseId(id)
      return { id, state: taskState, attemptCount: caseAttempts ?? runs.length - baseline, dependenciesSatisfied,
        ...(verificationCaseId === undefined ? {} : { verificationCaseId }),
        reason: reviewFailure ?? (missingWorker ? 'The admitted worker is unavailable. Inspect its Session and attempt before resuming.'
          : taskState === 'blocked' ? (open?.failure == null ? null : `${open.failure.code}: ${open.failure.message}`)
            ?? (typeof agreement?.blockedReason === 'string' ? agreement.blockedReason : agreement?.blockedReason?.message)
            ?? (latest?.failure === null || latest?.failure === undefined ? null : `${latest.failure.code}: ${latest.failure.message}`)
            ?? (task.status === 'done' ? 'The task has no current matching accepted evidence.'
              : open?.phase === 'waiting' ? 'The worker stopped before submitting a candidate. Inspect its Session before continuing.'
                : 'The task needs attention before project execution can continue.') : null) }
    })
  }

  private async serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (this.closing) throw new SpaceStateError('page/forbidden', 'Project execution is closing.')
    const previous = this.writes.get(id)
    // A prior command reports its own failure; it must not prevent a later explicit control command.
    const pending = (previous ?? Promise.resolve()).catch(() => undefined).then(operation)
    this.writes.set(id, pending)
    try { return await pending } finally {
      if (this.writes.get(id) === pending) {
        this.writes.delete(id)
        if (this.dirty.has(id)) this.enqueue(id)
      }
    }
  }

  private async verificationScope(record: ProjectRunRecord, source: AutomaticVerificationSource): Promise<string> {
    const registry = this.ctx.spaceRegistry, generated = this.generatedTaskIds(record)
    const outputs = registry.snapshot(record.spaceId, record.authorizer).runs.filter(run => generated.includes(run.taskPageId))
      .flatMap(run => currentRunArtifacts(registry.getAcceptanceDecision(run.id)?.artifacts ?? run.artifacts)
        .map(artifact => artifact.pageId))
    const members = [record.reviewerAgentId, record.deliveryAgentId].flatMap((id) => {
      const member = registry.getAgent(id)
      return member === undefined ? [] : [member.pageId]
    })
    const scope = await registry.bindWorkSet({ spaceId: record.spaceId, authorizedBy: record.authorizer,
      runId: null, sessionId: null, aiMemberId: null, executionRootPageId: record.projectId,
      readablePageIds: [...new Set([...source.readablePageIds, ...generated, ...outputs, ...members])],
      writablePageIds: [record.projectId], searchRootIds: [record.projectId], includeChildren: true,
      followReferences: false, toolPreset: record.toolPreset, maxTokens: null, instruction: null })
    return scope.id
  }

  private async resumeAcceptedVerification(record: ProjectRunRecord): Promise<void> {
    if (this.limits.autoVerifyCompletedProjects !== true || record.phase !== 'blocked'
      || record.pending !== null || record.verificationOnly === true) return
    const registry = this.ctx.spaceRegistry
    try {
      const currentTasks = this.inspect(record)
      if (currentTasks.some(task => (task.state === 'ready' || task.state === 'repair')
        && task.attemptCount >= record.limits.maxAttemptsPerTask)) return
      const revalidation = currentTasks.some(task => task.state === 'submitted'
        && this.reviewSource(record, task.id)?.endedAt != null)
      if (revalidation) {
        this.assert(record)
        await this.put({ ...record, phase: 'running', reason: null, revision: record.revision + 1,
          updatedAt: new Date().toISOString() })
        return
      }
      const tasks = [...record.taskIds, ...this.generatedTaskIds(record)]
      if (tasks.some(id => this.ctx.nativeReviews.list(id).some(review => unresolvedReview(review)
        || review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding'))) return
      const source = automaticVerificationSource(this.ctx, record.projectId, this.allGeneratedIds())
      if (Object.keys(source.sourceDigests).length !== record.taskIds.length
        || source.authorizer !== record.authorizer
        || JSON.stringify([...source.taskIds].sort()) !== JSON.stringify([...record.taskIds].sort())
        || intersectPreset(this.ctx.permissionPresets, record.toolPreset, source.toolPreset) !== record.toolPreset) return
      this.assert(record)
      this.assertExecutor(record.spaceId, record.deliveryAgentId, record.toolPreset)
      if (registry.getAgent(record.reviewerAgentId)?.status !== 'active') return
      if (registry.snapshot(record.spaceId, record.authorizer).runs.some(run => tasks.includes(run.taskPageId)
        && run.endedAt === null && run.phase !== 'submitted')) return
      const scopeId = await this.verificationScope(record, source)
      this.assert(record)
      const candidate: ProjectRunRecord = { ...record, workSetId: scopeId, verificationOnly: true,
        verificationSources: source.sourceDigests,
        verificationSourceDigest: source.sourceDigest, phase: 'running', reason: null,
        revision: record.revision + 1, updatedAt: new Date().toISOString() }
      this.assert(candidate)
      await this.put(candidate)
    } catch (error) {
      if (!(error instanceof SpaceStateError)) throw error
      // Unchanged failed invariants keep the retained block and never restart original business work.
    }
  }

  private async refreshReviewCandidates(record: ProjectRunRecord): Promise<void> {
    if (record.pending !== null || record.phase !== 'running' && record.phase !== 'waiting') return
    const registry = this.ctx.spaceRegistry, state = registry.snapshot(record.spaceId, record.authorizer)
    const ids = record.verificationOnly === true ? this.generatedTaskIds(record) : [...record.taskIds, ...this.generatedTaskIds(record)]
    for (const taskId of ids) {
      if (state.taskMeta.find(item => item.pageId === taskId)?.currentAcceptance?.current === true
        || this.ctx.nativeReviews.list(taskId).some(review => unresolvedReview(review)
          || review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')) continue
      const source = this.reviewSource(record, taskId, state)
      if (source?.endedAt == null || !this.revalidationDependenciesSatisfied(record, taskId)) continue
      const candidate = registry.getTaskEvidenceCandidate(taskId, record.authorizer)
      if (candidate === undefined) continue
      const authorize = (): void => {
        this.assert(this.get(record.id))
        if (!this.revalidationDependenciesSatisfied(record, taskId)) {
          throw new SpaceStateError('dependency', 'Declared upstream evidence changed before candidate refresh.')
        }
      }
      await registry.refreshTaskEvidenceDependencies(source.id, record.authorizer, { expectedCandidateId: candidate.id }, { authorize })
    }
  }

  private enqueue(id: string): void {
    if (!this.accepting()) return
    this.dirty.add(id)
    if (this.writes.has(id) || this.closing) return
    void this.serial(id, async () => {
      while (this.dirty.delete(id) && !this.closing) {
        await this.reconcileHistoricalTasks(this.get(id))
        await this.resumeAcceptedVerification(this.get(id))
        const current = this.get(id)
        if (current.verificationOnly === true && (current.phase === 'running' || current.phase === 'waiting')) {
          try {
            const { source } = this.assert(current)
            if (source !== null && (current.verificationSourceDigest !== source.sourceDigest
              || JSON.stringify(current.verificationSources ?? {}) !== JSON.stringify(source.sourceDigests))) {
              const scopeId = await this.verificationScope(current, source)
              this.assert(current)
              await this.put({ ...current, workSetId: scopeId, verificationSources: source.sourceDigests,
                verificationSourceDigest: source.sourceDigest, revision: current.revision + 1, updatedAt: new Date().toISOString() })
            }
          } catch (error) {
            await this.put({ ...current, phase: 'blocked', reason: error instanceof Error ? error.message : 'Verification inputs are unavailable.',
              revision: current.revision + 1, updatedAt: new Date().toISOString() })
          }
        }
        try {
          await this.refreshVerificationCases(this.get(id))
          await this.refreshReviewCandidates(this.get(id))
        } catch (error) {
          if (!(error instanceof SpaceStateError)) throw error
          const current = this.get(id)
          await this.put({ ...current, phase: 'blocked', reason: error.message, revision: current.revision + 1,
            updatedAt: new Date().toISOString() })
        }
        await advanceProjectRun({ get: key => this.get(key), put: row => this.put(row), inspect: row => this.inspect(row),
          repair: (row, taskId) => this.repair(row, taskId),
          execute: (row, taskId, key) => this.execute(row, taskId, key), review: (row, taskId, key) => this.review(row, taskId, key),
          nextMilestone: row => this.nextMilestone(row),
          createMilestone: (row, milestoneId, key) => this.createVerification(row, key, milestoneId),
          acceptMilestone: (row, milestoneId, key) => this.acceptMilestone(row, milestoneId, key),
          createDelivery: (row, key) => this.createVerification(row, key), complete: (row, key) => this.complete(row, key) }, id)
      }
    }).catch((error: unknown) =>{  this.ctx.logger.error('Project execution persistence failed; inspect its pending operation before resuming.', error) })
  }

  /**
   * Start a bounded project execution after the ordinary caller has validated user authority.
   * Historical generated verification tasks are excluded from the admitted business task set.
   * @param input - project, reviewer, delivery member and stable command key.
   * @param authorization - trusted current conversation scope.
   * @param authorize - current caller permission checked before durable admission.
   * @returns durable execution, with no assumed completion.
   */
  async startProject(input: { projectId: string; reviewerAgentId: string; deliveryAgentId: string; requestId: string },
    authorization: NativeProjectAuthorization, authorize: () => void): Promise<ProjectRunRecord> {
    return this.serial(`project:${input.projectId}`, () => this.admit(input, authorization, authorize))
  }

  private async admit(input: { projectId: string; reviewerAgentId: string; deliveryAgentId: string; requestId: string },
    authorization: NativeProjectAuthorization, authorize: () => void, verificationSourceDigest?: string): Promise<ProjectRunRecord> {
    authorize()
    const registry = this.ctx.spaceRegistry
    const id = ProjectRunId(createHash('sha256')
      .update(JSON.stringify([authorization.authorizer, input.projectId, input.requestId])).digest('hex'))
    const previous = this.records().get(id)
    if (previous !== undefined) {
      if (previous.reviewerAgentId !== input.reviewerAgentId || previous.deliveryAgentId !== input.deliveryAgentId) {
        throw new SpaceStateError('page/revision-conflict', 'The project run request id has different arguments.')
      }
      return previous
    }
    if (this.list(input.projectId, authorization.authorizer).some(run => run.phase !== 'completed' && run.phase !== 'cancelled')) {
      throw new SpaceStateError('task/active-run', 'This project already has an execution; inspect or control it first.')
    }
    const project = registry.projectOverview(input.projectId, authorization.authorizer)
    this.assertGeneratedCreations(input.projectId)
    const verificationSource = verificationSourceDigest === undefined ? undefined
      : automaticVerificationSource(this.ctx, input.projectId, this.allGeneratedIds())
    const generated = this.allGeneratedIds()
    const taskIds = verificationSource?.taskIds ?? project.taskIds.filter(id => !generated.has(id))
    const plan = registry.structuredPlan(input.projectId, authorization.authorizer)
    const active = plan.versions.find(version => version.version === plan.activeVersion)
    if (active === undefined || active.plan.acceptanceRules.length === 0 || taskIds.length === 0) {
      throw new SpaceStateError('forbidden', 'Project execution requires an active plan with acceptance rules and a nonempty task set.')
    }
    const verificationCount = verificationSourceDigest !== undefined ? active.plan.milestones.length
      : active.plan.milestones.filter(milestone => milestone.taskIds.length > 0
        || active.plan.phases.some(phase => phase.id === milestone.phaseId && phase.taskIds.length > 0)).length
    if (taskIds.length + verificationCount + 1 > this.limits.maxTasks) {
      throw new SpaceStateError('forbidden', 'The project task limit must include original tasks, milestone verifications, and final delivery.')
    }
    const state = registry.snapshot(project.spaceId, authorization.authorizer)
    for (const memberId of [input.reviewerAgentId, input.deliveryAgentId]) {
      const member = registry.getAgent(memberId)
      if (member?.spaceId !== project.spaceId || member.status !== 'active' || memberId === input.deliveryAgentId && !member.mayOwnTasks) {
        throw new SpaceStateError('page/forbidden', 'Select active project delivery and independent review members.')
      }
    }
    if (input.reviewerAgentId === input.deliveryAgentId) throw new SpaceStateError('self-accept', 'Delivery and review need different members.')
    for (const taskId of taskIds) {
      const task = registry.getPage(taskId)
      const agreement = state.taskMeta.find(item => item.pageId === taskId)
      const executorMissing = task?.assigneeAgentId == null || registry.getAgent(task.assigneeAgentId) === undefined
      const missing = [verificationSourceDigest === undefined && executorMissing ? 'executor' : null, !agreement?.objective.trim() ? 'objective' : null,
        !agreement?.acceptanceCriteria.trim() ? 'acceptance criteria' : null,
        (agreement?.expectedOutputs.length ?? 0) === 0 ? 'expected outputs' : null].filter(item => item !== null)
      if (missing.length > 0) throw new SpaceStateError('forbidden', `Task ${taskId} (${task?.title ?? 'unavailable'}) is missing: ${missing.join(', ')}.`)
      const source = state.runs.find(run => run.taskPageId === taskId && run.endedAt === null)
      if (![input.reviewerAgentId, input.deliveryAgentId].some(id => id !== task?.assigneeAgentId && id !== source?.ownerPrincipalId)) {
        throw new SpaceStateError('self-accept', `Task ${taskId} (${task?.title ?? 'unavailable'}) needs a reviewer independent of its assignee and submitted producer.`)
      }
    }
    registry.assertWorkSetPage(authorization.workSetId, input.projectId, 'write')
    const memberPageIds = [...new Set([input.reviewerAgentId, input.deliveryAgentId,
      ...(verificationSourceDigest === undefined ? taskIds.map(taskId => registry.getPage(taskId)?.assigneeAgentId) : [])])]
      .flatMap((memberId) => {
        const member = memberId == null ? undefined : registry.getAgent(memberId)
        return member === undefined ? [] : [member.pageId]
      })
    const outputPageIds = [...new Set(taskIds.flatMap(taskId => registry.taskOutputPageIds(taskId, authorization.authorizer)))]
    const readablePageIds = verificationSource === undefined ? [...new Set([input.projectId, ...taskIds, ...memberPageIds, ...outputPageIds,
      ...state.references.filter(ref => taskIds.includes(ref.fromPageId) && (ref.kind === 'input' || ref.kind === 'output')).map(ref => ref.toPageId)])]
      : [...verificationSource.readablePageIds]
    const writablePageIds = verificationSourceDigest !== undefined ? [input.projectId]
      : [...new Set([input.projectId, ...taskIds, ...outputPageIds])]
    for (const pageId of readablePageIds) registry.assertWorkSetPage(authorization.workSetId, pageId, 'read')
    for (const pageId of writablePageIds) registry.assertWorkSetPage(authorization.workSetId, pageId, 'write')
    authorize()
    const scope = await registry.bindWorkSet({ spaceId: project.spaceId, authorizedBy: authorization.authorizer,
      runId: null, sessionId: null, aiMemberId: null, executionRootPageId: input.projectId,
      readablePageIds, writablePageIds, searchRootIds: [input.projectId], includeChildren: true,
      followReferences: false, toolPreset: authorization.toolPreset, maxTokens: null,
      instruction: `Authorized project execution ${id}; active plan ${active.version}.` })
    const record: ProjectRunRecord = { id, ...authorization, workSetId: scope.id, projectId: input.projectId, spaceId: project.spaceId,
      reviewerAgentId: input.reviewerAgentId, deliveryAgentId: input.deliveryAgentId,
      planVersion: active.version, taskIds,
      taskAttemptBaselines: verificationSourceDigest === undefined ? Object.fromEntries(taskIds.map((taskId) => {
        const history = state.runs.filter(run => run.taskPageId === taskId)
        return [taskId, history.length - (history.some(run => run.endedAt === null) ? 1 : 0)]
      })) : {},
      verificationOnly: verificationSourceDigest !== undefined, verificationSourceDigest: verificationSourceDigest ?? null,
      verificationSources: verificationSource?.sourceDigests ?? {},
      contractDigests: Object.fromEntries(taskIds.map(taskId => [taskId, this.contract(taskId, authorization.authorizer, state)])),
      deliveryTaskId: null, milestoneTasks: {}, limits: this.limits, phase: 'running', revision: 1, reason: null, pending: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    this.assert(record); authorize()
    await this.put(record)
    this.enqueue(id)
    return this.get(id)
  }

  private agency(record: ProjectRunRecord, checkDependencies: () => void, inputBindings: readonly TaskEvidenceInputBinding[],
    attemptId: Parameters<Context['spaceRegistry']['bindVerificationAttempt']>[0] | null = null) {
    const registry = this.ctx.spaceRegistry
    const assertRead = (pageId: string, revisionId?: string): void => {
      this.assert(record); checkDependencies(); registry.assertWorkSetPage(record.workSetId, pageId, 'read')
      registry.assertPageAction(pageId, record.authorizer, 'read', revisionId)
    }
    const assertWrite = (pageId: string): void => {
      this.assert(record); checkDependencies(); registry.assertWorkSetPage(record.workSetId, pageId, 'write')
      registry.assertPageAction(pageId, record.authorizer, 'write')
    }
    return createNativeAgencyExecution({ registry, spaceId: record.spaceId, actorId: record.authorizer,
      workSetId: record.workSetId, executingAgentId: null, projectContextPageId: record.projectId, inputBindings, assertRead, assertWrite,
      ...(attemptId === null ? {} : { verificationAttemptId: attemptId }),
      dispatch: async (started, execution, existingSessionId) => {
        this.assert(this.get(record.id)); checkDependencies()
        if (attemptId !== null) await registry.bindVerificationAttempt(attemptId, started.run.id,
          () => { this.assert(this.get(record.id)); checkDependencies() })
        const owner = registry.getAgent(execution.agentId)
        const task = registry.getPage(execution.taskPageId)
        if (owner === undefined || task === undefined) throw new SpaceStateError('page/not-found', 'The task or executor is unavailable.')
        const agreement = registry.snapshot(record.spaceId, record.authorizer).taskMeta.find(item => item.pageId === task.id)
        const caseSpec = registry.assertVerificationCase(record.id, task.id, record.authorizer)?.spec
        await this.ctx.spaceController.executeHeldRun(started, { title: task.title,
          objective: caseSpec === null || caseSpec === undefined ? execution.instruction : `${execution.instruction}\n${caseSpec.instruction}`,
          acceptanceCriteria: agreement?.acceptanceCriteria ?? '', owner, mode: execution.mode,
          initiatorSessionId: record.initiatorSessionId,
          ...(record.cwd === null ? {} : { unmountedCwd: record.cwd }) }, existingSessionId)
      },
      message: () => Promise.reject(new SpaceStateError('forbidden', 'Project scheduling does not send free-form agent messages.')),
      cancel: (sessionId) => {
        const agent = this.ctx.agents.get(SessionId(sessionId))
        if (agent !== undefined) { this.ctx.get('goals')?.disarm(agent); agent.cancel({ kind: 'user' }) }
        return Promise.resolve()
      },
    })
  }

  private sourceRepairReview(record: ProjectRunRecord, taskId: string) {
    if (this.ctx.nativeReviews.list(taskId).some(unresolvedReview)) return undefined
    const generated = this.generatedTaskIds(record)
    if (record.verificationOnly === true && !generated.includes(taskId)) return undefined
    const registry = this.ctx.spaceRegistry, task = registry.getPage(taskId)
    if (task?.status !== 'done' && task?.status !== 'rework') return undefined
    const state = registry.snapshot(record.spaceId, record.authorizer)
    const source = task.status === 'done' ? this.reviewSource(record, taskId, state)
      : state.runs.filter(run => run.taskPageId === taskId).sort((a, b) => b.attempt - a.attempt)[0]
    if (source?.endedAt != null && !this.revalidationDependenciesSatisfied(record, taskId)) return undefined
    const version = source === undefined || task.status !== 'done' ? null
      : this.ctx.nativeReviews.baselineVersion(taskId, source.id, record.authorizer, record.projectId)
    return this.ctx.nativeReviews.list(taskId).find(review => review.authorizationId === record.id
      && review.sourceRunId === source?.id && review.phase === 'changes_requested'
      && review.findings.length > 0 && !(record.sourceRepairReceipts ?? []).includes(review.id)
      && (task.status === 'done' ? review.versionDigest === version || this.ctx.nativeReviews.reviewMatchesSelectedCandidate(review.id)
        : generated.includes(taskId) && review.findings.some(finding => finding.sourceTaskId !== undefined)))
  }

  private async repair(record: ProjectRunRecord, taskId: string): Promise<void> {
    this.assert(record)
    const generated = this.generatedTaskIds(record)
    if (record.verificationOnly === true && !generated.includes(taskId)) {
      throw new SpaceStateError('page/forbidden', 'Verification-only execution cannot repair business outputs.')
    }
    const registry = this.ctx.spaceRegistry, review = this.sourceRepairReview(record, taskId)
    if (review === undefined) throw new SpaceStateError('page/forbidden', 'Source repair requires an independent review identifying a business output defect.')
    const upstream = [...new Set(review.findings.flatMap(finding =>
      finding.sourceTaskId === undefined ? [] : [finding.sourceTaskId]))]
    const targets = upstream.length === 0 ? [taskId] : upstream
    const authorizeTarget = (id: string): void => {
      const current = this.get(record.id)
      this.assert(current)
      const admitted = upstream.length === 0 ? [...current.taskIds, ...this.generatedTaskIds(current)] : current.taskIds
      if (!admitted.includes(id) || current.verificationOnly === true && current.taskIds.includes(id)) {
        throw new SpaceStateError('page/forbidden', 'A repair target is outside the admitted project tasks.')
      }
      registry.assertWorkSetPage(record.workSetId, id, 'write')
      registry.assertPageAction(id, record.authorizer, 'write')
      const page = registry.getPage(id)
      if (page?.kind !== 'task' || !['done', 'queued', 'rework'].includes(page.status ?? '')) {
        throw new SpaceStateError('illegal-transition', 'A source repair requires a settled business task; inspect its active work first.')
      }
      const attempts = registry.snapshot(record.spaceId, record.authorizer).runs.filter(run => run.taskPageId === id)
      if (attempts.some(run => run.endedAt === null)) throw new SpaceStateError('task/active-run', 'A source task already has an active attempt.')
      if (attempts.length - (record.taskAttemptBaselines?.[id] ?? 0) >= record.limits.maxAttemptsPerTask) {
        throw new SpaceStateError('forbidden', 'The source repair attempt limit is exhausted; inspect the unresolved findings.')
      }
    }
    // Validate the whole repair scope before reopening any source; an interrupted write remains pending.
    for (const id of targets) authorizeTarget(id)
    for (const id of targets) {
      const authorize = (): void => { authorizeTarget(id) }
      const agreement = registry.snapshot(record.spaceId, record.authorizer).taskMeta.find(item => item.pageId === id)
      if (agreement === undefined) throw new SpaceStateError('page/not-found', 'The source task agreement is unavailable.')
      const findings = review.findings.filter(finding => upstream.length === 0 || finding.sourceTaskId === id)
      await registry.saveTask(id, agreement.revision, { failedChecks: [...agreement.failedChecks,
        ...findings.filter(finding => !agreement.failedChecks.some(existing => existing.code === finding.code
          && existing.message === finding.message))] }, authorize)
      if (registry.getPage(id)?.status === 'done') {
        await registry.reopenTask(id, `Independent review ${review.id} identified an output defect. Repair the recorded failed checks before independent review.`,
          record.authorizer, authorize)
      }
    }
    const current = this.get(record.id)
    await this.put({ ...current, sourceRepairReceipts: [...(current.sourceRepairReceipts ?? []), review.id],
      revision: current.revision + 1, updatedAt: new Date().toISOString() })
  }

  private async execute(record: ProjectRunRecord, taskId: string, key: string): Promise<void> {
    this.assert(record)
    if (record.verificationOnly === true && record.taskIds.includes(taskId)) {
      throw new SpaceStateError('page/forbidden', 'Verification-only execution cannot dispatch an original business task.')
    }
    const registry = this.ctx.spaceRegistry
    if (taskId === record.deliveryTaskId) {
      const authorize = (): void => { this.assert(this.get(record.id)) }
      const baseline = await registry.captureDeliveryBaseline(record.projectId, record.authorizer, record.taskIds, authorize)
      await registry.bindDeliveryVerification(baseline.id, taskId, record.authorizer, authorize)
    }
    const task = registry.getPage(taskId)
    if (task?.assigneeAgentId == null || registry.getAgent(task.assigneeAgentId) === undefined) {
      throw new SpaceStateError('forbidden', 'The task needs an AI executor.')
    }
    if (task.status === 'draft' || task.status === 'rework') await registry.transitionTask(taskId, 'queued', record.authorizer,
      { expectedStateRevision: pageMutationRevision(task), authorize: () =>{  this.assert(this.get(record.id)) } })
    const snapshot = registry.snapshot(record.spaceId, record.authorizer)
    const caseSpec = registry.assertVerificationCase(record.id, taskId, record.authorizer)?.spec
    const refs = (caseSpec == null ? snapshot.references.filter(ref => ref.fromPageId === taskId && ref.kind === 'input')
      .map(ref => ({ spaceId: record.spaceId, nodeId: ref.toPageId, ...(ref.pin === 'head' ? {} : { revision: ref.pin }) }))
      : caseSpec.inputs.map(pin => ({ spaceId: record.spaceId, nodeId: pin.pageId, revision: pin.revisionId })))
    const plan = registry.structuredPlan(record.projectId, record.authorizer).versions
      .find(item => item.version === record.planVersion)?.plan
    if (plan === undefined) throw new SpaceStateError('page/not-found', 'The execution plan is unavailable.')
    const ownMilestone = Object.entries(record.milestoneTasks).find(([, id]) => id === taskId)?.[0]
    const declared = registry.taskRelations(taskId, record.authorizer).dependencies
    const prerequisites = new Map(declared.map(dependency => [dependency.taskId, dependency]))
    for (const phase of phaseTaskEvidencePrerequisites(plan, taskId, ownMilestone)) {
      for (const id of phase.taskIds) prerequisites.set(id, { taskId: id, requires: 'accepted' })
    }
    const dependencies = [...prerequisites.values()], inputBindings: TaskEvidenceInputBinding[] = []
    const sources = dependencies.map((dependency) => {
      if (!registry.isTaskDependencySatisfied(dependency, record.authorizer)) {
        throw new SpaceStateError('dependency', 'The prerequisite has no current durable completion evidence.')
      }
      const upstream = snapshot.taskMeta.find(item => item.pageId === dependency.taskId)
      const source = dependency.requires === 'accepted'
        ? snapshot.runs.find(run => run.id === upstream?.acceptedRunId)
        : snapshot.runs.find(run => run.taskPageId === dependency.taskId && run.phase === 'submitted' && run.endedAt === null)
          ?? snapshot.runs.find(run => run.id === upstream?.acceptedRunId)
      const humanAcceptance = dependency.requires === 'accepted' ? upstream?.humanTask?.acceptance : null
      if (source === undefined && humanAcceptance == null) {
        throw new SpaceStateError('dependency', 'The prerequisite receipt is not fully retained; wait for its durable acceptance.')
      }
      if (source !== undefined && dependency.requires === 'accepted') {
        for (const artifact of currentRunArtifacts(registry.getAcceptanceDecision(source.id)?.artifacts ?? source.artifacts)) {
          inputBindings.push({ kind: 'task-output', producerTaskId: dependency.taskId, pageId: artifact.pageId,
            revisionId: artifact.revisionId, digest: artifact.digest, mediaType: artifact.mediaType })
        }
      }
      const page = registry.getPage(dependency.taskId)
      if (page === undefined) throw new SpaceStateError('page/not-found', 'The prerequisite task is unavailable.')
      const pins = [{ spaceId: record.spaceId, nodeId: page.id, revision: page.headRevisionId },
        ...(source === undefined ? snapshot.references.filter(ref => ref.fromPageId === page.id && ref.kind === 'output')
          .map(ref => ({ spaceId: record.spaceId, nodeId: ref.toPageId,
            revision: ref.pin === 'head' ? registry.resolveReadableRevision(ref.toPageId, record.authorizer)?.id : ref.pin }))
          : currentRunArtifacts(registry.getAcceptanceDecision(source.id)?.artifacts ?? source.artifacts)
            .map(artifact => ({ spaceId: record.spaceId, nodeId: artifact.pageId,
              revision: artifact.revisionId })))]
      for (const pin of pins) {
        if (pin.revision === undefined) throw new SpaceStateError('page/not-found', 'The prerequisite output is unavailable.')
        registry.assertWorkSetPage(record.workSetId, pin.nodeId, 'read')
        registry.assertPageAction(pin.nodeId, record.authorizer, 'read', pin.revision)
        const selected = { ...pin, revision: pin.revision }
        const existing = refs.findIndex(ref => ref.nodeId === pin.nodeId && (ref.revision === undefined || ref.revision === pin.revision))
        if (existing >= 0) refs.splice(existing, 1)
        refs.unshift(selected)
      }
      return { dependency, sourceRunId: source?.id ?? null, humanAcceptance: humanAcceptance ?? null }
    })
    const checkDependencies = (): void => {
      if (sources.length === 0) return
      const current = registry.snapshot(record.spaceId, record.authorizer)
      for (const { dependency, sourceRunId, humanAcceptance } of sources) {
        const upstream = current.taskMeta.find(item => item.pageId === dependency.taskId)
        const source = dependency.requires === 'accepted' ? upstream?.acceptedRunId
          : current.runs.find(run => run.taskPageId === dependency.taskId && run.phase === 'submitted' && run.endedAt === null)?.id
            ?? upstream?.acceptedRunId
        if (!registry.isTaskDependencySatisfied(dependency, record.authorizer)
          || dependency.requires === 'submitted' && (source ?? null) !== sourceRunId
          || (sourceRunId === null && JSON.stringify(upstream?.humanTask?.acceptance ?? null) !== JSON.stringify(humanAcceptance))) {
          throw new SpaceStateError('dependency', 'The prerequisite completion evidence changed before dependent dispatch.')
        }
      }
      for (const binding of inputBindings) {
        const selected = current.taskMeta.find(item => item.pageId === binding.producerTaskId)?.acceptedRunId
        const accepted = selected === null || selected === undefined ? undefined : registry.getRun(selected)
        const artifacts = accepted === undefined ? [] : registry.getAcceptanceDecision(accepted.id)?.artifacts ?? accepted.artifacts
        if (!currentRunArtifacts(artifacts).some(artifact => artifact.pageId === binding.pageId
          && artifact.revisionId === binding.revisionId && artifact.digest === binding.digest
          && artifact.mediaType === binding.mediaType)) {
          throw new SpaceStateError('dependency', 'The selected upstream artifact version changed before dependent dispatch.')
        }
      }
    }
    const project = registry.projectOverview(record.projectId, record.authorizer)
    const mounts = project.resourceRefs.filter(ref => ref.type === 'mount')
    if (mounts.length > 1) throw new SpaceStateError('forbidden', 'Multiple project directories require an explicit task execution binding.')
    const decision = await this.ctx.spaceController.dispatchDecisions.decide({
      key, spaceId: record.spaceId, projectId: record.projectId, taskId, actorId: record.authorizer,
      memberId: task.assigneeAgentId, parentSessionId: record.initiatorSessionId,
      label: registry.getPage(taskId)?.title ?? taskId, cwd: record.cwd,
      context: JSON.stringify({ projectId: record.projectId, planVersion: record.planVersion, taskId,
        agreement: registry.snapshot(record.spaceId, record.authorizer).taskMeta.find(item => item.pageId === taskId),
        inputRefs: refs, resource: mounts[0]?.id ?? record.projectId }),
      authorize: () => { this.assert(this.get(record.id)); checkDependencies(); registry.assertPageAction(taskId, record.authorizer, 'read') },
    })
    this.assert(this.get(record.id)); checkDependencies()
    const attemptId = await registry.reserveVerificationAttempt({ projectRunId: record.id, taskId,
      actorId: record.authorizer, requestId: key }, () => { this.assert(this.get(record.id)); checkDependencies() })
    await this.agency(record, checkDependencies, inputBindings, attemptId).agentDispatch({ taskId, agentProfile: task.assigneeAgentId,
      projectBindingId: mounts[0]?.id ?? record.projectId, inputRefs: refs, requestId: key,
      ...(decision.mode === 'reuse' ? { sessionId: decision.sessionId } : { mode: decision.mode }) }, new AbortController().signal)
  }

  private async review(record: ProjectRunRecord, taskId: string, key: string): Promise<void> {
    if (this.reviewSource(record, taskId)?.endedAt != null && !this.revalidationDependenciesSatisfied(record, taskId)) {
      throw new SpaceStateError('dependency', 'Revalidation requires current independent acceptance of its declared prerequisites.')
    }
    if (taskId === record.deliveryTaskId) {
      const registry = this.ctx.spaceRegistry, authorize = (): void => { this.assert(this.get(record.id)) }
      const baseline = await registry.captureDeliveryBaseline(record.projectId, record.authorizer, record.taskIds, authorize)
      await registry.bindDeliveryVerification(baseline.id, taskId, record.authorizer, authorize)
    }
    const source = this.reviewSource(record, taskId)
    if (source === undefined) throw new SpaceStateError('page/not-found', 'The exact task submission requiring independent review is unavailable.')
    const history = this.ctx.nativeReviews.list(taskId)
    if (history.some(unresolvedReview)) {
      throw new SpaceStateError('page/revision-conflict', 'A retained independent decision must settle before candidate refresh.')
    }
    if (source.endedAt !== null && !history.some(review => review.phase === 'starting'
      || review.phase === 'reviewing' || review.phase === 'deciding')) {
      const candidate = this.ctx.spaceRegistry.getTaskEvidenceCandidate(taskId, record.authorizer)
      if (candidate !== undefined) await this.ctx.spaceRegistry.refreshTaskEvidenceDependencies(source.id, record.authorizer,
        { expectedCandidateId: candidate.id }, { authorize: () => { this.assert(this.get(record.id)) } })
      const selected = this.ctx.spaceRegistry.getTaskEvidenceCandidate(taskId, record.authorizer)
      const spec = this.ctx.spaceRegistry.assertVerificationCase(record.id, taskId, record.authorizer)?.spec
      if (selected !== undefined && spec != null) {
        const pins = new Map(selected.inputPins.map(pin => [`${pin.pageId}\0${pin.revisionId}`, pin]))
        for (const pin of spec.inputs) if (!pins.has(`${pin.pageId}\0${pin.revisionId}`)) {
          pins.set(`${pin.pageId}\0${pin.revisionId}`, { ...pin, anchor: null })
        }
        await this.ctx.spaceRegistry.selectTaskEvidenceCandidate(source.id, record.authorizer,
          { expectedCandidateId: selected.id, artifacts: selected.artifacts, inputPins: [...pins.values()],
            inputBindings: selected.inputBindings ?? [] }, { authorize: () => { this.assert(this.get(record.id)) } })
      }
    }
    this.assertReviewAuthorization(record.id, taskId, this.reviewerFor(record, taskId))
    const baseline = this.ctx.nativeReviews.baselineVersion(taskId, source.id, record.authorizer, record.projectId)
    const review = await this.ctx.nativeReviews.request({ taskId, reviewerAgentId: this.reviewerFor(record, taskId),
      ...(source.endedAt === null ? {} : { sourceRunId: source.id }), requestId: `${key}:${baseline}:${this.reviewerFor(record, taskId)}`,
      authorizer: record.authorizer, initiatorSessionId: record.initiatorSessionId, projectId: record.projectId,
      authorizationId: record.id, toolPreset: record.toolPreset }, () => {
      this.assertReviewAuthorization(record.id, taskId, this.reviewerFor(record, taskId))
    })
    if (review.phase === 'failed' || review.phase === 'cancelled') {
      throw new SpaceStateError('forbidden', `Independent review ${review.id} requires attention: ${review.error ?? review.phase}.`)
    }
  }

  private async createVerification(record: ProjectRunRecord, key: string, milestoneId?: string, refresh = false): Promise<string> {
    this.assert(record)
    const registry = this.ctx.spaceRegistry
    if (record.verificationOnly === true) {
      const { source } = this.assert(record)
      if (source !== null && (source.sourceDigest !== record.verificationSourceDigest
        || JSON.stringify(source.sourceDigests) !== JSON.stringify(record.verificationSources ?? {}))) {
        const workSetId = await this.verificationScope(record, source), current = this.get(record.id)
        await this.put({ ...current, workSetId, verificationSources: source.sourceDigests,
          verificationSourceDigest: source.sourceDigest, revision: current.revision + 1, updatedAt: new Date().toISOString() })
        record = this.get(record.id)
      }
    }
    const project = registry.projectOverview(record.projectId, record.authorizer)
    const plan = registry.structuredPlan(record.projectId, record.authorizer).versions
      .find(item => item.version === record.planVersion)
    if (plan === undefined) throw new SpaceStateError('page/not-found', 'The execution plan is unavailable.')
    const snapshot = registry.snapshot(record.spaceId, record.authorizer)
    const linkedTaskIds = milestoneId === undefined ? record.taskIds : this.milestoneTaskIds(record, milestoneId)
    if (milestoneId === undefined) await registry.captureDeliveryBaseline(record.projectId, record.authorizer, record.taskIds,
      () => { this.assert(this.get(record.id)) })
    const sources = linkedTaskIds.map((taskId) => {
      const accepted = snapshot.taskMeta.find(item => item.pageId === taskId)?.acceptedRunId
      if (accepted == null || !registry.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, record.authorizer)) {
        throw new SpaceStateError('dependency', 'Verification requires the exact durable accepted source attempt.')
      }
      return registry.getRun(accepted)
    })
    const selected = new Map<string, { spaceId: string; nodeId: string; revision: string }>()
    const originalSources = new Map<string, { nodeId: string; revision: string }>()
    const add = (pageId: string, revisionId: string): void => {
      try { registry.assertWorkSetPage(record.workSetId, pageId, 'read') } catch (error) {
        if (!(error instanceof SpaceStateError)) throw error
        throw new SpaceStateError(error.code, `Verification source ${pageId}@${revisionId} is outside the retained execution scope.`)
      }
      registry.assertPageAction(pageId, record.authorizer, 'read', revisionId)
      selected.set(`${pageId}\0${revisionId}`, { spaceId: record.spaceId, nodeId: pageId, revision: revisionId })
    }
    for (const run of sources) {
      const task = registry.getPage(run.taskPageId)
      if (task === undefined) throw new SpaceStateError('page/not-found', 'A verification source task is unavailable.')
      add(task.id, task.headRevisionId)
      for (const artifact of currentRunArtifacts(registry.getAcceptanceDecision(run.id)?.artifacts ?? run.artifacts)) {
        add(artifact.pageId, artifact.revisionId)
      }
    }
    for (const run of sources) for (const input of [...run.inputPins, ...(registry.getAcceptanceDecision(run.id)?.reviewedInputs ?? [])]) {
      if (input.pageId === run.taskPageId || linkedTaskIds.includes(input.pageId)) continue
      const context = registry.getPage(input.pageId)
      if (context?.kind === 'task' || context?.organizationRole === 'project' || context?.project !== undefined) {
        if (![...selected.values()].some(item => item.nodeId === input.pageId)) {
          const revision = registry.resolveReadableRevision(input.pageId, record.authorizer)
          if (revision === undefined) throw new SpaceStateError('page/not-found', 'A verification context page is unavailable.')
          add(input.pageId, revision.id)
        }
        continue
      }
      add(input.pageId, input.revisionId)
      originalSources.set(`${input.pageId}\0${input.revisionId}`, { nodeId: input.pageId, revision: input.revisionId })
    }
    const inputs = [...selected.values()]
    const checkInputs = (): void => {
      const current = registry.snapshot(record.spaceId, record.authorizer)
      for (const run of sources) {
        if (current.taskMeta.find(item => item.pageId === run.taskPageId)?.acceptedRunId !== run.id
          || !registry.isTaskDependencySatisfied({ taskId: run.taskPageId, requires: 'accepted' }, record.authorizer)) {
          throw new SpaceStateError('dependency', 'The accepted verification source changed before admission.')
        }
      }
      for (const input of inputs) {
        registry.assertWorkSetPage(record.workSetId, input.nodeId, 'read')
        registry.assertPageAction(input.nodeId, record.authorizer, 'read', input.revision)
        if (registry.resolveReadableRevision(input.nodeId, record.authorizer, input.revision) === undefined) {
          throw new SpaceStateError('page/not-found', 'An exact original verification input is unavailable.')
        }
      }
    }
    checkInputs()
    const existingTarget = registry.verificationTargets(record.projectId, record.authorizer)
      .find(target => target.milestoneId === (milestoneId ?? null))
    const authorize = (): void => {
      this.assertAuthority(record); checkInputs()
      this.assertExecutor(record.spaceId, record.deliveryAgentId, record.toolPreset)
      if (existingTarget !== undefined && this.ctx.nativeReviews.list(existingTarget.pageId).some(review => unresolvedReview(review)
        || review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')) {
        throw new SpaceStateError('task/active-run', 'The preceding independent review must settle before admitting another verification case.')
      }
    }
    const profiles = [record.reviewerAgentId, record.deliveryAgentId].map(id => registry.getAgent(id))
    const sourceEvidence = sources.map((run) => {
      const decision = registry.getAcceptanceDecision(run.id)
      const meta = snapshot.taskMeta.find(item => item.pageId === run.taskPageId)
      if (meta === undefined) throw new SpaceStateError('page/not-found', 'The accepted source agreement is unavailable.')
      return { taskId: run.taskPageId, runId: run.id, candidateId: meta.candidateId ?? null,
        requirementDigest: acceptanceRequirementDigest(meta),
        artifacts: currentRunArtifacts(decision?.artifacts ?? run.artifacts).map(item => ({ pageId: item.pageId,
          revisionId: item.revisionId, digest: item.digest, mediaType: item.mediaType })),
        reviewedInputs: (decision?.reviewedInputs ?? run.inputPins).map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })) }
    })
    const sourceDigest = createHash('sha256').update(JSON.stringify(sourceEvidence)).digest('hex')
    const baseline = milestoneId === undefined
      ? await registry.captureDeliveryBaseline(record.projectId, record.authorizer, record.taskIds, authorize) : null
    const instruction = `Required original execution sources: ${JSON.stringify([...originalSources.values()])}. Read each exact source revision and the accepted outputs before concluding. Inaccessible required evidence blocks approval. Task/project context uses its current authorized version. Compare original and accepted revisions where both are listed. Reuse admitted evidence and completed checks; do not rebuild copied verification workspaces or transcribe whole pages. Once required checks pass, write the report on the declared output page, register its exact revision and submit for independent review.`
    const policyScope = createHash('sha256').update(JSON.stringify({ protocol: 'native-verification-v1',
      authorizer: record.authorizer, preset: record.toolPreset, policy: this.ctx.permissionPresets.resolve(record.toolPreset),
      profiles: profiles.map(profile => profile === undefined ? null : { id: profile.id, modelId: profile.modelId,
        instructions: profile.instructions, instructionsRevision: profile.instructionsRevision,
        toolPreset: profile.toolPreset, mayOwnTasks: profile.mayOwnTasks }) })).digest('hex')
    const requestId = refresh ? `${record.id}:verification-case:${milestoneId ?? 'delivery'}:${createHash('sha256')
      .update(JSON.stringify([sourceDigest, policyScope, inputs, baseline?.id ?? null])).digest('hex')}` : key
    const allocation = await registry.ensureVerificationCase({ projectId: record.projectId, milestoneId: milestoneId ?? null,
      projectRunId: record.id, actorId: record.authorizer, requestId, maxAttempts: record.limits.maxAttemptsPerTask,
      resumeCancelled: record.verificationOnly !== true,
      title: milestoneId === undefined ? `${project.title} · Delivery review` : `${project.title} · Milestone ${milestoneId}`,
      spec: { planVersion: record.planVersion, agreement: this.verificationAgreement(record, milestoneId),
        assigneeAgentId: record.deliveryAgentId,
        policyScope,
        inputs: inputs.map(input => ({ pageId: input.nodeId, revisionId: input.revision })),
        dependencies: linkedTaskIds.map(taskId => ({ taskId, requires: 'accepted' as const })), sourceEvidence, sourceDigest,
        deliveryBaselineId: baseline?.id ?? null, instruction } }, authorize)
    const taskId = allocation.taskId
    const state = registry.snapshot(record.spaceId, record.authorizer)
    this.assertVerification(record, taskId, state, milestoneId)
    const current = this.get(record.id)
    const contract = this.contract(taskId, record.authorizer, state)
    if (current.contractDigests[taskId] !== contract) {
      await this.put({ ...current, contractDigests: { ...current.contractDigests, [taskId]: contract },
        revision: current.revision + 1, updatedAt: new Date().toISOString() })
      this.dirty.add(record.id)
    }
    return taskId
  }

  private async refreshVerificationCases(record: ProjectRunRecord): Promise<void> {
    if (record.phase !== 'running' && record.phase !== 'waiting' || record.pending !== null) return
    const registry = this.ctx.spaceRegistry
    for (const taskId of this.generatedTaskIds(record)) {
      const milestoneId = Object.entries(record.milestoneTasks).find(([, id]) => id === taskId)?.[0]
      const linked = milestoneId === undefined ? record.taskIds : this.milestoneTaskIds(record, milestoneId)
      if (!linked.every(id => registry.isTaskDependencySatisfied({ taskId: id, requires: 'accepted' }, record.authorizer))) continue
      const state = registry.snapshot(record.spaceId, record.authorizer)
      if (state.runs.some(run => run.taskPageId === taskId && run.endedAt === null)
        || this.ctx.nativeReviews.list(taskId).some(review => unresolvedReview(review)
          || review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')) continue
      await this.createVerification(this.get(record.id), '', milestoneId, true)
    }
  }

  private async complete(record: ProjectRunRecord, key: string, recordActivity = true): Promise<void> {
    const authorize = (): void => {
      const tasks = this.inspect(record)
      if (record.deliveryTaskId === null || !tasks.every(task => task.state === 'accepted')) {
        throw new SpaceStateError('forbidden', 'Project delivery requires independent acceptance of every task and the final delivery report.')
      }
    }
    authorize()
    const registry = this.ctx.spaceRegistry
    const snapshot = registry.snapshot(record.spaceId, record.authorizer)
    const acceptanceId = snapshot.taskMeta.find(item => item.pageId === record.deliveryTaskId)?.acceptedRunId
    const baseline = await registry.captureDeliveryBaseline(record.projectId, record.authorizer, record.taskIds, authorize)
    if (record.deliveryTaskId === null) throw new SpaceStateError('page/not-found', 'The independently accepted final delivery is unavailable.')
    await registry.acceptDeliveryBaseline(baseline.id, record.deliveryTaskId, record.authorizer, authorize)
    for (const milestone of registry.projectOverview(record.projectId, record.authorizer).milestones) {
      if (milestone.acceptedAt !== null) continue
      const state = registry.structuredPlan(record.projectId, record.authorizer)
      await registry.applyPlan({ ownerPageId: record.projectId, actorId: record.authorizer,
        action: 'accept_milestone', milestoneId: milestone.id, expectedRevision: state.revision,
        basis: `Independent project delivery acceptance ${acceptanceId}; delivery task ${record.deliveryTaskId}.`,
        requestId: `${key}:${milestone.id}` }, authorize)
    }
    const source = automaticVerificationSource(this.ctx, record.projectId, this.allGeneratedIds())
    const current = this.get(record.id)
    await this.put({ ...current, verificationSourceDigest: source.sourceDigest, verificationSources: source.sourceDigests,
      revision: current.revision + 1, updatedAt: new Date().toISOString() })
    if (recordActivity) await registry.recordTeamActivity(record.spaceId, record.deliveryAgentId, 'project-delivered', record.projectId,
      `Project run ${record.id}; independently accepted delivery ${acceptanceId}.`)
    await registry.completeVerificationAttachments(record.id, record.authorizer, authorize)
  }

  /**
   * Control an existing project execution; cancellation stops its current workers, without undoing prior effects.
   * Startup, scheduling recovery, and explicit resume reconcile known historical generated tasks after current checks pass.
   * @param id - selected execution.
   * @param action - explicit lifecycle command.
   * @param expectedRevision - observed durable revision.
   * @param authorize - current caller permission.
   * @returns committed state.
   */
  async control(id: string, action: 'pause' | 'resume' | 'cancel', expectedRevision: number, authorize: () => void): Promise<ProjectRunRecord> {
    return this.serial(id, () => this.applyControl(id, action, expectedRevision, authorize))
  }

  private async applyControl(id: string, action: 'pause' | 'resume' | 'cancel', expectedRevision: number,
    authorize: () => void): Promise<ProjectRunRecord> {
    authorize()
    let record = this.get(id)
    if (record.revision !== expectedRevision) throw new SpaceStateError('page/revision-conflict', 'Project execution changed; read its current revision.')
    if (record.phase === 'completed' || record.phase === 'cancelled') throw new SpaceStateError('illegal-transition', 'The project execution has ended.')
    if (action === 'resume') {
      await this.reconcileVerificationCreation(record, true)
      record = this.get(id)
      record = this.withoutHistoricalTasks(record)
      this.assert(record)
      if (record.pending !== null) throw new SpaceStateError('forbidden', 'An interrupted operation has an unknown outcome. Inspect its native receipt before starting a new execution.')
    }
    if (action === 'cancel' && record.verificationSourceDigest == null) {
      try {
        const source = automaticVerificationSource(this.ctx, record.projectId, this.allGeneratedIds())
        if (source.authorizer === record.authorizer) record = { ...record, verificationSourceDigest: source.sourceDigest,
          verificationSources: source.sourceDigests }
      } catch (error) {
        if (!(error instanceof SpaceStateError)) throw error
        // Cancellation still stops unfinished work when no current independently accepted cohort exists.
      }
    }
    const next: ProjectRunRecord = { ...record, phase: action === 'resume' ? 'running' : 'paused',
      reason: action === 'cancel' ? 'Cancellation is in progress; prior committed effects remain.' : null, revision: record.revision + 1, updatedAt: new Date().toISOString() }
    authorize(); await this.put(next)
    if (action === 'cancel') {
      try {
        const registry = this.ctx.spaceRegistry
        const generated = this.allGeneratedIds()
        const detached = await registry.cancelVerificationAttachments(record.id, record.authorizer, authorize)
        const ownGenerated = this.generatedTaskIds(record).filter(id => !registry.isCanonicalVerificationTask(id) || detached.includes(id))
        for (const taskId of record.verificationOnly === true ? ownGenerated
          : [...record.taskIds.filter(id => !generated.has(id)), ...ownGenerated]) {
          for (const review of this.ctx.nativeReviews.list(taskId)) if (review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding') {
            await this.ctx.nativeReviews.cancel(review.id, authorize)
          }
          const run = registry.snapshot(record.spaceId, record.authorizer).runs
            .find(item => item.taskPageId === taskId && item.endedAt === null)
          if (run === undefined || run.phase === 'submitted') continue
          authorize()
          const agent = run.sessionId === null ? undefined : this.ctx.get('agents')?.get(SessionId(run.sessionId))
          if (agent !== undefined) { this.ctx.get('goals')?.disarm(agent); agent.cancel({ kind: 'user' }) }
          await registry.setRunPhase(run.id, 'cancelled', 'Project execution canceled', null,
            { expectedRevision: run.revision, authorize })
        }
      } catch (error) {
        await this.put({ ...next, phase: 'blocked', revision: next.revision + 1,
          reason: `Cancellation is incomplete. Inspect current workers before retrying: ${error instanceof Error ? error.message : 'unknown failure'}`,
          updatedAt: new Date().toISOString() })
        throw error
      }
      await this.put({ ...next, phase: 'cancelled', revision: next.revision + 1, updatedAt: new Date().toISOString(),
        reason: record.pending === null ? null : 'Scheduling stopped; the retained operation still requires outcome inspection.' })
    }
    if (action === 'resume') this.enqueue(id)
    return this.get(id)
  }
}
