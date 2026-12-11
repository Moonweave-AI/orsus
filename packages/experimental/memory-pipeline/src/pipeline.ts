/**
 * Unified Orsus Memory v3 LLM-native engine orchestrator exposing the 4 core primitives
 * (`Retain`, `Reflect`, `Recall`, `Compose`) alongside hard engineering invariants
 * (tenant/namespace ACL, bitemporal history, recursive `D_closure` deletion closure,
 * graph projections, multi-agent handoff/procedures, health readiness, and telemetry).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/pipeline
 */

import {
  composeContextPack,
  verifyAnswerCitations,
  type BuildContextPackRequest,
} from './compose.ts'
import { resolvePipelineConfig } from './config.ts'
import { MemoryPipelineError } from './errors.ts'
import {
  createAgentHandoffArtifact,
  matchExecutableProcedures,
  negotiateMultiAgentSlotProposal,
  registerProceduralSkill,
  transitionProcedureValidationStatus,
  type RegisterProcedureInput,
  type SlotConflictNegotiationResult,
} from './multi-agent.ts'
import type { MemoryMathPort, MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { recallMemory, type MemorySearchRequest } from './recall.ts'
import { reflectScope, type ReflectScopeInput } from './reflect.ts'
import {
  flushSessionMemCells,
  ingestObservation,
  ingestObservationBatch,
  proposeStructuredFacts,
  RetainSessionBuffer,
} from './retain.ts'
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
  QualifiedNamespace,
  ReflectScopeResult,
  RetrievalResult,
  SourceRef,
  WorkingState,
} from './types.ts'
import { authorizeNamespace, codePointLength } from './utils.ts'

/** Options for constructing a unified v3 {@link MemoryPipeline} instance. */
export interface MemoryPipelineOptions {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly math: MemoryMathPort
  readonly config?: PipelineConfig | Readonly<Record<string, unknown>> | undefined
  readonly telemetry?: MemoryTelemetry | undefined
  readonly now?: () => Date
}

/** Explicit correction request payload for `POST /v1/memories:correct`. */
export interface CorrectMemoryRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly target_fact_id: string
  readonly expected_revision?: number | undefined
  readonly corrected_statement: string
  readonly corrected_value?: unknown
  readonly corrected_polarity?: 'positive' | 'negative' | undefined
  readonly valid_from?: string | null | undefined
  readonly change_type?: 'supersedes' | 'corrects' | undefined
  readonly source_observation_ids: readonly string[]
  readonly reason: string
}

/**
 * Unified Orsus Memory v3 LLM-native engine facade (`Retain -> Reflect -> Recall -> Compose`)
 * consumed by the REST API server, CLI, benchmark harness, and Orsus Cordis bridge.
 */
export class MemoryPipeline {
  /** Validated unified v3 operational configuration. */
  readonly config: PipelineConfig
  /** Durable storage port (Embedded SQLite v3, PostgreSQL 17, or in-memory test store). */
  readonly storage: MemoryStoragePort
  /** Model runtime port for LLM JSON calls, embeddings, and cross-encoder reranking. */
  readonly models: MemoryModelPort
  /** Verified mathematical primitives port bound to `memory-math`. */
  readonly math: MemoryMathPort
  /** Instance-scoped OpenTelemetry-compatible tracer and cardinality-safe metrics registry. */
  readonly telemetry: MemoryTelemetry
  readonly #now: () => Date
  readonly #retainBuffer = new RetainSessionBuffer()

  /**
   * Create a unified v3 {@link MemoryPipeline} instance with validated operational config and ports.
   * @param options - storage, models, math kernel, optional config overrides, telemetry, and clock.
   */
  constructor(options: MemoryPipelineOptions) {
    this.config = resolvePipelineConfig(options.config)
    this.storage = options.storage
    this.models = options.models
    this.math = options.math
    this.telemetry = options.telemetry ?? new MemoryTelemetry({ now: () => (options.now ?? (() => new Date()))().getTime() })
    this.#now = options.now ?? (() => new Date())
  }

  /**
   * Primitive 1 (`Retain`): Ingest one observation atomically (`POST /v1/observations`),
   * buffering contiguous session turns into MemCells and auto-flushing on window target or user directive.
   * @param principal - server-authenticated principal.
   * @param request - observation ingestion payload.
   * @returns durable {@link IngestReceipt}.
   */
  async ingest(principal: PrincipalContext, request: IngestObservationRequest): Promise<IngestReceipt> {
    return ingestObservation(
      {
        storage: this.storage,
        models: this.models,
        config: this.config,
        telemetry: this.telemetry,
        buffer: this.#retainBuffer,
        now: this.#now,
      },
      principal,
      request,
    )
  }

  /**
   * Primitive 1 (`Retain`): Ingest an ordered batch with per-item statuses (`POST /v1/observations:batch`).
   * @param principal - server-authenticated principal.
   * @param batch - batch ingestion payload.
   * @returns per-item ingestion summary and namespace watermarks.
   */
  async ingestBatch(principal: PrincipalContext, batch: BatchIngestRequest): Promise<BatchIngestReceipt> {
    return ingestObservationBatch(
      {
        storage: this.storage,
        models: this.models,
        config: this.config,
        telemetry: this.telemetry,
        buffer: this.#retainBuffer,
        now: this.#now,
      },
      principal,
      batch,
    )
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
    return flushSessionMemCells(
      {
        storage: this.storage,
        models: this.models,
        config: this.config,
        telemetry: this.telemetry,
        buffer: this.#retainBuffer,
        now: this.#now,
      },
      principal,
      input,
    )
  }

  /**
   * Primitive 2 (`Reflect`): Synthesize or refresh evolving `scope_profile` and recurring `entity:*`
   * Mental Models grounded strictly in active facts, MemCells, and observations (`POST /v1/reflect`).
   * @param principal - server-authenticated principal.
   * @param input - target namespace and optional `force` override.
   * @returns updated Mental Models, optional skip reason, and audited model run IDs.
   */
  async reflect(principal: PrincipalContext, input: ReflectScopeInput): Promise<ReflectScopeResult> {
    return reflectScope(
      {
        storage: this.storage,
        models: this.models,
        config: this.config,
        telemetry: this.telemetry,
        buffer: this.#retainBuffer,
        now: this.#now,
      },
      principal,
      input,
    )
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
    if (this.storage.listMentalModels === undefined) return []
    return this.storage.listMentalModels({
      tenant_id: primary.tenant_id,
      namespaces,
      model_kind: input.model_kind,
      model_key: input.model_key,
      limit: input.limit,
    })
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
    return proposeStructuredFacts(
      { storage: this.storage, models: this.models, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      request,
    )
  }

  /**
   * Run explicit factual correction (`POST /v1/memories:correct`), closing the old row's bitemporal
   * intervals and invalidating conflicting active entity edges.
   * @param principal - server-authenticated principal.
   * @param request - target fact ID, corrected content, and supporting raw observation IDs.
   * @returns consolidation result containing the corrected bitemporal fact version.
   */
  async correctMemory(principal: PrincipalContext, request: CorrectMemoryRequest): Promise<ConsolidationResult> {
    const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
    const nowIso = this.#now().toISOString()
    const existing = await this.storage.listFacts({
      tenant_id: scope.tenant_id,
      namespaces: [scope.namespace],
      fact_id: request.target_fact_id,
      include_superseded: false,
      limit: 5,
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
    if (obsList.length === 0) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Correction requires at least one accessible supporting source observation',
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
    const inferredChangeType: 'supersedes' | 'corrects' = request.change_type
      ?? (Date.parse(effectiveValidFrom) > Date.parse(current.valid_from) ? 'supersedes' : 'corrects')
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
      relation_to_prior: inferredChangeType === 'supersedes' ? 'temporally_supersedes' : 'contradicts',
      valid_from: effectiveValidFrom,
      valid_to: null,
      time_precision: current.time_precision,
      time_basis: current.time_basis,
      source_refs: sourceRefs,
      reason_code: inferredChangeType === 'supersedes' ? 'state_change' : 'correction',
      change_type: inferredChangeType,
      brief_justification: request.reason,
      uncertainty: 'low',
      mandatory_constraint: current.mandatory_constraint,
    }
    const res = await this.proposeFacts(principal, { namespace: scope.namespace, actions: [action] })
    if (this.storage.invalidateGraphEdges !== undefined) {
      await this.storage.invalidateGraphEdges({
        tenant_id: scope.tenant_id,
        namespace: scope.namespace,
        source_id: current.subject_id,
        valid_to: effectiveValidFrom,
        now_iso: nowIso,
      })
    }
    if (this.storage.markMentalModelsDirtyForSources !== undefined) {
      await this.storage.markMentalModelsDirtyForSources({
        tenant_id: scope.tenant_id,
        namespace: scope.namespace,
        fact_ids: [current.fact_id],
        observation_ids: request.source_observation_ids,
      })
    }
    return res
  }

  /**
   * Primitive 3 (`Recall`): Execute 4-way parallel search + uniform RRF + `bge-reranker-v2-m3`
   * + un-gated MemR3 Reflective Loop (`POST /v1/memory:search`).
   * @param principal - server-authenticated principal.
   * @param request - search query, filters, and optional round cap.
   * @returns relevance-sorted candidates, genuine update chains, reflective status, and watermarks.
   */
  async search(principal: PrincipalContext, request: MemorySearchRequest): Promise<RetrievalResult> {
    return recallMemory(
      { storage: this.storage, models: this.models, math: this.math, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      request,
    )
  }

  /**
   * Primitive 4 (`Compose`): Build a relevance-ordered, noise-free Context Pack and commit the
   * mandatory Security Read Linearization Gate (`POST /v1/context:build`).
   * @param principal - server-authenticated principal.
   * @param request - retrieval result, tokenizer budget, and optional session ID.
   * @returns budgeted {@link ContextPack} with clean untrusted prompt section and exposure receipt.
   */
  async buildContext(principal: PrincipalContext, request: BuildContextPackRequest): Promise<ContextPack> {
    return composeContextPack(
      { storage: this.storage, models: this.models, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      request,
    )
  }

  /**
   * Verify answer claims and live citations against a Context Pack and authoritative store.
   * @param principal - server-authenticated principal.
   * @param input - target namespace, Context Pack, and claims with cited refs.
   * @returns per-claim and overall verification verdict.
   */
  async verifyAnswer(
    principal: PrincipalContext,
    input: {
      readonly namespace: QualifiedNamespace
      readonly context_pack: ContextPack
      readonly claims: readonly {
        readonly statement: string
        readonly cited_refs: readonly string[]
        readonly claimed_as_executed?: boolean | undefined
      }[]
    },
  ): Promise<AnswerVerificationResult> {
    return verifyAnswerCitations(
      { storage: this.storage, models: this.models, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      input,
    )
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
    return runSafeArchivalSweep(
      { storage: this.storage, models: this.models, math: this.math, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      namespace,
    )
  }

  /**
   * Execute recursive deletion closure `D_closure` (`POST /v1/memories:forget`), purging observations,
   * MemCells, Mental Models, facts, edges, vectors, BM25, caches, and any in-memory session buffers.
   * @param principal - server-authenticated principal with delete authorization.
   * @param request - deletion target IDs or namespace forget request.
   * @returns deletion completion receipt with closure and retention notices.
   */
  async forget(principal: PrincipalContext, request: DeletionRequest): Promise<DeletionReceipt> {
    const receipt = await executeForgetWithClosure(
      { storage: this.storage, models: this.models, math: this.math, config: this.config, telemetry: this.telemetry, now: this.#now },
      principal,
      request,
    )
    if (request.delete_entire_namespace === true) {
      this.#retainBuffer.purgeNamespace(principal.tenant_id, request.namespace)
    } else if (receipt.closure.observation_ids.length > 0) {
      this.#retainBuffer.purgeObservations(new Set(receipt.closure.observation_ids))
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
   * @returns durable background job record.
   */
  async getJob(principal: PrincipalContext, jobId: string): Promise<MemoryJobRecord> {
    const job = await this.storage.getJob(principal.tenant_id, jobId)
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
    return this.storage.getGraphProjection({
      tenant_id: scope.tenant_id,
      namespace: scope.namespace,
      center_id: input.center_id ?? null,
      max_hops: Math.min(4, Math.max(1, input.max_hops ?? this.config.recall.graph_max_hops)),
      max_nodes: Math.min(200, Math.max(1, input.max_nodes ?? this.config.recall.graph_max_nodes)),
    })
  }

  /**
   * Report DB, model, and index readiness without exposing internal credentials (`GET /v1/health/ready`).
   * @returns structured component readiness report.
   */
  async checkHealth(): Promise<HealthReadinessReport> {
    const [dbHealth, modelHealth] = await Promise.all([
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
    ])
    const status: HealthReadinessReport['status'] = !dbHealth.ready
      ? 'not_ready'
      : !modelHealth.ready || modelHealth.degraded === true || !dbHealth.index_ready
        ? 'degraded'
        : 'ready'

    return {
      status,
      profile: 'unified_v3',
      pipeline_version: this.config.pipeline_version,
      components: {
        database: {
          ready: dbHealth.ready,
          ...('latency_ms' in dbHealth && dbHealth.latency_ms !== undefined ? { latency_ms: dbHealth.latency_ms } : {}),
          ...(dbHealth.detail === undefined ? {} : { detail: dbHealth.detail }),
        },
        models: modelHealth,
        indexes: {
          ready: dbHealth.index_ready,
          detail: dbHealth.index_ready ? 'bm25_and_dense_ready' : 'index_degraded',
        },
      },
      checked_at: this.#now().toISOString(),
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
    return createAgentHandoffArtifact(principal, input, this.#now().toISOString())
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
    return registerProceduralSkill(this.storage, principal, input, this.#now().toISOString())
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
      this.#now().toISOString(),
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
