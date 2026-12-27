/**
 * Phase 2 Causal Sequential Reduce & Bitemporal State Reconciliation (`reconcile_state.v9`).
 * Processes Phase 1 extracted windows strictly in causal chronological order, performs ungated
 * hybrid candidate recall (Dense + BM25 + bidirectional entity incidences), runs adaptive-bisecting
 * batch adjudication (`ADD` / `UPDATE` / `EXTEND` / `INVALIDATE` / `NOOP`), commits atomically via
 * `storage.commitV9ExtractionAndReconciliation`, and isolates exhausted per-window failures without
 * stalling subsequent independent windows.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/reconcile
 */

import { randomUUID } from 'node:crypto'
import {
  normalizeV9EntityKey,
  type RetainSourceDisposition,
  type V9ReconcileCommitAction,
  type V9UnifiedStorageHit,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { RECONCILE_STATE_V9_SCHEMA } from './adapters/structured-task.ts'
import type { EmbeddingDependencies } from './embedding-selection.ts'
import { isRecoverableStructuredOutputError, MemoryPipelineError } from './errors.ts'
import {
  runBoundedParallel,
  toCommitEpisodeInput,
  type ExtractedV9Assertion,
  type ExtractedWindowOutcome,
} from './extract.ts'
import { InvalidAnswerBudget } from './model-budget.ts'
import { awaitTaskStorage, runRetainModelTask } from './model-task.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import { conflictPart } from '@moonweaveai/orsus-experimental-memory'
import { findDecidedClaim } from './conflicts.ts'
import { buildReconcileStatePrompt, PROMPT_VERSIONS } from './prompts.ts'
import { findReplacedFacts, isLater, isOwnWords, statedAt } from './stated-changes.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  FactVersionRecord,
  ObservationRecord,
  QualifiedNamespace,
  RetainCheckpoint,
  RetainDerivationFailure,
  RetainSessionSourceSummary,
  RetainWindowSourceReceipt,
  SourceRef,
  UnresolvedTransitionWindow,
} from './types.ts'
import {
  compareStringsDeterministic,
  estimateTokensConservative,
  pendingDerivationCode,
  isPlainRecord,
  normalizeIsoOrNull,
  withTransientRetry,
} from './utils.ts'
import { traceWriterRejections, type WriterDiagnostic } from './writer-diagnostics.ts'

export { withTransientRetry }

/** Dependencies required for Phase 2 causal state reconciliation. */
export interface ReconcileDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly telemetry: MemoryTelemetry
  readonly now?: (() => Date) | undefined
  /** Speaker id under which the local owner writes in chats. */
  readonly localOwnerSpeaker?: ((namespace: QualifiedNamespace) => string | undefined) | undefined
}

/** Aggregated result across all reconciled windows of one session flush. */
export interface ReconcileSessionWindowsResult {
  readonly added_facts: readonly FactVersionRecord[]
  readonly updated_facts: readonly FactVersionRecord[]
  readonly extended_facts: readonly FactVersionRecord[]
  readonly invalidated_fact_ids: readonly string[]
  readonly episodes_committed: number
  readonly incidences_created: number
  readonly incidences_closed: number
  readonly passages_superseded: number
  readonly syntheses_marked_dirty: number
  readonly committed_tokens: number
  readonly model_run_ids: readonly string[]
  readonly unresolved_transition_count: number
  readonly unresolved_transition_windows: readonly UnresolvedTransitionWindow[]
  readonly session_unresolved_transition_count: number
  readonly source_receipts: readonly RetainWindowSourceReceipt[]
  readonly session_source_summary?: RetainSessionSourceSummary | undefined
  readonly derivation_failure?: RetainDerivationFailure | undefined
}

interface CandidateFactSummary {
  readonly fact_id: string
  readonly statement: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly staged_in_window: boolean
}

interface ReconcileDecision {
  readonly assertion_index: number
  readonly op: 'ADD' | 'UPDATE' | 'EXTEND' | 'INVALIDATE' | 'NOOP'
  readonly target_fact_ids: readonly string[]
  readonly refined_statement: string | null
  readonly effective_at: string | null
}

function hasIntraWindowEntityOverlap(assertions: readonly ExtractedV9Assertion[]): boolean {
  const seen = new Set<string>()
  for (const assertion of assertions) {
    const local = new Set<string>()
    for (const rel of assertion.relations) {
      const s = normalizeV9EntityKey(rel.source)
      const t = normalizeV9EntityKey(rel.target)
      if (s.length > 0) local.add(s)
      if (t.length > 0) local.add(t)
    }
    for (const key of local) {
      if (seen.has(key)) return true
    }
    for (const key of local) seen.add(key)
  }
  return false
}

async function recallExistingFactsForAssertion(
  deps: ReconcileDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  assertion: ExtractedV9Assertion,
  nowIso: string,
): Promise<readonly CandidateFactSummary[]> {
  const limit = deps.config.retain.reconcile_candidates_per_search
  const spaceId = deps.embeddingSelection?.id ?? deps.config.runtime.embedding_space_id
  const activeWindow = { start_utc: nowIso, end_utc: null } as const
  const entityNorms = [...new Set(
    assertion.relations.flatMap(rel => [normalizeV9EntityKey(rel.source), normalizeV9EntityKey(rel.target)])
      .filter(k => k.length > 0),
  )]

  const emptyHits: readonly V9UnifiedStorageHit[] = []
  const [denseHits, bm25Hits, incidenceMatches] = await Promise.all([
    assertion.embedding_vector === undefined
      ? Promise.resolve(emptyHits)
      : deps.storage.searchUnifiedDense({
        tenant_id: tenantId,
        namespaces: [namespace],
        query_vector: assertion.embedding_vector,
        embedding_space_id: spaceId,
        temporal_window: activeWindow,
        recorded_time_cutoff: nowIso,
        granularities: ['assertion'],
        limit,
      }).catch(() => emptyHits),
    deps.storage.searchUnifiedBm25({
      tenant_id: tenantId,
      namespaces: [namespace],
      query: assertion.statement,
      temporal_window: activeWindow,
      recorded_time_cutoff: nowIso,
      granularities: ['assertion'],
      limit,
    }).catch(() => emptyHits),
    entityNorms.length === 0
      ? Promise.resolve([])
      : deps.storage.listEligibleIncidencesByEntities({
        tenant_id: tenantId,
        namespaces: [namespace],
        entity_norms: entityNorms,
        temporal_window: activeWindow,
        recorded_time_cutoff: nowIso,
        limit: limit * 2,
      }).catch(() => []),
  ])

  // Restrict reconciliation candidates to active (`valid_to === null`) L2 assertions and fuse
  // dense, BM25, and entity-incidence rankings via equal-weight RRF so older original facts are
  // never evicted by newer hub-entity facts.
  const rrfK = deps.config.recall.rrf_k
  const entitySet = new Set(entityNorms)
  const incOverlapByFact = new Map<string, { hit: V9UnifiedStorageHit; overlap: number }>()
  for (const match of incidenceMatches) {
    const hit = match.assertion
    if (hit.granularity !== 'assertion' || hit.valid_to !== null) continue
    const matchedNorms = new Set<string>()
    if (entitySet.has(match.incidence.entity_norm)) matchedNorms.add(match.incidence.entity_norm)
    for (const peer of match.peer_entities) {
      if (entitySet.has(peer.entity_norm)) matchedNorms.add(peer.entity_norm)
    }
    const overlap = matchedNorms.size
    const prev = incOverlapByFact.get(hit.object_id)
    if (prev === undefined || overlap > prev.overlap) {
      incOverlapByFact.set(hit.object_id, { hit, overlap })
    }
  }
  const orderedIncHits = [...incOverlapByFact.values()]
    .sort((a, b) =>
      (b.overlap - a.overlap)
      || compareStringsDeterministic(b.hit.valid_from, a.hit.valid_from)
      || compareStringsDeterministic(a.hit.object_id, b.hit.object_id))
    .map(e => e.hit)

  const byFactId = new Map<string, {
    summary: CandidateFactSummary
    denseRank?: number
    bm25Rank?: number
    incRank?: number
  }>()
  const ingestChannel = (hits: readonly V9UnifiedStorageHit[], ch: 'dense' | 'bm25' | 'inc'): void => {
    let rank = 0
    for (const hit of hits) {
      if (hit.granularity !== 'assertion' || hit.valid_to !== null) continue
      rank += 1
      let rec = byFactId.get(hit.object_id)
      if (rec === undefined) {
        rec = {
          summary: {
            fact_id: hit.object_id,
            statement: hit.text,
            valid_from: hit.valid_from,
            valid_to: hit.valid_to,
            staged_in_window: false,
          },
        }
        byFactId.set(hit.object_id, rec)
      }
      if (ch === 'dense') rec.denseRank = rec.denseRank === undefined ? rank : Math.min(rec.denseRank, rank)
      else if (ch === 'bm25') rec.bm25Rank = rec.bm25Rank === undefined ? rank : Math.min(rec.bm25Rank, rank)
      else rec.incRank = rec.incRank === undefined ? rank : Math.min(rec.incRank, rank)
    }
  }
  ingestChannel(denseHits, 'dense')
  ingestChannel(bm25Hits, 'bm25')
  ingestChannel(orderedIncHits, 'inc')

  return [...byFactId.values()]
    .map((rec) => {
      let rrf = 0
      if (rec.denseRank !== undefined) rrf += 1 / (rrfK + rec.denseRank)
      if (rec.bm25Rank !== undefined) rrf += 1 / (rrfK + rec.bm25Rank)
      if (rec.incRank !== undefined) rrf += 1 / (rrfK + rec.incRank)
      return { summary: rec.summary, rrf }
    })
    .sort((a, b) =>
      (b.rrf - a.rrf)
      || compareStringsDeterministic(b.summary.valid_from, a.summary.valid_from)
      || compareStringsDeterministic(a.summary.fact_id, b.summary.fact_id))
    .slice(0, limit)
    .map(e => e.summary)
}

function parseReconcileDecisions(
  raw: unknown,
  maxDiagRows: number,
): { readonly decisions: Map<number, ReconcileDecision>; readonly diagnostics: WriterDiagnostic[] } {
  const decisions = new Map<number, ReconcileDecision>()
  const diagnostics: WriterDiagnostic[] = []
  const pushDiag = (diag: WriterDiagnostic): void => {
    if (diagnostics.length < maxDiagRows) diagnostics.push(diag)
  }
  if (!isPlainRecord(raw) || !Array.isArray(raw['decisions'])) {
    pushDiag({ reason: 'invalid_envelope', path: '$/decisions' })
    return { decisions, diagnostics }
  }
  for (let row = 0; row < raw['decisions'].length; row += 1) {
    const item: unknown = raw['decisions'][row]
    if (!isPlainRecord(item)) {
      pushDiag({ reason: 'invalid_envelope', path: '$/decisions/*', row })
      continue
    }
    const idx = item['assertion_index']
    if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0) {
      pushDiag({ reason: 'invalid_envelope', path: '$/decisions/*', row })
      continue
    }
    const opRaw = item['op']
    if (
      opRaw !== 'ADD'
      && opRaw !== 'UPDATE'
      && opRaw !== 'EXTEND'
      && opRaw !== 'INVALIDATE'
      && opRaw !== 'NOOP'
    ) {
      pushDiag({ reason: 'invalid_operation', path: '$/decisions/*/op', row })
      continue
    }
    const targetIdsRaw = item['target_fact_ids']
    const targetIds: string[] = []
    if (Array.isArray(targetIdsRaw)) {
      for (const tid of targetIdsRaw) {
        if (typeof tid === 'string' && tid.trim().length > 0) targetIds.push(tid.trim())
      }
    }
    const refined = typeof item['refined_statement'] === 'string' && item['refined_statement'].trim().length > 0
      ? item['refined_statement'].trim()
      : null
    const effectiveAt = normalizeIsoOrNull(item['effective_at'])
    decisions.set(idx, {
      assertion_index: idx,
      op: opRaw,
      target_fact_ids: [...new Set(targetIds)],
      refined_statement: refined,
      effective_at: effectiveAt,
    })
  }
  return { decisions, diagnostics }
}

async function assertRetainWindowNotCancelled(
  deps: ReconcileDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  observationIds: readonly string[],
): Promise<void> {
  if (observationIds.length === 0) return
  const cancelled = await awaitTaskStorage(deps.storage.listCancelledRetainObservationIds(tenantId, namespace, observationIds))
  if (cancelled.size > 0) {
    throw new MemoryPipelineError({
      code: 'SOURCE_REVOKED',
      message: 'Retain job was cancelled before model inference',
    })
  }
}

async function adjudicateBatchRecursive(
  deps: ReconcileDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  windowSourceObsIds: readonly string[],
  entries: readonly {
    readonly assertion_index: number
    readonly assertion: ExtractedV9Assertion
    readonly existing_candidates: readonly CandidateFactSummary[]
  }[],
  priorStagedFacts: readonly CandidateFactSummary[],
  depth: number,
  budget: InvalidAnswerBudget,
): Promise<{ readonly decisions: Map<number, ReconcileDecision>; readonly modelRunIds: string[] }> {
  if (entries.length === 0) {
    return { decisions: new Map(), modelRunIds: [] }
  }

  const factDict = new Map<string, CandidateFactSummary>()
  for (const staged of priorStagedFacts) factDict.set(staged.fact_id, staged)
  for (const entry of entries) {
    for (const cand of entry.existing_candidates) factDict.set(cand.fact_id, cand)
  }

  // Assign compact deterministic aliases (`E0..En`, `S0..Sk`) so UUIDs never bloat prompts or cause copy drift.
  const factIdToAlias = new Map<string, string>()
  const aliasToFactId = new Map<string, string>()
  let existingCounter = 0
  for (const f of factDict.values()) {
    const alias = `E${String(existingCounter)}`
    existingCounter += 1
    factIdToAlias.set(f.fact_id, alias)
    aliasToFactId.set(alias, f.fact_id)
    aliasToFactId.set(f.fact_id, f.fact_id)
  }
  const candidateAliases: string[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry === undefined) continue
    const alias = `S${String(i)}`
    candidateAliases.push(alias)
    aliasToFactId.set(alias, entry.assertion.fact_id)
    aliasToFactId.set(entry.assertion.fact_id, entry.assertion.fact_id)
  }

  const payload = JSON.stringify({
    candidates: entries.map((entry, idx) => ({
      assertion_index: idx,
      staged_fact_id: candidateAliases[idx] ?? entry.assertion.fact_id,
      statement: entry.assertion.statement,
      valid_from: entry.assertion.valid_from,
      candidate_fact_ids: entry.existing_candidates.flatMap((c) => {
        const alias = factIdToAlias.get(c.fact_id)
        return alias === undefined ? [] : [alias]
      }),
      candidate_facts: entry.existing_candidates.flatMap((c) => {
        const alias = factIdToAlias.get(c.fact_id)
        return alias === undefined
          ? []
          : [{ fact_id: alias, statement: c.statement, valid_from: c.valid_from }]
      }),
    })),
    existing_facts: [...factDict.values()].map(f => ({
      fact_id: factIdToAlias.get(f.fact_id) ?? f.fact_id,
      statement: f.statement,
      valid_from: f.valid_from,
    })),
  })

  const prompt = buildReconcileStatePrompt(payload)
  const inputSourceIds = [...new Set(entries.flatMap(e => e.assertion.source_refs.map(r => r.observation_id)))]
  const checkIds = [...new Set([...windowSourceObsIds, ...inputSourceIds])]
  const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
  const approxInputTokens = countTokens(prompt.system) + countTokens(prompt.user)
  let withinBudget = approxInputTokens <= deps.config.retain.reconcile_batch_max_input_tokens

  await assertRetainWindowNotCancelled(deps, tenantId, namespace, checkIds)
  if (withinBudget && deps.models.planStructuredRequest !== undefined) {
    const plan = await deps.models.planStructuredRequest({
      role: 'resolver_llm',
      task_type: 'reconcile_state',
      prompt_version: PROMPT_VERSIONS.reconcile_state,
      schema_version: 'reconcile_state.v9',
      response_schema: RECONCILE_STATE_V9_SCHEMA,
      system: prompt.system,
      user: prompt.user,
      max_output_tokens: deps.config.runtime.retain_max_output_tokens,
    })
    withinBudget = plan.within_budget
  }

  // Adjudicate each half in order; the right half sees the left half's assertions as staged facts.
  const adjudicateHalves = async (): Promise<{ readonly decisions: Map<number, ReconcileDecision>; readonly modelRunIds: string[] }> => {
    const mid = Math.floor(entries.length / 2)
    const leftEntries = entries.slice(0, mid)
    const rightEntries = entries.slice(mid)
    const left = await adjudicateBatchRecursive(
      deps, tenantId, namespace, windowSourceObsIds, leftEntries, priorStagedFacts, depth + 1, budget,
    )
    const leftStaged: CandidateFactSummary[] = [
      ...priorStagedFacts,
      ...leftEntries.map(e => ({
        fact_id: e.assertion.fact_id,
        statement: e.assertion.statement,
        valid_from: e.assertion.valid_from,
        valid_to: e.assertion.valid_to,
        staged_in_window: true,
      })),
    ]
    const right = await adjudicateBatchRecursive(deps, tenantId, namespace, windowSourceObsIds, rightEntries, leftStaged, depth + 1, budget)
    const merged = new Map<number, ReconcileDecision>(left.decisions)
    for (const [k, v] of right.decisions) merged.set(k, v)
    return { decisions: merged, modelRunIds: [...left.modelRunIds, ...right.modelRunIds] }
  }

  if (!withinBudget && entries.length > 1 && depth < 12) return adjudicateHalves()

  try {
    const generated = await runRetainModelTask(deps, tenantId, inputSourceIds, async () => {
      await assertRetainWindowNotCancelled(deps, tenantId, namespace, checkIds)
      return {
        role: 'resolver_llm',
        task_type: 'reconcile_state',
        prompt_version: PROMPT_VERSIONS.reconcile_state,
        schema_version: 'reconcile_state.v9',
        response_schema: RECONCILE_STATE_V9_SCHEMA,
        system: prompt.system,
        user: prompt.user,
      }
    })
    const parsed = parseReconcileDecisions(generated.data, deps.config.runtime.writer_diagnostic_max_rows)
    traceWriterRejections(deps.telemetry, parsed.diagnostics)
    const resolvedDecisions = new Map<number, ReconcileDecision>()
    for (const [localIdx, dec] of parsed.decisions) {
      const targetEntry = entries[localIdx]
      if (targetEntry === undefined) continue
      resolvedDecisions.set(targetEntry.assertion_index, {
        ...dec,
        assertion_index: targetEntry.assertion_index,
        refined_statement: null,
        target_fact_ids: [...new Set(dec.target_fact_ids.map(tid => aliasToFactId.get(tid) ?? tid))],
      })
    }
    return { decisions: resolvedDecisions, modelRunIds: [generated.model_run.run_id] }
  } catch (error: unknown) {
    if (isRecoverableStructuredOutputError(error) && entries.length > 1 && depth < 12) {
      await budget.rejected(error)
      return adjudicateHalves()
    }
    throw error
  }
}

function accumulateSourceSummary(
  previous: RetainSessionSourceSummary | undefined,
  receipt: RetainWindowSourceReceipt,
): RetainSessionSourceSummary {
  let grounded = previous?.grounded_source_count ?? 0
  let nonassertion = previous?.nonassertion_source_count ?? 0
  let unsupported = previous?.unsupported_source_count ?? 0
  let unresolved = previous?.unresolved_source_count ?? 0
  let sourceOnly = previous !== undefined && previous.schema_version === 'retain-session-sources.v2'
    ? previous.source_only_source_count
    : 0
  for (const item of receipt.source_dispositions) {
    switch (item.disposition) {
      case 'grounded':
        grounded += 1
        break
      case 'nonassertion':
        nonassertion += 1
        break
      case 'unsupported':
        unsupported += 1
        break
      case 'unresolved':
        unresolved += 1
        break
      case 'source_only':
        sourceOnly += 1
        break
    }
  }
  const expected = (previous?.expected_source_count ?? 0) + receipt.source_dispositions.length
  return {
    schema_version: 'retain-session-sources.v2',
    unknown_prefix: previous?.unknown_prefix ?? false,
    completed_through_sequence: Math.max(previous?.completed_through_sequence ?? 0, receipt.seq_end),
    expected_source_count: expected,
    grounded_source_count: grounded,
    nonassertion_source_count: nonassertion,
    unsupported_source_count: unsupported,
    unresolved_source_count: unresolved,
    source_only_source_count: sourceOnly,
  }
}

/**
 * Execute Phase 2 causal sequential reconciliation and atomic persistence across ordered Phase 1
 * window outcomes. Isolates per-window failures after retry exhaustion and records exact durable
 * checkpoints and source disposition receipts (`unknown_source_count === 0`).
 * @param deps - Storage, model runtime, config, and telemetry.
 * @param input - Tenant, namespace, session, Phase 1 outcomes, and prior checkpoint state.
 * @returns Aggregated reconciliation metrics, committed facts, receipts, and unresolved windows.
 */
export async function reconcileExtractedWindowsSequentially(
  deps: ReconcileDeps,
  input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly outcomes: readonly ExtractedWindowOutcome[]
    readonly initial_checkpoint: RetainCheckpoint | null
    readonly expected_scope_epoch: number
    readonly expected_acl_version: number
    /** Organise intervals the checkpoint has already passed, without reserving or completing one. */
    readonly replay?: boolean | undefined
  },
): Promise<ReconcileSessionWindowsResult> {
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()
  const spaceId = deps.embeddingSelection?.id ?? deps.config.runtime.embedding_space_id
  const encoder = deps.embeddingSelection?.encoder
  const fingerprint = encoder === undefined
    ? 'v9-unified-cls'
    : `${encoder.modelId}@${encoder.modelRevision}:${encoder.documentTemplateVersion}`

  const addedFacts: FactVersionRecord[] = []
  const updatedFacts: FactVersionRecord[] = []
  const extendedFacts: FactVersionRecord[] = []
  const invalidatedFactIds: string[] = []
  const modelRunIds: string[] = []
  const unresolvedWindows: UnresolvedTransitionWindow[] = []
  const sourceReceipts: RetainWindowSourceReceipt[] = []
  let episodesCommitted = 0
  let incidencesCreated = 0
  let incidencesClosed = 0
  let passagesSuperseded = 0
  let synthesesMarkedDirty = 0
  let committedTokens = 0
  let unresolvedTotalInFlush = 0
  let cumulativeUnresolved = input.initial_checkpoint?.unresolved_transition_count ?? 0
  let summary = input.initial_checkpoint?.completed_source_summary
  let derivationFailure: RetainDerivationFailure | undefined

  for (const outcome of input.outcomes) {
    for (const runId of outcome.model_run_ids) modelRunIds.push(runId)
    const window = outcome.window
    const sourceObsIds = window.observations.map(o => o.observation_id)
    const seqs = window.observations.map(o => o.sequence)

    const pendingCode = outcome.status === 'failed' ? pendingDerivationCode(outcome.error) : undefined
    if (pendingCode !== undefined) {
      derivationFailure = { code: pendingCode, seq_start: window.seq_start, seq_end: window.seq_end }
      break
    }

    if (outcome.status === 'failed'
      && outcome.error instanceof MemoryPipelineError
      && outcome.error.code === 'SOURCE_REVOKED') {
      throw outcome.error
    }

    // Reserve this window's checkpoint interval before committing or isolating a single-window failure.
    const reservationOwner = randomUUID()
    const reservationExpiresAt = new Date(
      (deps.now ?? (() => new Date()))().getTime() + deps.config.retain.worker_lease_ms,
    ).toISOString()
    const checkpointInterval = {
      tenant_id: input.tenant_id,
      namespace: input.namespace,
      session_id: input.session_id,
      seq_start: window.seq_start,
      seq_end: window.seq_end,
      passage_target_tokens: deps.config.retain.passage_target_tokens,
      passage_max_tokens: deps.config.retain.passage_max_tokens,
    }
    const checkpointGuard = {
      expected_scope_epoch: input.expected_scope_epoch,
      expected_acl_version: input.expected_acl_version,
      observation_ids: sourceObsIds,
    }
    const replay = input.replay === true
    const reserved = replay ? undefined : await deps.storage.saveRetainCheckpoint(
      {
        ...checkpointInterval,
        reservation_owner: reservationOwner,
        reservation_expires_at: reservationExpiresAt,
        completed_memcell_ids: null,
      },
      checkpointGuard,
    )
    if (reserved !== undefined && (reserved.completed_memcell_ids !== null
      || reserved.seq_start !== window.seq_start
      || reserved.seq_end !== window.seq_end
      || (reserved.reservation_owner !== undefined && reserved.reservation_owner !== reservationOwner))) {
      throw new MemoryPipelineError({
        code: 'VERSION_CONFLICT',
        message: 'Another writer holds a different Retain window reservation for this session',
      })
    }

    /** Record every sequence of this window as unresolved and complete its checkpoint without memcells. */
    const closeUnresolved = async (): Promise<void> => {
      const windowUnresolved = Math.max(1, seqs.length)
      cumulativeUnresolved += windowUnresolved
      unresolvedTotalInFlush += windowUnresolved
      unresolvedWindows.push({
        seq_start: window.seq_start,
        seq_end: window.seq_end,
        unresolved_transition_count: windowUnresolved,
      })
      // A replayed interval is recorded already, and its checkpoint is complete.
      if (replay) return
      await deps.storage.recordRejectedPiece?.({
        tenant_id: input.tenant_id,
        namespace: input.namespace,
        session_id: input.session_id,
        seq_start: window.seq_start,
        seq_end: window.seq_end,
      })
      const receipt: RetainWindowSourceReceipt = {
        schema_version: 'retain-window-sources.v2',
        seq_start: window.seq_start,
        seq_end: window.seq_end,
        source_dispositions: seqs.map((sequence): RetainSourceDisposition => ({
          sequence,
          disposition: 'unresolved',
          cause: 'invalid_model_result',
        })),
      }
      summary = accumulateSourceSummary(summary, receipt)
      sourceReceipts.push(receipt)
      const savedFailure = await deps.storage.saveRetainCheckpoint(
        {
          ...checkpointInterval,
          reservation_owner: reservationOwner,
          completed_memcell_ids: [],
          completed_source_receipt: receipt,
          completed_source_summary: summary,
          unresolved_transition_count: cumulativeUnresolved,
          window_unresolved_transition_count: windowUnresolved,
        },
        checkpointGuard,
      )
      summary = savedFailure.completed_source_summary
    }

    let reservationClosed = false
    try {

      if (outcome.status === 'failed') {
        // Single-window failure isolation: mark only this window's sequences unresolved and advance cursor.
        await closeUnresolved()
        reservationClosed = true
        continue
      }

      await assertRetainWindowNotCancelled(deps, input.tenant_id, input.namespace, sourceObsIds)

      // Ungated hybrid candidate recall for every assertion in this window (storage errors propagate).
      const candidateEntries = await runBoundedParallel(
        outcome.assertions,
        deps.config.retain.max_parallel_windows,
        async (assertion, idx) => ({
          assertion_index: idx,
          assertion,
          existing_candidates: await recallExistingFactsForAssertion(
            deps,
            input.tenant_id,
            input.namespace,
            assertion,
            nowIso,
          ),
        }),
      )

      const hasAnyExisting = candidateEntries.some(e => e.existing_candidates.length > 0)
      const needsReconcileCall = outcome.assertions.length > 0
        && (hasAnyExisting || hasIntraWindowEntityOverlap(outcome.assertions))

      let decisionMap = new Map<number, ReconcileDecision>()
      let modelReconcileFailed = false
      if (needsReconcileCall) {
        try {
          const adjudicated = await adjudicateBatchRecursive(
            deps,
            input.tenant_id,
            input.namespace,
            sourceObsIds,
            candidateEntries,
            [],
            0,
            new InvalidAnswerBudget(
              deps.config.runtime.invalid_answer_limit, deps.config.runtime.transient_retry_base_ms,
            ),
          )
          decisionMap = adjudicated.decisions
          for (const runId of adjudicated.modelRunIds) modelRunIds.push(runId)
        } catch (error: unknown) {
          if (error instanceof MemoryPipelineError && error.code === 'SOURCE_REVOKED') {
            throw error
          }
          const code = pendingDerivationCode(error)
          if (code !== undefined) {
            derivationFailure = { code, seq_start: window.seq_start, seq_end: window.seq_end }
            break
          }
          modelReconcileFailed = true
        }
      }

      if (modelReconcileFailed) {
        // Single-window model reconciliation isolation: keep prior committed windows intact and continue.
        await closeUnresolved()
        reservationClosed = true
        continue
      }

      let actions: V9ReconcileCommitAction[] = []
      const groundedSeqs = new Set<number>()
      const committedInWindow = new Set<string>()
      const addedSources = new Map<string, readonly SourceRef[]>()
      const replacedInWindow = new Map<string, { readonly fact_id: string; readonly message: ObservationRecord }>()
      const messages = new Map(window.observations.map(observation => [observation.observation_id, observation]))

      for (const ep of outcome.episodes) {
        for (const s of ep.cited_sequences) groundedSeqs.add(s)
      }

      for (const entry of candidateEntries) {
        const a = entry.assertion
        for (const s of a.cited_sequences) groundedSeqs.add(s)
        const offeredIds = new Set<string>([
          ...entry.existing_candidates.map(c => c.fact_id),
          ...committedInWindow,
        ])
        const decision = decisionMap.get(entry.assertion_index)
        // A value this window replaced and the person then states again is a new claim against its replacement.
        const ownMessages = a.source_refs.flatMap((ref) => {
          const message = messages.get(ref.observation_id)
          return message !== undefined && isOwnWords(message, ref) ? [message] : []
        })
        const currentIdOf = (id: string): string => {
          const replacement = replacedInWindow.get(id)
          return replacement !== undefined && ownMessages.some(message => isLater(message, replacement.message, window.observations))
            ? currentIdOf(replacement.fact_id) : id
        }
        const matched = entry.existing_candidates.find(c => conflictPart(c.statement) === conflictPart(a.statement))?.fact_id
        const offered = decision?.target_fact_ids.filter(id => id !== a.fact_id && offeredIds.has(id)) ?? []
        const restates = decision?.op === 'INVALIDATE' ? [] : [
          ...matched === undefined ? [] : [matched],
          ...decision?.op === 'UPDATE' ? offered : decision?.op === 'NOOP' ? offered.slice(0, 1) : [],
        ]
        const statedAgain = restates.some(id => currentIdOf(id) !== id)
        const op = statedAgain ? 'UPDATE' : decision?.op
        const validTargets = statedAgain ? [...new Set(restates.map(currentIdOf))]
          : op === 'INVALIDATE' ? offered.filter(id => !replacedInWindow.has(id)) : offered
        const fact = {
          statement: a.statement,
          valid_from: decision?.effective_at ?? a.valid_from,
          valid_to: a.valid_to,
          relations: a.relations,
          source_refs: a.source_refs,
          ...(a.embedding_vector === undefined ? {} : { embedding_vector: a.embedding_vector }),
        }
        const commit = (action: V9ReconcileCommitAction): void => {
          actions.push(action)
          committedInWindow.add(a.fact_id)
          addedSources.set(a.fact_id, a.source_refs)
        }
        const repeat = (factId: string): void => {
          actions.push({ kind: 'NOOP', target_fact_id: factId, source_refs: a.source_refs })
          addedSources.set(factId, [...addedSources.get(factId) ?? [], ...a.source_refs])
        }
        // A claim arriving again adds its source to the record that holds it, so no conflict is raised twice.
        const current = statedAgain ? undefined : matched
        const decided = statedAgain || current !== undefined || entry.existing_candidates.length === 0 ? undefined
          : await findDecidedClaim(deps.storage, input.tenant_id, input.namespace, a.statement)
        // A person who says it again after the earlier value ended means it anew.
        const endedAt = decided?.valid_to ?? null
        const restated = endedAt !== null && ownMessages.some(message => statedAt(message) > Date.parse(endedAt))
        const known = current ?? (restated ? undefined : decided?.fact_id)
        const passage = a.change_ref
        const message = passage && messages.get(passage.observation_id)
        const change = passage === undefined || message === undefined || op === undefined || op === 'INVALIDATE'
          || known !== current || fact.valid_to !== null ? undefined
          : { message, replaced: await findReplacedFacts(deps.storage, {
            tenant_id: input.tenant_id,
            namespace: input.namespace,
            message,
            passage,
            effective_at: fact.valid_from,
            changed_fact_ids: op === 'UPDATE' ? validTargets : [],
            equal_fact_ids: [...current === undefined ? [] : [current], ...op === 'NOOP' ? validTargets : []],
            added: addedSources,
            window: window.observations,
            local_owner: deps.localOwnerSpeaker?.(input.namespace),
            now: new Date(nowIso),
          }) }
        // UPDATE and EXTEND without an offered target add the assertion as a new fact.
        if (change?.replaced !== undefined) {
          const { message, replaced } = change
          for (const id of replaced) replacedInWindow.set(id, { fact_id: a.fact_id, message })
          // The replacement ends these facts, so a separate statement that they ended adds nothing.
          actions = actions.map(action => action.kind !== 'INVALIDATE' ? action
            : { ...action, target_fact_ids: action.target_fact_ids.filter(id => !replaced.includes(id)) })
          commit({ kind: 'UPDATE', fact_id: a.fact_id, target_fact_ids: replaced, replaces_targets: true, ...fact })
        } else if (known !== undefined && op !== 'INVALIDATE') {
          repeat(known)
        } else if (op === undefined || op === 'ADD') {
          commit({ kind: 'ADD', fact_id: a.fact_id, ...fact })
        } else if (op === 'UPDATE') {
          commit(validTargets.length === 0
            ? { kind: 'ADD', fact_id: a.fact_id, ...fact }
            : { kind: 'UPDATE', fact_id: a.fact_id, target_fact_ids: validTargets, ...fact })
        } else if (op === 'EXTEND') {
          const targetId = validTargets[0]
          commit(targetId === undefined
            ? { kind: 'ADD', fact_id: a.fact_id, ...fact }
            : { kind: 'EXTEND', fact_id: a.fact_id, target_fact_id: targetId, ...fact })
        } else if (op === 'INVALIDATE') {
          if (validTargets.length > 0) {
            actions.push({
              kind: 'INVALIDATE',
              target_fact_ids: validTargets,
              effective_at: decision?.effective_at ?? a.valid_from,
              closure_source_refs: a.source_refs,
            })
          }
        } else {
          const targetId = validTargets[0]
          if (targetId !== undefined) repeat(targetId)
        }
      }

      const cancelledBeforeCommit = await deps.storage.listCancelledRetainObservationIds(
        input.tenant_id,
        input.namespace,
        sourceObsIds,
      )
      if (cancelledBeforeCommit.size > 0) {
        throw new MemoryPipelineError({
          code: 'SOURCE_REVOKED',
          message: 'A source observation Retain job was cancelled before commit',
        })
      }

      const windowHasDerivations = outcome.episodes.length > 0 || outcome.assertions.length > 0
      const dispositions: RetainSourceDisposition[] = seqs.map(sequence => ({
        sequence,
        disposition: groundedSeqs.has(sequence)
          ? 'grounded'
          : (windowHasDerivations ? 'nonassertion' : (outcome.rejected_rows > 0 ? 'unsupported' : 'source_only')),
      }))
      const receipt: RetainWindowSourceReceipt = {
        schema_version: 'retain-window-sources.v2',
        seq_start: window.seq_start,
        seq_end: window.seq_end,
        source_dispositions: dispositions,
      }
      const commitRes = await deps.storage.commitV9ExtractionAndReconciliation({
        tenant_id: input.tenant_id,
        namespace: input.namespace,
        expected_scope_epoch: input.expected_scope_epoch,
        expected_acl_version: input.expected_acl_version,
        source_observation_ids: sourceObsIds,
        episodes: outcome.episodes.map(toCommitEpisodeInput),
        actions,
        embedding_space_id: spaceId,
        model_fingerprint: fingerprint,
        model_run_id: modelRunIds[modelRunIds.length - 1] ?? null,
        now_iso: nowIso,
        ...replay ? {} : {
          checkpoint_completion: {
            session_id: input.session_id,
            seq_start: window.seq_start,
            seq_end: window.seq_end,
            passage_target_tokens: deps.config.retain.passage_target_tokens,
            passage_max_tokens: deps.config.retain.passage_max_tokens,
            reservation_token: reservationOwner,
            source_receipt: receipt,
            unresolved_transition_count: cumulativeUnresolved,
            window_unresolved_transition_count: 0,
          },
        },
      })

      for (const f of commitRes.added_facts) addedFacts.push(f)
      for (const f of commitRes.updated_facts) updatedFacts.push(f)
      for (const f of commitRes.extended_facts) extendedFacts.push(f)
      for (const fid of commitRes.invalidated_fact_ids) invalidatedFactIds.push(fid)
      episodesCommitted += commitRes.episodes.length
      incidencesCreated += commitRes.incidences_created
      incidencesClosed += commitRes.incidences_closed
      passagesSuperseded += commitRes.passages_superseded
      synthesesMarkedDirty += commitRes.syntheses_marked_dirty
      committedTokens += window.total_tokens

      summary = commitRes.completed_source_summary ?? accumulateSourceSummary(summary, receipt)
      sourceReceipts.push(receipt)
      reservationClosed = true
    } finally {
      if (!reservationClosed && !replay) {
        await deps.storage.saveRetainCheckpoint(
          {
            ...checkpointInterval,
            reservation_owner: reservationOwner,
            reservation_expires_at: new Date(0).toISOString(),
            completed_memcell_ids: null,
          },
          checkpointGuard,
        ).catch(() => {
          // Best-effort release must not mask an exit error or disturb a successor owner.
        })
      }
    }
  }

  return {
    added_facts: addedFacts,
    updated_facts: updatedFacts,
    extended_facts: extendedFacts,
    invalidated_fact_ids: invalidatedFactIds,
    episodes_committed: episodesCommitted,
    incidences_created: incidencesCreated,
    incidences_closed: incidencesClosed,
    passages_superseded: passagesSuperseded,
    syntheses_marked_dirty: synthesesMarkedDirty,
    committed_tokens: committedTokens,
    model_run_ids: modelRunIds,
    unresolved_transition_count: unresolvedTotalInFlush,
    unresolved_transition_windows: unresolvedWindows,
    session_unresolved_transition_count: cumulativeUnresolved,
    source_receipts: sourceReceipts,
    ...(summary === undefined ? {} : { session_source_summary: summary }),
    ...(derivationFailure === undefined ? {} : { derivation_failure: derivationFailure }),
  }
}
