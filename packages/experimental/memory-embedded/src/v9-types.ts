/**
 * Shared Unified Complementary Learning Systems (V9) multi-scale storage types across SQLite,
 * PostgreSQL 17, and the memory pipeline.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/v9-types
 */

import type {
  EpistemicKind,
  EpistemicSpeakerRole,
  EpistemicStatus,
  FactVersionRecord,
  QualifiedNamespace,
  RetainSessionSourceSummary,
  RetainWindowSourceReceipt,
  RetentionStatus,
  SourceRef,
} from './types.ts'

/** Memory scale identifier for homogeneous multi-scale records (`L0`–`L3`). */
export type V9MemoryGranularity = 'source_unit' | 'episode' | 'assertion' | 'synthesis'

/**
 * Dynamic query temporal target interval `T_q = [start_utc, end_utc]`.
 * `start_utc === null` denotes `-infinity`; `end_utc === null` denotes `+infinity`.
 */
export interface V9TemporalWindow {
  readonly start_utc: string | null
  readonly end_utc: string | null
}

/** Open-ontology directed relation triple attached to an L2 assertion. */
export interface V9RelationTriple {
  readonly source: string
  readonly relation: string
  readonly target: string
}

/** Trust lattice level propagated across derived memories (`untrusted` dominates). */
export type V9TrustLevel = 'verified' | 'internal' | 'untrusted'

/**
 * Compute the least-trusted level across all inputs, failing closed to `'untrusted'` when absent or empty.
 * @param values - Trust labels of participating sources.
 * @returns Worst-case {@link V9TrustLevel}.
 */
export function resolveWorstV9Trust(values: readonly (V9TrustLevel | undefined)[]): V9TrustLevel {
  if (values.length === 0) return 'untrusted'
  let hasInternal = false
  for (const value of values) {
    if (value === undefined || value === 'untrusted') return 'untrusted'
    if (value === 'internal') hasInternal = true
  }
  return hasInternal ? 'internal' : 'verified'
}

/** L1 self-contained episodic narrative record persisted in `v9_episodes`. */
export interface V9EpisodeRecord {
  readonly episode_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly valid_from: string
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly narrative_text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly community_key: string | null
  readonly retention_status: RetentionStatus
  readonly content_sha256: string
  readonly trust?: V9TrustLevel | undefined
}

/** Symmetric forward/reverse entity-assertion incidence row persisted in `memory_entity_incidences`. */
export interface V9EntityIncidenceRecord {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly entity_norm: string
  readonly entity_display: string
  readonly fact_version_id: string
  readonly fact_id: string
  readonly revision: number
  readonly relation_label: string
  readonly endpoint_role: 'source' | 'target'
  readonly valid_from: string
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly retention_status: RetentionStatus
}

/** L3 threshold-free graph community synthesis or scope rolling summary persisted in `v9_syntheses`. */
export interface V9SynthesisRecord {
  readonly synthesis_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly community_key: string
  readonly revision: number
  readonly valid_from: string
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly covered_log_position: number
  readonly summary_text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly dirty: boolean
  readonly retention_status: RetentionStatus
  readonly trust?: V9TrustLevel | undefined
}

/** Input for one L1 episode committed inside a V9 window transaction. */
export interface V9CommitEpisodeInput {
  readonly episode_id: string
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly valid_from: string
  readonly valid_to: string | null
  readonly narrative_text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly community_key?: string | null | undefined
  readonly embedding_vector?: readonly number[] | undefined
}

/** One deterministic state reconciliation action committed inside a V9 window transaction. */
export type V9ReconcileCommitAction =
  | {
    readonly kind: 'ADD'
    readonly fact_id: string
    readonly statement: string
    readonly valid_from: string
    readonly valid_to: string | null
    readonly relations: readonly V9RelationTriple[]
    readonly source_refs: readonly SourceRef[]
    readonly embedding_vector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'UPDATE'
    readonly fact_id: string
    readonly target_fact_ids: readonly string[]
    /** The person stated this change: the targets move to history. Otherwise they stay beside a disputed claim. */
    readonly replaces_targets?: true | undefined
    readonly statement: string
    readonly valid_from: string
    readonly valid_to: string | null
    readonly relations: readonly V9RelationTriple[]
    readonly source_refs: readonly SourceRef[]
    readonly embedding_vector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'EXTEND'
    readonly fact_id: string
    readonly target_fact_id: string
    readonly statement: string
    readonly valid_from: string
    readonly valid_to: string | null
    readonly relations: readonly V9RelationTriple[]
    readonly source_refs: readonly SourceRef[]
    readonly embedding_vector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'INVALIDATE'
    readonly target_fact_ids: readonly string[]
    readonly effective_at: string
    readonly closure_source_refs: readonly SourceRef[]
  }
  | {
    readonly kind: 'NOOP'
    readonly target_fact_id: string
    readonly source_refs: readonly SourceRef[]
  }

/** Atomic Retain checkpoint completion committed in the same transaction as V9 extraction and reconciliation. */
export interface V9CheckpointCompletionInput {
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly passage_target_tokens: number
  readonly passage_max_tokens: number
  readonly reservation_token?: string | undefined
  readonly source_receipt: RetainWindowSourceReceipt
  readonly unresolved_transition_count?: number | undefined
  readonly window_unresolved_transition_count?: number | undefined
}

/** Atomic V9 Phase 1-2 window commit payload guarded by scope epoch and ACL version. */
export interface V9CommitWindowInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly expected_scope_epoch: number
  readonly expected_acl_version?: number | undefined
  readonly source_observation_ids: readonly string[]
  readonly episodes: readonly V9CommitEpisodeInput[]
  readonly actions: readonly V9ReconcileCommitAction[]
  readonly embedding_space_id?: string | null | undefined
  readonly model_fingerprint?: string | undefined
  readonly model_run_id?: string | null | undefined
  readonly now_iso: string
  readonly checkpoint_completion?: V9CheckpointCompletionInput | undefined
}

/** Durable outcome of committing one V9 Phase 1-2 extraction & reconciliation window. */
export interface V9CommitWindowResult {
  readonly episodes: readonly V9EpisodeRecord[]
  readonly added_facts: readonly FactVersionRecord[]
  readonly updated_facts: readonly FactVersionRecord[]
  readonly extended_facts: readonly FactVersionRecord[]
  readonly invalidated_fact_ids: readonly string[]
  readonly noop_fact_ids: readonly string[]
  readonly incidences_created: number
  readonly incidences_closed: number
  readonly passages_superseded: number
  readonly syntheses_marked_dirty: number
  readonly completed_source_summary?: RetainSessionSourceSummary | undefined
}

/** Homogeneous multi-scale record returned from V9 dense, lexical, temporal, or ID lookups. */
export interface V9UnifiedStorageHit {
  readonly node_id: string
  readonly object_id: string
  readonly revision: number
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly granularity: V9MemoryGranularity
  readonly text: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_id?: string | undefined
  readonly speaker_role?: EpistemicSpeakerRole | undefined
  readonly epistemic_kind?: EpistemicKind | 'source_record' | undefined
  readonly epistemic_status?: EpistemicStatus | 'unassessed' | undefined
  readonly supersedes_ids: readonly string[]
  readonly extends_ids: readonly string[]
  readonly superseded_by_fact_id?: string | null | undefined
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly exact_span?: SourceRef | undefined
  readonly embedding?: readonly number[] | undefined
  readonly raw_score: number
  readonly rank: number
  readonly trust?: V9TrustLevel | undefined
}

/** Common authorization and bitemporal filter for V9 unified discovery queries. */
export interface V9UnifiedSearchBaseInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly temporal_window: V9TemporalWindow
  readonly recorded_time_cutoff: string
  readonly granularities?: readonly V9MemoryGranularity[] | undefined
  readonly exclude_node_ids?: readonly string[] | undefined
  readonly limit: number
}

/** Space-isolated dense vector search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
export interface V9UnifiedDenseSearchInput extends V9UnifiedSearchBaseInput {
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
}

/** Multilingual CJK + code BM25 lexical search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
export interface V9UnifiedBm25SearchInput extends V9UnifiedSearchBaseInput {
  readonly query: string
  readonly embedding_space_id?: string | undefined
}

/** First-class temporal interval overlap search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
export interface V9UnifiedTemporalSearchInput extends V9UnifiedSearchBaseInput {
  readonly embedding_space_id?: string | undefined
}

/** Symmetric entity-incidence lookup for bidirectional PPR and Phase 2 state reconciliation. */
export interface V9ListEligibleIncidencesInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly entity_norms: readonly string[]
  readonly temporal_window: V9TemporalWindow
  readonly recorded_time_cutoff: string
  readonly embedding_space_id?: string | undefined
  readonly limit: number
}

/** One eligible incidence edge paired with its target L2 assertion metadata and optional unit vector. */
export interface V9EligibleIncidenceMatch {
  readonly incidence: V9EntityIncidenceRecord
  readonly assertion: V9UnifiedStorageHit
  readonly peer_entities: readonly { readonly entity_norm: string; readonly entity_display: string }[]
}

/** Active scope graph snapshot used by Phase 3 threshold-free community consolidation. */
export interface V9ActiveConsolidationGraph {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly log_position: number
  readonly episodes: readonly V9EpisodeRecord[]
  readonly facts: readonly FactVersionRecord[]
  /** Worst-case backing observation trust keyed by `${fact_id}:v${revision}`. Omitted entries fail closed to `'untrusted'`. */
  readonly fact_trust?: Readonly<Record<string, V9TrustLevel>> | undefined
  readonly incidences: readonly V9EntityIncidenceRecord[]
  readonly existing_syntheses: readonly V9SynthesisRecord[]
}

/** Input to upsert a newly synthesized L3 community view or scope rolling summary. */
export interface V9UpsertSynthesisInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly synthesis_id: string
  readonly community_key: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly covered_log_position: number
  readonly summary_text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly embedding_space_id?: string | null | undefined
  readonly model_fingerprint?: string | undefined
  readonly embedding_vector?: readonly number[] | undefined
  readonly expected_scope_epoch: number
  readonly expected_acl_version?: number | undefined
  readonly now_iso: string
  readonly trust?: V9TrustLevel | undefined
}

/**
 * Normalize an entity string consistently across write-time indexing and read-time graph lookups.
 * @param value - Raw entity display name.
 * @returns NFC-normalized, whitespace-collapsed lowercase lookup key.
 */
export function normalizeV9EntityKey(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

/**
 * Evaluate the single bitemporal eligibility predicate `E(x, A, T_q, t_r)`:
 * `recorded_from <= t_r < recorded_to` and `[valid_from, valid_to) intersect T_q != empty`.
 * @param validFrom - Inclusive start of valid interval (ISO-8601).
 * @param validTo - Exclusive end of valid interval (ISO-8601), or null for `+infinity`.
 * @param recordedFrom - Inclusive start of recorded interval (ISO-8601).
 * @param recordedTo - Exclusive end of recorded interval (ISO-8601), or null for `+infinity`.
 * @param window - Query temporal target interval `T_q = [start_utc, end_utc]`.
 * @param recordedCutoffIso - Recorded-time read cutoff `t_r`.
 * @returns True iff the record satisfies the bitemporal visibility predicate.
 */
export function isV9BitemporallyEligible(
  validFrom: string,
  validTo: string | null,
  recordedFrom: string,
  recordedTo: string | null,
  window: V9TemporalWindow,
  recordedCutoffIso: string,
): boolean {
  const recCutoff = Date.parse(recordedCutoffIso)
  const recStart = Date.parse(recordedFrom)
  if (!Number.isFinite(recCutoff) || !Number.isFinite(recStart) || recStart > recCutoff) return false
  if (recordedTo !== null) {
    const recEnd = Date.parse(recordedTo)
    if (Number.isFinite(recEnd) && recCutoff >= recEnd) return false
  }
  const vStart = Date.parse(validFrom)
  if (!Number.isFinite(vStart)) return false
  const vEnd = validTo === null ? Number.POSITIVE_INFINITY : Date.parse(validTo)
  if (validTo !== null && !Number.isFinite(vEnd)) return false
  if (window.end_utc !== null) {
    const qEnd = Date.parse(window.end_utc)
    if (!Number.isFinite(qEnd) || vStart > qEnd) return false
  }
  if (window.start_utc !== null) {
    const qStart = Date.parse(window.start_utc)
    if (!Number.isFinite(qStart) || qStart >= vEnd) return false
  }
  return true
}
