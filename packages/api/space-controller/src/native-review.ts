/** Durable independent review instances over exact native submissions. @module dsh-api-space-controller/native-review */

import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@moonweaveai/cordis'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import type { CantiluneArguments, CantiluneCallContext, NativeReadObservation } from '@moonweaveai/cantilune-cantilune-tools'
import { nativeTaskRevision, ProjectRunId } from '@moonweaveai/cantilune-cantilune-tools'
import { AcceptanceConsumerId, TaskEvidenceCandidateId, TaskEvidenceReadId, taskEvidenceReadRecord, taskEvidenceReadDurable, makeTaskEvidenceCandidate, acceptanceRequirementDigest, currentRunArtifacts, runArtifactRecord, SpaceStateError , VerificationCaseId } from '@moonweaveai/cantilune-space'
import { structuredPlan } from '@moonweaveai/cantilune-space/types'
import type { RevisionRecord, StructuredPlan, SpaceSnapshot } from '@moonweaveai/cantilune-space/types'
import type { AcceptanceEvent, TaskAcceptanceBaselineResolver, TaskEvidenceCandidate, TaskEvidenceRead } from '@moonweaveai/cantilune-space'
import { setSandboxMode } from '@moonweaveai/cantilune-sandbox-policy'
import { setApprovalPolicy } from '@moonweaveai/cantilune-user-approval'
import { SessionId, TOOL_OUTCOME_UNKNOWN } from '@moonweaveai/cantilune-session'
import type { TurnEndReason } from '@moonweaveai/cantilune-session'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import type { ReplyRuntime } from './reply.ts'
import type { ExecutionSessions } from './execution-sessions.ts'
import { intersectPreset } from './gates.ts'
import type {} from './project-run.ts'
import { AutomaticNativeReviews, automaticReviewRecord } from './native-auto-review.ts'
import type { NativeAutoReviewState } from './native-auto-review.ts'
export type { NativeAutoReviewState } from './native-auto-review.ts'
import { nativeReviewFailureCode } from './automatic-state.ts'
export type { NativeReviewFailureCode } from './automatic-state.ts'
import type {} from './native-conversation-context.ts'

/** Identity of one durable independent review instance. */
export type NativeReviewId = Branded<'NativeReviewId'>
/**
 * Brand an admitted independent review identity.
 * @param value - Domain-admitted identity.
 * @returns Nominal independent review identity.
 */
export const NativeReviewId = brandString<NativeReviewId>

const cancelCause = z.union([z.object({ kind: z.enum(['user', 'parent', 'disposed', 'legacy']) }),
  z.object({ kind: z.literal('hook'), reason: z.string() })])
const recoveryProjection = z.object({ marker: z.string().nullable(), consumed: z.boolean(),
  readTurn: z.number().int().nullable(), unresolvedCalls: z.array(z.object({ callId: z.string(), name: z.string() })),
  end: z.object({ turn: z.number().int(), kind: z.string(),
    error: z.object({ code: z.string(), message: z.string() }).nullable(), cancelCause: cancelCause.nullable() }).nullable() })
declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionMap { nativeReviewRecovery: z.infer<typeof recoveryProjection> }
  interface SessionProjectionStateMap {
    /** Independent review continuation, actual turn ending and unresolved started tool calls. */
    nativeReviewRecovery: z.infer<typeof recoveryProjection>
  }
}

const recoverableGraphReads = ['project_graph_overview', 'project_graph_expand', 'project_graph_path',
  'project_graph_changes', 'project_graph_inspect', 'project_execution_next'] as const

const finding = z.object({ code: z.string().trim().min(1), message: z.string().trim().min(1),
  sourceTaskId: z.string().trim().min(1).optional() })
const pin = z.object({ pageId: z.string(), revisionId: z.string(), digest: z.string() })
const reviewCriteria = z.object({ taskId: z.string(), assigneeId: z.string().nullable(), ownerId: z.string().nullable(),
  outputPageId: z.string().nullable(), objective: z.string(), acceptanceCriteria: z.string(), expectedOutputs: z.array(z.string()),
  deliveryBaselineId: z.string().nullable().optional(),
  verificationCaseId: z.string().transform(VerificationCaseId).nullable().optional(),
  plans: z.array(z.object({ ownerPageId: z.string(), activeVersion: z.number().nullable(), plan: structuredPlan.nullable() })) })
const criterionRequirement = z.object({ id: z.string(), source: z.string(), text: z.string() })
const criterionResult = z.object({ criterionId: z.string(), status: z.enum(['passed', 'failed', 'undetermined']),
  evidence: z.array(z.object({ pageId: z.string(), revisionId: z.string() })), comment: z.string().trim().min(1) })
const reviewRecord = z.object({
  id: z.string().min(1).transform(NativeReviewId), requestId: z.string(), authorizer: z.string(),
  initiatorSessionId: z.string().transform(SessionId).nullable(),
  authorizationId: z.string().transform(ProjectRunId).nullable(), projectId: z.string(), taskId: z.string(), sourceRunId: z.string(),
  verificationCaseId: z.string().transform(VerificationCaseId).nullable().optional(),
  reviewerRevision: z.number().int(), reviewerModelId: z.string(), reviewerToolPreset: z.string(),
  permissionCeiling: z.string(), effectiveToolPreset: z.string(),
  effectivePolicyDigest: z.string().nullable().default(null),
  reviewerAgentId: z.string(), reviewerSessionId: z.string().transform(SessionId).nullable(),
  ruleId: z.string(), previousRuleId: z.string().nullable(),
  phase: z.enum(['starting', 'reviewing', 'deciding', 'approved', 'changes_requested', 'failed', 'cancelled']),
  pendingDecision: z.object({ requestId: z.string(), decision: z.enum(['approve', 'reject', 'request_changes']),
    findings: z.array(finding), basis: z.string(), criterionResults: z.array(criterionResult).nullable().default(null) }).nullable(),
  decisionProtocolVersion: z.union([z.literal(1), z.literal(2)]).default(1),
  criterionRequirements: z.array(criterionRequirement).default([]), criterionResults: z.array(criterionResult).default([]),
  criteriaDigest: z.string(), artifactSetDigest: z.string(), pins: z.array(pin), artifacts: z.array(pin), inputs: z.array(pin),
  currentInputPins: z.array(pin).nullable().default(null),
  criteriaSnapshot: reviewCriteria.nullable().default(null),
  candidateArtifacts: z.array(runArtifactRecord).nullable().default(null),
  candidateId: z.string().transform(TaskEvidenceCandidateId).nullable().default(null),
  producerReadIds: z.array(z.string().transform(TaskEvidenceReadId)).default([]),
  candidateRestoration: z.object({ previousVersionDigest: z.string().nullable(), restoredAt: z.string() }).nullable().default(null),
  predecessorDecisionId: z.string().nullable().default(null),
  predecessorSelectionId: z.string().nullable().default(null),
  versionDigest: z.string().nullable().default(null),
  findings: z.array(finding), basis: z.string().nullable(), error: z.string().nullable(),
  failureCode: nativeReviewFailureCode.nullable().default(null),
  failureDetail: z.object({ code: z.string(), message: z.string() }).nullable().default(null),
  continuationCount: z.number().int().nonnegative().default(0),
  continuationAllowance: z.number().int().nonnegative().nullable().default(null),
  recoveryRequestIds: z.array(z.string()).default([]),
  lastSettledTurn: z.number().int().nonnegative().default(0),
  pendingRecovery: z.object({ turn: z.number().int(), marker: z.string() }).nullable().default(null),
  createdAt: z.string(), updatedAt: z.string(),
})
/** Identity of one successful tool read by an independent reviewer. */
export type NativeReviewReadId = Branded<'NativeReviewReadId'>
const reviewReadId = brandString<NativeReviewReadId>
const reviewReadRecord = taskEvidenceReadRecord.omit({ runId: true }).extend({ reviewId: z.string().transform(NativeReviewId) })
/** Exact successful reviewer read, separate from producer inputs and candidate selection. */
export type NativeReviewRead = z.infer<typeof reviewReadRecord> & { readonly id: NativeReviewReadId }
/** Independent reviewer identity, exact submission evidence, and durable decision. */
export type NativeReviewRecord = z.infer<typeof reviewRecord>
/** Trusted review request; model JSON supplies neither the authorizer nor project delegation. */
export interface NativeReviewRequest {
  readonly taskId: string
  readonly reviewerAgentId: string
  readonly requestId: string
  readonly authorizer: string
  readonly initiatorSessionId: string | null
  readonly toolPreset: string
  readonly projectId?: string
  readonly authorizationId?: string
  /** Ended accepted run whose selected evidence needs a new decision; execution remains closed. */
  readonly sourceRunId?: string
  /** Exact selected immutable evidence; omission retains the task selection. */
  readonly candidateId?: TaskEvidenceCandidateId
  /** Explicitly promote current output revisions; selected evidence is the default. */
  readonly evidence?: 'selected' | 'working'
  /** Required selection CAS for explicit working-copy promotion. */
  readonly expectedCandidateId?: TaskEvidenceCandidateId
}
/** Host-owned review runtime and configurable bounds. */
export interface NativeReviewOptions {
  readonly launch: ExecutionSessions['launch']
  readonly continue: (sessionId: string, message: UserMessage) => Promise<void>
  readonly autoReview: boolean
  readonly autoReviewMaxParallel: number
  readonly runtime: ReplyRuntime
  readonly maxReviewsPerTask: number
  readonly maxReviewDecisionContinuations: number
  readonly reviewDecisionRetryDelayMs: number
  readonly reviewDecisionRetryMaxDelayMs: number
}
const reviewDomain = defineDomain({ name: 'native_reviews', version: 1,
  tables: { requests: domainTable(reviewRecord), automatic: domainTable(automaticReviewRecord),
    observed_reads: domainTable(reviewReadRecord) } })

declare module '@moonweaveai/cordis' {
  interface Context { /** Persisted independent native review instances. */ nativeReviews: NativeReviewController }
}

/** Independent review admission and decisions; no ordinary conversation receives review authority. */
export class NativeReviewController extends Service {
  static inject = ['storageDomain', 'spaceRegistry', 'permissionPresets', 'sessionProjections']
  private records?: KvTable<string, NativeReviewRecord>
  private automatic?: KvTable<string, NativeAutoReviewState>
  private reads?: KvTable<string, z.infer<typeof reviewReadRecord>>
  private readonly pending = new Map<string, Promise<unknown>>()
  private readonly recoveryTimers = new Map<NativeReviewId, ReturnType<typeof setTimeout>>()
  private closing = false
  private startupRecovery: Promise<void> | undefined
  private readGeneration = 0
  private readObservation: { sessionId: string; record: NativeReviewRecord; generation: number } | undefined

  /** @param ctx - Native ledger and durable storage. @param options - Trusted runtime and configured review bounds. */
  constructor(ctx: Context, private readonly options: NativeReviewOptions) {
    super(ctx, 'nativeReviews')
    ctx.on('space/changed', () => { this.readGeneration += 1 })
    ctx.on('session/event', () => { this.readGeneration += 1 })
    ctx.on('internal/service', () => { this.readGeneration += 1 })
    ctx.effect(() => ctx.sessionProjections.register({ key: 'nativeReviewRecovery', stateVersion: 4, stateSchema: recoveryProjection,
      wire: { viewSchema: recoveryProjection, view: state => state },
      init: () => ({ marker: null, consumed: false, end: null, readTurn: null, unresolvedCalls: [] }),
      apply(state, event) {
        if (event.type === 'turn/start') return { ...state, readTurn: event.data.turn, unresolvedCalls: [] }
        if (event.type === 'tool/call' && event.data.turn === state.readTurn) {
          return { ...state, unresolvedCalls: [...state.unresolvedCalls, { callId: event.data.callId, name: event.data.name }] }
        }
        if (event.type === 'tool/result' && event.data.turn === state.readTurn && event.data.error?.code !== TOOL_OUTCOME_UNKNOWN) {
          return { ...state, unresolvedCalls: state.unresolvedCalls.filter(call => call.callId !== event.data.message.source.callId) }
        }
        if (event.type === 'turn/end') return { ...state, end: { turn: event.data.turn,
          kind: event.data.reason.kind, error: event.data.reason.kind === 'error' ? event.data.reason.error : null,
          cancelCause: event.data.reason.kind === 'aborted' ? event.data.reason.reason : null } }
        const messages = event.type === 'user/message' ? [event.data]
          : event.type === 'agent/inbox/spliced' ? event.data.inserted : []
        for (const message of messages) {
          if (message.source.kind !== 'native-context') continue
          const marker = message.source.sections.find(section => section.name.startsWith('cantilune:review-recovery:'))?.name
          if (marker !== undefined) state = { ...state, marker, consumed: event.type === 'user/message' }
        }
        return state
      } }))
    const restrict = (agent: import('@moonweaveai/cantilune-agent').Agent | undefined): void => {
      if (agent === undefined || this.records === undefined) return
      const record = this.forSession(String(agent.id))
      if (record === undefined) return
      if (ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode !== 'read-only') {
        setSandboxMode(agent.session, 'read-only')
      }
      const preset = ctx.permissionPresets.resolve(record.effectiveToolPreset)
      const approval = ctx.sessionProjections.stateOf(agent.session, 'permissions')?.approval
        ?? ctx.get('approval')?.config.policy ?? 'ask'
      if (preset.approval === 'ask' && approval !== 'ask') setApprovalPolicy(agent.session, 'ask')
    }
    ctx.on('agent/request', ({ agent }, next) => { restrict(agent); return next() })
    ctx.on('tools/pre-execute', (exec, next) => { restrict(exec.agent); return next() })
    ctx.on('session/event', (session, event) => {
      if (this.records === undefined || this.closing) return
      const record = this.forSession(String(session.id))
      if (record?.phase !== 'reviewing') return
      if (event.type === 'user/message' && record.pendingRecovery !== null
        && event.data.source.kind === 'native-context'
        && event.data.source.sections.some(section => section.name === record.pendingRecovery?.marker)) {
        void this.serial(record.taskId, async () => {
          const current = this.get(record.id)
          if (current?.phase === 'reviewing' && current.pendingRecovery?.marker === record.pendingRecovery?.marker) {
            this.clearRecoveryTimer(current.id)
            await this.table().put(current.id, { ...current, pendingRecovery: null, updatedAt: new Date().toISOString() })
          }
        }).catch((error: unknown) => { ctx.logger.error('Independent review continuation consumption could not be retained.', error) })
      }
      if (event.type !== 'turn/end') return
      void this.settleTurn(record.id, event.data.turn, event.data.reason)
        .catch((error: unknown) => { ctx.logger.error('Independent review settlement failed; inspect its Session and receipt.', error) })
    })
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(reviewDomain)
    this.records = domain.table('requests')
    this.automatic = domain.table('automatic')
    this.reads = domain.table('observed_reads')
    let automatic: AutomaticNativeReviews | null = null
    this.ctx.effect(() => async () => {
      this.closing = true
      for (const timer of this.recoveryTimers.values()) clearTimeout(timer)
      this.recoveryTimers.clear()
      await Promise.allSettled(this.startupRecovery === undefined ? [] : [this.startupRecovery])
      await automatic?.close()
      await Promise.allSettled(this.pending.values())
      await domain.close()
    })
    this.ctx.effect(() => this.ctx.spaceRegistry.registerAcceptanceBaseline(this.acceptedBaseline))
    await this.restoreSelectedCandidates()
    const projectReviews: NativeReviewId[] = []
    for (const [id, record] of this.records.entries()) {
      if (record.phase === 'reviewing' && record.authorizationId !== null && record.pendingDecision === null) {
        projectReviews.push(NativeReviewId(id))
      } else await this.restoreReview(id, record)
    }
    if (projectReviews.length > 0) this.ctx.inject(['nativeProjectRuns'], async () => {
      const recovery = this.restoreProjectReviews(projectReviews)
      this.startupRecovery = recovery
      try { await recovery } finally { if (this.startupRecovery === recovery) this.startupRecovery = undefined }
    })
    await this.restoreLostAssociations()
    this.ctx.effect(() => this.ctx.spaceRegistry.registerAcceptanceConsumer(AcceptanceConsumerId('native-reviews'),
      event => this.reconcileCommittedAcceptance(event)))
    if (this.options.autoReview) {
      automatic = new AutomaticNativeReviews(this.ctx, this.automatic, this, this.options.autoReviewMaxParallel)
      automatic.scan()
    }
  }

  private async restoreProjectReviews(ids: readonly NativeReviewId[]): Promise<void> {
    for (const id of ids) {
      if (this.closing) return
      const record = this.get(id)
      if (record?.phase === 'reviewing' && record.pendingDecision === null) await this.restoreReview(id, record)
    }
  }

  private async restoreReview(id: string, record: NativeReviewRecord): Promise<void> {
    if (record.phase === 'reviewing' && record.pendingRecovery !== null) {
      await this.restoreRecovery(record)
      return
    }
    if (record.phase !== 'starting' && record.phase !== 'reviewing' && record.phase !== 'deciding'
      && record.pendingDecision === null) return
    if (record.phase === 'reviewing' && await this.restoreEndedTurn(record)) return
    if ((record.phase === 'starting' || record.phase === 'reviewing') && record.reviewerSessionId !== null
      && this.ctx.get('agents')?.get(SessionId(record.reviewerSessionId)) !== undefined) return
    const run = this.ctx.spaceRegistry.getRun(record.sourceRunId)
    const acceptance = this.ctx.spaceRegistry.getAcceptanceDecision(run.id)
    const approved = record.pendingDecision?.decision === 'approve' && acceptance?.ruleId === record.ruleId
      && acceptance.basis === record.pendingDecision.basis
      && this.digest(acceptance.artifacts ?? run.artifacts) === record.artifactSetDigest
      && this.hasPassingCriterionResults(record)
    const changes = record.pendingDecision !== null && record.pendingDecision.decision !== 'approve'
      && run.endedAt !== null && run.phase === 'submitted'
      && (record.predecessorDecisionId !== null
        ? JSON.stringify(this.ctx.spaceRegistry.snapshot(run.spaceId, record.authorizer).taskMeta
          .find(item => item.pageId === record.taskId)?.failedChecks) === JSON.stringify(record.pendingDecision.findings)
        : this.ctx.spaceRegistry.getPage(record.taskId)?.status === 'rework')
    const next: NativeReviewRecord = { ...record, phase: approved ? 'approved' : changes ? 'changes_requested' : 'failed',
      findings: record.pendingDecision?.findings ?? record.findings,
      criterionResults: record.pendingDecision?.criterionResults ?? record.criterionResults,
      basis: record.pendingDecision?.basis ?? record.basis,
      error: approved || changes ? null : 'Independent review was interrupted. Inspect its source attempt and Session before a new review.',
      failureCode: approved || changes ? null : 'interrupted',
      failureDetail: approved || changes ? null : record.failureDetail,
      pendingRecovery: approved || changes ? null : record.pendingRecovery,
      pendingDecision: approved || changes ? null : record.pendingDecision, updatedAt: new Date().toISOString() }
    await this.table().put(id, next); this.changed(next)
  }

  /**
   * Reconcile one exact committed acceptance before dependent scheduling and durable acknowledgment.
   * Manual decisions are unaffected; unmatched native decisions reject without granting approval.
   * @param event - Trusted notification committed atomically with its immutable receipt.
   * @returns completion after matching native review state is durably approved; repeated delivery is idempotent.
   */
  async reconcileCommittedAcceptance(event: AcceptanceEvent): Promise<void> {
    const registry = this.ctx.spaceRegistry
    const acceptance = registry.snapshot(event.spaceId).acceptances.find(item => item.id === event.decisionId)
    if (acceptance === undefined || acceptance.runId !== event.runId) {
      throw new SpaceStateError('page/revision-conflict', 'The committed acceptance notification has no matching immutable receipt.')
    }
    if (acceptance.ruleId === null || !acceptance.ruleId.startsWith('native-review:')) return
    const id = NativeReviewId(acceptance.ruleId.slice('native-review:'.length))
    const initial = this.get(id)
    if (initial === undefined || initial.taskId !== event.taskId || initial.sourceRunId !== event.runId) {
      throw new SpaceStateError('page/revision-conflict', 'The acceptance notification has no matching retained independent review.')
    }
    await this.serial(initial.taskId, async () => {
      const record = this.get(id), run = registry.getRun(event.runId)
      if (record === undefined || run.taskPageId !== event.taskId || record.ruleId !== acceptance.ruleId
        || record.sourceRunId !== run.id || record.taskId !== event.taskId
        || record.artifactSetDigest !== this.digest(acceptance.artifacts ?? run.artifacts)
        || acceptance.candidateId !== undefined && acceptance.candidateId !== record.candidateId
        || (record.pendingDecision?.basis ?? record.basis) !== acceptance.basis
        || (record.pendingDecision === null || record.pendingDecision.decision !== 'approve' || record.pendingDecision.findings.length !== 0)
          && record.phase !== 'approved'
        || record.phase === 'approved' && record.findings.length !== 0) {
        throw new SpaceStateError('page/revision-conflict', 'The immutable acceptance does not match this review’s retained decision and candidate versions.')
      }
      const expectedInputs = (record.currentInputPins ?? record.inputs).map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId }))
      if (acceptance.reviewedInputs !== undefined && JSON.stringify(acceptance.reviewedInputs) !== JSON.stringify(expectedInputs)
        || acceptance.requirementDigest !== undefined && (record.criteriaSnapshot === null
          || this.digest(record.criteriaSnapshot) !== record.criteriaDigest
          || acceptanceRequirementDigest(record.criteriaSnapshot) !== acceptance.requirementDigest)) {
        throw new SpaceStateError('page/revision-conflict', 'The committed acceptance does not match the review’s fixed inputs and criteria.')
      }
      this.validateCriterionResults(record, 'approve', record.pendingDecision?.criterionResults ?? record.criterionResults, false)
      if (record.phase === 'approved') return
      const approved: NativeReviewRecord = { ...record, phase: 'approved', pendingDecision: null,
        findings: [], criterionResults: record.pendingDecision?.criterionResults ?? record.criterionResults,
        basis: acceptance.basis, pendingRecovery: null, failureCode: null, failureDetail: null, error: null,
        updatedAt: new Date().toISOString() }
      await this.table().put(id, approved)
      this.clearRecoveryTimer(id)
      this.changed(approved)
    })
  }

  private async restoreSelectedCandidates(): Promise<void> {
    const registry = this.ctx.spaceRegistry
    const approved = [...this.table().entries()].map(([, record]) => record).filter(record => record.phase === 'approved')
    for (const record of approved) {
      try {
        const task = registry.getPage(record.taskId)
        if (task === undefined) continue
        const snapshot = registry.snapshot(task.spaceId, record.authorizer)
        const meta = snapshot.taskMeta.find(item => item.pageId === task.id)
        const decisionId = meta?.acceptedDecisionId ?? meta?.acceptedRunId
        const acceptance = snapshot.acceptances.find(item => item.id === decisionId)
        if (meta?.acceptedRunId !== record.sourceRunId || acceptance?.runId !== record.sourceRunId
          || acceptance.ruleId !== record.ruleId || record.pendingDecision !== null || record.findings.length !== 0) continue
        const selected = registry.getTaskEvidenceCandidate(task.id, record.authorizer)
        if (selected !== undefined && !this.legacyCandidateHasInvalidIdentity(selected, record, snapshot)
          && !this.migrationOwnsSupersededSelection(selected, record, snapshot)) continue
        await registry.adoptAcceptedTaskEvidenceCandidate(record.sourceRunId, record.authorizer,
          { expectedCandidateId: selected?.id ?? null, expectedAcceptanceDecisionId: acceptance.id })
      } catch (error) {
        this.ctx.logger.warn('The selected approved review candidate could not be adopted; inspect its exact receipt and evidence.', error)
      }
    }

    for (const [, record] of this.table().entries()) {
      if (record.candidateId !== null) continue
      try {
        const selected = registry.getTaskEvidenceCandidate(record.taskId, record.authorizer)
        if (record.phase === 'approved') continue
        const rejectedRecovery = record.phase === 'failed' && record.failureCode === 'decision_rejected'
          && record.predecessorDecisionId !== null && record.pendingDecision === null
        if (record.phase !== 'reviewing' && record.phase !== 'deciding' && record.pendingDecision === null && !rejectedRecovery) continue
        if (record.currentInputPins === null || record.candidateArtifacts === null) continue
        const run = registry.getRun(record.sourceRunId)
        if (record.predecessorDecisionId !== null
          && registry.getAcceptanceDecision(run.id)?.id !== record.predecessorDecisionId) continue
        if (record.criteriaSnapshot === null || this.digest(record.criteriaSnapshot) !== record.criteriaDigest
          || this.digest(this.criteria(record.taskId, record.authorizer, record.projectId)) !== record.criteriaDigest) continue
        if (selected !== undefined && (this.digest(selected.artifacts) !== record.artifactSetDigest
          || JSON.stringify(selected.inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })))
            !== JSON.stringify(record.currentInputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId }))))) continue
        if (this.digest(record.candidateArtifacts) !== record.artifactSetDigest) continue
        for (const pin of record.pins) {
          if (this.snapshotPin(pin.pageId, pin.revisionId, record.authorizer).digest !== pin.digest) {
            throw new SpaceStateError('page/revision-conflict', 'The retained reviewer evidence is unavailable for candidate restoration.')
          }
        }
        const candidate = await registry.selectTaskEvidenceCandidate(run.id, record.authorizer,
          { expectedCandidateId: selected?.id ?? null, artifacts: record.candidateArtifacts,
            inputPins: record.currentInputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId, anchor: null })) })
        const versionDigest = this.digest({ criteriaSnapshot: record.criteriaSnapshot, candidateId: candidate.id,
          artifacts: record.artifacts, currentInputPins: record.currentInputPins })
        await this.table().put(record.id, { ...record, candidateId: candidate.id, versionDigest,
          candidateRestoration: { previousVersionDigest: record.versionDigest, restoredAt: new Date().toISOString() } })
      } catch (error) {
        this.ctx.logger.warn('The exact retained independent review candidate could not be restored; inspect its evidence before continuing.', error)
      }
    }
  }

  private legacyCandidateHasInvalidIdentity(candidate: TaskEvidenceCandidate,
    approved: NativeReviewRecord, snapshot: SpaceSnapshot): boolean {
    if (approved.candidateId !== null || candidate.runId !== approved.sourceRunId
      || (candidate.inputBindings?.length ?? 0) > 0 || (candidate.observedReadIds?.length ?? 0) > 0
      || makeTaskEvidenceCandidate(candidate, candidate.createdAt).id === candidate.id) return false
    const meta = snapshot.taskMeta.find(item => item.pageId === approved.taskId)
    const decisionId = meta?.acceptedDecisionId ?? meta?.acceptedRunId
    const acceptance = snapshot.acceptances.find(item => item.id === decisionId)
    const baseline = acceptance?.reviewedInputs ?? approved.currentInputPins
    if (meta === undefined || acceptance?.ruleId !== approved.ruleId || acceptance.candidateId !== undefined || baseline === null
      || candidate.requirementDigest !== acceptanceRequirementDigest(meta)) return false
    const artifacts = currentRunArtifacts(acceptance.artifacts ?? this.ctx.spaceRegistry.getRun(approved.sourceRunId).artifacts)
      .sort((a, b) => a.pageId.localeCompare(b.pageId))
    const pins = (items: readonly { pageId: string; revisionId: string }[]) =>
      items.map(pin => `${pin.pageId}\0${pin.revisionId}`).sort()
    return isDeepStrictEqual(candidate.artifacts, artifacts) && isDeepStrictEqual(pins(candidate.inputPins), pins(baseline))
  }

  private migrationOwnsSupersededSelection(candidate: TaskEvidenceCandidate,
    approved: NativeReviewRecord, snapshot: SpaceSnapshot): boolean {
    const meta = snapshot.taskMeta.find(item => item.pageId === approved.taskId)
    const decisionId = meta?.acceptedDecisionId ?? meta?.acceptedRunId
    const acceptance = snapshot.acceptances.find(item => item.id === decisionId)
    if (acceptance === undefined || acceptance.ruleId !== approved.ruleId || meta?.acceptanceRuleId !== approved.ruleId
      || candidate.runId !== approved.sourceRunId) return false
    const history = this.list(approved.taskId)
    const repairs = history.filter(record => record.phase === 'failed' && record.failureCode === 'decision_rejected'
      && record.pendingDecision === null && record.pendingRecovery === null && record.sourceRunId === approved.sourceRunId
      && record.candidateId === candidate.id && record.candidateRestoration !== null && record.predecessorDecisionId !== null)
    if (repairs.length !== 1) return false
    const failed = repairs[0]
    if (failed?.candidateRestoration == null || failed.candidateArtifacts === null || failed.currentInputPins === null
      || failed.createdAt >= approved.createdAt || this.digest(failed.candidateArtifacts) !== failed.artifactSetDigest) return false
    const restoration = failed.candidateRestoration
    if (history.some(record => record.createdAt > restoration.restoredAt)) return false
    const createdAt = Date.parse(candidate.createdAt), restoredAt = Date.parse(restoration.restoredAt)
    const acceptedAt = Date.parse(acceptance.acceptedAt)
    if (![createdAt, restoredAt, acceptedAt].every(Number.isFinite) || createdAt < acceptedAt || createdAt > restoredAt) return false
    const artifacts = currentRunArtifacts(failed.candidateArtifacts).sort((a, b) => a.pageId.localeCompare(b.pageId))
    const pins = (items: readonly { pageId: string; revisionId: string }[]) =>
      items.map(pin => `${pin.pageId}\0${pin.revisionId}`).sort()
    if (!isDeepStrictEqual(candidate.artifacts, artifacts)
      || !isDeepStrictEqual(pins(candidate.inputPins), pins(failed.currentInputPins))) return false
    let predecessor = acceptance.previousAcceptanceId
    const visited = new Set<string>()
    while (predecessor != null && !visited.has(predecessor)) {
      if (predecessor === failed.predecessorDecisionId) return true
      visited.add(predecessor)
      predecessor = snapshot.acceptances.find(item => item.id === predecessor)?.previousAcceptanceId
    }
    return false
  }

  private async restoreLostAssociations(): Promise<void> {
    const registry = this.ctx.spaceRegistry
    const candidates = new Map<string, NativeReviewRecord[]>()
    for (const [, record] of this.table().entries()) {
      if (record.phase !== 'approved' || !this.hasPassingCriterionResults(record)
        || record.predecessorDecisionId !== null || record.findings.length !== 0
        || record.pendingDecision !== null || record.basis === null) continue
      const run = registry.getRun(record.sourceRunId), acceptance = registry.getAcceptanceDecision(run.id)
      const task = registry.getPage(record.taskId)
      if (task?.status !== 'done' || task.kind !== 'task' || run.taskPageId !== task.id
        || run.endedAt === null || acceptance?.id !== run.id || acceptance.ruleId !== record.ruleId
        || acceptance.basis !== record.basis || acceptance.acceptedAt !== run.endedAt
        || record.artifactSetDigest !== this.digest(acceptance.artifacts ?? run.artifacts)) continue
      const records = candidates.get(task.id) ?? []
      records.push(record); candidates.set(task.id, records)
    }
    for (const [taskId, records] of candidates) {
      if (records.length !== 1 || this.list(taskId).some(record => record.predecessorDecisionId !== null
        && (record.phase === 'approved' || record.pendingDecision?.decision === 'approve'))) continue
      const record = records[0]
      if (record === undefined) continue
      try {
        const task = registry.getPage(taskId)
        if (task === undefined) continue
        const meta = registry.snapshot(task.spaceId, record.authorizer).taskMeta.find(item => item.pageId === taskId)
        if (meta === undefined || meta.acceptedRunId !== null || meta.acceptedAt !== null || meta.acceptedBy !== null
          || meta.acceptedDecisionId != null || meta.reopenReason !== null || meta.cancelReason !== null) continue
        const authorize = (): void => {
          registry.assertPageAction(taskId, record.authorizer, 'write')
          registry.assertPageAction(record.projectId, record.authorizer, 'read')
          for (const pin of record.pins) {
            if (this.snapshotPin(pin.pageId, pin.revisionId, record.authorizer).digest !== pin.digest) {
              throw new SpaceStateError('page/revision-conflict', 'The original accepted review evidence changed before association repair.')
            }
          }
        }
        const restored = await registry.restoreAcceptanceAssociation(record.sourceRunId,
          { expectedRevision: registry.getRun(record.sourceRunId).revision, authorize })
        if (restored && registry.getTaskEvidenceCandidate(taskId, record.authorizer) === undefined) {
          await registry.adoptAcceptedTaskEvidenceCandidate(record.sourceRunId, record.authorizer,
            { expectedCandidateId: null, expectedAcceptanceDecisionId: record.sourceRunId }, { authorize })
        }
      } catch (error) {
        this.ctx.logger.warn('A historical native acceptance association could not be restored; inspect its retained review and receipt.', error)
      }
    }
  }

  /**
   * Read retained background admission progress without starting review work.
   * @param taskId - Task whose latest automatic submission is requested.
   * @returns Current submitted attempt progress, or latest retained progress when no submission remains; null before automatic inspection.
   */
  autoState(taskId: string): NativeAutoReviewState | null {
    const entries = [...(this.automatic?.entries() ?? [])].map(([, state]) => state).filter(state => state.taskId === taskId)
    const current = entries.find((state) => {
      const run = this.ctx.spaceRegistry.getRun(state.sourceRunId)
      return run.phase === 'submitted' && run.endedAt === null
    })
    return structuredClone(current ?? entries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null)
  }

  /**
   * Count reviews occupying automatic admission capacity.
   * @returns Number of retained reviews still starting, reviewing, or committing a decision.
   */
  activeCount(): number {
    return [...(this.records?.entries() ?? [])].filter(([, record]) =>
      record.phase === 'starting' || record.phase === 'reviewing' || record.phase === 'deciding').length
  }

  private table(): KvTable<string, NativeReviewRecord> {
    if (this.records === undefined) throw new Error('independent review storage is unavailable')
    return this.records
  }

  private async settleTurn(id: NativeReviewId, turn: number, reason: TurnEndReason): Promise<void> {
    const initial = this.get(id)
    if (initial === undefined) return
    await this.serial(initial.taskId, async () => {
      const current = this.get(id)
      if (current?.phase !== 'reviewing' || turn <= current.lastSettledTurn) return
      if (reason.kind === 'aborted') {
        this.clearRecoveryTimer(id)
        const cancelled: NativeReviewRecord = { ...current, phase: 'cancelled', pendingRecovery: null,
          lastSettledTurn: turn, updatedAt: new Date().toISOString() }
        await this.table().put(id, cancelled); this.changed(cancelled); return
      }
      if (current.pendingRecovery !== null) return
      const provider = reason.kind === 'error' ? reason.error : null
      const next: NativeReviewRecord = { ...current, lastSettledTurn: turn,
        failureCode: provider !== null ? 'provider_error' : current.failureCode ?? 'missing_decision',
        failureDetail: provider !== null ? { code: provider.code, message: provider.message } : current.failureDetail,
        error: provider !== null ? `${provider.code}: ${provider.message}`
          : current.error ?? 'The independent reviewer ended without a durable decision.', updatedAt: new Date().toISOString() }
      const interrupted = reason.kind === 'interrupted' ? this.interruptedRead(current, turn) : null
      if (interrupted === 'unknown') {
        const failed: NativeReviewRecord = { ...next, phase: 'failed', failureCode: 'interrupted',
          failureDetail: { code: TOOL_OUTCOME_UNKNOWN, message: 'An interrupted tool has an unknown outcome; reconcile its effect before another review.' },
          error: 'An interrupted tool has an unknown outcome; reconcile its effect before another review.' }
        await this.table().put(id, failed); this.changed(failed); return
      }
      const recoverable = reason.kind === 'completed' || provider?.code === 'MALFORMED_RESPONSE' || interrupted === 'read'
      if (interrupted === 'read') next.error = 'The read-only project graph query was interrupted before its result was retained'
      if (recoverable && next.continuationCount < (next.continuationAllowance ?? this.options.maxReviewDecisionContinuations)) {
        try { this.assertStableEvidence(next) } catch (error) {
          const rejected: NativeReviewRecord = { ...next, phase: 'failed', failureCode: 'decision_rejected',
            failureDetail: { code: error instanceof SpaceStateError ? error.code : 'UNKNOWN',
              message: error instanceof Error ? error.message : 'Review authority or fixed evidence changed.' },
            error: error instanceof Error ? error.message : 'Review authority or fixed evidence changed.' }
          await this.table().put(id, rejected); this.changed(rejected); return
        }
        const count = next.continuationCount + 1
        const reserved: NativeReviewRecord = { ...next, continuationCount: count,
          pendingRecovery: { turn, marker: `cantilune:review-recovery:${id}:${count}` } }
        await this.table().put(id, reserved)
        try { await this.scheduleRecovery(reserved) } catch (error) {
          const failed: NativeReviewRecord = { ...reserved, phase: 'failed', failureCode: 'interrupted', pendingRecovery: null,
            error: error instanceof Error ? error.message : 'The review continuation could not be queued.' }
          await this.table().put(id, failed); this.changed(failed); return
        }
        this.changed(reserved); return
      }
      const terminal: NativeReviewRecord = { ...next, phase: 'failed',
        failureCode: reason.kind === 'interrupted' || reason.kind === 'forked' ? 'interrupted' : next.failureCode }
      await this.table().put(id, terminal); this.changed(terminal)
    })
  }

  private assertStableEvidence(record: NativeReviewRecord, admitted = true, recovering = false): void {
    this.authorize(record, admitted, recovering)
    const criteria = this.criteria(record.taskId, record.authorizer, record.projectId)
    if (record.pendingDecision !== null || record.criteriaDigest !== this.digest(criteria)) {
      throw new SpaceStateError('page/revision-conflict', 'Review criteria changed or a prior decision has an unknown outcome.')
    }
    const registry = this.ctx.spaceRegistry, run = registry.getRun(record.sourceRunId)
    this.assertSelectedCandidate(record)
    if (record.artifactSetDigest !== this.digest(record.candidateArtifacts ?? run.artifacts) || record.artifacts.length === 0) {
      throw new SpaceStateError('page/revision-conflict', 'The retained candidate set changed or is empty.')
    }
    this.assertInputEvidence(record)
    for (const artifact of record.artifacts) {
      if (this.snapshotPin(artifact.pageId, artifact.revisionId, record.authorizer).digest !== artifact.digest) {
        throw new SpaceStateError('page/revision-conflict', 'Candidate evidence changed; request a new independent review.')
      }
    }
  }

  private assertInputEvidence(record: NativeReviewRecord): void {
    for (const input of record.inputs) {
      if (this.snapshotPin(input.pageId, input.revisionId, record.authorizer).digest !== input.digest) {
        throw new SpaceStateError('page/revision-conflict', 'A retained execution input changed; request a new independent review.')
      }
    }
    for (const input of [...record.pins, ...(record.currentInputPins ?? record.inputs)]) {
      if (this.snapshotPin(input.pageId, input.revisionId, record.authorizer).digest !== input.digest) {
        throw new SpaceStateError('page/revision-conflict', 'A retained review input changed; request a new independent review.')
      }

    }
  }

  private async queueRecovery(record: NativeReviewRecord, restore = false): Promise<void> {
    this.assertStableEvidence(record)
    if (record.reviewerSessionId === null || record.pendingRecovery === null) throw new Error('Review continuation has no fixed Session reservation.')
    const agent = this.ctx.get('agents')?.get(record.reviewerSessionId)
    const marker = record.pendingRecovery.marker
    const matches = (message: UserMessage): boolean => message.source.kind === 'native-context'
      && message.source.sections.some(section => section.name === marker)
    const delivery = await this.readRecovery(record)
    const queued = agent === undefined ? undefined : [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(matches)
    if (queued !== undefined) {
      if (restore && agent?.status === 'idle') {
        if (!agent.inbox.remove(queued.id)) throw new Error('The retained continuation left the Inbox before restoration.')
        agent.followup(queued)
      }
      return
    }
    if (delivery?.marker === marker) throw new Error('The retained continuation was consumed or removed before restoration.')
    const text = `Independent review ${record.id} has no durable decision. Continuation ${record.continuationCount}/${record.continuationAllowance ?? this.options.maxReviewDecisionContinuations}. Last failure: ${record.error}. Continue the same pinned submission with no additional permissions. Discard malformed tool input; produce valid JSON. Read canti_task_query get for the current task revision, then call canti_review_decide with this reviewId. For approve, findings must be []; put nonblocking suggestions in comment. Otherwise request_changes with concrete blocking {code,message} findings. A text conclusion is never acceptance. Finish immediately after a successful durable decision.`
    const retry = record.recoveryRequestIds.length === 0 ? ''
      : ' This explicitly authorized retry must reuse the checks and findings already in this Session. Read the current task revision and resubmit the retained evidence-based verdict; do not repeat the completed full review or discard blocking findings to obtain approval.'
    const protocol = record.decisionProtocolVersion === 1 ? ''
      : ' This review uses decisionProtocolVersion 2. Reuse the exact captured criterion IDs. Approval requires complete passed criterionResults, each with retained {pageId,revisionId} evidence and a comment; unassessed criteria remain undetermined on request_changes.'
    const instruction = text + protocol + retry
    this.assertStableEvidence(record)
    await this.options.continue(record.reviewerSessionId, createUserMessage({ content: [{ type: 'text', text: instruction }], source: { kind: 'native-context', form: 'snapshot',
      spaceId: this.ctx.spaceRegistry.getRun(record.sourceRunId).spaceId, projectId: record.projectId, pageId: record.taskId,
      sections: [{ name: marker, text: instruction }] } }))
  }

  private async scheduleRecovery(record: NativeReviewRecord, restore = false): Promise<void> {
    if (this.closing) throw new Error('Independent review recovery is closing.')
    const delay = Math.min(this.options.reviewDecisionRetryMaxDelayMs,
      this.options.reviewDecisionRetryDelayMs * 2 ** (record.continuationCount - 1))
    // The durable reservation time keeps restoration from restarting the backoff interval.
    const reservedAt = Date.parse(record.updatedAt)
    if (!Number.isFinite(reservedAt)) throw new Error('The review continuation reservation has an invalid timestamp.')
    const remaining = Math.max(0, reservedAt + delay - Date.now())
    if (remaining === 0) { await this.queueRecovery(record, restore); return }
    const timer = setTimeout(() => {
      this.recoveryTimers.delete(record.id)
      if (this.closing) return
      void this.serial(record.taskId, async () => {
        if (this.closing) return
        const current = this.get(record.id)
        if (current?.phase !== 'reviewing' || current.pendingRecovery === null
          || current.pendingRecovery.marker !== record.pendingRecovery?.marker) return
        try { await this.queueRecovery(current, restore) } catch (error) {
          const failed: NativeReviewRecord = { ...current, phase: 'failed', failureCode: 'interrupted', pendingRecovery: null,
            error: error instanceof Error ? error.message : 'The review continuation could not be queued.',
            updatedAt: new Date().toISOString() }
          await this.table().put(current.id, failed); this.changed(failed)
        }
      }).catch((error: unknown) => {
        this.ctx.logger.error('Independent review continuation delivery failed; inspect its retained reservation.', error)
      })
    }, remaining)
    this.recoveryTimers.set(record.id, timer)
  }

  private clearRecoveryTimer(id: NativeReviewId): void {
    const timer = this.recoveryTimers.get(id)
    if (timer !== undefined) clearTimeout(timer)
    this.recoveryTimers.delete(id)
  }

  private loggedEndReason(end: NonNullable<z.infer<typeof recoveryProjection>['end']>): TurnEndReason {
    switch (end.kind) {
      case 'completed': case 'blocked': case 'max-tokens': case 'forked': case 'interrupted': return { kind: end.kind }
      case 'aborted':
        if (end.cancelCause === null) throw new Error('The logged aborted reviewer turn lacks its cancellation cause.')
        return { kind: 'aborted', reason: end.cancelCause }
      case 'error':
        if (end.error === null) throw new Error('The logged failed reviewer turn lacks its structured failure.')
        return { kind: 'error', error: end.error }
      // Unrecognized merge-extensible endings have no admitted review continuation policy.
      default: return { kind: 'interrupted' }
    }
  }

  private interruptedRead(record: NativeReviewRecord, turn: number): 'read' | 'unknown' | null {
    if (record.reviewerSessionId === null || record.pendingDecision !== null) return null
    const agent = this.ctx.get('agents')?.get(record.reviewerSessionId)
    if (agent === undefined) return null
    const state = this.ctx.sessionProjections.stateOf(agent.session, 'nativeReviewRecovery')
    if (state?.readTurn !== turn || state.unresolvedCalls.length === 0) return null
    return state.unresolvedCalls.every(call => recoverableGraphReads.some(name => name === call.name)) ? 'read' : 'unknown'
  }

  private async readRecovery(record: NativeReviewRecord): Promise<z.infer<typeof recoveryProjection> | undefined> {
    if (record.reviewerSessionId === null) return undefined
    const agent = this.ctx.get('agents')?.get(record.reviewerSessionId)
    if (agent !== undefined) return this.ctx.sessionProjections.stateOf(agent.session, 'nativeReviewRecovery')
    const query = this.ctx.get('sessionQuery')
    if (query !== undefined) {
      using observation = await query.observeSession(record.reviewerSessionId)
      return observation.projections?.values.nativeReviewRecovery
    }
    // Embedded review transports may supply restoration without Session queries.
    await this.options.runtime.openSession({ mountWorkspaceId: null, existingSessionId: record.reviewerSessionId, unmountedCwd: null })
    const restored = this.ctx.get('agents')?.get(record.reviewerSessionId)
    return restored === undefined ? undefined : this.ctx.sessionProjections.stateOf(restored.session, 'nativeReviewRecovery')
  }

  private async restoreEndedTurn(record: NativeReviewRecord): Promise<boolean> {
    if (record.reviewerSessionId === null) return false
    const restoring = this.ctx.get('agents')?.get(record.reviewerSessionId) === undefined
    let delivery: z.infer<typeof recoveryProjection> | undefined
    try {
      if (restoring) this.assertStableEvidence(record)
      delivery = await this.readRecovery(record)
    } catch (error) {
      await this.table().put(record.id, { ...record, phase: 'failed', failureCode: 'interrupted',
        error: error instanceof Error ? error.message : 'The interrupted reviewer could not be inspected.', updatedAt: new Date().toISOString() })
      return true
    }
    const end = delivery?.end
    if (end === null || end === undefined || end.turn <= record.lastSettledTurn) {
      if (!restoring) return false
      const failed: NativeReviewRecord = { ...record, phase: 'failed', failureCode: 'interrupted',
        error: 'The interrupted reviewer has no new durable turn ending; inspect its Session before another review.',
        updatedAt: new Date().toISOString() }
      await this.table().put(record.id, failed); this.changed(failed)
      return true
    }
    const reason = this.loggedEndReason(end)
    await this.settleTurn(record.id, end.turn, reason)
    return true
  }

  private async restoreRecovery(record: NativeReviewRecord): Promise<void> {
    try {
      this.assertStableEvidence(record)
      if (record.reviewerSessionId === null) throw new Error('The review continuation lacks its original Session.')
      const delivery = await this.readRecovery(record)
      if (delivery !== undefined && delivery.marker === record.pendingRecovery?.marker && delivery.consumed && delivery.end !== null
        && delivery.end.turn > record.lastSettledTurn) {
        await this.table().put(record.id, { ...record, pendingRecovery: null })
        const reason = this.loggedEndReason(delivery.end)
        await this.settleTurn(record.id, delivery.end.turn, reason)
        return
      }
      await this.scheduleRecovery(record, true)
    } catch (error) {
      const next: NativeReviewRecord = { ...record, phase: 'failed', failureCode: 'interrupted', pendingRecovery: null,
        error: error instanceof Error ? error.message : 'The reserved review continuation could not be restored.', updatedAt: new Date().toISOString() }
      await this.table().put(record.id, next); this.changed(next)
    }
  }
  private async serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    if (this.closing) throw new SpaceStateError('page/forbidden', 'independent review is closing')
    const previous = this.pending.get(key)
    const pending = (previous ?? Promise.resolve()).catch(() => undefined).then(operation)
    this.pending.set(key, pending)
    try { return await pending } finally { if (this.pending.get(key) === pending) this.pending.delete(key) }
  }
  /**
   * Read one persisted independent review.
   * @param id - review identity.
   * @returns detached persisted review, when present.
   */
  get(id: string): NativeReviewRecord | undefined {
    const record = this.table().get(id)
    return record === undefined ? undefined : structuredClone(record)
  }
  /**
   * List the retained independent reviews of one task.
   * @param taskId - task identity.
   * @returns detached retained independent review attempts for the task.
   */
  list(taskId: string): NativeReviewRecord[] {
    return [...this.table().entries()].map(([, record]) => record).filter(record => record.taskId === taskId)
      .map(record => structuredClone(record))
  }
  /**
   * Find the review assigned to one exact reviewer Session.
   * @param sessionId - reviewer Session identity.
   * @returns its detached independent review receipt, including a terminal decision when present.
   */
  forSession(sessionId: string): NativeReviewRecord | undefined {
    const record = [...this.table().entries()].map(([, record]) => record).find(record => record.reviewerSessionId === sessionId)
    return record === undefined ? undefined : structuredClone(record)
  }
  private changed(record: NativeReviewRecord): void {
    this.ctx.emit('space/changed', { spaceId: this.ctx.spaceRegistry.getRun(record.sourceRunId).spaceId, reason: 'independent-review' })
  }
  private digest(value: object): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
  private readonly acceptedBaseline: TaskAcceptanceBaselineResolver = (run, acceptance, agreement) => {
    if (acceptance.ruleId === null || !acceptance.ruleId.startsWith('native-review:')) return undefined
    const id = NativeReviewId(acceptance.ruleId.slice('native-review:'.length))
    const record = this.table().get(id)
    if (record?.phase !== 'approved' || record.ruleId !== acceptance.ruleId || record.sourceRunId !== run.id
      || record.taskId !== run.taskPageId || record.currentInputPins === null
      || record.artifactSetDigest !== this.digest(acceptance.artifacts ?? run.artifacts)) return null
    try { this.validateCriterionResults(record, 'approve', record.criterionResults, false) } catch (error) {
      if (error instanceof SpaceStateError) return null
      throw error
    }
    const baseline = record.currentInputPins
    if (new Set(baseline.map(pin => `${pin.pageId}\0${pin.revisionId}`)).size !== baseline.length
      || run.inputPins.some(pin => !baseline.some(item => item.pageId === pin.pageId))) return null
    const registry = this.ctx.spaceRegistry
    if (record.verificationCaseId != null) {
      const reviewer = registry.getAgent(record.reviewerAgentId)
      if (reviewer?.status !== 'active' || reviewer.instructionsRevision !== record.reviewerRevision
        || reviewer.modelId !== record.reviewerModelId || reviewer.toolPreset !== record.reviewerToolPreset
        || record.effectivePolicyDigest !== this.digest(this.ctx.permissionPresets.resolve(record.effectiveToolPreset))) return null
    }
    if (acceptance.candidateId !== undefined && acceptance.candidateId !== record.candidateId) return null
    if (record.candidateId !== null) {
      let candidate: TaskEvidenceCandidate | undefined
      try { candidate = registry.getTaskEvidenceCandidate(record.taskId, record.authorizer, record.candidateId) } catch (error) {
        if (error instanceof SpaceStateError) return null
        throw error
      }
      if (candidate === undefined || candidate.runId !== run.id
        || this.digest(candidate.artifacts) !== record.artifactSetDigest) return null
      const keys = (pins: readonly { pageId: string; revisionId: string }[]): string[] =>
        pins.map(pin => `${pin.pageId}\0${pin.revisionId}`).sort()
      if (JSON.stringify(keys(candidate.inputPins)) !== JSON.stringify(keys(baseline))) return null
    }
    for (const pin of [...record.pins, ...record.inputs, ...record.artifacts, ...baseline]) {
      const revision = registry.resolveReadableRevision(pin.pageId, record.authorizer, pin.revisionId)
      if (revision === undefined || this.digest(revision) !== pin.digest) return null
    }
    const task = registry.getPage(run.taskPageId)
    if (task === undefined) return null
    for (const pageId of [task.id, record.projectId]) {
      if (registry.resolveReadableRevision(pageId, record.authorizer)?.id !== registry.getPage(pageId)?.headRevisionId) return null
    }
    const states = [registry.structuredPlan(task.id, record.authorizer), registry.structuredPlan(record.projectId, record.authorizer)]
    const historical = record.criteriaSnapshot?.plans ?? states.map((state) => {
      const activeVersion = state.activations.filter(item => item.at <= record.createdAt).at(-1)?.version ?? null
      return { ownerPageId: state.ownerPageId, activeVersion,
        plan: state.versions.find(item => item.version === activeVersion)?.plan ?? null }
    })
    const criteria = { taskId: task.id, assigneeId: task.assigneeAgentId, ownerId: agreement.ownerPrincipalId,
      outputPageId: agreement.outputPageId, objective: agreement.objective, acceptanceCriteria: agreement.acceptanceCriteria,
      expectedOutputs: agreement.expectedOutputs,
      ...(agreement.deliveryBaselineId === undefined ? {} : { deliveryBaselineId: agreement.deliveryBaselineId }),
      ...(agreement.verificationCaseId === undefined ? {} : { verificationCaseId: agreement.verificationCaseId }), plans: historical }
    if (this.digest(criteria) !== record.criteriaDigest) return null
    for (const state of states) {
      const previous = historical.find(item => item.ownerPageId === state.ownerPageId)?.plan ?? null
      const current = state.versions.find(item => item.version === state.activeVersion)?.plan ?? null
      const oldScope = state.ownerPageId === task.id ? previous : this.acceptancePlanScope(previous, task.id)
      const newScope = state.ownerPageId === task.id ? current : this.acceptancePlanScope(current, task.id)
      if (JSON.stringify(oldScope) !== JSON.stringify(newScope)) return null
    }
    return baseline
  }

  private acceptancePlanScope(plan: StructuredPlan | null, taskId: string): object | null {
    if (plan === null) return null
    const phases = new Set(plan.phases.filter(phase => phase.taskIds.includes(taskId)).map(phase => phase.id))
    const milestones = plan.milestones.filter(milestone => milestone.taskIds.includes(taskId))
    for (const milestone of milestones) if (milestone.phaseId !== null) phases.add(milestone.phaseId)
    if (phases.size === 0 && milestones.length === 0) return plan
    const pending = [...phases]
    for (let index = 0; index < pending.length; index++) {
      for (const dependency of plan.phases.find(phase => phase.id === pending[index])?.dependsOn ?? []) {
        if (!phases.has(dependency)) { phases.add(dependency); pending.push(dependency) }
      }
    }
    return { goal: plan.goal, acceptanceRules: plan.acceptanceRules, taskBlueprints: plan.taskBlueprints,
      phases: plan.phases.filter(phase => phases.has(phase.id)),
      milestones: plan.milestones.filter(milestone => milestone.taskIds.includes(taskId)
        || milestone.phaseId !== null && phases.has(milestone.phaseId)) }
  }

  /**
   * Identify current criteria and the selected immutable evidence for bounded review admission.
   * @param taskId - Reviewed task.
   * @param sourceRunId - Retained execution attempt, including an ended accepted attempt.
   * @param authorizer - Trusted current evidence reader.
   * @param projectId - Associated project whose criteria apply.
   * @returns Digest shared by reviewers of this exact evidence version.
   */
  baselineVersion(taskId: string, sourceRunId: string, authorizer: string, projectId: string): string {
    const registry = this.ctx.spaceRegistry, run = registry.getRun(sourceRunId)
    if (run.taskPageId !== taskId) throw new SpaceStateError('page/forbidden', 'The review version names another task.')
    const candidate = registry.getTaskEvidenceCandidate(taskId, authorizer)
    if (candidate === undefined || candidate.runId !== sourceRunId) {
      throw new SpaceStateError('page/revision-conflict', 'Independent review requires the selected immutable task evidence.')
    }
    const artifacts = candidate.artifacts.map(item => this.snapshotPin(item.pageId, item.revisionId, authorizer))
    const currentInputPins = candidate.inputPins.map(item => this.snapshotPin(item.pageId, item.revisionId, authorizer))
    return this.digest({ criteriaSnapshot: this.criteria(taskId, authorizer, projectId),
      candidateId: candidate.id, artifacts, currentInputPins })
  }

  private assertSelectedCandidate(record: NativeReviewRecord): void {
    if (record.candidateId === null) return
    const selected = this.ctx.spaceRegistry.getTaskEvidenceCandidate(record.taskId, record.authorizer)
    if (selected?.id !== record.candidateId || selected.runId !== record.sourceRunId
      || this.digest(selected.artifacts) !== record.artifactSetDigest
      || JSON.stringify([...(selected.observedReadIds ?? [])].sort()) !== JSON.stringify([...record.producerReadIds].sort())
      || JSON.stringify(selected.inputPins.map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })))
        !== JSON.stringify((record.currentInputPins ?? record.inputs).map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })))) {
      throw new SpaceStateError('page/revision-conflict', 'The selected immutable review candidate changed; request a new independent review.')
    }
  }

  /**
   * Check a retained verdict against the exact selected evidence without creating a review or approval.
   * @param id - retained review whose findings may authorize scoped correction.
   * @returns whether current requirements, exact candidate evidence, and readable digests still match.
   */
  reviewMatchesSelectedCandidate(id: NativeReviewId): boolean {
    const record = this.get(id)
    if (record === undefined || record.pendingDecision !== null || record.currentInputPins === null) return false
    try {
      const candidate = this.ctx.spaceRegistry.getTaskEvidenceCandidate(record.taskId, record.authorizer)
      if (candidate === undefined || candidate.runId !== record.sourceRunId
        || record.candidateId !== null && record.candidateId !== candidate.id
        || this.digest(candidate.artifacts) !== record.artifactSetDigest
        || this.digest(this.criteria(record.taskId, record.authorizer, record.projectId)) !== record.criteriaDigest) return false
      const keys = (pins: readonly { pageId: string; revisionId: string }[]): string[] =>
        pins.map(pin => `${pin.pageId}\0${pin.revisionId}`).sort()
      if (JSON.stringify(keys(candidate.inputPins)) !== JSON.stringify(keys(record.currentInputPins))) return false
      this.assertInputEvidence(record)
      for (const artifact of record.artifacts) {
        if (this.snapshotPin(artifact.pageId, artifact.revisionId, record.authorizer).digest !== artifact.digest) return false
      }
      return true
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private hasPassingCriterionResults(record: NativeReviewRecord): boolean {
    try {
      this.validateCriterionResults(record, 'approve', record.pendingDecision?.criterionResults ?? record.criterionResults, false)
      return true
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private criterionRequirements(criteria: z.infer<typeof reviewCriteria>): z.infer<typeof criterionRequirement>[] {
    const requirements: z.infer<typeof criterionRequirement>[] = []
    const add = (source: string, values: readonly string[]): void => {
      values.forEach((text, index) => {
        if (text.trim() !== '') requirements.push({ id: this.digest({ source, index, text }), source: `${source}:${index}`, text })
      })
    }
    add('task-objective', [criteria.objective])
    add('task-acceptance', criteria.acceptanceCriteria.split(/\r?\n/).filter(text => text.trim() !== ''))
    add('task-output', criteria.expectedOutputs)
    for (const state of criteria.plans) {
      const plan = state.plan
      if (plan === null || state.ownerPageId !== criteria.taskId) continue
      const prefix = `plan:${state.ownerPageId}`
      add(`${prefix}:rule`, plan.acceptanceRules)
      const phases = plan.phases.filter(phase => phase.taskIds.includes(criteria.taskId))
      for (const phase of phases) add(`${prefix}:phase:${phase.id}`, phase.acceptance)
      for (const milestone of plan.milestones) {
        if (milestone.taskIds.includes(criteria.taskId) || phases.some(phase => phase.id === milestone.phaseId)) {
          add(`${prefix}:milestone:${milestone.id}`, milestone.acceptance)
        }
      }
      if (state.ownerPageId === criteria.taskId) add(`${prefix}:goal`, [plan.goal])
    }
    return requirements
  }

  private validateCriterionResults(record: NativeReviewRecord, decision: 'approve' | 'reject' | 'request_changes',
    results: readonly z.infer<typeof criterionResult>[], readable: boolean): void {
    if (record.decisionProtocolVersion === 1) return
    if (record.criteriaSnapshot === null
      || JSON.stringify(this.criterionRequirements(record.criteriaSnapshot)) !== JSON.stringify(record.criterionRequirements)) {
      throw new SpaceStateError('page/revision-conflict', 'The captured criterion identities do not match the retained requirements.')
    }
    const ids = new Set<string>()
    for (const result of results) {
      if (ids.has(result.criterionId) || !record.criterionRequirements.some(item => item.id === result.criterionId)) {
        throw new SpaceStateError('forbidden', 'Criterion results must use each captured criterion identity at most once.')
      }
      ids.add(result.criterionId)
      for (const ref of result.evidence) {
        const pin = record.pins.find(item => item.pageId === ref.pageId && item.revisionId === ref.revisionId)
        if (pin === undefined) throw new SpaceStateError('page/forbidden', 'Criterion evidence must name an exact admitted revision.')
        if (readable && this.snapshotPin(ref.pageId, ref.revisionId, record.authorizer).digest !== pin.digest) {
          throw new SpaceStateError('page/revision-conflict', 'A criterion evidence revision is unavailable or changed.')
        }
      }
    }
    if (decision === 'approve' && (record.criterionRequirements.length === 0 || ids.size !== record.criterionRequirements.length
      || results.some(item => item.status !== 'passed' || item.evidence.length === 0))) {
      throw new SpaceStateError('forbidden', 'Approval requires complete passed criterion results with retained evidence for every criterion.')
    }
  }

  private criteria(taskId: string, authorizer: string, projectId: string): z.infer<typeof reviewCriteria> {
    const registry = this.ctx.spaceRegistry
    const page = registry.getPage(taskId)
    if (page === undefined) throw new SpaceStateError('page/not-found', 'the review task is unavailable')
    const agreement = registry.snapshot(page.spaceId, authorizer).taskMeta.find(item => item.pageId === taskId)
    const plans = [registry.structuredPlan(taskId, authorizer), registry.structuredPlan(projectId, authorizer)]
    return { taskId, assigneeId: page.assigneeAgentId, ownerId: agreement?.ownerPrincipalId ?? null,
      outputPageId: agreement?.outputPageId ?? null, objective: agreement?.objective ?? '', acceptanceCriteria: agreement?.acceptanceCriteria ?? '',
      expectedOutputs: agreement?.expectedOutputs ?? [],
      ...(agreement?.deliveryBaselineId === undefined ? {} : { deliveryBaselineId: agreement.deliveryBaselineId }),
      ...(agreement?.verificationCaseId === undefined ? {} : { verificationCaseId: agreement.verificationCaseId }),
      plans: plans.map(plan => ({ ownerPageId: plan.ownerPageId,
        activeVersion: plan.activeVersion, plan: plan.versions.find(item => item.version === plan.activeVersion)?.plan ?? null })) }
  }
  private snapshotPin(pageId: string, revisionId: string, authorizer: string): z.infer<typeof pin> {
    const revision = this.ctx.spaceRegistry.resolveReadableRevision(pageId, authorizer, revisionId)
    if (revision === undefined) throw new SpaceStateError('page/not-found', 'an independent review input is unavailable')
    return { pageId, revisionId, digest: this.digest(revision) }
  }
  private repairSourceTaskIds(record: NativeReviewRecord): string[] {
    if (record.authorizationId === null) return []
    const project = this.ctx.get('nativeProjectRuns')?.get(record.authorizationId)
    if (project === undefined || project.verificationOnly === true || project.projectId !== record.projectId) return []
    const registry = this.ctx.spaceRegistry, visited = new Set([record.taskId]), sources: string[] = []
    const pending = registry.taskRelations(record.taskId, record.authorizer).dependencies.map(item => item.taskId)
    for (let index = 0; index < pending.length; index++) {
      const taskId = pending[index]
      if (taskId === undefined || visited.has(taskId)) continue
      visited.add(taskId)
      const task = registry.getPage(taskId)
      const relations = registry.taskRelations(taskId, record.authorizer)
      if (project.taskIds.includes(taskId) && task?.kind === 'task' && task.lifecycle === 'active'
        && relations.projectIds.includes(record.projectId)) sources.push(taskId)
      pending.push(...relations.dependencies.map(item => item.taskId))
    }
    return sources
  }
  private authorize(record: NativeReviewRecord, admitted = false, recovering = false): void {
    const registry = this.ctx.spaceRegistry
    registry.assertVerificationTaskCase(record.taskId, record.authorizer,
      record.verificationCaseId ?? record.criteriaSnapshot?.verificationCaseId ?? undefined)
    const task = registry.getPage(record.taskId), project = registry.getPage(record.projectId)
    const run = registry.getRun(record.sourceRunId), reviewer = registry.getAgent(record.reviewerAgentId)
    if (intersectPreset(this.ctx.permissionPresets, record.reviewerToolPreset, record.permissionCeiling) !== record.effectiveToolPreset) {
      throw new SpaceStateError('page/forbidden', 'the independent reviewer permission intersection changed')
    }
    if (record.verificationCaseId != null
      && record.effectivePolicyDigest !== this.digest(this.ctx.permissionPresets.resolve(record.effectiveToolPreset))) {
      throw new SpaceStateError('page/forbidden', 'The admitted verification review policy changed; inspect its case before renewal.')
    }
    const revalidation = record.predecessorDecisionId !== null
    if (record.phase !== 'starting' && record.phase !== 'reviewing' || task?.lifecycle !== 'active'
      || task.status !== (revalidation ? 'done' : 'review') || project?.lifecycle !== 'active'
      || project.project?.status === 'archived' || run.phase !== 'submitted'
      || (revalidation ? run.endedAt === null
        || registry.getAcceptanceDecision(run.id)?.id !== record.predecessorDecisionId : run.endedAt !== null)
      || registry.getSpace(run.spaceId)?.archived !== false
      || registry.getSpace(run.spaceId)?.settings.confirm.edit === 'confirm'
      || reviewer?.status !== 'active' || reviewer.instructionsRevision !== record.reviewerRevision
      || reviewer.modelId !== record.reviewerModelId || reviewer.toolPreset !== record.reviewerToolPreset
      || reviewer.id === run.ownerPrincipalId || task.assigneeAgentId === reviewer.id) {
      throw new SpaceStateError('page/forbidden', 'this independent review is no longer authorized for the submitted attempt')
    }
    const agreement = registry.snapshot(run.spaceId, record.authorizer).taskMeta.find(item => item.pageId === record.taskId)
    if (revalidation && ((agreement?.acceptedDecisionId ?? agreement?.acceptedRunId ?? null) !== record.predecessorSelectionId
      || agreement?.acceptedRunId !== null && agreement?.acceptedRunId !== run.id)) {
      throw new SpaceStateError('page/revision-conflict', 'The task no longer selects this accepted execution attempt.')
    }
    if (record.phase === 'reviewing' && agreement?.acceptanceRuleId !== record.ruleId) {
      throw new SpaceStateError('page/forbidden', 'the task independent acceptance policy changed')
    }
    registry.assertPageAction(record.taskId, record.authorizer, 'write')
    registry.assertPageAction(record.projectId, record.authorizer, 'read')
    registry.assertPageAction(reviewer.pageId, record.authorizer, 'comment')
    for (const artifact of currentRunArtifacts(record.candidateArtifacts ?? run.artifacts)) {
      if (registry.resolveReadableRevision(artifact.pageId, record.authorizer, artifact.revisionId)?.authorPrincipalId === reviewer.id) {
        throw new SpaceStateError('self-accept', 'The author of a candidate revision cannot independently review that candidate.')
      }
    }
    if (record.authorizationId !== null) {
      const projectRuns = this.ctx.get('nativeProjectRuns')
      if (projectRuns === undefined) throw new Error('the project review authorization controller is unavailable')
      if (recovering) {
        projectRuns.assertReviewRecoveryAuthorization(record.authorizationId, record.taskId, record.reviewerAgentId, record.id)
      } else if (admitted) projectRuns.assertReviewAuthorization(record.authorizationId, record.taskId, record.reviewerAgentId, record.id)
      else projectRuns.assertReviewAuthorization(record.authorizationId, record.taskId, record.reviewerAgentId)
    }
    for (const input of record.pins) registry.assertPageAction(input.pageId, record.authorizer, 'read', input.revisionId)
    const reads = record.producerReadIds.length === 0 ? [] : registry.getTaskEvidenceReads(run.id, record.authorizer)
    for (const id of record.producerReadIds) {
      const read = reads.find(read => read.id === id)
      if (read === undefined || !taskEvidenceReadDurable(read, reads)) {
        throw new SpaceStateError('page/revision-conflict', 'An admitted producer source is unavailable or no longer retained.')
      }
      if (read.reference.target.sourceKind === 'files') {
        registry.authorizeMount(read.reference.target.scopeId, record.authorizer)
        if (run.executionResource?.mountId !== read.reference.target.scopeId) {
          throw new SpaceStateError('page/forbidden', 'An observed file source is outside the original authorized execution mount.')
        }
      }
    }
  }

  /**
   * Start one bounded independent reviewer over the task's selected immutable evidence.
   * @param request - Trusted caller and requested independent member.
   * @param authorize - Current initiating scope checked before and after queued admission.
   * @returns Detached durable review receipt; replay never starts a second Session.
   */
  async request(request: NativeReviewRequest, authorize: () => void): Promise<NativeReviewRecord> {
    return this.serial(request.taskId, async () => {
      authorize()
      if (request.requestId.trim() === '') throw new SpaceStateError('forbidden', 'an independent review requires a request identity')
      const previous = this.list(request.taskId).find(record => record.authorizer === request.authorizer
        && record.requestId === request.requestId)
      if (previous !== undefined) {
        if (previous.reviewerAgentId !== request.reviewerAgentId
          || request.sourceRunId !== undefined && previous.sourceRunId !== request.sourceRunId
          || request.candidateId !== undefined && previous.candidateId !== request.candidateId) throw new SpaceStateError('page/revision-conflict', 'the review request identifies another reviewer')
        return previous
      }
      const registry = this.ctx.spaceRegistry
      const task = registry.getPage(request.taskId)
      if (task === undefined || task.kind !== 'task') throw new SpaceStateError('page/not-found', 'review requires an existing task')
      const run = request.sourceRunId === undefined
        ? registry.snapshot(task.spaceId, request.authorizer).runs.find(item => item.taskPageId === task.id
          && item.phase === 'submitted' && item.endedAt === null) : registry.getRun(request.sourceRunId)
      if (run !== undefined && (run.taskPageId !== task.id || run.spaceId !== task.spaceId)) {
        throw new SpaceStateError('page/forbidden', 'The selected review attempt belongs to another task.')
      }
      const predecessor = run?.endedAt == null ? undefined : registry.getAcceptanceDecision(run.id)
      if (request.sourceRunId !== undefined && (predecessor === undefined || task.status !== 'done')) {
        throw new SpaceStateError('illegal-transition', 'Revalidation requires a retained accepted task and ended attempt.')
      }
      if (run === undefined) throw new SpaceStateError('illegal-transition', 'review requires a current submitted attempt')
      const history = this.list(task.id).filter(record => record.sourceRunId === run.id)
      if (history.some(record => record.pendingDecision !== null || record.failureDetail?.code === TOOL_OUTCOME_UNKNOWN)) {
        throw new SpaceStateError('page/revision-conflict', 'A prior independent decision has an unknown outcome; reconcile its retained receipt before another review.')
      }
      const active = history.find(record => record.phase === 'starting' || record.phase === 'reviewing' || record.phase === 'deciding')
      if (active !== undefined) {
        if (request.evidence === 'working') throw new SpaceStateError('page/revision-conflict', 'Finish the retained independent review before selecting another working version.')
        return active
      }
      const projectId = request.projectId ?? registry.taskRelations(task.id, request.authorizer).primaryProjectId
      if (projectId === null) throw new SpaceStateError('page/not-found', 'independent review requires an associated project')
      if (!registry.taskRelations(task.id, request.authorizer).projectIds.includes(projectId)) {
        throw new SpaceStateError('page/forbidden', 'the review project is not associated with this task')
      }
      const reviewer = registry.getAgent(request.reviewerAgentId)
      if (reviewer === undefined || reviewer.spaceId !== task.spaceId) throw new SpaceStateError('page/not-found', 'the independent reviewer is unavailable')
      const now = new Date().toISOString(), id = NativeReviewId(randomUUID())
      const inputs = run.inputPins.map(item => this.snapshotPin(item.pageId, item.revisionId, request.authorizer))
      let candidate = registry.getTaskEvidenceCandidate(task.id, request.authorizer)
      if (request.evidence === 'working') {
        if (candidate === undefined || request.expectedCandidateId === undefined || candidate.id !== request.expectedCandidateId) {
          throw new SpaceStateError('page/revision-conflict', 'Working-copy review requires the current selected candidate identity.')
        }
        candidate = await registry.refreshTaskEvidenceDependencies(run.id, request.authorizer,
          { expectedCandidateId: candidate.id }, { authorize })
        const artifacts = candidate.artifacts.map((artifact) => {
          const revision = registry.resolveReadableRevision(artifact.pageId, request.authorizer)
          if (revision === undefined) throw new SpaceStateError('page/not-found', 'A working output revision is unavailable.')
          return { ...artifact, revisionId: revision.id, version: revision.id,
            digest: revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex')),
            mediaType: revision.mediaType, fileName: revision.fileName, mountId: revision.mountId, externalUri: revision.externalUri }
        })
        candidate = await registry.selectTaskEvidenceCandidate(run.id, request.authorizer,
          { expectedCandidateId: candidate.id, artifacts, inputPins: candidate.inputPins,
            ...(candidate.inputBindings === undefined ? {} : { inputBindings: candidate.inputBindings }) },
          { authorize })
      }
      if (candidate === undefined || candidate.runId !== run.id
        || request.candidateId !== undefined && candidate.id !== request.candidateId) {
        throw new SpaceStateError('page/revision-conflict', 'Independent review requires the selected immutable task evidence.')
      }
      const producerReadIds = candidate.observedReadIds ?? []
      const reads = registry.getTaskEvidenceReads(run.id, request.authorizer)
      const producerObservedReads = producerReadIds.map(id => reads.find(read => read.id === id))
      if (producerObservedReads.some(read => read === undefined || !taskEvidenceReadDurable(read, reads))) {
        throw new SpaceStateError('page/revision-conflict', 'The candidate has unavailable or unretained observed source evidence; restore its exact sources before review.')
      }
      const observedInputPins = producerObservedReads.flatMap(read => read?.reference.target.sourceKind === 'space'
        ? [this.snapshotPin(read.reference.target.objectId, read.reference.selection.versionId, request.authorizer)] : [])
      const candidateArtifacts = candidate.artifacts
      const artifacts = candidateArtifacts.map(item => this.snapshotPin(item.pageId, item.revisionId, request.authorizer))
      const currentInputPins = candidate.inputPins.map(item => this.snapshotPin(item.pageId, item.revisionId, request.authorizer))
      const contextPins = [task.id, projectId, reviewer.pageId].map((pageId) => {
        const revision = registry.resolveReadableRevision(pageId, request.authorizer)
        if (revision === undefined) throw new SpaceStateError('page/not-found', 'A review context revision is unavailable.')
        return this.snapshotPin(pageId, revision.id, request.authorizer)
      })
      const pins = new Map<string, z.infer<typeof pin>>()
      for (const input of [...inputs, ...artifacts, ...currentInputPins, ...contextPins, ...observedInputPins]) {
        pins.set(`${input.pageId}\0${input.revisionId}`, input)
      }
      const criteriaSnapshot = this.criteria(task.id, request.authorizer, projectId)
      const verificationCaseId = registry.activeVerificationCaseId(task.id) ?? null
      const versionDigest = this.baselineVersion(task.id, run.id, request.authorizer, projectId)
      if (this.reviewAdmissionCount(task.id, run.id, verificationCaseId ?? request.authorizationId ?? null, versionDigest)
        >= this.options.maxReviewsPerTask) {
        throw new SpaceStateError('page/forbidden', 'the independent review limit is exhausted for this fixed baseline')
      }
      const agreement = registry.snapshot(task.spaceId, request.authorizer).taskMeta.find(item => item.pageId === task.id)
      const ruleId = `native-review:${id}`
      let record: NativeReviewRecord = { id, requestId: request.requestId, authorizer: request.authorizer,
        initiatorSessionId: request.initiatorSessionId === null ? null : SessionId(request.initiatorSessionId),
        authorizationId: request.authorizationId === undefined ? null : ProjectRunId(request.authorizationId), projectId,
        verificationCaseId,
        taskId: task.id, sourceRunId: run.id, reviewerAgentId: reviewer.id, reviewerSessionId: null,
        ruleId, previousRuleId: agreement?.acceptanceRuleId ?? null,
        reviewerRevision: reviewer.instructionsRevision, reviewerModelId: reviewer.modelId,
        reviewerToolPreset: reviewer.toolPreset,
        permissionCeiling: request.toolPreset,
        effectiveToolPreset: intersectPreset(this.ctx.permissionPresets, reviewer.toolPreset, request.toolPreset),
        effectivePolicyDigest: verificationCaseId === null ? null : this.digest(this.ctx.permissionPresets.resolve(
          intersectPreset(this.ctx.permissionPresets, reviewer.toolPreset, request.toolPreset))),
        phase: 'starting', pendingDecision: null, decisionProtocolVersion: 2,
        criterionRequirements: this.criterionRequirements(criteriaSnapshot),
        criterionResults: this.criterionRequirements(criteriaSnapshot).map(item => ({ criterionId: item.id, status: 'undetermined',
          evidence: [], comment: 'Not assessed in a submitted verdict.' })), criteriaDigest: this.digest(criteriaSnapshot), criteriaSnapshot,
        candidateArtifacts, candidateId: candidate.id, producerReadIds, candidateRestoration: null,
        predecessorDecisionId: predecessor?.id ?? null,
        predecessorSelectionId: agreement?.acceptedDecisionId ?? agreement?.acceptedRunId ?? null, versionDigest,
        artifactSetDigest: this.digest(candidateArtifacts), pins: [...pins.values()], artifacts, inputs, currentInputPins,
        findings: [], basis: null, error: null, failureCode: null, failureDetail: null,
        continuationCount: 0, continuationAllowance: this.options.maxReviewDecisionContinuations, recoveryRequestIds: [],
        lastSettledTurn: 0, pendingRecovery: null, createdAt: now, updatedAt: now }
      this.assertStableEvidence(record, false)
      await this.table().put(id, record)
      try {
        await registry.saveTask(task.id, agreement?.revision ?? 1, { acceptanceRuleId: ruleId }, () => {
          authorize(); this.authorize(record)
        })
        authorize(); this.assertStableEvidence(record, false)
        const initiator = request.initiatorSessionId === null ? undefined : this.ctx.get('agents')?.get(SessionId(request.initiatorSessionId))
        await this.options.launch({ key: `review:${id}`, spaceId: task.spaceId, projectId,
          taskId: task.id, actorId: request.authorizer, memberId: reviewer.id,
          parentSessionId: request.initiatorSessionId, mode: 'spawn', label: `${task.title} · ${reviewer.name}`,
          cwd: initiator?.session.header.cwd ?? null, prepare: async (agent) => {
            const sessionId = String(agent.id)
            record = { ...record, reviewerSessionId: SessionId(sessionId), updatedAt: new Date().toISOString() }
            await this.table().put(id, record)
            authorize(); this.authorize(record)
            await registry.bindWorkSet({ spaceId: task.spaceId, authorizedBy: request.authorizer, aiMemberId: reviewer.id,
              runId: null, sessionId, purpose: 'conversation', readablePageIds: [...new Set([...pins.values()].map(input => input.pageId))], writablePageIds: [],
              searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: record.effectiveToolPreset,
              maxTokens: null, instruction: null })
            await this.options.runtime.installPersona(sessionId, reviewer.instructions, reviewer.instructionsRevision,
              reviewer.modelId, record.effectiveToolPreset)
            this.ctx.permissionPresets.set(agent.session, record.effectiveToolPreset)
            setSandboxMode(agent.session, 'read-only')
            record = { ...record, reviewerSessionId: SessionId(sessionId), phase: 'reviewing', updatedAt: new Date().toISOString() }
            await this.table().put(id, record)
            this.assertStableEvidence(record)
            return [{ type: 'text', text: `Independent native review ${id}. ${JSON.stringify({ reviewId: id,
              taskId: task.id, sourceRunId: run.id, spaceId: task.spaceId, projectId,
              candidateId: record.candidateId, versionDigest: record.versionDigest, predecessorDecisionId: record.predecessorDecisionId,
              criteria: record.criteriaSnapshot, decisionProtocolVersion: record.decisionProtocolVersion,
              criterionRequirements: record.criterionRequirements, inputBindings: candidate.inputBindings ?? [],
              producerObservedReadCount: producerObservedReads.length, producerObservedReads: producerObservedReads.slice(0, 100),
              producerObservedReadsTruncated: producerObservedReads.length > 100,
              artifacts, inputs: record.pins, originalInputs: record.inputs, currentInputPins: record.currentInputPins,
              repairSourceTaskIds: this.repairSourceTaskIds(record),
              inputChanges: record.inputs.flatMap((input) => {
                const current = currentInputPins.find(item => item.pageId === input.pageId)
                return current === undefined || current.revisionId === input.revisionId ? []
                  : [{ pageId: input.pageId, executionRevisionId: input.revisionId, reviewRevisionId: current.revisionId }]
              }) })}\nOriginal inputs are the producer's immutable execution evidence. producerObservedReads separately identifies the exact source versions and ranges actually returned to the producer, with original availability and retention plus any successful exact capture. These reads are distinct from declarations and your own reviewer reads; inspect relevant exact sources independently, and report unavailable evidence rather than treating metadata as content. Current input pins belong to the selected immutable task candidate, including exact accepted upstream bindings where declared. They do not follow working page heads. Non-candidate reads use these fixed pins unless an explicit historical revision is requested. Later working edits are separate versions: review only this candidate and its fixed inputs, and never treat those edits as reviewed or reject this candidate merely because a working head moved. Read changed original and selected revisions and assess whether this candidate meets the current criteria. Context updates never imply approval; substantive contradictions require request_changes. Read the exact candidate revisions and original criteria. The producer cannot accept its work. Do not modify candidate outputs or weaken criteria. Verification method: Independently read the exact original sources and candidate revisions and verify each criterion; a producer's script or earlier acceptance never replaces your own checks. Reuse admitted evidence rather than transcribing whole documents or rebuilding a copied verification workspace. Run additional checks, hashes or diffs only for a specific criterion or observed defect. This Session is read-only: prefer in-memory computation; avoid temporary files, here-documents, redirection to files and process substitution. Use provided exact native refs or known absolute file paths; do not guess cwd-relative evidence locations. Read canti_task_query get to obtain the current task revision, then call canti_review_decide with this reviewId and an evidence-based comment. The supplied criterionRequirements define this task review; project-wide and shared milestone completion clauses are context for their separate verification tasks. For decisionProtocolVersion 2, submit criterionResults using the exact supplied criterion IDs, status passed/failed/undetermined, exact admitted {pageId,revisionId} evidence references, and an evidence-based comment per result. Approve requires every supplied criterion exactly once, all passed, each with at least one retained evidence reference; findings must be []. Request_changes records concrete blockers even when other criteria remain undetermined. Approve only when all required evidence is present and checks pass. Put nonblocking suggestions in comment. Otherwise request_changes with concrete blocking {code,message} findings. For a defect in an original upstream task, include sourceTaskId only when it appears in repairSourceTaskIds; this requires a project execution authorized to repair that source. Omit sourceTaskId for defects in this report. Return valid JSON tool arguments. A text conclusion never records a decision. After a successful decision, finish without further tools.` }]
          } })
        const admitted = this.get(id)
        if (admitted === undefined) throw new Error('the independent review receipt is unavailable')
        this.changed(admitted)
        return admitted
      } catch (error) {
        record = { ...record, phase: 'failed', error: error instanceof Error ? error.message : 'independent review admission failed',
          failureCode: 'admission',
          updatedAt: new Date().toISOString() }
        await this.table().put(id, record); this.changed(record)
        if (record.reviewerSessionId !== null) this.ctx.get('agents')?.get(SessionId(record.reviewerSessionId))?.cancel({ kind: 'user' })
        throw error
      }
    })
  }

  private reviewAdmissionCount(taskId: string, sourceRunId: string, authorizationId: string | null, versionDigest: string): number {
    return this.list(taskId).filter(record => record.sourceRunId === sourceRunId
      && (record.verificationCaseId ?? record.criteriaSnapshot?.verificationCaseId ?? record.authorizationId) === authorizationId
      && record.versionDigest === versionDigest).reduce((count, record) => count + 1 + record.recoveryRequestIds.length, 0)
  }

  /**
   * Resume a rejected read-only revalidation decision in its original Session under a new explicit bounded authorization.
   * Each unique request consumes one remaining admission for this project authority and exact evidence version.
   * Unknown decisions, changed evidence or authority, and exhausted admission or continuation policy reject without granting work.
   * @param id - Failed independent revalidation whose prior decision did not commit.
   * @param requestId - Durable explicit recovery identity; replay never grants another continuation.
   * @param authorize - Current owner or retained project recovery authority.
   * @returns Detached review with a durable continuation reservation; previous counts and evidence remain intact.
   */
  async resumeRejectedDecision(id: string, requestId: string, authorize: () => void): Promise<NativeReviewRecord> {
    const initial = this.get(id)
    if (initial === undefined) throw new SpaceStateError('page/not-found', 'The rejected independent review is unavailable.')
    return this.serial(initial.taskId, async () => {
      authorize()
      const record = this.get(id)
      if (record === undefined) throw new SpaceStateError('page/not-found', 'The rejected independent review is unavailable.')
      if (requestId.trim() === '') throw new SpaceStateError('forbidden', 'Decision recovery requires a durable request identity.')
      if (record.recoveryRequestIds.includes(requestId)) return record
      if (record.phase !== 'failed' || record.failureCode !== 'decision_rejected' || record.predecessorDecisionId === null
        || record.pendingDecision !== null || record.pendingRecovery !== null || record.reviewerSessionId === null
        || record.versionDigest === null) {
        throw new SpaceStateError('page/forbidden', 'Only an uncommitted rejected revalidation decision can resume its fixed reviewer Session.')
      }
      if (this.list(record.taskId).some(review => review.sourceRunId === record.sourceRunId
        && (review.pendingDecision !== null || review.id !== record.id
          && (review.phase === 'starting' || review.phase === 'reviewing' || review.phase === 'deciding')))) {
        throw new SpaceStateError('page/revision-conflict', 'Another retained decision or active review must settle before decision recovery.')
      }
      if (this.options.maxReviewDecisionContinuations === 0
        || this.reviewAdmissionCount(record.taskId, record.sourceRunId,
          record.verificationCaseId ?? record.criteriaSnapshot?.verificationCaseId ?? record.authorizationId, record.versionDigest)
          >= this.options.maxReviewsPerTask) {
        throw new SpaceStateError('page/forbidden', 'The fixed review version has no remaining decision recovery admission.')
      }
      const proposed: NativeReviewRecord = { ...record, phase: 'reviewing' }
      this.assertStableEvidence(proposed, true, true)
      if (this.baselineVersion(record.taskId, record.sourceRunId, record.authorizer, record.projectId) !== record.versionDigest) {
        throw new SpaceStateError('page/revision-conflict', 'The retained review version changed; request a new independent review.')
      }
      await this.readRecovery(record)
      const agent = this.ctx.get('agents')?.get(record.reviewerSessionId)
      if (agent !== undefined && agent.status !== 'idle') throw new SpaceStateError('page/forbidden', 'The original reviewer Session must be idle before recovery.')
      authorize(); this.assertStableEvidence(proposed, true, true)
      const count = record.continuationCount + 1
      const reserved: NativeReviewRecord = { ...proposed, recoveryRequestIds: [...record.recoveryRequestIds, requestId],
        continuationCount: count, continuationAllowance: record.continuationCount + this.options.maxReviewDecisionContinuations,
        pendingRecovery: { turn: record.lastSettledTurn, marker: `cantilune:review-recovery:${record.id}:${count}` },
        updatedAt: new Date().toISOString() }
      await this.table().put(record.id, reserved)
      try { await this.scheduleRecovery(reserved) } catch (error) {
        const failed: NativeReviewRecord = { ...reserved, phase: 'failed', failureCode: 'interrupted', pendingRecovery: null,
          error: error instanceof Error ? error.message : 'The authorized decision continuation could not be delivered.' }
        await this.table().put(record.id, failed); this.changed(failed); throw error
      }
      this.changed(reserved)
      return structuredClone(reserved)
    })
  }

  /**
   * Resolve only source observations frozen in the candidate of this authorized reviewer Session.
   * @param sessionId - actual readonly independent reviewer.
   * @returns detached original producer observations; no source root or working-version authority is granted.
   */
  producerEvidenceReads(sessionId: string): readonly TaskEvidenceRead[] {
    const record = this.readRecord(sessionId)
    const reads = this.ctx.spaceRegistry.getTaskEvidenceReads(record.sourceRunId, record.authorizer)
    const selected = record.producerReadIds.map(id => reads.find(read => read.id === id))
    if (selected.some(read => read === undefined || !taskEvidenceReadDurable(read, reads))) {
      throw new SpaceStateError('page/revision-conflict', 'An admitted observed source is no longer available at its exact version.')
    }
    return selected.filter((read): read is TaskEvidenceRead => read !== undefined)
  }

  /**
   * Record metadata from a successful exact read by the actual independently authorized reviewer Session.
   * Validation obtains fresh synchronous authority after the queue wait; the scope ends before durable persistence.
   * @param sessionId - trusted tool caller, never a producer identity supplied by model arguments.
   * @param observation - returned source metadata and optional exact capture, without content bytes.
   * @param call - committed tool-call identity and tool name supplied by the execution pipeline.
   * @param readIndex - position within this tool call's successful source reads.
   * @returns stable read identity; replay requires identical observed facts and never changes the candidate.
   */
  async recordEvidenceRead(sessionId: string, observation: NativeReadObservation,
    call: CantiluneCallContext, readIndex: number): Promise<NativeReviewReadId> {
    const initial = this.forSession(sessionId)
    if (initial === undefined) throw new SpaceStateError('page/forbidden', 'This Session has no independent review read authority.')
    return this.serial(initial.taskId, async () => {
      const staged = this.withReadObservation(sessionId, () => {
        const record = this.readRecord(sessionId)
        if (record.id !== initial.id) throw new SpaceStateError('page/forbidden', 'The reviewer Session changed.')
        const checked = reviewReadRecord.safeParse({ ...observation, reviewId: record.id, sessionId,
          toolCallId: String(call.callId), toolName: call.name, readIndex, recordedAt: new Date().toISOString() })
        if (!checked.success) throw new SpaceStateError('page/revision-conflict', 'A reviewer read observation requires its exact returned version and range.')
        const durableValue: unknown = JSON.parse(JSON.stringify(checked.data))
        const parsed = reviewReadRecord.parse(durableValue)
        if (parsed.capture !== undefined && parsed.capture.versionId !== parsed.reference.selection.versionId) {
          throw new SpaceStateError('page/revision-conflict', 'A reviewer read capture must retain the exact observed source version.')
        }
        if (parsed.reference.target.sourceKind === 'files') {
          this.ctx.spaceRegistry.authorizeMount(parsed.reference.target.scopeId, record.authorizer)
          const admitted = this.producerEvidenceReads(sessionId).some(read =>
            isDeepStrictEqual(read.reference.target, parsed.reference.target)
            && read.reference.selection.versionId === parsed.reference.selection.versionId)
          if (!admitted) throw new SpaceStateError('page/forbidden', 'The observed file is outside the reviewer exact source evidence.')
        }
        if (parsed.reference.target.sourceKind === 'space') {
          const target = parsed.reference.target, run = this.ctx.spaceRegistry.getRun(record.sourceRunId)
          if (target.scopeId !== run.spaceId) throw new SpaceStateError('page/forbidden', 'The observed evidence belongs to another Space.')
          const revision = this.readRevision(sessionId, target.objectId, parsed.reference.selection.versionId)
          const admitted = record.pins.find(pin => pin.pageId === target.objectId
            && pin.revisionId === parsed.reference.selection.versionId)
          if (admitted === undefined || this.digest(revision) !== admitted.digest) {
            throw new SpaceStateError('page/revision-conflict', 'The observed review source no longer matches its admitted revision digest.')
          }
          const digest = revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex'))
          if (parsed.digest !== null && digest !== parsed.digest) {
            throw new SpaceStateError('page/revision-conflict', 'The observed read digest does not match its exact admitted source.')
          }
        }
        const id = reviewReadId(this.digest({ reviewId: record.id, sessionId, toolCallId: parsed.toolCallId, readIndex }))
        const table = this.reads
        if (table === undefined) throw new Error('The independent read ledger is unavailable.')
        const previous = table.get(id)
        if (previous !== undefined) {
          const previousValue: unknown = JSON.parse(JSON.stringify(previous))
          const durablePrevious = reviewReadRecord.parse(previousValue)
          if (!isDeepStrictEqual({ ...durablePrevious, recordedAt: '' }, { ...parsed, recordedAt: '' })) {
            throw new SpaceStateError('page/revision-conflict', 'This reviewer tool read already identifies different returned evidence.')
          }
        }
        return { id, table, parsed, existing: previous !== undefined }
      })
      if (!staged.existing) await staged.table.put(staged.id, staged.parsed)
      return staged.id
    })
  }

  /**
   * Query actual successful reviewer reads without changing producer evidence or the review version.
   * @param id - retained independent review identity.
   * @param actorId - current review authorizer and exact evidence reader.
   * @returns detached readable observations; legacy reviews have no fabricated read history.
   */
  observedReads(id: string, actorId: string): readonly NativeReviewRead[] {
    const record = this.get(id)
    if (record === undefined || record.authorizer !== actorId) return []
    this.ctx.spaceRegistry.assertPageAction(record.taskId, actorId, 'read')
    const reads = this.reads
    if (reads === undefined) throw new Error('The independent read ledger is unavailable.')
    return [...reads.entries()].flatMap(([id, read]) => {
      if (read.reviewId !== record.id || read.reference.target.sourceKind === 'space'
        && this.ctx.spaceRegistry.resolveReadableRevision(read.reference.target.objectId, actorId,
          read.reference.selection.versionId) === undefined) return []
      if (read.reference.target.sourceKind === 'files') {
        try { this.ctx.spaceRegistry.authorizeMount(read.reference.target.scopeId, actorId) } catch (error) {
          if (error instanceof SpaceStateError) return []
          throw error
        }
      }
      return [{ id: reviewReadId(id), ...structuredClone(read) }]
    })
  }

  /**
   * Validate review authority once during one synchronous metadata observation; no grant crosses an async continuation.
   * Any Space, review, Session-permission or service change invalidates reuse; exact pin and page ACL checks remain live.
   * @param sessionId - Actual independent reviewer Session.
   * @param read - Synchronous observation callback, without model or tool execution.
   * @returns The callback result; exceptions propagate after the observation scope is released.
   */
  withReadObservation<T>(sessionId: string, read: () => T): T {
    const previous = this.readObservation
    const record = this.readRecord(sessionId)
    this.readObservation = { sessionId, record, generation: this.readGeneration }
    try { return read() } finally { this.readObservation = previous }
  }

  private readRecord(sessionId: string): NativeReviewRecord {
    const current = this.readObservation
    if (current?.sessionId === sessionId && current.generation === this.readGeneration) return current.record
    const record = this.forSession(sessionId)
    if (record === undefined) throw new SpaceStateError('page/forbidden', 'this Session has no active independent review')
    this.authorize(record, true)
    return record
  }

  /**
   * Resolve one fixed readable input of the current independent review.
   * @param sessionId - Reviewer Session.
   * @param pageId - Allowed input.
   * @param revisionId - Explicit admitted version, or the candidate/admission baseline when omitted.
   * @returns Fixed readable revision.
   */
  readRevision(sessionId: string, pageId: string, revisionId?: string): RevisionRecord & { id: string } {
    const record = this.readRecord(sessionId)
    const selected = (revisionId === undefined ? record.artifacts.find(item => item.pageId === pageId)
      ?? record.currentInputPins?.find(item => item.pageId === pageId) : undefined)
      ?? record.pins.find(item => item.pageId === pageId && (revisionId === undefined || item.revisionId === revisionId))
    if (selected === undefined) throw new SpaceStateError('page/forbidden', 'the page revision is outside this independent review')
    const revision = this.ctx.spaceRegistry.resolveReadableRevision(pageId, record.authorizer, selected.revisionId)
    if (revision === undefined) throw new SpaceStateError('page/not-found', 'the independent review input is unavailable')
    return revision
  }

  /**
   * Commit a decision only from its exact independent reviewer Session and fixed evidence.
   * Valid findings persist independently of execution budgets and never dispatch a producer.
   * @param sessionId - Actual calling Session, never supplied by model JSON.
   * @param args - Validated decision, current task revision, and structured findings.
   * @param signal - Calling tool cancellation.
   * @returns Decision and retained review identity.
   */
  async decideForSession(sessionId: string, args: CantiluneArguments<'reviewDecide'>, signal: AbortSignal): Promise<JsonValue> {
    try { return await this.decide(sessionId, args, signal) } catch (error) {
      const current = this.forSession(sessionId)
      if (current?.phase === 'reviewing') {
        await this.serial(current.taskId, async () => {
          const latest = this.get(current.id)
          if (latest?.phase !== 'reviewing') return
          const detail = { code: error instanceof SpaceStateError ? error.code : 'UNKNOWN',
            message: error instanceof Error ? error.message : 'The independent decision was rejected.' }
          const rejected: NativeReviewRecord = { ...latest, failureCode: 'decision_rejected', failureDetail: detail,
            error: detail.message, updatedAt: new Date().toISOString() }
          await this.table().put(rejected.id, rejected); this.changed(rejected)
        })
      }
      throw error
    }
  }

  private async decide(sessionId: string, args: CantiluneArguments<'reviewDecide'>, signal: AbortSignal): Promise<JsonValue> {
    const initial = this.forSession(sessionId)
    if (initial === undefined || initial.phase !== 'reviewing' || args.reviewId !== initial.id) throw new SpaceStateError('page/forbidden', 'this reviewer cannot decide another submission')
    return this.serial(initial.taskId, async () => {
      signal.throwIfAborted()
      const record = this.forSession(sessionId)
      if (record === undefined || record.phase !== 'reviewing' || record.id !== initial.id) throw new SpaceStateError('page/forbidden', 'the independent review already ended')
      this.authorize(record, true)
      const registry = this.ctx.spaceRegistry, task = registry.getPage(record.taskId)
      if (task === undefined) throw new SpaceStateError('page/not-found', 'the reviewed task is unavailable')
      if (nativeTaskRevision(task, registry.snapshot(task.spaceId, record.authorizer)) !== args.expectedRevision) {
        throw new SpaceStateError('page/revision-conflict', 'the reviewed task changed; read its current revision')
      }
      if ((args.comment?.trim() ?? '') === '') throw new SpaceStateError('forbidden', 'independent review requires an evidence-based comment')
      const parsedFindings = z.array(finding).safeParse(args.findings ?? [])
      if (!parsedFindings.success) throw new SpaceStateError('forbidden', 'review findings require non-empty codes and descriptions')
      const findings = parsedFindings.data
      const parsedResults = z.array(criterionResult).safeParse(args.criterionResults ?? [])
      if (!parsedResults.success) throw new SpaceStateError('forbidden', 'Criterion results require exact criterion identities, statuses, evidence references, and comments.')
      const suppliedResults = parsedResults.data
      this.validateCriterionResults(record, args.decision, suppliedResults, true)
      const results = record.decisionProtocolVersion === 1 ? record.criterionResults
        : record.criterionRequirements.map(requirement => suppliedResults.find(item => item.criterionId === requirement.id)
          ?? { criterionId: requirement.id, status: 'undetermined' as const, evidence: [], comment: 'Not assessed in this submitted verdict.' })
      const validate = (): void => {
        signal.throwIfAborted(); this.authorize(record, true)
        this.validateCriterionResults(record, args.decision, suppliedResults, true)
        const repairSources = findings.some(item => item.sourceTaskId !== undefined) ? this.repairSourceTaskIds(record) : []
        if (findings.some(item => item.sourceTaskId !== undefined
          && (args.decision === 'approve' || !repairSources.includes(item.sourceTaskId)))) {
          throw new SpaceStateError('page/forbidden', 'A source repair must name an authorized original project prerequisite.')
        }
        if (record.criteriaDigest !== this.digest(this.criteria(record.taskId, record.authorizer, record.projectId))) {
          throw new SpaceStateError('page/revision-conflict', 'the task requirements or active plan changed; request a new independent review')
        }
        if (args.decision === 'approve') {
          const run = registry.getRun(record.sourceRunId)
          this.assertSelectedCandidate(record)
          if (record.artifacts.length === 0 || findings.length > 0
            || this.digest(record.candidateArtifacts ?? run.artifacts) !== record.artifactSetDigest) {
            throw new SpaceStateError('forbidden', 'approval requires candidate artifacts and no unresolved findings')
          }
          this.assertInputEvidence(record)
          for (const artifact of record.artifacts) {
            if (this.snapshotPin(artifact.pageId, artifact.revisionId, record.authorizer).digest !== artifact.digest) {
              throw new SpaceStateError('page/revision-conflict', 'candidate evidence changed; request a new independent review')
            }
          }
        }
      }
      validate()
      if (args.decision !== 'approve' && findings.length === 0) {
        throw new SpaceStateError('forbidden', 'requesting changes requires structured findings')
      }
      const run = registry.getRun(record.sourceRunId)
      await this.table().put(record.id, { ...record, phase: 'deciding',
        pendingDecision: { requestId: args.requestId, decision: args.decision, findings, basis: args.comment ?? '', criterionResults: results } })
      try {
        const agreement = registry.snapshot(task.spaceId, record.authorizer).taskMeta.find(item => item.pageId === task.id)
        if (args.decision === 'approve') {
          const preconditions = { expectedRevision: run.revision, authorize: validate,
            ...(record.candidateId === null ? {} : { candidateId: record.candidateId }),
            ...(record.currentInputPins === null ? {} : { reviewInputPins: record.currentInputPins }) }
          if (record.predecessorDecisionId !== null && record.candidateArtifacts !== null) {
            await registry.revalidateRunAcceptance(run.id, record.authorizer, args.comment ?? '', record.ruleId,
              { ...preconditions, artifacts: record.candidateArtifacts, expectedAcceptanceDecisionId: record.predecessorSelectionId })
          } else await registry.acceptRun(run.id, record.authorizer, args.comment ?? '', record.ruleId, preconditions)
        } else {
          await registry.saveTask(task.id, agreement?.revision ?? 1, { failedChecks: findings }, validate)
          if (record.predecessorDecisionId === null) await registry.reworkTask(task.id, record.authorizer, validate)
        }
      } catch (error) {
        const pending = this.get(record.id)
        if (pending !== undefined) {
          const failed: NativeReviewRecord = { ...pending, phase: 'failed', failureCode: 'decision_failed',
            failureDetail: { code: error instanceof SpaceStateError ? error.code : 'UNKNOWN',
              message: error instanceof Error ? error.message : 'The independent decision has an unknown outcome.' },
            error: 'Independent decision outcome requires inspection before another decision.', updatedAt: new Date().toISOString() }
          await this.table().put(record.id, failed); this.changed(failed)
        }
        throw error
      }
      const decided: NativeReviewRecord = { ...record, phase: args.decision === 'approve' ? 'approved' : 'changes_requested',
        findings, criterionResults: results, basis: args.comment ?? null, pendingDecision: null, pendingRecovery: null,
        failureCode: null, failureDetail: null, error: null, updatedAt: new Date().toISOString() }
      await this.table().put(record.id, decided)
      this.clearRecoveryTimer(record.id)
      const agent = this.ctx.get('agents')?.get(SessionId(sessionId))
      if (agent !== undefined) this.ctx.get('goals')?.disarm(agent)
      this.changed(decided)
      return { reviewId: record.id, taskId: record.taskId, sourceRunId: record.sourceRunId,
        decision: args.decision, status: args.decision === 'approve' ? 'completed' : 'needs_revision',
        findings: findings.map(({ code, message, sourceTaskId }): JsonValue => sourceTaskId === undefined
          ? { code, message } : { code, message, sourceTaskId }) }
    })
  }
  /**
   * Cancel an independent review under current cancellation authority.
   * @param id - review identity.
   * @param authorize - current project or caller cancellation authority.
   */
  async cancel(id: string, authorize: () => void): Promise<void> {
    const initial = this.get(id)
    if (initial === undefined) return
    await this.serial(initial.taskId, async () => {
      authorize()
      const record = this.get(id)
      if (record === undefined || record.phase !== 'starting' && record.phase !== 'reviewing') return
      const next: NativeReviewRecord = { ...record, phase: 'cancelled', pendingRecovery: null, updatedAt: new Date().toISOString() }
      await this.table().put(id, next)
      this.clearRecoveryTimer(record.id)
      if (record.reviewerSessionId !== null) this.ctx.get('agents')?.get(SessionId(record.reviewerSessionId))?.cancel({ kind: 'user' })
      this.changed(next)
    })
  }
}
export default NativeReviewController
