/**
 * OrsusMem V9 Three-Stage Reflective Retrieval (`recallMemory`).
 * Stage 1: Dynamic temporal target resolution (`resolve_query_time.v9`, fallback longitudinal) +
 *          ungated 4-way parallel discovery across homogeneous `L0 ∪ L1 ∪ L2 ∪ L3` records
 *          (Dense + BM25 + Temporal + Query-Aware Softmax Entity-Incidence PPR).
 * Stage 2: RRF fusion + homogeneous Cross-Encoder Logistic scoring + bounded masked reflection
 *          gap-filling loop (`assess_evidence_gap.v9`).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/recall
 */

import { randomUUID } from 'node:crypto'
import type {
  V9MemoryGranularity,
  V9TemporalWindow,
  V9UnifiedStorageHit,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { RESOLVE_QUERY_TIME_V9_SCHEMA } from './adapters/structured-task.ts'
import {
  embedInSelectedSpace,
  pinEmbeddingOperation,
  type EmbeddingDependencies,
} from './embedding-selection.ts'
import { MemoryPipelineError } from './errors.ts'
import { createFactControlAdmission } from './fact-controls.ts'
import { runQueryAwareEntityPpr } from './graph-ppr.ts'
import { boundModelPort } from './model-budget.ts'
import { runRouterModelTask } from './model-task.ts'
import type { CompleteMemoryStoragePort, MemoryMathPort } from './ports.ts'
import { buildResolveQueryTimePrompt, PROMPT_VERSIONS } from './prompts.ts'
import {
  fuseUnifiedDiscoveryChannels,
  scoreAndReflectEvidenceGaps,
} from './reflect-gap.ts'
import { validateAndNormalizeEmbedding } from './retain.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  ChronologicalUpdateChain,
  FactVersionRecord,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  QueryPlan,
  QueryTemporalMode,
  RecallRetrievalMode,
  RetrievalBudget,
  RetrievalCandidate,
  RetrievalResult,
  UnifiedMemoryCandidate,
  ValidTimeFilter,
} from './types.ts'
import {
  authorizeNamespace,
  isLlmNotConfiguredError,
  normalizeUtcTimestamp,
  isPlainRecord,
  normalizeIsoOrNull,
} from './utils.ts'
import { isGeneratedSummary, readOpenConflicts, withoutDisputedSummaries } from './conflicts.ts'

/** Incoming client search request payload (`POST /v1/memory:search`). */
export interface MemorySearchRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly additional_namespaces?: readonly QualifiedNamespace[] | undefined
  readonly query: string
  readonly entities?: readonly string[] | undefined
  readonly required_evidence?: readonly string[] | undefined
  readonly valid_time?: ValidTimeFilter | undefined
  readonly recorded_time_cutoff?: string | undefined
  readonly budget?: Partial<RetrievalBudget> | undefined
  readonly graph_expansion?: boolean | undefined
  /** Allow derived records (`L1`/`L2`/`L3`) alongside `L0` raw spans. */
  readonly navigate_sources?: boolean | undefined
  /** Optional channel restriction for controlled ablations (`hybrid` default). */
  readonly retrieval_mode?: RecallRetrievalMode | undefined
  /** Legacy channel list mapped to `retrieval_mode` when `retrieval_mode` is omitted. */
  readonly channels?: readonly string[] | undefined
  /** Skip the cross-encoder reranker and retain RRF calibrated scores. */
  readonly disable_reranker?: boolean | undefined
  /** Include L3 syntheses (`synthesis` granularity). */
  readonly include_mental_models?: boolean | undefined
}

/**
 * Apply caller-authorized policy to verified candidates before presentation.
 * @param candidates - Candidates verified against the authorized retrieval plan.
 * @param plan - Request scope and temporal predicates.
 * @returns Allowed candidates in their original relative order.
 */
export type RecallCandidateFilter = (
  candidates: readonly RetrievalCandidate[],
  plan: QueryPlan,
) => Promise<readonly RetrievalCandidate[]>

/** In-process execution data supplied separately from explicit temporal predicates. */
export interface RecallExecutionOptions {
  /** The reference instant used when resolving relative temporal expressions in `query`. */
  readonly referenceTime?: Date | undefined
  /** Restrict retrieval to `assertion` (`L2`) when a product API explicitly requests facts only. */
  readonly evidenceMode?: 'source' | 'fact' | undefined
  /** Allow derived records (`L1`/`L2`/`L3`) alongside `L0` source units. */
  readonly navigateSources?: boolean | undefined
  /** Applies the calling product's eligibility policy to storage-verified candidates. */
  readonly admitCandidates?: RecallCandidateFilter | undefined
  /** Ends the recall's model calls; the caller decides what to do with what was found without them. */
  readonly signal?: AbortSignal | undefined
}

/** Dependencies required to execute V9 Recall. */
export interface RecallDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly math: MemoryMathPort
  readonly telemetry: MemoryTelemetry
  readonly now?: () => Date
}

function resolveBudgetLimit(value: number | undefined, ceiling: number, minimum: number): number {
  if (value === undefined) return ceiling
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Search budget limits must be integers of at least ${String(minimum)}`,
    })
  }
  return Math.min(value, ceiling)
}

function normalizeValidTime(filter: ValidTimeFilter | undefined, nowIso: string): ValidTimeFilter {
  if (filter?.anchor_fact_id !== undefined) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Recall requires an explicit valid-time predicate for fact-relative time',
      details: { field: 'valid_time.anchor_fact_id' },
    })
  }
  const relation = filter?.relation ?? 'any'
  const at = normalizeUtcTimestamp(filter?.at_utc).utc_iso
  const from = normalizeUtcTimestamp(filter?.from_utc).utc_iso
  const to = normalizeUtcTimestamp(filter?.to_utc).utc_iso
  const valid = { relation }
  if (relation === 'at') return { ...valid, at_utc: at ?? nowIso }
  if (relation === 'before') return { ...valid, to_utc: to ?? at ?? nowIso }
  if (relation === 'after') return { ...valid, from_utc: from ?? at ?? nowIso }
  if (relation === 'between') {
    if (from !== null && to !== null && from >= to) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Valid-time range requires from_utc before to_utc',
      })
    }
    return { ...valid, from_utc: from ?? undefined, to_utc: to ?? undefined }
  }
  return valid
}

function explicitFilterToTemporalWindow(filter: ValidTimeFilter): {
  readonly mode: QueryTemporalMode
  readonly window: V9TemporalWindow
} | undefined {
  switch (filter.relation) {
    case 'any':
      return undefined
    case 'at': {
      const at = filter.at_utc ?? null
      return { mode: 'point', window: { start_utc: at, end_utc: at } }
    }
    case 'before':
      return { mode: 'interval', window: { start_utc: null, end_utc: filter.to_utc ?? null } }
    case 'after':
      return { mode: 'interval', window: { start_utc: filter.from_utc ?? null, end_utc: null } }
    case 'between':
      return { mode: 'interval', window: { start_utc: filter.from_utc ?? null, end_utc: filter.to_utc ?? null } }
  }
}

async function resolveDynamicTemporalTarget(
  deps: RecallDeps,
  tenantId: string,
  query: string,
  referenceIso: string,
  explicitFilter: ValidTimeFilter,
  allowLlm: boolean,
): Promise<{
  readonly mode: QueryTemporalMode
  readonly window: V9TemporalWindow
  readonly modelCalls: number
  readonly tokensUsed: number
}> {
  const fromExplicit = explicitFilterToTemporalWindow(explicitFilter)
  if (fromExplicit !== undefined) {
    return { ...fromExplicit, modelCalls: 0, tokensUsed: 0 }
  }
  if (!allowLlm) {
    return { mode: 'longitudinal', window: { start_utc: null, end_utc: null }, modelCalls: 0, tokensUsed: 0 }
  }

  const prompt = buildResolveQueryTimePrompt(JSON.stringify({
    query,
    reference_time_utc: referenceIso,
  }))
  try {
    const generated = await runRouterModelTask(deps, tenantId, {
      role: 'router_llm',
      task_type: 'resolve_query_time',
      prompt_version: PROMPT_VERSIONS.resolve_query_time,
      schema_version: 'resolve_query_time.v9',
      response_schema: RESOLVE_QUERY_TIME_V9_SCHEMA,
      system: prompt.system,
      user: prompt.user,
      input_source_ids: [],
      max_output_tokens: 192,
    })
    const tokensUsed = generated.model_run.usage.input_tokens + generated.model_run.usage.output_tokens
    if (isPlainRecord(generated.data)) {
      const modeRaw = generated.data['mode']
      const startUtc = normalizeIsoOrNull(generated.data['start_utc'])
      const endUtc = normalizeIsoOrNull(generated.data['end_utc'])
      if (modeRaw === 'current') {
        return {
          mode: 'current',
          window: { start_utc: startUtc ?? referenceIso, end_utc: null },
          modelCalls: 1,
          tokensUsed,
        }
      }
      if (modeRaw === 'point' || modeRaw === 'interval') {
        if (startUtc !== null && endUtc !== null && Date.parse(endUtc) < Date.parse(startUtc)) {
          return { mode: 'current', window: { start_utc: referenceIso, end_utc: null }, modelCalls: 1, tokensUsed }
        }
        return { mode: modeRaw, window: { start_utc: startUtc, end_utc: endUtc }, modelCalls: 1, tokensUsed }
      }
      if (modeRaw === 'longitudinal') {
        return { mode: 'longitudinal', window: { start_utc: null, end_utc: null }, modelCalls: 1, tokensUsed }
      }
    }
    return { mode: 'current', window: { start_utc: referenceIso, end_utc: null }, modelCalls: 1, tokensUsed }
  } catch (error: unknown) {
    if (error instanceof MemoryPipelineError && error.code === 'LLM_NOT_CONFIGURED') {
      throw error
    }
    if (isLlmNotConfiguredError(error)) {
      return { mode: 'current', window: { start_utc: referenceIso, end_utc: null }, modelCalls: 0, tokensUsed: 0 }
    }
    return { mode: 'current', window: { start_utc: referenceIso, end_utc: null }, modelCalls: 0, tokensUsed: 0 }
  }
}

function resolveRetrievalMode(request: MemorySearchRequest): RecallRetrievalMode {
  if (request.retrieval_mode !== undefined) return request.retrieval_mode
  if (request.channels !== undefined && request.channels.length > 0) {
    const hasBm25 = request.channels.includes('bm25')
    const hasDense = request.channels.includes('dense')
    if (hasBm25 && !hasDense) return 'bm25_only'
    if (hasDense && !hasBm25) return 'dense_only'
  }
  return 'hybrid'
}

function buildAuthorizedPlan(
  principal: PrincipalContext,
  request: MemorySearchRequest,
  config: PipelineConfig,
  nowIso: string,
  evidenceMode: 'source' | 'fact',
  navigateSources: boolean,
): QueryPlan {
  if (request.query.trim().length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Search query must be non-empty',
    })
  }
  const primaryScope = authorizeNamespace(principal, request.namespace, 'read', request.tenant_id)
  const authorizedNamespaces: QualifiedNamespace[] = [primaryScope.namespace]
  if (request.additional_namespaces !== undefined) {
    for (const extraNs of request.additional_namespaces) {
      const extraScope = authorizeNamespace(principal, extraNs, 'read', request.tenant_id)
      if (!authorizedNamespaces.includes(extraScope.namespace)) {
        authorizedNamespaces.push(extraScope.namespace)
      }
    }
  }
  const recordedCutoff = request.recorded_time_cutoff !== undefined
    ? (normalizeUtcTimestamp(request.recorded_time_cutoff).utc_iso ?? nowIso)
    : nowIso
  const validTime = normalizeValidTime(request.valid_time, nowIso)
  const retrievalMode = resolveRetrievalMode(request)
  const effectiveNavigateSources = evidenceMode === 'fact' ? false : navigateSources
  const includeMentalModels = effectiveNavigateSources && request.include_mental_models !== false
  const graphExpansion = effectiveNavigateSources
    ? (request.graph_expansion !== false && retrievalMode === 'hybrid')
    : (evidenceMode === 'fact' && request.graph_expansion === true && retrievalMode === 'hybrid')
  const memoryTokens = resolveBudgetLimit(request.budget?.memory_tokens, config.recall.max_context_tokens, 0)
  const retrievalModelTokens = resolveBudgetLimit(
    request.budget?.retrieval_model_tokens,
    config.recall.max_retrieval_model_tokens,
    0,
  )
  const maxCalls = resolveBudgetLimit(request.budget?.max_calls, 16, 0)
  const deadlineMs = resolveBudgetLimit(request.budget?.deadline_ms, config.runtime.llm_deadline_ms, 100)

  return {
    query_id: `qry_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
    raw_query: request.query,
    evidence_mode: evidenceMode,
    scope: primaryScope,
    authorized_namespaces: authorizedNamespaces,
    entities: request.entities ?? [],
    required_evidence: request.required_evidence ?? [],
    valid_time: validTime,
    fact_valid_time: request.valid_time === undefined ? { relation: 'at', at_utc: recordedCutoff } : validTime,
    recorded_time_cutoff: recordedCutoff,
    retrieval_mode: retrievalMode,
    graph_expansion: graphExpansion,
    disable_reranker: request.disable_reranker === true,
    include_mental_models: includeMentalModels,
    navigate_sources: effectiveNavigateSources,
    budget: {
      memory_tokens: memoryTokens,
      retrieval_model_tokens: retrievalModelTokens,
      max_calls: maxCalls,
      deadline_ms: deadlineMs,
    },
    policy_version: config.pipeline_version,
  }
}

function toRetrievalCandidate(
  cand: UnifiedMemoryCandidate,
  rerankIdx: number,
  rerankDegraded: boolean,
): RetrievalCandidate {
  const parts = /^(L0|L1|F|L2|L3):(.+):v([1-9]\d*)$/u.exec(cand.node_id)
  const objectId = parts?.[2] ?? cand.node_id
  const revision = parts?.[3] !== undefined ? Number(parts[3]) : 1
  const objectKind: RetrievalCandidate['object_kind'] = cand.granularity === 'source_unit'
    ? 'raw_passage'
    : cand.granularity === 'episode'
      ? 'episode'
      : cand.granularity === 'assertion'
        ? 'fact'
        : 'mental_model'
  const layer: 0 | 1 | 2 = cand.granularity === 'source_unit' ? 0 : cand.granularity === 'episode' ? 1 : 2
  const flatRefs = cand.support_groups.flatMap(g => g)
  return {
    memory_version_id: cand.node_id,
    object_id: objectId,
    revision: Number.isSafeInteger(revision) && revision > 0 ? revision : 1,
    object_kind: objectKind,
    layer,
    namespace: cand.namespace,
    text: cand.raw_text,
    epistemic_kind: cand.epistemic_kind ?? (cand.granularity === 'source_unit' ? 'source_record' : 'reported_fact'),
    epistemic_status: cand.epistemic_status ?? (cand.granularity === 'source_unit'
      ? 'unassessed'
      : (cand.valid_to === null ? 'supported' : 'superseded')),
    valid_from: cand.valid_from,
    valid_to: cand.valid_to,
    recorded_from: cand.recorded_from,
    source_refs: flatRefs,
    source_observation_ids: [...new Set(flatRefs.map(r => r.observation_id))],
    mandatory_constraint: false,
    rrf_score: cand.rrf_score,
    retrieval_relevance_score: cand.calibrated_relevance,
    ...(cand.rerank_logit === undefined ? {} : { rerank_logit: cand.rerank_logit }),
    rerank_degraded: rerankDegraded,
    activation_weight: 0,
    utility_estimate: null,
    final_rank_score: cand.calibrated_relevance,
    channel_ranks: {
      ...(cand.channel_ranks.bm25 === undefined ? {} : { bm25: cand.channel_ranks.bm25 }),
      ...(cand.channel_ranks.dense === undefined ? {} : { dense: cand.channel_ranks.dense }),
      ...(cand.channel_ranks.temporal === undefined ? {} : { temporal: cand.channel_ranks.temporal }),
      ...(cand.channel_ranks.ppr === undefined ? {} : { graph_ppr: cand.channel_ranks.ppr }),
      ...(cand.rerank_logit === undefined ? {} : { rerank: rerankIdx + 1 }),
    },
    ...(cand.granularity === 'source_unit' ? { passage_id: objectId } : {}),
    ...(cand.session_id === undefined ? {} : { session_id: cand.session_id }),
    ...(cand.sequence === undefined ? {} : { sequence: cand.sequence }),
    ...(cand.speaker_role === undefined ? {} : { epistemic_role: cand.speaker_role }),
    ...(cand.supersedes_ids.length === 0 ? {} : { superseded_fact_ids: cand.supersedes_ids }),
  }
}

async function buildChronologicalChains(
  storage: CompleteMemoryStoragePort,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  candidates: readonly UnifiedMemoryCandidate[],
  limit: number,
): Promise<readonly ChronologicalUpdateChain[]> {
  const assertionNodes = candidates.filter(c => c.granularity === 'assertion' && c.supersedes_ids.length > 0).slice(0, limit)
  if (assertionNodes.length === 0) return []
  const allFactIds = [...new Set([
    ...assertionNodes.map(c => c.node_id.split(':')[1] ?? '').filter(id => id.length > 0),
    ...assertionNodes.flatMap(c => c.supersedes_ids),
  ])]
  if (allFactIds.length === 0) return []
  const loaded = await storage.getFactsByIds(tenantId, namespaces, allFactIds)
  const byId = new Map<string, FactVersionRecord>()
  for (const f of loaded) byId.set(f.fact_id, f)

  const chains: ChronologicalUpdateChain[] = []
  for (const node of assertionNodes) {
    const currentId = node.node_id.split(':')[1]
    if (currentId === undefined) continue
    const current = byId.get(currentId)
    if (current === undefined) continue
    const predecessors = node.supersedes_ids.flatMap((pid) => {
      const prior = byId.get(pid)
      return prior === undefined ? [] : [{ ...prior, timeline_status: 'superseded' as const }]
    })
    if (predecessors.length > 0) {
      chains.push({ current, superseded_entries: predecessors })
    }
  }
  return chains
}

/**
 * Execute OrsusMem V9 Stages 1-2 reflective multi-scale retrieval (`POST /v1/memory:search`).
 * Dynamically resolves query temporal target `T_q`, runs ungated 4-way parallel discovery
 * (Dense + BM25 + Temporal + Softmax Entity-Incidence PPR) across homogeneous `L0`-`L3` records,
 * scores homogeneously via Cross-Encoder + Logistic calibration, and runs bounded masked gap
 * reflection rounds when an LLM is configured.
 * @param baseDeps - Storage, model runtime, math kernel, config, telemetry, and clock.
 * @param principal - Server-authenticated principal.
 * @param request - Incoming search request.
 * @param options - Optional reference clock, evidence mode, and caller admission filter.
 * @returns Homogeneous calibrated retrieval result and execution telemetry.
 */
export async function recallMemory(
  baseDeps: RecallDeps,
  principal: PrincipalContext,
  request: MemorySearchRequest,
  options: RecallExecutionOptions = {},
): Promise<RetrievalResult> {
  const tStart = Date.now()
  const nowDate = options.referenceTime ?? (baseDeps.now ?? (() => new Date()))()
  const nowIso = nowDate.toISOString()
  const evidenceMode = options.evidenceMode ?? 'source'
  const navigateSources = options.navigateSources ?? (request.navigate_sources !== false)
  const preliminaryScope = authorizeNamespace(principal, request.namespace, 'read', request.tenant_id)
  const pinned = await pinEmbeddingOperation(baseDeps, preliminaryScope.tenant_id)
  const plan = buildAuthorizedPlan(principal, request, pinned.config, nowIso, evidenceMode, navigateSources)
  const deadline = AbortSignal.timeout(plan.budget.deadline_ms)
  const signal = options.signal === undefined ? deadline : AbortSignal.any([deadline, options.signal])
  const deps = { ...pinned, models: boundModelPort(pinned.models, signal) }

  return deps.telemetry.trace(
    'memory.v9.recall',
    { namespace: plan.scope.namespace, query_id: plan.query_id, evidence_mode: evidenceMode },
    async () => {
      const tenantId = plan.scope.tenant_id
      const namespaces = plan.authorized_namespaces
      const spaceId = deps.embeddingSelection.id
      const expectedDim = deps.embeddingSelection.dimensions
      const degradedChannels: string[] = []
      let totalTokens = 0
      let totalCalls = 0

      // Determine active granularities cleanly from explicit API contract (no hardcoded heuristics).
      let granularities: V9MemoryGranularity[]
      if (evidenceMode === 'fact') {
        granularities = ['assertion']
      } else if (!navigateSources) {
        granularities = ['source_unit']
      } else if (!plan.include_mental_models) {
        granularities = ['source_unit', 'episode', 'assertion']
      } else {
        granularities = ['source_unit', 'episode', 'assertion', 'synthesis']
      }

      // Stage 1A: Dynamic temporal target resolution T_q = [start_utc, end_utc].
      // Stage 1B: Query embedding (when dense retrieval is enabled). Neither needs the other's answer.
      const allowLlmRecall = plan.retrieval_mode === 'hybrid'
        && deps.config.recall.max_gap_rounds > 0
        && plan.budget.retrieval_model_tokens > 0
        && plan.budget.max_calls > 0
        && (evidenceMode === 'fact' || plan.navigate_sources)
      const allowDense = plan.retrieval_mode === 'hybrid' || plan.retrieval_mode === 'dense_only'
      const allowBm25 = plan.retrieval_mode === 'hybrid' || plan.retrieval_mode === 'bm25_only'
      const tRouteStart = Date.now()
      let queryVector: readonly number[] | undefined
      const embedQuery = async (): Promise<void> => {
        try {
          const emb = await embedInSelectedSpace(deps, {
            texts: [plan.raw_query],
            role: 'query',
            deadline_ms: deps.config.runtime.rerank_deadline_ms,
          })
          const rawVec = emb.vectors[0]
          if (rawVec !== undefined) {
            queryVector = validateAndNormalizeEmbedding(rawVec, expectedDim)
          }
          totalTokens += emb.tokens_used
          totalCalls += 1
        } catch {
          degradedChannels.push('dense_embed')
        }
      }
      const embedding = allowDense ? embedQuery() : Promise.resolve()
      const temporalResolution = await resolveDynamicTemporalTarget(
        deps,
        tenantId,
        plan.raw_query,
        nowIso,
        plan.valid_time,
        allowLlmRecall,
      )
      const routeMs = Date.now() - tRouteStart
      totalCalls += temporalResolution.modelCalls
      totalTokens += temporalResolution.tokensUsed
      const tRetrieveStart = Date.now()
      await embedding

      // Stage 1C: Parallel Dense + BM25 + Temporal discovery over eligible L0 ∪ L1 ∪ L2 ∪ L3.
      const branchLimit = deps.config.recall.candidate_per_branch
      const emptyHits: readonly V9UnifiedStorageHit[] = []
      const [denseHits, bm25Hits, temporalHits] = await Promise.all([
        allowDense && queryVector !== undefined
          ? deps.storage.searchUnifiedDense({
            tenant_id: tenantId,
            namespaces,
            query_vector: queryVector,
            embedding_space_id: spaceId,
            temporal_window: temporalResolution.window,
            recorded_time_cutoff: plan.recorded_time_cutoff,
            granularities,
            limit: branchLimit,
          }).catch(() => {
            degradedChannels.push('dense_search')
            return emptyHits
          })
          : Promise.resolve(emptyHits),
        allowBm25
          ? deps.storage.searchUnifiedBm25({
            tenant_id: tenantId,
            namespaces,
            query: plan.raw_query,
            temporal_window: temporalResolution.window,
            recorded_time_cutoff: plan.recorded_time_cutoff,
            embedding_space_id: spaceId,
            granularities,
            limit: branchLimit,
          }).catch(() => {
            degradedChannels.push('bm25_search')
            return emptyHits
          })
          : Promise.resolve(emptyHits),
        plan.retrieval_mode === 'hybrid'
          && plan.navigate_sources
          && (temporalResolution.mode === 'point' || temporalResolution.mode === 'interval')
          ? deps.storage.searchUnifiedTemporal({
            tenant_id: tenantId,
            namespaces,
            temporal_window: temporalResolution.window,
            recorded_time_cutoff: plan.recorded_time_cutoff,
            embedding_space_id: spaceId,
            granularities,
            limit: branchLimit,
          }).catch(() => {
            degradedChannels.push('temporal_search')
            return emptyHits
          })
          : Promise.resolve(emptyHits),
      ])
      const retrieveMs = Date.now() - tRetrieveStart

      // Stage 1D: Ungated Query-Aware Boltzmann Softmax Entity-Incidence PPR (NEVER gated on factDense.length > 0!).
      const tExpandStart = Date.now()
      const pprResult = plan.graph_expansion
        ? await runQueryAwareEntityPpr(deps, {
          tenant_id: tenantId,
          namespaces,
          query: plan.raw_query,
          query_vector: queryVector,
          explicit_entities: plan.entities,
          seed_hits: [...denseHits, ...bm25Hits, ...temporalHits],
          temporal_window: temporalResolution.window,
          recorded_time_cutoff: plan.recorded_time_cutoff,
          embedding_space_id: spaceId,
          granularities,
          limit: branchLimit,
        }).catch(() => {
          degradedChannels.push('graph_ppr')
          return {
            hits: emptyHits,
            l0SupersededLineage: new Map<string, readonly string[]>(),
            l0ExtendedLineage: new Map<string, readonly string[]>(),
          }
        })
        : {
          hits: emptyHits,
          l0SupersededLineage: new Map<string, readonly string[]>(),
          l0ExtendedLineage: new Map<string, readonly string[]>(),
        }
      const expandMs = Date.now() - tExpandStart

      // Fuse 4 channels via equal-weight RRF.
      const fusedInitial = fuseUnifiedDiscoveryChannels(deps.math, deps.config.recall.rrf_k, {
        dense: denseHits,
        bm25: bm25Hits,
        temporal: temporalHits,
        ppr: pprResult.hits,
        l0SupersededLineage: pprResult.l0SupersededLineage,
        l0ExtendedLineage: pprResult.l0ExtendedLineage,
      })

      // Stage 2: Homogeneous Cross-Encoder scoring + bounded masked gap-reflection loop.
      const tRerankStart = Date.now()
      const allowReflection = allowLlmRecall
        && plan.budget.max_calls > totalCalls
      const reflected = await scoreAndReflectEvidenceGaps(deps, {
        tenant_id: tenantId,
        namespaces,
        query: plan.raw_query,
        initial_candidates: fusedInitial,
        temporal_window: temporalResolution.window,
        recorded_time_cutoff: plan.recorded_time_cutoff,
        embedding_space_id: queryVector !== undefined ? spaceId : undefined,
        granularities,
        disable_reranker: plan.disable_reranker,
        graph_expansion: plan.graph_expansion,
        allow_reflection: allowReflection,
      })
      const rerankMs = Date.now() - tRerankStart
      if (reflected.rerank_degraded) degradedChannels.push('reranker')
      totalTokens += reflected.rerank_tokens
      totalCalls += reflected.model_calls

      // Enforce paused-fact controls and optional product admission filter.
      const controls = await createFactControlAdmission(deps.storage, tenantId, namespaces)
      const prelimCandidates = reflected.candidates.map((c, i) => toRetrievalCandidate(c, i, reflected.rerank_degraded))
      const controlAdmitted = await controls.admit(prelimCandidates)
      const productAdmitted = options.admitCandidates === undefined
        ? controlAdmitted.candidates
        : await options.admitCandidates(controlAdmitted.candidates, plan)
      const admittedLegacy = productAdmitted.some(isGeneratedSummary)
        ? withoutDisputedSummaries(productAdmitted, await readOpenConflicts(deps.storage, tenantId, namespaces, new Date()))
        : productAdmitted
      const admittedIds = new Set(admittedLegacy.map(c => c.memory_version_id))
      const unifiedCandidates = reflected.candidates.filter(c => admittedIds.has(c.node_id))

      const [watermarks, chronologicalChains] = await Promise.all([
        Promise.all(namespaces.map(ns => deps.storage.getWatermarks(tenantId, ns))),
        evidenceMode === 'fact'
          ? buildChronologicalChains(deps.storage, tenantId, namespaces, unifiedCandidates, deps.config.recall.update_chain_fact_limit)
          : Promise.resolve([]),
      ])

      const elapsedMs = Date.now() - tStart
      return {
        query_id: plan.query_id,
        plan,
        candidates: admittedLegacy,
        ...(chronologicalChains.length === 0 ? {} : { chronological_chains: chronologicalChains }),
        execution: {
          stop_reason: unifiedCandidates.length >= deps.config.recall.max_returned_candidates
            ? 'candidate_limit'
            : 'candidate_pool_exhausted',
          remaining_budget: {
            retrieval_model_tokens: Math.max(0, plan.budget.retrieval_model_tokens - totalTokens),
            model_calls: Math.max(0, plan.budget.max_calls - totalCalls),
            deadline_ms: Math.max(0, plan.budget.deadline_ms - elapsedMs),
          },
        },
        watermarks,
        degraded_channels: degradedChannels,
        cost: {
          route_ms: routeMs,
          retrieve_ms: retrieveMs,
          expand_ms: expandMs,
          rerank_ms: rerankMs,
          pack_ms: 0,
          verify_ms: 0,
          tokens_used: totalTokens,
          model_calls: totalCalls,
        },
        query_temporal_mode: temporalResolution.mode,
        query_temporal_window: temporalResolution.window,
        gap_rounds_used: reflected.gap_rounds_used,
        ...(reflected.unresolved_gaps.length > 0 ? { unresolved_gaps: reflected.unresolved_gaps } : {}),
        unified_candidates: unifiedCandidates,
      }
    },
  )
}
