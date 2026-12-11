/**
 * Orsus Memory v3 Primitive 3 — `Recall`:
 * 4-way parallel search (Dense + BM25 over active Facts, Mental Models, and MemCells;
 * 1–2 hop Entity Graph traversal over active edges; plus Scope Profile / temporal filtering),
 * fused with clean uniform RRF (`k=60`) and reranked with `bge-reranker-v2-m3`, followed by
 * an un-gated MemR3 Reflective Loop (`Knowing What is Missing`) bounded strictly by
 * `max_recall_rounds` and `max_context_tokens`.
 *
 * ZERO arithmetic slot thresholds, ZERO layer-weight/quota wars, ZERO local encoder token
 * budget subtraction!
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/recall
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type {
  MemCellSearchHit,
  MemoryMathPort,
  MemoryModelPort,
  MemoryStoragePort,
  MentalModelSearchHit,
  StorageSearchHit,
} from './ports.ts'
import { buildRecallVerifierPrompt, PROMPT_VERSIONS } from './prompts.ts'
import { validateAndNormalizeEmbedding } from './retain.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  ChronologicalUpdateChain,
  EvidenceGapState,
  FactVersionRecord,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  QueryIntent,
  QueryPlan,
  RecallSufficiencyStatus,
  RetrievalBudget,
  RetrievalCandidate,
  RetrievalResult,
  SearchChannel,
  ValidTimeFilter,
} from './types.ts'
import { authorizeNamespace, estimateTokensConservative, tokenizeLexical } from './utils.ts'

const EMPTY_STORAGE_HITS: readonly StorageSearchHit[] = []
const EMPTY_MEMCELL_HITS: readonly MemCellSearchHit[] = []
const EMPTY_MENTAL_MODEL_HITS: readonly MentalModelSearchHit[] = []

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseStringList(value: unknown, maxItems: number): readonly string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim())
      if (out.length >= maxItems) break
    }
  }
  return out
}

function parseRecallStatus(value: unknown): RecallSufficiencyStatus | undefined {
  if (value === 'sufficient' || value === 'need_more' || value === 'no_evidence') return value
  return undefined
}

/** Incoming client search request payload (`POST /v1/memory:search`). */
export interface MemorySearchRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly additional_namespaces?: readonly QualifiedNamespace[] | undefined
  readonly query: string
  readonly intent?: QueryIntent | undefined
  readonly entities?: readonly string[] | undefined
  readonly required_evidence?: readonly string[] | undefined
  readonly valid_time?: ValidTimeFilter | undefined
  readonly recorded_time_cutoff?: string | undefined
  readonly channels?: readonly SearchChannel[] | undefined
  readonly budget?: Partial<RetrievalBudget> | undefined
  readonly task_family?: string | undefined
  readonly graph_expansion?: boolean | undefined
  readonly environment_id?: string | undefined
  readonly preconditions?: readonly string[] | undefined
  /** Optional channel restriction for controlled ablations (`hybrid` default). */
  readonly retrieval_mode?: 'hybrid' | 'bm25_only' | 'dense_only' | undefined
  /** Optional ablation toggle disabling MemR3 multi-round reflection (defaults to `config.recall.max_recall_rounds`). */
  readonly disable_reranker?: boolean | undefined
  /** Optional ablation toggle excluding Mental Models from Recall. */
  readonly include_mental_models?: boolean | undefined
}

/** Dependencies required to execute v3 Recall. */
export interface RecallDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly math: MemoryMathPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly now?: () => Date
}

function clipTextToMaxTokens(
  text: string,
  maxTokens: number,
  countTokens: (value: string) => number,
): string {
  if (countTokens(text) <= maxTokens) return text
  const cps = Array.from(text)
  let lo = 1
  let hi = cps.length
  let best = 1
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const prefix = cps.slice(0, mid).join('')
    if (countTokens(prefix) <= maxTokens) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return cps.slice(0, best).join('')
}

function buildAuthorizedPlan(
  principal: PrincipalContext,
  request: MemorySearchRequest,
  config: PipelineConfig,
  nowIso: string,
): { readonly plan: QueryPlan; readonly activeOnly: boolean } {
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

  const recordedCutoff = request.recorded_time_cutoff ?? nowIso
  const hasExplicitHistoricalFilter = request.valid_time !== undefined
    && (
      request.valid_time.relation !== 'at'
      || (request.valid_time.at_utc !== undefined && Date.parse(request.valid_time.at_utc) < Date.parse(recordedCutoff) - 1000)
    )
  const activeOnly = !hasExplicitHistoricalFilter
  const validTime: ValidTimeFilter = request.valid_time ?? { relation: 'any' }
  const maxRounds = Math.max(1, request.budget?.max_rounds ?? config.recall.max_recall_rounds)
  const channels: readonly SearchChannel[] = request.channels ?? [
    'semantic_current',
    'raw_passages',
    'graph_ppr',
  ]

  return {
    activeOnly,
    plan: {
      query_id: `qry_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      raw_query: request.query.trim(),
      rewrites: [],
      intent: request.intent ?? (hasExplicitHistoricalFilter ? 'historical_decision' : 'current_fact'),
      scope: primaryScope,
      authorized_namespaces: authorizedNamespaces,
      entities: [...(request.entities ?? [])],
      required_evidence: request.required_evidence !== undefined && request.required_evidence.length > 0
        ? [...request.required_evidence]
        : [],
      valid_time: validTime,
      recorded_time_cutoff: recordedCutoff,
      channels,
      budget: {
        max_rounds: maxRounds,
        memory_tokens: request.budget?.memory_tokens ?? config.recall.max_context_tokens,
        deadline_ms: request.budget?.deadline_ms ?? config.runtime.llm_deadline_ms,
        max_calls: request.budget?.max_calls ?? maxRounds * 6,
        stall_limit: request.budget?.stall_limit ?? maxRounds,
      },
      policy_version: 'recall.unified_v3',
      task_family: request.task_family ?? 'general',
      bypass_fsrs_activation: true,
    },
  }
}

async function traverseEntityGraph(
  deps: RecallDeps,
  plan: QueryPlan,
  activeOnly: boolean,
  queryText: string,
  focusEntities: readonly string[],
  seedCandidates: readonly RetrievalCandidate[],
): Promise<readonly string[]> {
  const activeFacts = await deps.storage.listFacts({
    tenant_id: plan.scope.tenant_id,
    namespaces: plan.authorized_namespaces,
    valid_time: plan.valid_time,
    recorded_time_cutoff: plan.recorded_time_cutoff,
    activeOnly,
    include_superseded: !activeOnly,
    limit: deps.config.recall.graph_max_nodes * 4,
  })
  if (activeFacts.length === 0) return []

  const edges = await deps.storage.listAuthorizedGraphEdges({
    tenant_id: plan.scope.tenant_id,
    namespaces: plan.authorized_namespaces,
    valid_time: plan.valid_time,
    recorded_time_cutoff: plan.recorded_time_cutoff,
    activeOnly,
  })

  const factsByEntity = new Map<string, FactVersionRecord[]>()
  const factById = new Map<string, FactVersionRecord>()
  for (const fact of activeFacts) {
    factById.set(fact.fact_id, fact)
    const keys = [fact.subject_id.trim().toLowerCase()]
    if (typeof fact.value === 'string' && fact.value.trim().length >= 2 && fact.value.trim().length <= 120) {
      keys.push(fact.value.trim().toLowerCase())
    }
    for (const k of keys) {
      if (k.length < 2) continue
      const list = factsByEntity.get(k) ?? []
      list.push(fact)
      factsByEntity.set(k, list)
    }
  }

  const adj = new Map<string, Set<string>>()
  const link = (a: string, b: string): void => {
    const la = a.trim().toLowerCase()
    const lb = b.trim().toLowerCase()
    if (la.length < 2 || lb.length < 2 || la === lb) return
    const sa = adj.get(la) ?? new Set<string>()
    sa.add(lb)
    adj.set(la, sa)
    const sb = adj.get(lb) ?? new Set<string>()
    sb.add(la)
    adj.set(lb, sb)
  }
  for (const edge of edges) {
    if (edge.relation === 'contradicts') continue
    link(edge.source_id, edge.target_id)
  }
  for (const fact of activeFacts) {
    if (typeof fact.value === 'string' && fact.value.trim().length >= 2 && fact.value.trim().length <= 100) {
      link(fact.subject_id, fact.value)
    }
  }

  // Seed frontier from focus entities, query substring matches, and top seed candidates
  const frontier = new Set<string>()
  const queryLower = queryText.toLowerCase()
  const queryTokens = new Set(tokenizeLexical(queryText))
  for (const fe of focusEntities) {
    const low = fe.trim().toLowerCase()
    if (low.length >= 2) frontier.add(low)
  }
  for (const ent of factsByEntity.keys()) {
    if (ent.length >= 3 && (queryLower.includes(ent) || queryTokens.has(ent))) {
      frontier.add(ent)
    }
  }
  for (const seed of seedCandidates.slice(0, 12)) {
    const fact = factById.get(seed.object_id)
    if (fact !== undefined) {
      frontier.add(fact.subject_id.trim().toLowerCase())
      if (typeof fact.value === 'string' && fact.value.trim().length >= 2 && fact.value.trim().length <= 100) {
        frontier.add(fact.value.trim().toLowerCase())
      }
    }
    const lowText = seed.text.toLowerCase()
    for (const ent of factsByEntity.keys()) {
      if (ent.length >= 3 && lowText.includes(ent)) frontier.add(ent)
    }
  }

  if (frontier.size === 0) return []

  const visitedEntities = new Set<string>(frontier)
  let currentLevel = new Set<string>(frontier)
  const maxNodes = deps.config.recall.graph_max_nodes

  for (let hop = 0; hop < deps.config.recall.graph_max_hops; hop += 1) {
    const nextLevel = new Set<string>()
    for (const ent of currentLevel) {
      for (const knownEnt of adj.keys()) {
        if (knownEnt === ent || (ent.length >= 4 && (knownEnt.includes(ent) || ent.includes(knownEnt)))) {
          const neighbors = adj.get(knownEnt)
          if (neighbors === undefined) continue
          for (const nb of neighbors) {
            if (!visitedEntities.has(nb) && visitedEntities.size < maxNodes) {
              visitedEntities.add(nb)
              nextLevel.add(nb)
            }
          }
        }
      }
    }
    currentLevel = nextLevel
    if (currentLevel.size === 0 || visitedEntities.size >= maxNodes) break
  }

  const factVersionIds = new Set<string>()
  for (const ent of visitedEntities) {
    const matched = factsByEntity.get(ent) ?? []
    for (const fact of matched) {
      factVersionIds.add(`F:${fact.fact_id}:v${String(fact.revision)}`)
      if (factVersionIds.size >= maxNodes) break
    }
    if (factVersionIds.size >= maxNodes) break
  }
  return [...factVersionIds]
}

async function buildGenuineUpdateChains(
  deps: RecallDeps,
  plan: QueryPlan,
  candidates: readonly RetrievalCandidate[],
): Promise<readonly ChronologicalUpdateChain[]> {
  const chains: ChronologicalUpdateChain[] = []
  const seenFactIds = new Set<string>()
  const cutoffMs = Date.parse(plan.recorded_time_cutoff)

  const topFacts = candidates.filter(c => c.object_kind === 'fact').slice(0, 12)
  for (const cand of topFacts) {
    if (seenFactIds.has(cand.object_id)) continue
    seenFactIds.add(cand.object_id)
    try {
      const history = await deps.storage.getMemoryHistory(plan.scope.tenant_id, plan.authorized_namespaces, cand.object_id)
      if (history === null || history.object_kind !== 'fact') continue
      const factVersions = history.versions.filter(
        (v): v is FactVersionRecord =>
          'fact_id' in v
          && v.fact_id === cand.object_id
          && v.retention_status !== 'tombstoned'
          && v.retention_status !== 'purged'
          && (Number.isNaN(cutoffMs) || Date.parse(v.recorded_from) <= cutoffMs),
      )
      const current = factVersions.find(v => v.revision === cand.revision) ?? factVersions.at(-1)
      if (current === undefined || current.supersedes_fact_id === null) continue

      const supersededEntries: {
        readonly fact_id: string
        readonly revision: number
        readonly statement: string
        readonly valid_from: string
        readonly valid_to: string | null
        readonly epistemic_status: FactVersionRecord['epistemic_status']
        readonly timeline_status: 'superseded'
      }[] = []

      let priorId: string | null = current.supersedes_fact_id
      const visited = new Set<string>([current.fact_id])
      while (priorId !== null && supersededEntries.length < 4 && !visited.has(priorId)) {
        visited.add(priorId)
        const priorHist = await deps.storage.getMemoryHistory(plan.scope.tenant_id, plan.authorized_namespaces, priorId)
        if (priorHist === null || priorHist.object_kind !== 'fact') break
        const priorVersions = priorHist.versions.filter(
          (v): v is FactVersionRecord =>
            'fact_id' in v
            && v.fact_id === priorId
            && v.retention_status !== 'tombstoned'
            && v.retention_status !== 'purged'
            && (Number.isNaN(cutoffMs) || Date.parse(v.recorded_from) <= cutoffMs),
        )
        const prior = priorVersions.at(-1)
        if (prior === undefined) break
        supersededEntries.push({
          fact_id: prior.fact_id,
          revision: prior.revision,
          statement: prior.statement,
          valid_from: prior.valid_from,
          valid_to: prior.valid_to,
          epistemic_status: prior.epistemic_status,
          timeline_status: 'superseded',
        })
        priorId = prior.supersedes_fact_id
      }

      if (supersededEntries.length > 0) {
        chains.push({
          fact_id: current.fact_id,
          subject_id: current.subject_id,
          predicate: current.predicate,
          latest_statement: current.statement,
          latest_valid_from: current.valid_from,
          superseded_entries: supersededEntries,
        })
      }
    } catch {
      // Best-effort lineage attachment never blocks retrieval.
    }
  }
  return chains
}

/**
 * Execute v3 4-way parallel hybrid Recall + uniform RRF + `bge-reranker-v2-m3` cross-encoder reranking
 * + un-gated MemR3 Reflective Loop (`Knowing What is Missing`).
 * @param deps - storage, models, math, config, telemetry, and clock.
 * @param principal - server-authenticated principal.
 * @param request - search request with query, scopes, optional temporal filters, and round cap.
 * @returns relevance-sorted evidence candidates, genuine update chains, reflective status, and watermarks.
 */
export async function recallMemory(
  deps: RecallDeps,
  principal: PrincipalContext,
  request: MemorySearchRequest,
): Promise<RetrievalResult> {
  const nowClock = () => (deps.now ?? (() => new Date()))().getTime()
  const t0 = nowClock()
  const nowIso = new Date(t0).toISOString()

  return deps.telemetry.trace(
    'memory.v3.recall',
    { namespace: request.namespace, query_length: request.query.length },
    async () => {
      const { plan, activeOnly } = buildAuthorizedPlan(principal, request, deps.config, nowIso)
      const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
      const includeMentalModels = request.include_mental_models !== false
      const retrievalMode = request.retrieval_mode ?? 'hybrid'
      const runBm25 = retrievalMode !== 'dense_only'
      const runDense = retrievalMode !== 'bm25_only'
      const enableGraph = request.graph_expansion !== false

      const degradedChannels = new Set<string>()
      const evidenceById = new Map<string, RetrievalCandidate>()
      const visitedIds = new Set<string>()
      const followUpQueriesUsed: string[] = []
      let activeQueries: readonly string[] = [plan.raw_query]
      let focusEntities: readonly string[] = [...plan.entities]
      let recallStatus: RecallSufficiencyStatus = 'sufficient'
      let missingGaps: readonly string[] = []
      let totalTokensUsed = 0
      let totalModelCalls = 0
      let retrieveMs = 0
      let rerankMs = 0
      let roundsCompleted = 0

      // Fetch scope_profile once as Branch 4 anchor when Mental Models are enabled
      const scopeProfileIds: string[] = []
      if (includeMentalModels && deps.storage.listMentalModels !== undefined) {
        try {
          const profiles = await deps.storage.listMentalModels({
            tenant_id: plan.scope.tenant_id,
            namespaces: plan.authorized_namespaces,
            model_key: 'scope_profile',
            limit: plan.authorized_namespaces.length,
          })
          for (const p of profiles) {
            scopeProfileIds.push(`MM:${p.model_id}:v1`)
          }
        } catch {
          // Optional scope_profile lookup never fails recall.
        }
      }

      for (let round = 1; round <= plan.budget.max_rounds; round += 1) {
        roundsCompleted = round
        const retStart = nowClock()
        const limit = deps.config.recall.candidate_per_branch

        // Uniform RRF accumulator across all 4 parallel branches (equal weight 1.0, zero quota wars!)
        const rrfScores = new Map<string, number>()
        const channelRanksById = new Map<string, { bm25?: number; dense?: number; graph_ppr?: number }>()
        const rrfK = deps.config.recall.rrf_k

        const addRrfHit = (versionId: string, rank: number, channel: 'bm25' | 'dense' | 'graph_ppr'): void => {
          const contribution = deps.math.computeRrf([{ rank, weight: 1 }], rrfK)
          rrfScores.set(versionId, (rrfScores.get(versionId) ?? 0) + contribution)
          const existing = channelRanksById.get(versionId) ?? {}
          const prevRank = existing[channel]
          if (prevRank === undefined || rank < prevRank) {
            existing[channel] = rank
          }
          channelRanksById.set(versionId, existing)
        }

        // Execute 4-way parallel search across every active query in this round
        for (const qText of activeQueries) {
          let queryVector: readonly number[] | null = null
          if (runDense) {
            try {
              const emb = await deps.models.embed({
                texts: [qText],
                role: 'query',
                embedding_space_id: deps.config.runtime.embedding_space_id,
                deadline_ms: deps.config.runtime.rerank_deadline_ms,
              })
              totalModelCalls += 1
              const first = emb.vectors[0]
              if (first !== undefined) {
                queryVector = validateAndNormalizeEmbedding(first, deps.config.runtime.embedding_dim)
              }
            } catch {
              degradedChannels.add('dense')
            }
          }

          const [factBm25, factDense, mcBm25, mcDense, mmBm25, mmDense] = await Promise.all([
            !runBm25
              ? Promise.resolve(EMPTY_STORAGE_HITS)
              : deps.storage.searchBm25({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query: qText,
                valid_time: plan.valid_time,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit,
                activeOnly,
              }).catch(() => {
                degradedChannels.add('bm25')
                return EMPTY_STORAGE_HITS
              }),
            !runDense || queryVector === null
              ? Promise.resolve(EMPTY_STORAGE_HITS)
              : deps.storage.searchDense({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query_vector: queryVector,
                embedding_space_id: deps.config.runtime.embedding_space_id,
                valid_time: plan.valid_time,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit,
                activeOnly,
              }).catch(() => {
                degradedChannels.add('dense')
                return EMPTY_STORAGE_HITS
              }),
            !runBm25 || deps.storage.searchMemCellsBm25 === undefined
              ? Promise.resolve(EMPTY_MEMCELL_HITS)
              : deps.storage.searchMemCellsBm25({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query: qText,
                valid_time: plan.valid_time,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit,
              }).catch(() => EMPTY_MEMCELL_HITS),
            !runDense || queryVector === null || deps.storage.searchMemCellsDense === undefined
              ? Promise.resolve(EMPTY_MEMCELL_HITS)
              : deps.storage.searchMemCellsDense({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query_vector: queryVector,
                embedding_space_id: deps.config.runtime.embedding_space_id,
                valid_time: plan.valid_time,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit,
              }).catch(() => EMPTY_MEMCELL_HITS),
            !runBm25 || !includeMentalModels || deps.storage.searchMentalModelsBm25 === undefined
              ? Promise.resolve(EMPTY_MENTAL_MODEL_HITS)
              : deps.storage.searchMentalModelsBm25({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query: qText,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit: Math.min(20, limit),
              }).catch(() => EMPTY_MENTAL_MODEL_HITS),
            !runDense || !includeMentalModels || queryVector === null || deps.storage.searchMentalModelsDense === undefined
              ? Promise.resolve(EMPTY_MENTAL_MODEL_HITS)
              : deps.storage.searchMentalModelsDense({
                tenant_id: plan.scope.tenant_id,
                namespaces: plan.authorized_namespaces,
                query_vector: queryVector,
                embedding_space_id: deps.config.runtime.embedding_space_id,
                recorded_time_cutoff: plan.recorded_time_cutoff,
                limit: Math.min(20, limit),
              }).catch(() => EMPTY_MENTAL_MODEL_HITS),
          ])

          for (const h of factBm25) addRrfHit(h.memory_version_id, h.rank, 'bm25')
          for (const h of factDense) addRrfHit(h.memory_version_id, h.rank, 'dense')
          for (const h of mcBm25) addRrfHit(h.memory_version_id, h.rank, 'bm25')
          for (const h of mcDense) addRrfHit(h.memory_version_id, h.rank, 'dense')
          for (const h of mmBm25) addRrfHit(h.memory_version_id, h.rank, 'bm25')
          for (const h of mmDense) addRrfHit(h.memory_version_id, h.rank, 'dense')
        }

        // Branch 4: include scope_profile Mental Model cleanly when present
        for (const profId of scopeProfileIds) {
          if (!rrfScores.has(profId)) {
            addRrfHit(profId, 5, 'bm25')
          }
        }

        // Authoritatively re-verify live ACL, bitemporal visibility, and tombstones
        const baseVerified = await deps.storage.verifyLiveCandidates(
          plan.scope.tenant_id,
          plan.authorized_namespaces,
          [...rrfScores.keys()],
          plan.valid_time,
          plan.recorded_time_cutoff,
        )
        const verifiedLive = new Map<string, RetrievalCandidate>(baseVerified)

        // Branch 3: 1-2 hop Entity Graph traversal over active edges
        if (enableGraph) {
          const graphIds = await traverseEntityGraph(
            deps,
            plan,
            activeOnly,
            activeQueries.join(' '),
            focusEntities,
            [...baseVerified.values()],
          )
          const missingGraphIds = graphIds.filter(id => !verifiedLive.has(id))
          if (missingGraphIds.length > 0) {
            const verifiedGraph = await deps.storage.verifyLiveCandidates(
              plan.scope.tenant_id,
              plan.authorized_namespaces,
              missingGraphIds,
              plan.valid_time,
              plan.recorded_time_cutoff,
            )
            let gRank = 1
            for (const [vid, cand] of verifiedGraph.entries()) {
              verifiedLive.set(vid, cand)
              addRrfHit(vid, gRank, 'graph_ppr')
              gRank += 1
            }
          }
        }
        retrieveMs += Math.max(0, nowClock() - retStart)

        // Filter out superseded/invalidated facts on activeOnly queries
        const fusedSorted: RetrievalCandidate[] = [...verifiedLive.entries()]
          .filter(([, cand]) => {
            if (!activeOnly || cand.object_kind !== 'fact') return true
            return cand.valid_to === null
              && cand.epistemic_status !== 'superseded'
              && cand.epistemic_status !== 'invalidated'
          })
          .map(([vid, cand]) => {
            const rrf = rrfScores.get(vid) ?? 0
            const ranks = channelRanksById.get(vid) ?? {}
            return {
              ...cand,
              channel_ranks: ranks,
              rrf_score: rrf,
              retrieval_relevance_score: rrf,
              rerank_degraded: false,
              activation_weight: 1,
              utility_estimate: null,
              final_rank_score: rrf,
            }
          })
          .sort((a, b) => b.rrf_score - a.rrf_score || a.memory_version_id.localeCompare(b.memory_version_id))

        const rerankSlice = fusedSorted.slice(0, deps.config.recall.rerank_candidates)
        let reranked: readonly RetrievalCandidate[] = rerankSlice

        // Cross-Encoder Rerank (`bge-reranker-v2-m3`) on clean natural text against the active query
        if (rerankSlice.length > 0 && request.disable_reranker !== true) {
          const rrStart = nowClock()
          try {
            const rerankQuery = activeQueries.length === 1 ? (activeQueries[0] ?? plan.raw_query) : plan.raw_query
            const rr = await deps.models.rerank({
              query: rerankQuery,
              candidates: rerankSlice.map(c => ({
                id: c.memory_version_id,
                text: clipTextToMaxTokens(c.text, deps.config.recall.rerank_max_item_tokens, countTokens),
              })),
              deadline_ms: deps.config.runtime.rerank_deadline_ms,
            })
            rerankMs += Math.max(0, nowClock() - rrStart)
            totalModelCalls += 1
            const scoreById = new Map(rr.scores.map(s => [s.id, s]))
            reranked = rerankSlice.map((cand) => {
              const hit = scoreById.get(cand.memory_version_id)
              if (hit === undefined) return cand
              return {
                ...cand,
                rerank_logit: hit.raw_logit,
                retrieval_relevance_score: hit.normalized_score,
                final_rank_score: hit.normalized_score,
              }
            })
          } catch {
            rerankMs += Math.max(0, nowClock() - rrStart)
            degradedChannels.add('reranker')
            reranked = rerankSlice.map(c => ({ ...c, rerank_degraded: true }))
          }
        }

        // Merge round results preserving BOTH Hop-1 bridge evidence and Hop-2 / override evidence
        for (const cand of reranked) {
          visitedIds.add(cand.memory_version_id)
          const prev = evidenceById.get(cand.memory_version_id)
          if (prev === undefined || cand.final_rank_score > prev.final_rank_score) {
            evidenceById.set(cand.memory_version_id, cand)
          }
        }

        const currentRanked = [...evidenceById.values()].sort(
          (a, b) => b.final_rank_score - a.final_rank_score || a.memory_version_id.localeCompare(b.memory_version_id),
        )

        if (round >= plan.budget.max_rounds) {
          recallStatus = currentRanked.length > 0 ? 'sufficient' : 'no_evidence'
          break
        }

        // Un-gated MemR3 Reflective Verifier ("Knowing What is Missing")
        const verifyPrompt = buildRecallVerifierPrompt(
          JSON.stringify({
            round,
            max_rounds: plan.budget.max_rounds,
            query: plan.raw_query,
            evidence: currentRanked.slice(0, 12).map((c, idx) => ({
              rank: idx + 1,
              kind: c.object_kind,
              valid_from: c.valid_from,
              text: c.text.slice(0, 420),
            })),
            known_entities: focusEntities,
          }),
        )

        try {
          const verified = await deps.models.generateJson<unknown>({
            role: 'router_llm',
            task_type: 'recall_verifier',
            prompt_version: PROMPT_VERSIONS.recall_verifier,
            schema_version: 'recall_verifier.v3',
            system: verifyPrompt.system,
            user: verifyPrompt.user,
            input_source_ids: currentRanked.slice(0, 12).map(c => c.memory_version_id),
            max_output_tokens: deps.config.runtime.recall_max_output_tokens,
            deadline_ms: deps.config.runtime.llm_deadline_ms,
          })
          await deps.storage.recordModelRun({ ...verified.model_run, tenant_id: plan.scope.tenant_id })
          totalTokensUsed += verified.model_run.usage.input_tokens + verified.model_run.usage.output_tokens
          totalModelCalls += 1

          if (isPlainRecord(verified.data)) {
            const parsedStatus = parseRecallStatus(verified.data['status'])
            const parsedGaps = parseStringList(verified.data['missing_gaps'], 4)
            const parsedFollowUps = parseStringList(verified.data['follow_up_queries'], 2)
            const parsedFocus = parseStringList(verified.data['focus_entities'], 8)

            recallStatus = parsedStatus ?? (currentRanked.length > 0 ? 'sufficient' : 'no_evidence')
            missingGaps = parsedGaps

            if (recallStatus === 'sufficient' || recallStatus === 'no_evidence') {
              break
            }

            const freshFollowUps = parsedFollowUps.filter(
              q => q.toLowerCase() !== plan.raw_query.toLowerCase() && !followUpQueriesUsed.includes(q),
            )
            if (freshFollowUps.length === 0 && parsedFocus.length === 0) {
              break
            }
            activeQueries = freshFollowUps.length > 0
              ? freshFollowUps
              : [`${parsedFocus.join(' ')} ${plan.raw_query}`.trim()]
            for (const fq of activeQueries) followUpQueriesUsed.push(fq)
            focusEntities = [...new Set([...focusEntities, ...parsedFocus])]
            deps.telemetry.incrementCounter('memory_v3_recall_followups_total', 1, { round })
          } else {
            recallStatus = currentRanked.length > 0 ? 'sufficient' : 'no_evidence'
            break
          }
        } catch (err: unknown) {
          if (err instanceof MemoryPipelineError && err.code === 'LLM_NOT_CONFIGURED') {
            throw err
          }
          // Transient verifier failure stops cleanly with already-ranked Round-k evidence
          recallStatus = currentRanked.length > 0 ? 'sufficient' : 'no_evidence'
          break
        }
      }

      const finalCandidates = [...evidenceById.values()].sort(
        (a, b) => b.final_rank_score - a.final_rank_score || a.memory_version_id.localeCompare(b.memory_version_id),
      )

      const [watermarks, chronologicalChains] = await Promise.all([
        Promise.all(plan.authorized_namespaces.map(ns => deps.storage.getWatermarks(plan.scope.tenant_id, ns))),
        buildGenuineUpdateChains(deps, plan, finalCandidates),
      ])

      const evidenceState: EvidenceGapState = {
        round: roundsCompleted,
        raw_query: plan.raw_query,
        evidence: finalCandidates,
        counter_evidence: [],
        unresolved_gaps: recallStatus === 'sufficient' ? [] : missingGaps,
        visited_ids: [...visitedIds],
        remaining_budget: {
          remaining_tokens: Math.max(0, plan.budget.memory_tokens - totalTokensUsed),
          remaining_seconds: Math.max(0, plan.budget.deadline_ms - (nowClock() - t0)) / 1000,
          remaining_calls: Math.max(0, plan.budget.max_calls - totalModelCalls),
        },
        stall_rounds: 0,
        terminal_action: finalCandidates.length > 0 && recallStatus !== 'no_evidence' ? 'answer' : 'abstain',
        stop_reason: `recall_${recallStatus}`,
      }

      deps.telemetry.recordHistogram('memory_retrieve_latency_ms', Math.max(0, nowClock() - t0), {
        rounds: roundsCompleted,
        status: recallStatus,
      })

      return {
        query_id: plan.query_id,
        plan: { ...plan, rewrites: followUpQueriesUsed },
        candidates: finalCandidates,
        counter_evidence: [],
        ...(chronologicalChains.length > 0 ? { chronological_chains: chronologicalChains } : {}),
        evidence_state: evidenceState,
        recall_status: recallStatus,
        follow_up_queries_used: followUpQueriesUsed,
        watermarks,
        degraded_channels: [...degradedChannels],
        cost: {
          route_ms: 0,
          retrieve_ms: retrieveMs,
          expand_ms: 0,
          rerank_ms: rerankMs,
          pack_ms: 0,
          verify_ms: 0,
          tokens_used: totalTokensUsed,
          model_calls: totalModelCalls,
        },
      }
    },
  )
}
