/**
 * Stage 3 Context Pack Composition & Transactional Read Linearization Gate (`composeContextPack`).
 * Delegates selection and chronological rendering to single-pass CELF submodular facility-location
 * packing (`submodular-pack.ts`), verifies every admitted version inside `finalizeReadLinearization`,
 * and seals the issued pack via {@link ContextPackCitationBinding}.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/compose
 */

import { randomUUID } from 'node:crypto'
import type { ReaderEvidenceReceipt } from '@moonweaveai/orsus-experimental-memory-embedded'
import type { ContextPackCitationBinding } from './citations.ts'
import { MemoryPipelineError } from './errors.ts'
import { createFactControlAdmission } from './fact-controls.ts'
import type { MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { resolveReaderTokenCounter } from './reader-tokens.ts'
import { packUnifiedCandidatesCelf, type CelfPackResult, type ObservationSpeakerMeta } from './submodular-pack.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  AllocatedMemoryBudget,
  ContextBudgetBreakdown,
  ContextPack,
  ContextPackItem,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  RetrievalCandidate,
  RetrievalResult,
  UnifiedMemoryCandidate,
} from './types.ts'
import { authorizeNamespace } from './utils.ts'

/** Inputs defining exact tokenizer context limits (`CTX-01`). */
export interface ContextBudgetInput {
  readonly c_ctx: number
  readonly b_sys: number
  readonly b_user: number
  readonly b_tools: number
  readonly b_recent: number
  readonly b_out: number
  readonly b_margin: number
}

/** Request payload for Context Pack composition (`POST /v1/context:build`). */
export interface BuildContextPackRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly retrieval: RetrievalResult
  readonly budget: ContextBudgetInput | AllocatedMemoryBudget
  /** When false, omit speaker attribution from the rendered source header only. */
  readonly include_source_speaker?: boolean | undefined
}

/** Dependencies required to compose a Context Pack. */
export interface ComposeDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly now?: () => Date
  readonly citationBinding?: ContextPackCitationBinding | undefined
}

/**
 * Compute exact available memory token budget `B_mem = max(0, C_ctx - B_sys - B_user - B_tools - B_recent - B_out - B_margin)`.
 * @param input - Per-section token reservations under the answer model's tokenizer.
 * @returns Complete {@link ContextBudgetBreakdown}.
 */
export function computeExactMemoryBudget(input: ContextBudgetInput): ContextBudgetBreakdown {
  const fields: readonly [string, number][] = [
    ['c_ctx', input.c_ctx],
    ['b_sys', input.b_sys],
    ['b_user', input.b_user],
    ['b_tools', input.b_tools],
    ['b_recent', input.b_recent],
    ['b_out', input.b_out],
    ['b_margin', input.b_margin],
  ]
  for (const [name, val] of fields) {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `Context budget component "${name}" must be a non-negative safe integer`,
      })
    }
  }
  const bMem = Math.max(
    0,
    input.c_ctx - input.b_sys - input.b_user - input.b_tools - input.b_recent - input.b_out - input.b_margin,
  )
  return { ...input, b_mem: bMem }
}

function resolveContextBudget(input: BuildContextPackRequest['budget']): ContextPack['budget'] {
  if (!('memory_tokens' in input)) return computeExactMemoryBudget(input)
  if (!Number.isSafeInteger(input.memory_tokens) || input.memory_tokens < 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'memory_tokens must be a non-negative safe integer',
    })
  }
  return { ...input, b_mem: input.memory_tokens }
}

function refPrefixOf(kind: RetrievalCandidate['object_kind']): string {
  switch (kind) {
    case 'fact':
      return 'F'
    case 'episode':
      return 'E'
    case 'procedure':
      return 'P'
    case 'raw_passage':
      return 'L0'
    case 'trajectory':
      return 'T'
    case 'raw_observation':
      return 'O'
    case 'memcell':
      return 'MC'
    case 'mental_model':
      return 'MM'
  }
}

function toLegacyContextItem(
  cand: RetrievalCandidate,
  countTokens: (text: string) => number,
): ContextPackItem {
  const ref = `${refPrefixOf(cand.object_kind)}:${cand.object_id}:v${String(cand.revision)}`
  const sourceRefs = cand.source_refs.map(r => `O:${r.observation_id}[${String(r.start)}:${String(r.end)}]`)
  return {
    ref,
    memory_version_id: cand.memory_version_id,
    object_kind: cand.object_kind,
    namespace: cand.namespace,
    object_id: cand.object_id,
    layer: cand.layer,
    text: cand.text,
    epistemic_kind: cand.epistemic_kind,
    ...(cand.object_kind === 'fact' && cand.epistemic_status !== 'unassessed'
      ? { epistemic_status: cand.epistemic_status } : {}),
    valid_time: [cand.valid_from, cand.valid_to],
    recorded_at: cand.recorded_from,
    source_refs: sourceRefs,
    token_count: Math.max(1, countTokens(cand.text)),
    mandatory: false,
    ...(cand.session_id === undefined ? {} : { session_id: cand.session_id }),
    ...(cand.sequence === undefined ? {} : { sequence: cand.sequence }),
    ...(cand.speaker_role === undefined ? {} : { speaker_role: cand.speaker_role }),
    ...(cand.epistemic_role === undefined ? {} : { epistemic_role: cand.epistemic_role }),
    ...(cand.superseded_fact_ids === undefined ? {} : { superseded_fact_ids: cand.superseded_fact_ids }),
  }
}

/**
 * Select candidates strictly in calibrated relevance order within the reader budget (zero manual
 * pinning or tiered quotas).
 * @param candidates - Relevance-sorted candidates from `recallMemory`.
 * @param bMem - Available reader token budget.
 * @param countTokens - Tokenizer callback.
 * @param fitsRendered - Optional budget check for the full proposed rendering.
 * @returns Relevance-ordered {@link ContextPackItem} list and token total.
 */
export function selectRelevanceOrderedItems(
  candidates: readonly RetrievalCandidate[],
  bMem: number,
  countTokens: (text: string) => number,
  fitsRendered?: (items: readonly ContextPackItem[]) => boolean,
): {
  readonly selected: readonly ContextPackItem[]
  readonly totalTokens: number
} {
  if (bMem <= 0) return { selected: [], totalTokens: 0 }
  const seen = new Set<string>()
  const items = candidates.flatMap((candidate) => {
    if (seen.has(candidate.memory_version_id)) return []
    seen.add(candidate.memory_version_id)
    return [toLegacyContextItem(candidate, countTokens)]
  })
  let usedTokens = 0
  const selected: ContextPackItem[] = []
  for (const item of items) {
    const fits = fitsRendered === undefined
      ? usedTokens + item.token_count <= bMem
      : fitsRendered([...selected, item])
    if (fits) {
      selected.push(item)
      usedTokens += item.token_count
    }
  }
  return { selected, totalTokens: usedTokens }
}

function adaptLegacyCandidateToUnified(
  tenantId: string,
  cand: RetrievalCandidate,
): UnifiedMemoryCandidate {
  const granularity: UnifiedMemoryCandidate['granularity'] = cand.object_kind === 'raw_passage' || cand.object_kind === 'raw_observation'
    ? 'source_unit'
    : cand.object_kind === 'episode' || cand.object_kind === 'memcell'
      ? 'episode'
      : cand.object_kind === 'mental_model'
        ? 'synthesis'
        : 'assertion'
  const exactSpan = granularity === 'source_unit' ? cand.source_refs[0] : undefined
  return {
    node_id: cand.memory_version_id,
    tenant_id: tenantId,
    namespace: cand.namespace,
    granularity,
    canonical_text: cand.text,
    raw_text: cand.text,
    valid_from: cand.valid_from ?? cand.recorded_from,
    valid_to: cand.valid_to,
    recorded_from: cand.recorded_from,
    recorded_to: null,
    ...(cand.session_id === undefined ? {} : { session_id: cand.session_id }),
    ...(cand.sequence === undefined ? {} : { sequence: cand.sequence }),
    ...(cand.epistemic_role === undefined ? {} : { speaker_role: cand.epistemic_role }),
    epistemic_kind: cand.epistemic_kind,
    epistemic_status: cand.epistemic_status,
    support_groups: cand.source_refs.length > 0 ? [cand.source_refs] : [],
    ...(exactSpan === undefined ? {} : { exact_span: exactSpan }),
    supersedes_ids: cand.superseded_fact_ids ?? [],
    extends_ids: [],
    rrf_score: cand.rrf_score,
    ...(cand.rerank_logit === undefined ? {} : { rerank_logit: cand.rerank_logit }),
    calibrated_relevance: Number.isFinite(cand.final_rank_score) && cand.final_rank_score > 0
      ? cand.final_rank_score
      : Math.max(1e-4, cand.rrf_score),
    channel_ranks: {
      ...(cand.channel_ranks.dense === undefined ? {} : { dense: cand.channel_ranks.dense }),
      ...(cand.channel_ranks.bm25 === undefined ? {} : { bm25: cand.channel_ranks.bm25 }),
      ...(cand.channel_ranks.temporal === undefined ? {} : { temporal: cand.channel_ranks.temporal }),
      ...(cand.channel_ranks.graph_ppr === undefined ? {} : { ppr: cand.channel_ranks.graph_ppr }),
    },
  }
}

function toReaderEvidenceReceipt(packed: CelfPackResult): ReaderEvidenceReceipt {
  return {
    reader_presented_ids: packed.reader_presented_ids,
    supporting_navigation_ids: packed.supporting_navigation_ids,
    presented_source_spans: packed.presented_source_spans,
    presented_source_groups: packed.presented_source_spans.map(span => ({
      anchor_memory_version_id: span.memory_version_id,
      member_memory_version_ids: [span.memory_version_id],
    })),
    presented_rendered_sha256: packed.body_sha256,
  }
}

/**
 * Compose a reader-ready {@link ContextPack} using single-pass CELF submodular packing over
 * homogeneous `L0`-`L3` candidates, linearized atomically through `finalizeReadLinearization`
 * and sealed with {@link ContextPackCitationBinding}.
 * @param deps - Storage, model runtime, config, telemetry, clock, and citation binder.
 * @param principal - Server-authenticated principal.
 * @param request - Scoped retrieval result and shared reader token budget.
 * @returns Budgeted chronological Context Pack with committed exposure receipt.
 */
export async function composeContextPack(
  deps: ComposeDeps,
  principal: PrincipalContext,
  request: BuildContextPackRequest,
): Promise<ContextPack> {
  return deps.telemetry.trace(
    'memory.v9.compose',
    { namespace: request.namespace, query_id: request.retrieval.query_id },
    async () => {
      const scope = authorizeNamespace(principal, request.namespace, 'read', request.tenant_id)
      const { plan } = request.retrieval
      if (plan.scope.tenant_id !== scope.tenant_id || plan.scope.namespace !== scope.namespace) {
        throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Recall scope does not match the context request' })
      }
      if (plan.scope.acl_version !== scope.acl_version) {
        throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'Recall authorization changed. Search again.' })
      }
      const namespaces = plan.authorized_namespaces.map(namespace =>
        authorizeNamespace(principal, namespace, 'read', scope.tenant_id).namespace,
      )
      const authorized = new Set(namespaces)
      if (request.retrieval.candidates.some(item => !authorized.has(item.namespace))) {
        throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Recall candidate is outside the authorized scopes' })
      }

      const controls = await createFactControlAdmission(deps.storage, scope.tenant_id, namespaces)
      const { count, measurement } = await resolveReaderTokenCounter(deps.config.recall.reader_tokenizer, deps.models)
      const requestedBudget = resolveContextBudget(request.budget)
      const cap = Math.min(requestedBudget.b_mem, plan.budget.memory_tokens, deps.config.recall.max_context_tokens)
      const budget = { ...requestedBudget, b_mem: cap }
      const nowIso = (deps.now ?? (() => new Date()))().toISOString()
      const contextPackId = `ctx_${randomUUID().replaceAll('-', '').slice(0, 18)}`
      const factTime = plan.fact_valid_time ?? plan.valid_time

      // Normalize input candidates into homogeneous UnifiedMemoryCandidate pool.
      const baseUnified: readonly UnifiedMemoryCandidate[] = request.retrieval.unified_candidates !== undefined
        ? request.retrieval.unified_candidates
        : request.retrieval.candidates.map(c => adaptLegacyCandidateToUnified(scope.tenant_id, c))

      // Re-check paused-fact admission before packing.
      const admittedLegacy = await controls.admit(request.retrieval.candidates)
      const admittedControlIds = new Set(admittedLegacy.candidates.map(c => c.memory_version_id))
      const eligibleUnified = baseUnified.filter(c =>
        authorized.has(c.namespace) && (request.retrieval.candidates.length === 0 || admittedControlIds.has(c.node_id)),
      )

      // Fetch exact observation literal texts for lossless L0 interval union.
      const l0ObsIds = [...new Set(
        eligibleUnified.flatMap(c =>
          c.granularity === 'source_unit' && c.exact_span !== undefined ? [c.exact_span.observation_id] : [],
        ),
      )]
      const observationTextById = new Map<string, string>()
      const observationMetaById = new Map<string, ObservationSpeakerMeta>()
      if (l0ObsIds.length > 0) {
        const obsRows = await deps.storage.getObservationsByIds(scope.tenant_id, l0ObsIds, namespaces)
        for (const obs of obsRows) {
          if (obs.content !== null) observationTextById.set(obs.observation_id, obs.content)
          const rawKind = obs.metadata['speaker_identity_kind']
          const identityKind = rawKind === 'declared' || rawKind === 'role' || rawKind === 'unavailable'
            ? rawKind
            : undefined
          observationMetaById.set(obs.observation_id, {
            speaker_id: obs.speaker_id,
            speaker_role: obs.speaker_role,
            ...(identityKind === undefined ? {} : { speaker_identity_kind: identityKind }),
          })
        }
      }

      const includeSpeaker = request.include_source_speaker !== false
      const runCelf = (pool: readonly UnifiedMemoryCandidate[]): CelfPackResult => packUnifiedCandidatesCelf({
        candidates: pool,
        budget_tokens: cap,
        count_tokens: count,
        observation_text_by_id: observationTextById,
        observation_meta_by_id: observationMetaById,
        include_source_speaker: includeSpeaker,
        include_epistemic_status: plan.evidence_mode === 'fact',
        facet_count: deps.config.recall.submodular_facet_count,
        cost_exponent: deps.config.recall.submodular_cost_exponent,
      })

      const initialPack = runCelf(eligibleUnified)
      const candidateNamespaces: Record<string, QualifiedNamespace> = {}
      for (const cand of eligibleUnified) {
        candidateNamespaces[cand.node_id] = cand.namespace
      }
      const retrievedIds = Object.keys(candidateNamespaces)
      const proposedPresentedIds = initialPack.reader_presented_ids

      const finalized: { pack?: CelfPackResult } = {}
      const receipt = await deps.storage.finalizeReadLinearization({
        tenant_id: scope.tenant_id,
        namespaces,
        query_id: request.retrieval.query_id,
        context_pack_id: contextPackId,
        reader: { principal_id: principal.principal_id, actor_type: principal.actor_type, namespace: scope.namespace },
        retrieved_ids: retrievedIds,
        presented_ids: proposedPresentedIds,
        candidate_namespaces: candidateNamespaces,
        resolve_reader_evidence: (admittedIds) => {
          const allowed = new Set(admittedIds)
          const packResult = proposedPresentedIds.every(id => allowed.has(id))
            ? initialPack
            : runCelf(eligibleUnified.filter(c => allowed.has(c.node_id)))
          finalized.pack = packResult
          return toReaderEvidenceReceipt(packResult)
        },
        now_iso: nowIso,
      })
      await controls.assertCurrent()

      const finalPack = finalized.pack
      if (finalPack === undefined || receipt.reader_evidence === undefined) {
        throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Read gate did not seal the reader evidence' })
      }

      const wm = request.retrieval.watermarks[0]
      const snapshotPos = wm?.namespace_log_position ?? 0
      deps.telemetry.recordHistogram('memory_context_pack_tokens', finalPack.tokens, {
        empty: finalPack.raw_evidence.length === 0,
      })

      const pack: ContextPack = {
        context_pack_id: contextPackId,
        query_id: request.retrieval.query_id,
        memory_snapshot: `snapshot_${String(snapshotPos)}`,
        recorded_time_cutoff: plan.recorded_time_cutoff,
        evidence_mode: plan.evidence_mode ?? 'source',
        source_valid_time: plan.valid_time,
        fact_valid_time: factTime,
        ...receipt.reader_evidence,
        mandatory_constraints: [],
        facts: finalPack.facts,
        episodes: finalPack.episodes,
        mental_models: finalPack.mental_models,
        procedures: [],
        raw_evidence: finalPack.raw_evidence,
        conflicts: [],
        ...(request.retrieval.chronological_chains === undefined
          ? {}
          : { chronological_chains: request.retrieval.chronological_chains }),
        unresolved: request.retrieval.unresolved_gaps === undefined ? [] : [...request.retrieval.unresolved_gaps],
        abstention_required: finalPack.reader_presented_ids.length === 0,
        rendered_untrusted_section: finalPack.body,
        token_count: finalPack.tokens,
        token_count_measurement: measurement,
        budget,
        retrieval_policy_version: plan.policy_version,
        source_watermark: snapshotPos,
        index_watermark: wm?.index_watermark ?? 0,
        exposure_receipt: receipt,
        ...(request.retrieval.query_temporal_mode === undefined
          ? {}
          : { query_temporal_mode: request.retrieval.query_temporal_mode }),
        ...(request.retrieval.gap_rounds_used === undefined
          ? {}
          : { gap_rounds_used: request.retrieval.gap_rounds_used }),
        celf_selected_by_granularity: finalPack.selected_by_granularity,
      }
      return deps.citationBinding?.seal(pack, principal, request.namespace) ?? pack
    },
  )
}

export { ContextPackCitationBinding, verifyAnswerCitations, type VerifyAnswerCitationsInput } from './citations.ts'
