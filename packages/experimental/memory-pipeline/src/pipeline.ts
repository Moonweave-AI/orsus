/**
 * Orsus Memory service for scoped observation writes, time-aware reads, feedback, and deletion.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/pipeline
 */

import { randomUUID } from 'node:crypto'
import { applicabilityQualifierNames, EmbeddedMemoryError } from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  composeContextPack,
  ContextPackCitationBinding,
  verifyAnswerCitations,
  type BuildContextPackRequest,
  type VerifyAnswerCitationsInput,
} from './compose.ts'
import { resolvePipelineConfig } from './config.ts'
import { MemoryPipelineError } from './errors.ts'
import { planReaderFeedback } from './feedback.ts'
import {
  createAgentHandoffArtifact,
  matchExecutableProcedures,
  negotiateMultiAgentSlotProposal,
  registerProceduralSkill,
  transitionProcedureValidationStatus,
  type RegisterProcedureInput,
  type SlotConflictNegotiationResult,
} from './multi-agent.ts'
import { createModelGate, gateModelPort, type ModelRequestGate } from './model-budget.ts'
import type { CompleteMemoryStoragePort, MemoryMathPort, MemoryModelPort } from './ports.ts'
import { recallMemory, type MemorySearchRequest, type RecallExecutionOptions } from './recall.ts'
import { projectSourceScenes, ReflectionScan, reflectScope, toMentalModelProjection, type ProjectSourceScenesInput, type ReflectScopeInput } from './consolidate.ts'
import {
  retryRejectedPieces,
  flushSessionMemCells,
  flushSessionsMemCells,
  ingestObservation,
  ingestObservationBatch,
  type NativeSourceCommit,
  proposeStructuredFacts,
  retainCheckpointCovers,
  RetainSessionBuffer,
} from './retain.ts'
import { processNextRetainJob } from './retain-worker.ts'
import { getSourceEmbeddingIdentity } from './source-embeddings.ts'
import { selectEmbeddingSpace } from './embedding-selection.ts'
import {
  executeForgetWithClosure,
  runSafeArchivalSweep,
  selectBudgetedReplayCandidates,
  type ReplayScheduleInputItem,
} from './stages/stage8-lifecycle.ts'
import { MemoryTelemetry, type TelemetrySnapshot } from './telemetry.ts'
import type {
  AgentHandoffArtifact,
  AnswerVerificationResult,
  BatchIngestReceipt,
  BatchIngestRequest,
  ConsolidationResult,
  ContextPack,
  DeletionReceipt,
  DeletionRequest,
  EpisodeRecord,
  FactVersionRecord,
  FeedbackEvent,
  FlushSessionResult,
  GraphProjectionResult,
  HealthReadinessReport,
  IngestObservationRequest,
  IngestReceipt,
  MemoryJobRecord,
  MentalModelKind,
  MentalModelRecord,
  ObservationRecord,
  PipelineConfig,
  PrincipalContext,
  ProceduralMemoryRecord,
  ProcedureValidationStatus,
  ProposedKnowledgeAction,
  PropositionPolarity,
  QualifiedNamespace,
  ReflectScopeResult,
  RetrievalResult,
  SourceRef,
  WorkingState,
} from './types.ts'
import { authorizeNamespace, codePointLength, compareStringsDeterministic, sha256Hex } from './utils.ts'

/** Options for constructing a {@link MemoryPipeline} instance. */
export interface MemoryPipelineOptions {
  readonly storage: CompleteMemoryStoragePort
  readonly models: MemoryModelPort
  readonly math: MemoryMathPort
  readonly config?: PipelineConfig | Readonly<Record<string, unknown>> | undefined
  readonly telemetry?: MemoryTelemetry | undefined
  readonly now?: () => Date
  /** Speaker id under which the local owner writes in chats; undefined when no single owner is known. */
  readonly localOwnerSpeaker?: ((namespace: QualifiedNamespace) => string | undefined) | undefined
  /** Hourly model allowance shared with other pipelines; omitted for one of this pipeline's own. */
  readonly modelGate?: ModelRequestGate | undefined
}

/** Explicit correction request payload for `POST /v1/memories:correct`. */
export interface CorrectMemoryRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly target_fact_id: string
  readonly expected_revision?: number | undefined
  readonly corrected_statement: string
  readonly corrected_value?: unknown
  readonly corrected_polarity?: PropositionPolarity | undefined
  readonly valid_from?: string | null | undefined
  readonly change_type?: 'supersedes' | 'corrects' | undefined
  readonly source_observation_ids: readonly string[]
  readonly reason: string
}

/**
 * Coordinates durable memory reads, writes, and deletion for the HTTP API and Cordis services.
 */
export class MemoryPipeline {
  /** Durable storage port (embedded SQLite, PostgreSQL 17, or in-memory test store). */
  readonly storage: CompleteMemoryStoragePort
  /** Model runtime port for LLM JSON calls, embeddings, and cross-encoder reranking. */
  readonly models: MemoryModelPort
  /** Verified mathematical primitives port bound to `memory-math`. */
  readonly math: MemoryMathPort
  /** Instance-scoped OpenTelemetry-compatible tracer and cardinality-safe metrics registry. */
  readonly telemetry: MemoryTelemetry
  readonly #deps: {
    readonly storage: CompleteMemoryStoragePort
    readonly models: MemoryModelPort
    readonly modelBlockedForMs: () => number
    readonly math: MemoryMathPort
    config: PipelineConfig
    readonly telemetry: MemoryTelemetry
    readonly now: () => Date
    readonly localOwnerSpeaker: ((namespace: QualifiedNamespace) => string | undefined) | undefined
    readonly buffer: RetainSessionBuffer
    readonly reflectionScan: ReflectionScan
    readonly citationBinding: ContextPackCitationBinding
  }
  readonly #gate: ModelRequestGate

  /** Validated operational configuration. */
  get config(): PipelineConfig {
    return this.#deps.config
  }

  /**
   * Create a {@link MemoryPipeline} instance with validated operational config and ports.
   * @param options - storage, models, math kernel, optional config overrides, telemetry, and clock.
   */
  constructor(options: MemoryPipelineOptions) {
    const resolvedConfig = resolvePipelineConfig(options.config)
    this.storage = options.storage
    this.models = options.models
    this.math = options.math
    const now = options.now ?? (() => new Date())
    this.telemetry = options.telemetry ?? new MemoryTelemetry({ now: () => now().getTime() })
    const gate = options.modelGate ?? createModelGate(resolvedConfig, () => now().getTime())
    this.#gate = gate
    this.#deps = {
      storage: this.storage,
      models: gateModelPort(this.models, gate),
      modelBlockedForMs: () => gate.blockedForMs(),
      math: this.math,
      config: resolvedConfig,
      telemetry: this.telemetry,
      now,
      localOwnerSpeaker: options.localOwnerSpeaker,
      buffer: new RetainSessionBuffer(resolvedConfig.retain.session_hint_capacity),
      reflectionScan: new ReflectionScan(),
      citationBinding: new ContextPackCitationBinding(),
    }
  }

  /**
   * Replace the live validated operational configuration without restarting storage.
   * @param next - validated {@link PipelineConfig}.
   */
  updateConfig(next: PipelineConfig): void {
    this.#deps.config = next
  }

  /**
   * Run work a person asked for and is waiting on: the hourly model limit does not stop it.
   * @param work - the requested pipeline operation.
   * @returns what `work` returns.
   */
  forPerson<T>(work: () => Promise<T>): Promise<T> {
    return this.#gate.forPerson(work)
  }

  /**
   * Apply the person's own hourly request limit.
   * @param requestsPerHour - zero removes the limit; undefined returns to the configured one.
   */
  chooseModelLimit(requestsPerHour: number | undefined): void {
    this.#gate.choose(requestsPerHour)
  }

  /**
   * Tell how long the hourly limit holds back background requests.
   * @returns milliseconds until another one is admitted; zero when it is now.
   */
  modelBlockedForMs(): number {
    return this.#gate.blockedForMs()
  }

  /**
   * Read what memory asked its models for in the last sixty minutes.
   * @returns requests and tokens, with the limits in force.
   */
  modelUsage(): ReturnType<ModelRequestGate['usage']> {
    return this.#gate.usage()
  }

  /**
   * Primitive 1 (`Retain`): Commit an observation and its durable projection triggers.
   * A direct remember or correct instruction also attempts ordered convergence.
   * @param principal - server-authenticated principal.
   * @param request - observation ingestion payload.
   * @param nativeSource - Host-only source identity and withdrawal checks.
   * @returns durable {@link IngestReceipt}.
   */
  async ingest(principal: PrincipalContext, request: IngestObservationRequest, nativeSource?: NativeSourceCommit): Promise<IngestReceipt> {
    return ingestObservation(this.#deps, principal, request, nativeSource)
  }

  /**
   * Primitive 1 (`Retain`): Ingest an ordered batch with per-item statuses (`POST /v1/observations:batch`).
   * @param principal - server-authenticated principal.
   * @param batch - batch ingestion payload.
   * @returns per-item ingestion summary and namespace watermarks.
   */
  async ingestBatch(principal: PrincipalContext, batch: BatchIngestRequest): Promise<BatchIngestReceipt> {
    return ingestObservationBatch(this.#deps, principal, batch)
  }

  /**
   * Advance one durable source projection job for an authorized maintenance service.
   * @param principal - Current trusted service principal with explicit scope grants.
   * @param workerId - Identity holding the durable job lease.
   * @param options - Restrict a maintenance sweep to one independent projection.
   * @returns Whether a scheduled source projection step was claimed.
   */
  async processNextRetainJob(
    principal: PrincipalContext,
    workerId: string,
    options: { readonly jobType?: 'segment' | 'encode' } = {},
  ): Promise<boolean> {
    return processNextRetainJob(this.#deps, principal, workerId, {
      jobType: options.jobType,
      projectScenes: input => this.projectSourceScenes(principal, input),
    })
  }

  /**
   * Organise again the intervals whose derivation was given up.
   * @param principal - maintenance service with read and write grants for the scopes to retry.
   * @returns how many intervals were organised or rejected again, and why the sweep stopped early.
   */
  async retryRejectedPieces(principal: PrincipalContext): ReturnType<typeof retryRejectedPieces> {
    return retryRejectedPieces(this.#deps, principal)
  }

  /**
   * Count what keeps accepted messages from being organised, across the tenant.
   * @param tenantId - authenticated tenant.
   * @returns the intervals waiting for a retry, counted up to one retry sweep, and the wait the hourly model limit imposes.
   */
  async organisingBacklog(tenantId: string): Promise<{ readonly rejectedPieces: number; readonly modelBlockedForMs: number }> {
    const pieces = await this.storage.listRejectedPieces?.(tenantId, this.config.maintenance.max_replay_jobs_per_run)
    return { rejectedPieces: pieces?.length ?? 0, modelBlockedForMs: this.#deps.modelBlockedForMs() }
  }

  /**
   * Advance ready authoring and scene jobs for one authorized session using the background worker.
   * @param principal - maintenance service with read and write grants for the exact session scope.
   * @param input - session and its owning namespace.
   * @returns Number of leases handled and whether no additional work was ready within this sweep.
   */
  async drainSessionDerivations(
    principal: PrincipalContext,
    input: { readonly namespace: QualifiedNamespace; readonly session_id: string },
  ): Promise<{ readonly processed: number; readonly ready_queue_empty: boolean }> {
    authorizeNamespace(principal, input.namespace, 'read')
    authorizeNamespace(principal, input.namespace, 'write')
    const workerId = randomUUID()
    const scoped = { ...principal, allowed_namespaces: [input.namespace], writable_namespaces: [input.namespace] }
    const limit = this.config.maintenance.max_replay_jobs_per_run
    for (let processed = 0; processed < limit; processed += 1) {
      if (!(await processNextRetainJob(this.#deps, scoped, workerId, {
        jobType: 'segment', sessionId: input.session_id,
        projectScenes: source => this.projectSourceScenes(scoped, source),
      }))) return { processed, ready_queue_empty: true }
    }
    return { processed: limit, ready_queue_empty: false }
  }

  /**
   * Ensure one durable reindex for the selected document encoder and live scope generation.
   * @param principal - Trusted maintenance service with read and write grants.
   * @param namespace - Exact authorized namespace whose source spans may be indexed.
   * @returns The existing or newly queued reindex, or null when no source encoder is configured.
   */
  async scheduleSourceEncodingReindex(principal: PrincipalContext, namespace: QualifiedNamespace): Promise<MemoryJobRecord | null> {
    if (principal.actor_type !== 'service') {
      throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Source reindexing requires a maintenance service grant.' })
    }
    authorizeNamespace(principal, namespace, 'read')
    const { tenant_id } = authorizeNamespace(principal, namespace, 'write')
    const identity = getSourceEmbeddingIdentity(await selectEmbeddingSpace(this.#deps.models, this.config))
    if (identity === undefined) return null
    const { acl_version, deletion_epoch } = await this.storage.getScopeState(tenant_id, namespace)
    const generation = sha256Hex(JSON.stringify([
      namespace, acl_version, deletion_epoch, identity.embedding_space_id, identity.model_fingerprint,
    ]))
    return this.storage.enqueueJob({
      tenant_id,
      job_type: 'encode',
      idempotency_key: `source-reindex:${generation}`,
      payload: { projection: 'retain.v8', stage: 'source_dense_scope', namespace, acl_version, deletion_epoch, ...identity },
      status: 'pending',
    })
  }

  /**
   * Advance available canonical source encoding jobs in one scope within the maintenance step limit.
   * @param principal - Trusted maintenance service with read and write access to the namespace.
   * @param namespace - Exact namespace whose source encoding jobs may be leased.
   * @returns Claimed steps and whether the available queue ended within this invocation.
   */
  async drainSourceEncoding(principal: PrincipalContext, namespace: QualifiedNamespace): Promise<{
    readonly steps: number
    readonly idle: boolean
  }> {
    if (principal.actor_type !== 'service') {
      throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Source encoding requires a maintenance service grant.' })
    }
    authorizeNamespace(principal, namespace, 'read')
    authorizeNamespace(principal, namespace, 'write')
    const scoped = { ...principal, allowed_namespaces: [namespace], writable_namespaces: [namespace] }
    const limit = this.config.maintenance.max_replay_jobs_per_run
    const concurrency = Math.min(4, Math.max(1, this.config.retain.max_parallel_windows), limit)
    let claimed = 0
    let exhausted = false
    const runWorker = async (): Promise<void> => {
      const worker = randomUUID()
      for (;;) {
        if (exhausted || claimed >= limit) return
        claimed += 1
        const didWork = await processNextRetainJob(this.#deps, scoped, worker, { jobType: 'encode' })
        if (!didWork) {
          claimed -= 1
          exhausted = true
          return
        }
      }
    }
    const workers: Promise<void>[] = []
    for (let i = 0; i < concurrency; i += 1) workers.push(runWorker())
    await Promise.all(workers)
    return { steps: claimed, idle: exhausted }
  }

  /**
   * Primitive 1 (`Retain`): Flush all pending contiguous observations for a session into MemCells
   * and execute batched structured LLM `retain_window` extraction + conflict reconciliation.
   * @param principal - server-authenticated principal.
   * @param input - target namespace, session_id, and optional tenant_id.
   * @returns committed MemCells, reconciled facts, invalidated IDs, and edge counts.
   */
  async flushSession(
    principal: PrincipalContext,
    input: {
      readonly tenant_id?: string | undefined
      readonly namespace: QualifiedNamespace
      readonly session_id: string
    },
  ): Promise<FlushSessionResult> {
    return flushSessionMemCells(this.#deps, principal, input)
  }

  /**
   * List namespaces that have observed conversational turns for a Session within this process.
   * @param tenantId - owning tenant identifier.
   * @param sessionId - session identifier to inspect.
   * @returns namespaces observed for that Session.
   */
  listObservedNamespacesForSession(tenantId: string, sessionId: string): readonly QualifiedNamespace[] {
    return this.#deps.buffer.listObservedNamespacesForSession(tenantId, sessionId)
  }

  /**
   * Primitive 1 (`Retain`): Flush multiple ordered sessions within one namespace using
   * cross-session parallel Phase 1 Map extraction and strict causal sequential Phase 2 Reduce.
   * @param principal - server-authenticated principal.
   * @param input - target namespace, ordered `session_ids`, and optional `tenant_id`.
   * @returns per-session flush results in causal order.
   */
  async flushSessions(
    principal: PrincipalContext,
    input: {
      readonly tenant_id?: string | undefined
      readonly namespace: QualifiedNamespace
      readonly session_ids: readonly string[]
    },
  ): Promise<readonly FlushSessionResult[]> {
    return flushSessionsMemCells(this.#deps, principal, input)
  }

  /**
   * Primitive 2 (`Reflect`): Synthesize or refresh evolving `scope_profile` and recurring `entity:*`
   * Mental Models grounded strictly in active facts, MemCells, and observations (`POST /v1/reflect`).
   * @param principal - server-authenticated principal.
   * @param input - target namespace and optional `force` override.
   * @returns updated Mental Models, optional skip reason, and audited model run IDs.
   */
  async reflect(principal: PrincipalContext, input: ReflectScopeInput): Promise<ReflectScopeResult> {
    // A background consolidation of the same scope would otherwise write the same summaries at the same time.
    if (input.force === true) await this.#deps.reflectionScan.waitForScope(input.tenant_id ?? principal.tenant_id, input.namespace)
    return reflectScope(this.#deps, principal, input)
  }

  /**
   * Await all active asynchronous Phase 3 consolidation tasks scheduled by `flushSession`.
   * @returns Resolves once every in-flight background consolidation coroutine has settled.
   */
  async waitForConsolidation(): Promise<void> {
    await this.#deps.reflectionScan.waitForAll()
  }

  /**
   * Project semantic scene memberships from one committed source.
   * @param principal - authenticated source actor with write access.
   * @param input - the exact source identity and the job's scope and ACL fence.
   * @returns once the incremental source projection settles.
   */
  async projectSourceScenes(principal: PrincipalContext, input: ProjectSourceScenesInput): Promise<void> {
    return projectSourceScenes(this.#deps, principal, input)
  }

  /**
   * List active consolidated Mental Models in authorized scopes (`GET /v1/mental-models`).
   * @param principal - server-authenticated principal.
   * @param input - target namespace(s), optional kind/key filter, and limit.
   * @returns active non-tombstoned Mental Models.
   */
  async listMentalModels(
    principal: PrincipalContext,
    input: {
      readonly tenant_id?: string | undefined
      readonly namespace: QualifiedNamespace
      readonly additional_namespaces?: readonly QualifiedNamespace[] | undefined
      readonly model_kind?: MentalModelKind | undefined
      readonly model_key?: string | undefined
      readonly limit?: number | undefined
    },
  ): Promise<readonly MentalModelRecord[]> {
    const primary = authorizeNamespace(principal, input.namespace, 'read', input.tenant_id)
    const namespaces: QualifiedNamespace[] = [primary.namespace]
    for (const extra of input.additional_namespaces ?? []) {
      const s = authorizeNamespace(principal, extra, 'read', input.tenant_id)
      if (!namespaces.includes(s.namespace)) namespaces.push(s.namespace)
    }
    const [legacyModels, consolidationGraphs] = await Promise.all([
      this.storage.listMentalModels({
        tenant_id: primary.tenant_id,
        namespaces,
        model_kind: input.model_kind,
        model_key: input.model_key,
        limit: input.limit,
      }),
      Promise.all(
        namespaces.map(ns => this.storage.listActiveGraphForConsolidation(primary.tenant_id, ns)),
      ),
    ])
    const mergedById = new Map<string, MentalModelRecord>()
    for (const model of legacyModels) {
      mergedById.set(model.model_id, model)
    }
    for (const graph of consolidationGraphs) {
      for (const syn of graph.existing_syntheses) {
        const projected = toMentalModelProjection(syn)
        if (input.model_kind !== undefined && projected.model_kind !== input.model_kind) continue
        if (input.model_key !== undefined && projected.model_key !== input.model_key) continue
        if (!mergedById.has(projected.model_id)) {
          mergedById.set(projected.model_id, projected)
        }
      }
    }
    const ordered = [...mergedById.values()].sort(
      (a, b) => compareStringsDeterministic(b.updated_at, a.updated_at) || compareStringsDeterministic(a.model_id, b.model_id),
    )
    return input.limit === undefined ? ordered : ordered.slice(0, Math.max(0, input.limit))
  }

  /**
   * Read current Working State for read-your-writes access.
   * @param principal - server-authenticated principal.
   * @param namespace - target qualified namespace.
   * @param sessionId - session identifier.
   * @returns current Working State or null before first observation.
   */
  async getWorkingState(
    principal: PrincipalContext,
    namespace: QualifiedNamespace,
    sessionId: string,
  ): Promise<WorkingState | null> {
    const scope = authorizeNamespace(principal, namespace, 'read')
    return this.storage.getWorkingState(scope.tenant_id, scope.namespace, sessionId)
  }

  /**
   * Validate and commit structured fact proposals transactionally (`POST /v1/facts:propose`).
   * @param principal - server-authenticated principal.
   * @param request - target namespace and proposed knowledge actions.
   * @returns committed bitemporal facts.
   */
  async proposeFacts(
    principal: PrincipalContext,
    request: {
      readonly tenant_id?: string | undefined
      readonly namespace: QualifiedNamespace
      readonly actions: readonly ProposedKnowledgeAction[]
    },
  ): Promise<ConsolidationResult> {
    return proposeStructuredFacts(this.#deps, principal, request)
  }

  /**
   * Run explicit factual correction (`POST /v1/memories:correct`), closing the old row's bitemporal
   * intervals using the caller’s change type. Corrections default to retracting the prior assertion.
   * @param principal - server-authenticated principal.
   * @param request - target fact ID, corrected content, and supporting raw observation IDs.
   * @returns consolidation result containing the corrected bitemporal fact version.
   */
  async correctMemory(principal: PrincipalContext, request: CorrectMemoryRequest): Promise<ConsolidationResult> {
    const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
    const nowIso = this.#deps.now().toISOString()
    const existing = await this.storage.listFacts({
      tenant_id: scope.tenant_id,
      namespaces: [scope.namespace],
      fact_id: request.target_fact_id,
      include_superseded: false,
      limit: 1,
    })
    const current = existing.find(f => f.recorded_to === null)
    if (current === undefined) {
      throw new MemoryPipelineError({
        code: 'NOT_FOUND',
        message: `Active fact "${request.target_fact_id}" not found in namespace "${scope.namespace}"`,
      })
    }
    if (request.expected_revision !== undefined && current.revision !== request.expected_revision) {
      throw new MemoryPipelineError({
        code: 'VERSION_CONFLICT',
        message: `Expected revision ${String(request.expected_revision)}, but current revision is ${String(current.revision)}`,
        details: { expected_revision: request.expected_revision, current_revision: current.revision },
      })
    }
    const obsList = await this.storage.getObservationsByIds(scope.tenant_id, request.source_observation_ids)
    if (obsList.length === 0 || obsList.length !== new Set(request.source_observation_ids).size
      || obsList.some(obs => obs.namespace !== scope.namespace)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Correction requires every cited observation to be available in this namespace',
      })
    }
    const sourceRefs: SourceRef[] = obsList.map(obs => ({
      observation_id: obs.observation_id,
      start: 0,
      end: obs.content === null ? 0 : codePointLength(obs.content),
      source_content_hash: obs.content_sha256,
      original_source_id: obs.original_source_id,
      evidence_family_id: obs.evidence_family_id,
    }))

    const effectiveValidFrom = request.valid_from ?? nowIso
    const changeType = request.change_type ?? 'corrects'
    const action: ProposedKnowledgeAction = {
      kind: 'update',
      target_fact_id: current.fact_id,
      expected_target_revision: current.revision,
      proposition: {
        subject_id: current.subject_id,
        predicate: current.predicate,
        value: request.corrected_value ?? request.corrected_statement,
        statement: request.corrected_statement,
        polarity: request.corrected_polarity ?? current.polarity,
        modality: current.modality,
        qualifiers: current.qualifiers,
        category: current.category,
        cardinality: current.cardinality,
        epistemic_kind: obsList.some(o => o.source_kind === 'tool_result') ? 'observed_fact' : 'reported_fact',
      },
      ...(current.cardinality === 'single'
        ? { applicability_qualifiers: applicabilityQualifierNames(current.qualifiers) } : {}),
      relation_to_prior: changeType === 'supersedes' ? 'temporally_supersedes' : 'contradicts',
      valid_from: effectiveValidFrom,
      valid_to: null,
      time_precision: current.time_precision,
      time_basis: current.time_basis,
      source_refs: sourceRefs,
      reason_code: changeType === 'supersedes' ? 'state_change' : 'correction',
      change_type: changeType,
      brief_justification: request.reason,
      uncertainty: 'low',
      mandatory_constraint: current.mandatory_constraint,
    }
    const res = await this.proposeFacts(principal, { namespace: scope.namespace, actions: [action] })
    if (current.source_memcell_id != null) {
      await this.storage.markMemCellsSupersededByFact({
        tenant_id: scope.tenant_id,
        namespace: scope.namespace,
        memcell_ids: [current.source_memcell_id],
        superseded_fact_id: current.fact_id,
      })
    }
    await this.storage.markMentalModelsDirtyForSources({
      tenant_id: scope.tenant_id,
      namespace: scope.namespace,
      fact_ids: [current.fact_id],
      observation_ids: request.source_observation_ids,
    })
    return res
  }

  /**
   * Discover authorized sources or requested fact versions at the supplied valid and recorded times.
   * @param principal - server-authenticated principal.
   * @param request - search query, filters and resource limits.
   * @param options - optional caller reference time and admission policy.
   * @returns ranked candidates, optional fact update chains, actual retrieval costs and watermarks.
   */
  async search(
    principal: PrincipalContext, request: MemorySearchRequest, options?: RecallExecutionOptions,
  ): Promise<RetrievalResult> {
    return recallMemory(this.#deps, principal, request, options)
  }

  /**
   * Record feedback against a Context Pack whose receipt and items are visible to the caller.
   * @param principal - Server-authenticated caller with read and write access to the feedback namespace.
   * @param event - Assessment of versions retrieved or presented in the named Context Pack.
   * @returns Whether the scoped feedback revision had already been committed.
   */
  async recordFeedback(principal: PrincipalContext, event: FeedbackEvent): Promise<boolean> {
    const scope = authorizeNamespace(principal, event.namespace, 'write', event.tenant_id)
    authorizeNamespace(principal, event.namespace, 'read')
    const receipt = await this.storage.getExposureReceipt({
      tenant_id: scope.tenant_id,
      query_id: event.query_id,
      context_pack_id: event.context_pack_id,
      namespaces: principal.allowed_namespaces,
      reader: { principal_id: principal.principal_id, actor_type: principal.actor_type, namespace: scope.namespace },
    })
    if (receipt === null) {
      throw new MemoryPipelineError({
        code: 'NOT_FOUND',
        message: 'Context Pack is unavailable for feedback in this namespace. Build a new Context Pack.',
      })
    }
    const retrieved = new Set(receipt.retrieved_ids)
    if (receipt.reader_presented_ids === undefined && (event.items.length > 0 || event.factual_correction !== undefined)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Feedback about displayed evidence requires a Context Pack with a recorded reader presentation',
      })
    }
    const presented = new Set(receipt.reader_presented_ids)
    for (const [index, item] of event.items.entries()) {
      if (!retrieved.has(item.memory_version_id) || item.presented !== presented.has(item.memory_version_id)
        || (item.utilized === true && !item.presented)) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: 'Feedback items must match the Context Pack’s retrieved and presented versions',
          details: { field: `items[${index}]` },
        })
      }
    }
    const correction = event.factual_correction
    if (correction !== undefined) {
      const sources = new Set(correction.source_observation_ids)
      const observations = await this.storage.getObservationsByIds(scope.tenant_id, [...sources])
      const targetPrefix = `F:${correction.target_fact_id}:v`
      const targetWasPresented = [...presented].some(version =>
        version.startsWith(targetPrefix) && /^\d+$/u.test(version.slice(targetPrefix.length)))
      if (!targetWasPresented || sources.size === 0 || observations.length !== sources.size
        || observations.some(observation => observation.namespace !== scope.namespace)) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: 'Factual feedback requires a presented fact and source observations from the feedback namespace',
          details: { field: 'factual_correction' },
        })
      }
    }
    try {
      const effects = await planReaderFeedback(this.storage, principal, receipt, event, this.#deps.now().toISOString())
      return await this.storage.recordFeedbackEvent({ ...event, tenant_id: scope.tenant_id, namespace: scope.namespace }, effects)
    } catch (error: unknown) {
      if (error instanceof EmbeddedMemoryError && error.code === 'VERSION_CONFLICT') {
        throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: error.message, cause: error })
      }
      throw error
    }
  }

  /**
   * Render budgeted evidence and record the versions authorized at presentation.
   * @param principal - server-authenticated principal.
   * @param request - retrieval result and reader token budget.
   * @returns budgeted {@link ContextPack} with clean untrusted prompt section and exposure receipt.
   */
  async buildContext(principal: PrincipalContext, request: BuildContextPackRequest): Promise<ContextPack> {
    return composeContextPack(this.#deps, principal, request)
  }

  /**
   * Verify answer claims using the configured judge and a live Context Pack issued to this reader by this instance.
   * @param principal - server-authenticated principal.
   * @param input - target namespace, Context Pack, and claims with cited refs.
   * @returns per-claim and overall verification verdict.
   */
  async verifyAnswer(
    principal: PrincipalContext,
    input: VerifyAnswerCitationsInput,
  ): Promise<AnswerVerificationResult> {
    return verifyAnswerCitations(this.#deps, principal, input)
  }

  /**
   * Schedule budgeted maintenance replay tasks.
   * @param items - candidate maintenance tasks with priority components and token estimates.
   * @returns budgeted selection and overflow counts.
   */
  scheduleReplay(items: readonly ReplayScheduleInputItem[]): ReturnType<typeof selectBudgetedReplayCandidates> {
    return selectBudgetedReplayCandidates(items, this.math, this.config.maintenance)
  }

  /**
   * Run safe archival sweep preserving mandatory constraints and sole evidence.
   * @param principal - server-authenticated principal.
   * @param namespace - target namespace to sweep.
   * @returns per-candidate archival decisions and archived memory IDs.
   */
  async archiveColdMemories(
    principal: PrincipalContext,
    namespace: QualifiedNamespace,
  ): Promise<ReturnType<typeof runSafeArchivalSweep>> {
    return runSafeArchivalSweep(this.#deps, principal, namespace)
  }

  /**
   * Execute recursive deletion closure `D_closure` (`POST /v1/memories:forget`), purging observations,
   * MemCells, Mental Models, facts, edges, vectors, BM25, and caches.
   * @param principal - server-authenticated principal with delete authorization.
   * @param request - deletion target IDs or namespace forget request.
   * @returns deletion completion receipt with closure and retention notices.
   */
  async forget(principal: PrincipalContext, request: DeletionRequest): Promise<DeletionReceipt> {
    const receipt = await executeForgetWithClosure(
      this.#deps,
      principal,
      request,
    )
    this.#deps.buffer.invalidateScope(principal.tenant_id, request.namespace, request.delete_entire_namespace === true)
    if (request.delete_entire_namespace === true) {
      this.#deps.reflectionScan.clearScope(principal.tenant_id, request.namespace)
    }
    return receipt
  }

  /**
   * Read bitemporal history and raw sources for a memory (`GET /v1/memories/{id}/history`).
   * @param principal - server-authenticated principal.
   * @param namespace - target qualified namespace.
   * @param memoryId - fact, episode, or procedure identifier.
   * @param asOfUtc - optional bitemporal snapshot timestamp in UTC.
   * @returns memory object versions and linked raw source observations.
   */
  async getMemoryHistory(
    principal: PrincipalContext,
    namespace: QualifiedNamespace,
    memoryId: string,
    asOfUtc?: string,
  ): Promise<{
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
    readonly source_observations: readonly ObservationRecord[]
  }> {
    const scope = authorizeNamespace(principal, namespace, 'read')
    const history = await this.storage.getMemoryHistory(scope.tenant_id, [scope.namespace], memoryId, asOfUtc)
    if (history === null) {
      throw new MemoryPipelineError({
        code: 'NOT_FOUND',
        message: `Memory "${memoryId}" not found or inaccessible`,
      })
    }
    return history
  }

  /**
   * Read one durable job state (`GET /v1/jobs/{id}`).
   * @param principal - server-authenticated principal.
   * @param jobId - durable job identifier.
   * @returns durable background job record in a readable namespace.
   * @throws {MemoryPipelineError} `NOT_FOUND` for unknown or inaccessible jobs.
   */
  async getJob(principal: PrincipalContext, jobId: string): Promise<MemoryJobRecord> {
    const job = await this.storage.getJob({
      tenant_id: principal.tenant_id,
      job_id: jobId,
      namespaces: principal.allowed_namespaces,
    })
    if (job === null) {
      throw new MemoryPipelineError({
        code: 'NOT_FOUND',
        message: `Job "${jobId}" not found`,
      })
    }
    return job
  }

  /**
   * Query bounded authorized graph projection (`GET /v1/graph`).
   * @param principal - server-authenticated principal.
   * @param input - target namespace, optional center node, hop depth, and node limit.
   * @returns bounded graph projection of authorized nodes and edges.
   */
  async getGraph(
    principal: PrincipalContext,
    input: {
      readonly namespace: QualifiedNamespace
      readonly center_id?: string | null | undefined
      readonly max_hops?: number | undefined
      readonly max_nodes?: number | undefined
    },
  ): Promise<GraphProjectionResult> {
    const scope = authorizeNamespace(principal, input.namespace, 'read')
    const maxHops = Math.min(input.max_hops ?? this.config.recall.graph_max_hops, this.config.recall.graph_max_hops)
    const maxNodes = Math.min(input.max_nodes ?? this.config.recall.graph_max_nodes, this.config.recall.graph_max_nodes)
    if (![maxHops, maxNodes].every(limit => Number.isSafeInteger(limit) && limit > 0)) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Graph limits must be positive integers' })
    }
    return this.storage.getGraphProjection({
      tenant_id: scope.tenant_id,
      namespace: scope.namespace,
      center_id: input.center_id ?? null,
      max_hops: maxHops,
      max_nodes: maxNodes,
    })
  }

  /**
   * Manually retry one failed or cancelled durable job on the shared `jobs` queue.
   * @param principal - server-authenticated principal.
   * @param jobId - durable job identifier.
   * @returns updated durable job record in `pending` status.
   */
  async retryJob(principal: PrincipalContext, jobId: string): Promise<MemoryJobRecord> {
    const existing = await this.storage.getJob({
      tenant_id: principal.tenant_id,
      job_id: jobId,
      namespaces: principal.allowed_namespaces,
    })
    if (existing?.job_type === 'segment' && existing.status === 'cancelled') {
      const rawNamespace = existing.payload['namespace']
      const namespace = principal.allowed_namespaces.find(ns => ns === rawNamespace)
      const sessionId = existing.payload['session_id']
      const targetSeq = existing.payload['target_seq']
      if (namespace !== undefined && typeof sessionId === 'string' && typeof targetSeq === 'number' && Number.isSafeInteger(targetSeq)) {
        const checkpoint = await this.storage.getRetainCheckpoint(principal.tenant_id, namespace, sessionId)
        if (retainCheckpointCovers(checkpoint, targetSeq)
          && !(await this.storage.hasRetainSourceReceiptForSequence(
            principal.tenant_id,
            namespace,
            sessionId,
            targetSeq,
          ))) {
          throw new MemoryPipelineError({
            code: 'VERSION_CONFLICT',
            message: `Cannot retry cancelled Retain job "${jobId}": sequence ${String(targetSeq)} was already skipped by the session checkpoint`,
          })
        }
      }
    }
    return this.transitionJob(principal, jobId, 'retry')
  }

  /**
   * Manually cancel one pending, retrying, or running durable job on the shared `jobs` queue.
   * @param principal - server-authenticated principal.
   * @param jobId - durable job identifier.
   * @returns updated durable job record in `cancelled` status.
   */
  async cancelJob(principal: PrincipalContext, jobId: string): Promise<MemoryJobRecord> {
    return this.transitionJob(principal, jobId, 'cancel')
  }

  private async transitionJob(
    principal: PrincipalContext,
    jobId: string,
    action: 'retry' | 'cancel',
  ): Promise<MemoryJobRecord> {
    if (this.storage.transitionJobStatus === undefined) {
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Manual job transitions are not supported by the active storage adapter',
      })
    }
    const job = await this.storage.transitionJobStatus({
      tenant_id: principal.tenant_id,
      job_id: jobId,
      namespaces: principal.allowed_namespaces,
      action,
      now_iso: this.#deps.now().toISOString(),
    })
    if (job === null) {
      throw new MemoryPipelineError({
        code: 'NOT_FOUND',
        message: `Job "${jobId}" not found`,
      })
    }
    return job
  }

  /**
   * Report DB, model, and index readiness without exposing internal credentials (`GET /v1/health/ready`).
   * Pass `principal` to include authorized unfinished derivation job counts without leaking cross-tenant state.
   * @param principal - optional authenticated principal scoping `pending_derivation_jobs`.
   * @returns structured component readiness report.
   */
  async checkHealth(principal?: PrincipalContext): Promise<
    HealthReadinessReport & { readonly components: { readonly models: { readonly code: 'OK' | 'MODEL_UNAVAILABLE' } } }
  > {
    const [dbHealth, modelHealth, pendingJobs] = await Promise.all([
      this.storage.checkHealth().catch((err: unknown) => ({
        ready: false,
        index_ready: false,
        detail: err instanceof Error ? err.message : 'database_unavailable',
      })),
      this.models.checkHealth().catch((err: unknown) => ({
        ready: false,
        degraded: true,
        detail: err instanceof Error ? err.message : 'models_unavailable',
      })),
      principal !== undefined && this.storage.countPendingJobs !== undefined
        ? this.storage.countPendingJobs({
          tenant_id: principal.tenant_id,
          namespaces: principal.allowed_namespaces,
        }).catch(() => undefined)
        : Promise.resolve(undefined),
    ])
    const modelsUnavailable = !modelHealth.ready || modelHealth.degraded === true
    const status: HealthReadinessReport['status'] = !dbHealth.ready
      ? 'not_ready'
      : modelsUnavailable || !dbHealth.index_ready
        ? 'degraded'
        : 'ready'

    return {
      status,
      pipeline_version: this.config.pipeline_version,
      raw_events_retained: dbHealth.ready,
      ...(pendingJobs === undefined ? {} : { pending_derivation_jobs: pendingJobs }),
      components: {
        database: {
          ready: dbHealth.ready,
          ...('latency_ms' in dbHealth && dbHealth.latency_ms !== undefined ? { latency_ms: dbHealth.latency_ms } : {}),
          ...(dbHealth.detail === undefined ? {} : { detail: dbHealth.detail }),
        },
        models: {
          ...modelHealth,
          code: modelsUnavailable ? 'MODEL_UNAVAILABLE' : 'OK',
        },
        indexes: {
          ready: dbHealth.index_ready,
          detail: dbHealth.index_ready ? 'bm25_and_dense_ready' : 'index_degraded',
        },
      },
      checked_at: this.#deps.now().toISOString(),
    }
  }

  /**
   * Multi-Agent: create structured handoff preserving original source lineage.
   * @param principal - sending agent principal.
   * @param input - handoff task, conclusion, and traceable evidence references.
   * @returns lineage-preserving agent handoff artifact.
   */
  createHandoff(
    principal: PrincipalContext,
    input: Parameters<typeof createAgentHandoffArtifact>[1],
  ): AgentHandoffArtifact {
    return createAgentHandoffArtifact(principal, input, this.#deps.now().toISOString())
  }

  /**
   * Multi-Agent: negotiate conflicting slot proposals without LWW overwrite.
   * @param principal - proposing agent principal.
   * @param namespace - shared target namespace.
   * @param proposal - proposed knowledge action.
   * @param expectedExistingRevision - revision expected by the caller.
   * @returns slot conflict negotiation outcome.
   */
  async negotiateSlotConflict(
    principal: PrincipalContext,
    namespace: QualifiedNamespace,
    proposal: ProposedKnowledgeAction,
    expectedExistingRevision: number,
  ): Promise<SlotConflictNegotiationResult> {
    return negotiateMultiAgentSlotProposal(this.storage, principal, namespace, proposal, expectedExistingRevision)
  }

  /**
   * Multi-Agent: register a procedural skill contract.
   * @param principal - authenticated principal.
   * @param input - procedural skill specification fields.
   * @returns persisted procedural skill record.
   */
  async registerProcedure(
    principal: PrincipalContext,
    input: RegisterProcedureInput,
  ): Promise<ProceduralMemoryRecord> {
    return registerProceduralSkill(this.storage, principal, input, this.#deps.now().toISOString())
  }

  /**
   * Multi-Agent: transition procedure validation status (trusted verifier ONLY).
   * @param verifierPrincipal - authenticated trusted verifier principal.
   * @param procedure - existing procedure record.
   * @param nextStatus - target validation status.
   * @returns updated procedural skill record.
   */
  async validateProcedure(
    verifierPrincipal: PrincipalContext,
    procedure: ProceduralMemoryRecord,
    nextStatus: ProcedureValidationStatus,
  ): Promise<ProceduralMemoryRecord> {
    return transitionProcedureValidationStatus(
      this.storage,
      verifierPrincipal,
      procedure,
      nextStatus,
      this.#deps.now().toISOString(),
    )
  }

  /**
   * Multi-Agent: match procedures against current environment fingerprint & preconditions.
   * @param principal - server-authenticated principal.
   * @param input - namespace, optional goal type, environment fingerprint, preconditions, and tool versions.
   * @returns matching executable procedures and rejection diagnostics.
   */
  async findMatchingProcedures(
    principal: PrincipalContext,
    input: {
      readonly namespace: QualifiedNamespace
      readonly goal_type?: string | undefined
      readonly environment_fingerprint: string
      readonly satisfied_preconditions: ReadonlySet<string>
      readonly tool_versions: Readonly<Record<string, string>>
    },
  ): Promise<ReturnType<typeof matchExecutableProcedures>> {
    const scope = authorizeNamespace(principal, input.namespace, 'read')
    const all = await this.storage.listProcedures({
      tenant_id: scope.tenant_id,
      namespaces: [scope.namespace],
      goal_type: input.goal_type,
      include_unvalidated: true,
    })
    return matchExecutableProcedures(all, {
      environment_fingerprint: input.environment_fingerprint,
      satisfied_preconditions: input.satisfied_preconditions,
      tool_versions: input.tool_versions,
    })
  }

  /**
   * Read structured telemetry snapshot for diagnostics and tests.
   * @returns current spans, metrics, and counters snapshot.
   */
  getTelemetrySnapshot(): TelemetrySnapshot {
    return this.telemetry.snapshot()
  }
}
