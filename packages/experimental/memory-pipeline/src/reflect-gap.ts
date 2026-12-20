/**
 * Stage 2 Homogeneous Cross-Encoder Scoring and Bounded Schema-Driven Reflection Gap Loop
 * (`assess_evidence_gap.v9`).
 * Fuses multi-scale `L0 ∪ L1 ∪ L2 ∪ L3` discovery hits via RRF, scores self-describing
 * `canonical_text` homogeneously without neighbor window usurpation, calibrates logits via
 * monotone Logistic scaling, and runs up to `max_gap_rounds` masked supplementary retrieval rounds.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/reflect-gap
 */

import type {
  V9TemporalWindow,
  V9UnifiedStorageHit,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { ASSESS_EVIDENCE_GAP_V9_SCHEMA } from './adapters/structured-task.ts'
import { embedInSelectedSpace, type EmbeddingDependencies } from './embedding-selection.ts'
import { MemoryPipelineError } from './errors.ts'
import { runQueryAwareEntityPpr } from './graph-ppr.ts'
import type { CompleteMemoryStoragePort, MemoryMathPort } from './ports.ts'
import { buildAssessEvidenceGapPrompt, PROMPT_VERSIONS } from './prompts.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  QualifiedNamespace,
  UnifiedMemoryCandidate,
} from './types.ts'
import {
  compareStringsDeterministic,
  isLlmNotConfiguredError,
  withTransientRetry,
} from './utils.ts'

/** Dependencies required for Stage 2 homogeneous scoring and evidence-gap reflection. */
export interface ReflectGapDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly math: MemoryMathPort
  readonly telemetry: MemoryTelemetry
}

/** Result of Stage 2 homogeneous scoring and bounded evidence-gap reflection. */
export interface ReflectGapResult {
  readonly candidates: readonly UnifiedMemoryCandidate[]
  readonly gap_rounds_used: number
  readonly unresolved_gaps: readonly string[]
  readonly rerank_tokens: number
  readonly model_calls: number
  readonly rerank_degraded: boolean
}

function formatIsoBrief(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso.slice(0, 16)
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * Format a homogeneous `V9UnifiedStorageHit` into self-describing `canonical_text` carrying its
 * objective valid-time interval and speaker/scale header so cross-encoder scoring and packing
 * never depend on external window replacement.
 * @param hit - Homogeneous storage hit (`L0`, `L1`, `L2`, or `L3`).
 * @returns Self-describing canonical representation.
 */
export function formatCanonicalCandidateText(hit: V9UnifiedStorageHit): string {
  const start = formatIsoBrief(hit.valid_from)
  const interval = hit.valid_to !== null
    ? `${start} .. ${formatIsoBrief(hit.valid_to)} | superseded`
    : hit.granularity === 'assertion' && hit.supersedes_ids.length > 0
      ? `${start} | updated`
      : start
  let label: string
  switch (hit.granularity) {
    case 'source_unit':
      label = hit.speaker_id !== undefined && hit.speaker_id.trim().length > 0 ? hit.speaker_id.trim() : 'Source'
      break
    case 'episode':
      label = 'Episode'
      break
    case 'assertion':
      label = 'Fact'
      break
    case 'synthesis':
      label = 'Summary'
      break
  }
  return `[${interval}] ${label}: ${hit.text}`
}

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-Math.min(60, x))
    return 1 / (1 + z)
  }
  const z = Math.exp(Math.max(-60, x))
  return z / (1 + z)
}

/**
 * Fuse multi-channel discovery hits (`dense`, `bm25`, `temporal`, `ppr`) into deduplicated
 * {@link UnifiedMemoryCandidate}s via equal-weight Reciprocal Rank Fusion (`rrf_k`).
 * @param math - Verified mathematical primitives port.
 * @param rrfK - Positive RRF smoothing constant from `config.recall.rrf_k`.
 * @param channels - Ranked channel hit lists plus optional in-place `L0` lineage maps.
 * @returns RRF-ordered homogeneous multi-scale candidates.
 */
export function fuseUnifiedDiscoveryChannels(
  math: MemoryMathPort,
  rrfK: number,
  channels: {
    readonly dense: readonly V9UnifiedStorageHit[]
    readonly bm25: readonly V9UnifiedStorageHit[]
    readonly temporal: readonly V9UnifiedStorageHit[]
    readonly ppr: readonly V9UnifiedStorageHit[]
    readonly l0SupersededLineage?: ReadonlyMap<string, readonly string[]> | undefined
    readonly l0ExtendedLineage?: ReadonlyMap<string, readonly string[]> | undefined
    readonly gapRound?: number | undefined
  },
): UnifiedMemoryCandidate[] {
  const byId = new Map<string, {
    hit: V9UnifiedStorageHit
    dense?: number
    bm25?: number
    temporal?: number
    ppr?: number
  }>()

  const ingest = (list: readonly V9UnifiedStorageHit[], key: 'dense' | 'bm25' | 'temporal' | 'ppr'): void => {
    for (let i = 0; i < list.length; i += 1) {
      const hit = list[i]
      if (hit === undefined) continue
      const rank = hit.rank > 0 ? hit.rank : i + 1
      const existing = byId.get(hit.node_id)
      if (existing === undefined) {
        byId.set(hit.node_id, {
          hit,
          ...(key === 'dense' ? { dense: rank } : {}),
          ...(key === 'bm25' ? { bm25: rank } : {}),
          ...(key === 'temporal' ? { temporal: rank } : {}),
          ...(key === 'ppr' ? { ppr: rank } : {}),
        })
      } else {
        if (existing.hit.embedding === undefined && hit.embedding !== undefined) {
          existing.hit = { ...existing.hit, embedding: hit.embedding }
        }
        if (key === 'dense') existing.dense = existing.dense === undefined ? rank : Math.min(existing.dense, rank)
        else if (key === 'bm25') existing.bm25 = existing.bm25 === undefined ? rank : Math.min(existing.bm25, rank)
        else if (key === 'temporal') existing.temporal = existing.temporal === undefined ? rank : Math.min(existing.temporal, rank)
        else existing.ppr = existing.ppr === undefined ? rank : Math.min(existing.ppr, rank)
      }
    }
  }

  ingest(channels.dense, 'dense')
  ingest(channels.bm25, 'bm25')
  ingest(channels.temporal, 'temporal')
  ingest(channels.ppr, 'ppr')

  const fused: UnifiedMemoryCandidate[] = []
  for (const entry of byId.values()) {
    const ranks: { readonly rank: number; readonly weight: number }[] = []
    if (entry.dense !== undefined) ranks.push({ rank: entry.dense, weight: 1 })
    if (entry.bm25 !== undefined) ranks.push({ rank: entry.bm25, weight: 1 })
    if (entry.temporal !== undefined) ranks.push({ rank: entry.temporal, weight: 1 })
    if (entry.ppr !== undefined) ranks.push({ rank: entry.ppr, weight: 1 })
    const rrfScore = ranks.length > 0 ? math.computeRrf(ranks, rrfK) : 0
    const hit = entry.hit
    const extraSup = channels.l0SupersededLineage?.get(hit.node_id) ?? []
    const extraExt = channels.l0ExtendedLineage?.get(hit.node_id) ?? []
    const supersedesIds = extraSup.length === 0 ? hit.supersedes_ids : [...new Set([...hit.supersedes_ids, ...extraSup])]
    const extendsIds = extraExt.length === 0 ? hit.extends_ids : [...new Set([...hit.extends_ids, ...extraExt])]

    fused.push({
      node_id: hit.node_id,
      tenant_id: hit.tenant_id,
      namespace: hit.namespace,
      granularity: hit.granularity,
      canonical_text: formatCanonicalCandidateText(hit),
      raw_text: hit.text,
      valid_from: hit.valid_from,
      valid_to: hit.valid_to,
      recorded_from: hit.recorded_from,
      recorded_to: hit.recorded_to,
      ...(hit.session_id === undefined ? {} : { session_id: hit.session_id }),
      ...(hit.sequence === undefined ? {} : { sequence: hit.sequence }),
      ...(hit.speaker_id === undefined ? {} : { speaker_id: hit.speaker_id }),
      ...(hit.speaker_role === undefined ? {} : { speaker_role: hit.speaker_role }),
      ...(hit.epistemic_kind === undefined ? {} : { epistemic_kind: hit.epistemic_kind }),
      ...(hit.epistemic_status === undefined ? {} : { epistemic_status: hit.epistemic_status }),
      support_groups: hit.support_groups,
      ...(hit.exact_span === undefined ? {} : { exact_span: hit.exact_span }),
      ...(hit.embedding === undefined ? {} : { embedding: hit.embedding }),
      supersedes_ids: supersedesIds,
      extends_ids: extendsIds,
      rrf_score: rrfScore,
      calibrated_relevance: sigmoid(rrfScore * 20 - 1),
      channel_ranks: {
        ...(entry.dense === undefined ? {} : { dense: entry.dense }),
        ...(entry.bm25 === undefined ? {} : { bm25: entry.bm25 }),
        ...(entry.temporal === undefined ? {} : { temporal: entry.temporal }),
        ...(entry.ppr === undefined ? {} : { ppr: entry.ppr }),
        ...(channels.gapRound === undefined ? {} : { gap_round: channels.gapRound }),
      },
    })
  }

  fused.sort((a, b) => (b.rrf_score - a.rrf_score) || compareStringsDeterministic(a.node_id, b.node_id))
  return fused
}

async function rerankHomogeneousBatch(
  deps: ReflectGapDeps,
  query: string,
  candidates: readonly UnifiedMemoryCandidate[],
  disableReranker: boolean,
  rerankBudget: number,
): Promise<{
  readonly scored: UnifiedMemoryCandidate[]
  readonly tokensUsed: number
  readonly modelCalls: number
  readonly degraded: boolean
}> {
  if (candidates.length === 0) {
    return { scored: [], tokensUsed: 0, modelCalls: 0, degraded: false }
  }
  if (disableReranker || rerankBudget <= 0) {
    const maxRrf = Math.max(1e-6, ...candidates.map(c => c.rrf_score))
    return {
      scored: candidates.map(c => ({
        ...c,
        calibrated_relevance: Math.max(1e-4, Math.min(0.999, c.rrf_score / maxRrf)),
      })),
      tokensUsed: 0,
      modelCalls: 0,
      degraded: false,
    }
  }

  const head = candidates.slice(0, rerankBudget)
  const tail = candidates.slice(rerankBudget)
  try {
    const res = await deps.models.rerank({
      query,
      candidates: head.map(c => ({ id: c.node_id, text: c.canonical_text })),
      deadline_ms: deps.config.runtime.rerank_deadline_ms,
    })
    const scoreById = new Map(res.scores.map(s => [s.id, s]))
    let minHeadRel = 1
    const scoredHead = head.map((c) => {
      const entry = scoreById.get(c.node_id)
      if (entry === undefined || !Number.isFinite(entry.raw_logit)) return c
      const rel = Number.isFinite(entry.normalized_score) && entry.normalized_score > 0 && entry.normalized_score < 1
        ? entry.normalized_score
        : sigmoid(entry.raw_logit)
      if (rel < minHeadRel) minHeadRel = rel
      return {
        ...c,
        rerank_logit: entry.raw_logit,
        calibrated_relevance: rel,
      }
    })
    const maxTailRrf = Math.max(1e-6, ...tail.map(c => c.rrf_score))
    const tailCeiling = Math.max(1e-4, minHeadRel * 0.5)
    const scoredTail = tail.map(c => ({
      ...c,
      calibrated_relevance: maxTailRrf > 0 ? tailCeiling * (c.rrf_score / maxTailRrf) : 0,
    }))
    const merged = [...scoredHead, ...scoredTail]
    merged.sort((a, b) =>
      (b.calibrated_relevance - a.calibrated_relevance)
      || (b.rrf_score - a.rrf_score)
      || compareStringsDeterministic(a.node_id, b.node_id))
    return {
      scored: merged,
      tokensUsed: res.tokens_used,
      modelCalls: 1,
      degraded: false,
    }
  } catch {
    const maxRrf = Math.max(1e-6, ...candidates.map(c => c.rrf_score))
    return {
      scored: candidates.map(c => ({
        ...c,
        calibrated_relevance: Math.max(1e-4, Math.min(0.999, c.rrf_score / maxRrf)),
      })),
      tokensUsed: 0,
      modelCalls: 0,
      degraded: true,
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseGapAssessment(raw: unknown, maxQueries: number): { readonly sufficient: boolean; readonly queries: readonly string[] } {
  if (!isPlainRecord(raw)) return { sufficient: true, queries: [] }
  const sufficient = raw['sufficient'] === true
  if (sufficient || !Array.isArray(raw['gap_queries'])) return { sufficient: true, queries: [] }
  const queries: string[] = []
  const seen = new Set<string>()
  for (const item of raw['gap_queries']) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    queries.push(trimmed)
    if (queries.length >= maxQueries) break
  }
  return { sufficient: queries.length === 0, queries }
}

/**
 * Score initial Stage 1 candidates homogeneously via Cross-Encoder + Logistic calibration, then
 * execute up to `config.recall.max_gap_rounds` masked schema-driven reflection gap rounds.
 * Gracefully degrades to `0` reflection rounds when no LLM is bound or `max_gap_rounds === 0`.
 * @param deps - Storage, model runtime, math kernel, config, and telemetry.
 * @param input - Query, initial fused candidates, temporal window, cutoff, and execution toggles.
 * @returns Calibrated homogeneous candidate pool and reflection telemetry.
 */
export async function scoreAndReflectEvidenceGaps(
  deps: ReflectGapDeps,
  input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly initial_candidates: readonly UnifiedMemoryCandidate[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
    readonly granularities?: readonly V9UnifiedStorageHit['granularity'][] | undefined
    readonly disable_reranker: boolean
    readonly graph_expansion: boolean
    readonly allow_reflection: boolean
  },
): Promise<ReflectGapResult> {
  const rerankLimit = deps.config.recall.rerank_candidates
  const initialScore = await rerankHomogeneousBatch(
    deps,
    input.query,
    input.initial_candidates,
    input.disable_reranker,
    rerankLimit,
  )

  const pool = new Map<string, UnifiedMemoryCandidate>()
  const shownToAssessorIds = new Set<string>()
  for (const cand of initialScore.scored) {
    pool.set(cand.node_id, cand)
  }

  let totalTokens = initialScore.tokensUsed
  let totalCalls = initialScore.modelCalls
  let rerankDegraded = initialScore.degraded
  let gapRoundsUsed = 0
  let unresolvedGaps: readonly string[] = []

  const maxRounds = input.allow_reflection ? deps.config.recall.max_gap_rounds : 0
  const maxQueries = deps.config.recall.max_gap_queries_per_round
  const branchLimit = Math.min(24, deps.config.recall.candidate_per_branch)

  for (let round = 1; round <= maxRounds && maxQueries > 0; round += 1) {
    const currentTop = [...pool.values()]
      .sort((a, b) =>
        (b.calibrated_relevance - a.calibrated_relevance)
        || (b.rrf_score - a.rrf_score)
        || compareStringsDeterministic(a.node_id, b.node_id))
      .slice(0, 20)
    for (const c of currentTop) shownToAssessorIds.add(c.node_id)

    const payload = JSON.stringify({
      query: input.query,
      max_gap_queries: maxQueries,
      top_evidence: currentTop.map(c => ({
        granularity: c.granularity,
        status: c.valid_to === null ? 'active' : 'superseded',
        valid_from: c.valid_from,
        valid_to: c.valid_to,
        text: c.raw_text,
      })),
    })
    const prompt = buildAssessEvidenceGapPrompt(payload)

    let assessment: { readonly sufficient: boolean; readonly queries: readonly string[] }
    try {
      const generated = await withTransientRetry(
        () => deps.models.generateJson({
          role: 'router_llm',
          task_type: 'assess_evidence_gap',
          prompt_version: PROMPT_VERSIONS.assess_evidence_gap,
          schema_version: 'assess_evidence_gap.v9',
          response_schema: ASSESS_EVIDENCE_GAP_V9_SCHEMA,
          system: prompt.system,
          user: prompt.user,
          input_source_ids: [...new Set(currentTop.flatMap(c => c.support_groups.flatMap(g => g.map(r => r.observation_id))))],
          max_output_tokens: 512,
          deadline_ms: deps.config.runtime.llm_deadline_ms,
        }),
        {
          maxRetries: Math.min(1, deps.config.runtime.transient_retry_attempts),
          baseMs: deps.config.runtime.transient_retry_base_ms,
        },
      )
      await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: input.tenant_id })
      totalCalls += 1
      totalTokens += generated.model_run.usage.input_tokens + generated.model_run.usage.output_tokens
      assessment = parseGapAssessment(generated.data, maxQueries)
    } catch (error: unknown) {
      if (error instanceof MemoryPipelineError && error.code === 'LLM_NOT_CONFIGURED') throw error
      if (isLlmNotConfiguredError(error)) break
      break
    }

    if (assessment.sufficient || assessment.queries.length === 0) {
      unresolvedGaps = []
      break
    }
    gapRoundsUsed += 1

    // Embed supplementary gap queries in one batch when embedding space is active.
    let gapVectors: readonly (readonly number[] | undefined)[] = assessment.queries.map(() => undefined)
    if (input.embedding_space_id !== undefined) {
      try {
        const emb = await embedInSelectedSpace(deps, {
          texts: assessment.queries,
          role: 'query',
          deadline_ms: deps.config.runtime.rerank_deadline_ms,
        })
        gapVectors = emb.vectors
        totalTokens += emb.tokens_used
        totalCalls += 1
      } catch {
        // Proceed with BM25 and entity-incidence PPR when query embedding fails.
      }
    }

    const excludeList = [...shownToAssessorIds]
    const perQueryFused: { readonly gapQuery: string; readonly candidates: readonly UnifiedMemoryCandidate[] }[] = []
    const emptyHits: readonly V9UnifiedStorageHit[] = []

    await Promise.all(
      assessment.queries.map(async (gapQuery, qIdx) => {
        const qVec = gapVectors[qIdx]
        const [dHits, bHits] = await Promise.all([
          qVec !== undefined && input.embedding_space_id !== undefined
            ? deps.storage.searchUnifiedDense({
              tenant_id: input.tenant_id,
              namespaces: input.namespaces,
              query_vector: qVec,
              embedding_space_id: input.embedding_space_id,
              temporal_window: input.temporal_window,
              recorded_time_cutoff: input.recorded_time_cutoff,
              ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
              exclude_node_ids: excludeList,
              limit: branchLimit,
            }).catch(() => emptyHits)
            : Promise.resolve(emptyHits),
          deps.storage.searchUnifiedBm25({
            tenant_id: input.tenant_id,
            namespaces: input.namespaces,
            query: gapQuery,
            temporal_window: input.temporal_window,
            recorded_time_cutoff: input.recorded_time_cutoff,
            ...(input.embedding_space_id === undefined ? {} : { embedding_space_id: input.embedding_space_id }),
            ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
            exclude_node_ids: excludeList,
            limit: branchLimit,
          }).catch(() => emptyHits),
        ])
        const qDense = dHits.filter(h => !shownToAssessorIds.has(h.node_id))
        const qBm25 = bHits.filter(h => !shownToAssessorIds.has(h.node_id))
        let qPpr: V9UnifiedStorageHit[] = []
        let qSupLineage = new Map<string, readonly string[]>()
        let qExtLineage = new Map<string, readonly string[]>()

        if (input.graph_expansion) {
          const pprRes = await runQueryAwareEntityPpr(deps, {
            tenant_id: input.tenant_id,
            namespaces: input.namespaces,
            query: gapQuery,
            query_vector: qVec,
            explicit_entities: [],
            seed_hits: [...dHits, ...bHits],
            temporal_window: input.temporal_window,
            recorded_time_cutoff: input.recorded_time_cutoff,
            ...(input.embedding_space_id === undefined ? {} : { embedding_space_id: input.embedding_space_id }),
            exclude_node_ids: excludeList,
            ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
            limit: branchLimit,
          }).catch(() => ({
            hits: emptyHits,
            l0SupersededLineage: new Map<string, readonly string[]>(),
            l0ExtendedLineage: new Map<string, readonly string[]>(),
          }))
          qPpr = pprRes.hits.filter(h => !shownToAssessorIds.has(h.node_id))
          qSupLineage = new Map(pprRes.l0SupersededLineage)
          qExtLineage = new Map(pprRes.l0ExtendedLineage)
        }

        const fused = fuseUnifiedDiscoveryChannels(deps.math, deps.config.recall.rrf_k, {
          dense: qDense,
          bm25: qBm25,
          temporal: [],
          ppr: qPpr,
          l0SupersededLineage: qSupLineage,
          l0ExtendedLineage: qExtLineage,
          gapRound: round,
        }).filter(c => !shownToAssessorIds.has(c.node_id))

        if (fused.length > 0) {
          perQueryFused.push({ gapQuery, candidates: fused })
        }
      }),
    )

    const filledQueries = new Set(perQueryFused.map(item => item.gapQuery))
    unresolvedGaps = assessment.queries.filter(gapQuery => !filledQueries.has(gapQuery))
    if (perQueryFused.length === 0) break

    // Score each supplementary gap query's candidates against its own targeted `gapQuery` so
    // intermediate multi-hop bridges are calibrated by how well they answer the missing hop,
    // upgrading low-ranked Round-0 candidates in `pool` when they directly answer a gap query.
    const roundMerged = new Map<string, UnifiedMemoryCandidate>()
    for (const item of perQueryFused) {
      const novelScored = await rerankHomogeneousBatch(
        deps,
        item.gapQuery,
        item.candidates,
        input.disable_reranker,
        Math.min(rerankLimit, item.candidates.length),
      )
      totalTokens += novelScored.tokensUsed
      totalCalls += novelScored.modelCalls
      if (novelScored.degraded) rerankDegraded = true

      for (const cand of novelScored.scored) {
        const prev = roundMerged.get(cand.node_id)
        if (
          prev === undefined
          || cand.calibrated_relevance > prev.calibrated_relevance
          || (cand.calibrated_relevance === prev.calibrated_relevance && cand.rrf_score > prev.rrf_score)
        ) {
          roundMerged.set(cand.node_id, cand)
        }
      }
    }

    for (const cand of roundMerged.values()) {
      const existing = pool.get(cand.node_id)
      if (
        existing === undefined
        || cand.calibrated_relevance > existing.calibrated_relevance
        || (cand.calibrated_relevance === existing.calibrated_relevance && cand.rrf_score > existing.rrf_score)
      ) {
        pool.set(cand.node_id, cand)
      }
    }
  }

  const finalList = [...pool.values()].sort(
    (a, b) => (b.calibrated_relevance - a.calibrated_relevance)
      || (b.rrf_score - a.rrf_score)
      || compareStringsDeterministic(a.node_id, b.node_id),
  )
  return {
    candidates: finalList.slice(0, deps.config.recall.max_returned_candidates),
    gap_rounds_used: gapRoundsUsed,
    unresolved_gaps: unresolvedGaps,
    rerank_tokens: totalTokens,
    model_calls: totalCalls,
    rerank_degraded: rerankDegraded,
  }
}
