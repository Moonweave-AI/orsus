/** Observation, evidence, and storage contracts shared with the memory pipeline. */

import type {
  FactListingSelectors, RetainSessionSourceSummary, RetainSettlement, RetainWindowSourceReceipt,
} from '@moonweaveai/orsus-experimental-memory-math'
export type {
  MentalModelRevisionMatch, MentalModelWriteFence, RetainSessionSourceSummary, RetainSourceDisposition,
  RetainWindowSourceReceipt,
} from '@moonweaveai/orsus-experimental-memory-math'
import type { AtomicDiscourseSpan } from './discourse.ts'

/** Six primary memory namespace classes defined in Sections 10.3 and 21.1. */
export type MemoryNamespaceKind =
  | 'user'
  | 'project'
  | 'session'
  | 'team'
  | 'agent_private'
  | 'environment'

/** Qualified namespace string such as `project:memory-system` or `user:alice`. */
export type QualifiedNamespace = `${MemoryNamespaceKind}:${string}`

/** Visible fact revisions ordered by recording time unless a validity-ordered listing is requested. */
export interface ListFactsInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly valid_time?: ValidTimeFilter | undefined
  readonly recorded_time_cutoff?: string | undefined
  /** Include closed revisions when no recorded-time cutoff is supplied. */
  readonly include_superseded?: boolean | undefined
  readonly include_tombstoned?: boolean | undefined
  /** When true, restrict strictly to active current-state rows (`valid_to IS NULL` and `is_latest !== false`). */
  readonly activeOnly?: boolean | undefined
  /** Restrict the read to current single-value disputes and their slot peers. */
  readonly conflict_candidates?: boolean | undefined
  /** Read a fact and its same-scope predecessors and successors. */
  readonly lineage_of?: string | undefined
  readonly subject_id?: string | undefined
  readonly predicate?: string | undefined
  /** List by descending validity start then ascending fact ID, applying selectors before the limit. */
  readonly listing?: FactListingSelectors | undefined
  readonly slot_key?: string | undefined
  readonly fact_id?: string | undefined
  readonly limit?: number | undefined
  /** Skip this many visible revisions before taking the page. */
  readonly offset?: number | undefined
}

/** One display name declared for an entity in a single namespace. */
export interface EntityAliasRow {
  readonly normalized_alias: string
  readonly raw_alias: string
  readonly entity_id: string
  readonly created_at: string
}

/** A scoped directory read or a set of edited names with the number of affected live references. */
export interface EntityAliasResult {
  readonly rows: readonly EntityAliasRow[]
  readonly affected: number
}

/** Pin and pause state scoped to one retained fact. A null pin follows the recorded fact. */
export interface FactControls {
  readonly fact_id: string
  readonly paused: boolean
  readonly pinned: boolean | null
}

/** Bounded policy lookup for fact and observation identifiers in authorized scopes. */
export interface FactControlRead {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly fact_ids: readonly string[]
  readonly observation_ids: readonly string[]
}

/** One scoped policy snapshot, including a revision for fencing later reads. */
export interface FactControlSnapshot {
  readonly revision: string
  readonly scope_revision: string
  readonly acl_revision: string
  readonly facts: readonly FactControls[]
  readonly blocked_observation_ids: readonly string[]
}

/** Scoped, attributed edit of one control. */
export interface FactControlWrite {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly fact_id: string
  readonly control: 'paused' | 'pinned'
  readonly enabled: boolean
  readonly actor_id: string
  readonly client_id: string
}

/** Scoped Retain cursor. A null passage list means the reserved source interval is incomplete. */
export interface RetainCheckpoint {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly passage_target_tokens: number
  readonly passage_max_tokens: number
  readonly prepared_plan?: string | undefined
  readonly prepared_scope_epoch?: number | undefined
  /** Attempt-scoped owner token holding an incomplete reservation. */
  readonly reservation_owner?: string | undefined
  /** ISO-8601 expiry after which another writer may reclaim an incomplete reservation. */
  readonly reservation_expires_at?: string | undefined
  /** Cumulative unresolved transitions in completed windows of this deletion generation. */
  readonly unresolved_transition_count?: number | undefined
  /** Unresolved transitions in this completed interval. Absent while a new interval is pending. */
  readonly window_unresolved_transition_count?: number | undefined
  readonly completed_memcell_ids: readonly string[] | null
  readonly completed_source_receipt?: RetainWindowSourceReceipt | undefined
  readonly completed_source_summary?: RetainSessionSourceSummary | undefined
}

/** Authorized scope bound to one request or durable object. */
export interface AuthorizedScope {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly acl_version: number
}

/** Explicit time precision attached to normalized UTC timestamps. */
export type TimePrecision = 'instant' | 'minute' | 'hour' | 'day' | 'month' | 'year' | 'interval' | 'unknown'

/** Basis describing how a timestamp was derived. */
export type TimeBasis =
  | 'event_timestamp'
  | 'received_timestamp'
  | 'user_local_calendar_day'
  | 'relative_expression'
  | 'inferred_interval'
  | 'unknown'

/** Quality classification for observed timestamps. */
export type TimeQuality = 'verified_clock' | 'client_reported' | 'delayed_import' | 'estimated' | 'missing'

/** Normalized UTC timestamp preserving original expression, precision, basis, and quality. */
export interface NormalizedTimestamp {
  readonly utc_iso: string | null
  readonly original_expression?: string | undefined
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly time_quality: TimeQuality
  readonly interval_end_utc_iso?: string | null | undefined
}

/** Source classification distinguishing direct statements from quotes, tools, and agent outputs. */
export type SourceKind =
  | 'direct_statement'
  | 'quote'
  | 'tool_result'
  | 'tool_output'
  | 'agent_output'
  | 'external_doc'
  | 'imported_record'
  | 'multimodal_transcript'

/** Epistemic classification preventing inferences/predictions from self-confirming into facts. */
export type EpistemicKind =
  | 'reported_fact'
  | 'observed_fact'
  | 'inference'
  | 'opinion'
  | 'plan'
  | 'prediction'
  | 'declared_policy'

/** Processing lifecycle dimension separated from epistemic and retention status. */
export type ProcessingStatus = 'buffered' | 'provisional' | 'finalized' | 'encoded' | 'consolidated' | 'active'

/** Epistemic validity status separated from processing and retention status. */
export type EpistemicStatus = 'hypothesis' | 'supported' | 'disputed' | 'superseded' | 'invalidated'

/** Retention lifecycle dimension separated from processing and epistemic status. */
export type RetentionStatus = 'active' | 'archived' | 'tombstoned' | 'purged'

/** Explicit versioned write policy record. */
export interface WritePolicyRecord {
  readonly policy_id: string
  readonly scope: AuthorizedScope
  readonly version: number
  readonly retain: readonly string[]
  readonly review_before_promote: readonly string[]
  readonly expires_with_task: readonly string[]
  readonly effective_at: string
  readonly source_ids: readonly string[]
}

/** Multimodal or embodied media reference attached to an observation or episode. */
export interface MultimodalEvidenceRef {
  readonly asset_id: string
  readonly object_uri: string
  readonly mime_type: string
  readonly checksum_sha256: string
  readonly frame_index?: number | undefined
  readonly t_start?: number | undefined
  readonly t_end?: number | undefined
  readonly bbox?: readonly [number, number, number, number] | undefined
  readonly coordinate_frame?: string | undefined
  readonly units?: string | undefined
  readonly calibration_version?: string | undefined
  readonly environment_id?: string | undefined
  readonly episode_run_id?: string | undefined
  readonly sensor_timebase?: string | undefined
}

/** Durable observation persisted by Stage 1, with offsets in its own text generation. */
export interface ObservationRecord {
  readonly schema_version: 'observation.v1' | 'observation.v2'
  readonly observation_id: string
  readonly tenant_id: string
  readonly owner_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly sequence: number
  readonly source_id: string
  readonly source_event_id: string
  readonly dedup_key: string
  readonly event_time: string | null
  readonly received_at: string
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly time_quality: TimeQuality
  readonly original_time_expression?: string | undefined
  readonly speaker_id: string
  readonly speaker_role: 'user' | 'assistant' | 'tool' | 'system' | 'external'
  readonly source_kind: SourceKind
  readonly modality: 'text' | 'image' | 'audio' | 'video' | 'document' | 'trajectory' | 'structured'
  readonly content: string | null
  readonly object_uri: string | null
  readonly content_sha256: string
  readonly parent_observation_id: string | null
  readonly original_source_id: string
  readonly evidence_family_id: string
  readonly tool_execution_id: string | null
  readonly tool_call_id?: string | undefined
  readonly tool_phase?: 'call' | 'result' | undefined
  readonly multimodal_refs?: readonly MultimodalEvidenceRef[] | undefined
  readonly acl_version: number
  readonly retention_policy_id: string
  readonly idempotency_key: string
  readonly metadata: Readonly<Record<string, unknown>>
}

/** Pending tool or agent action retained in Working State. */
export interface WorkingPendingAction {
  readonly action_id: string
  readonly tool_execution_id?: string | undefined
  readonly description: string
  readonly status: 'pending' | 'completed' | 'failed'
  readonly observation_id: string
  /** Observation authorizing completion or failure of the call. */
  readonly result_observation_id?: string | undefined
  readonly created_at: string
}

/** Active constraint held in Working State with explicit source reference. */
export interface WorkingConstraint {
  readonly constraint_id: string
  readonly text: string
  readonly priority: 'current_instruction' | 'project_constraint' | 'user_long_term' | 'inferred'
  readonly observation_id: string
  readonly expires_with_task: boolean
}

/** Short-term working state providing read-your-writes before background indexing completes. */
export interface WorkingState {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly active_goal: string | null
  /** Source of the explicit goal, if present. Older snapshots can lack a source. */
  readonly active_goal_observation_id?: string | null | undefined
  readonly constraints: readonly WorkingConstraint[]
  readonly pending_actions: readonly WorkingPendingAction[]
  readonly unresolved_questions: readonly string[]
  /** Source IDs aligned with unresolved_questions, if available. */
  readonly unresolved_question_observation_ids?: readonly string[] | undefined
  readonly recent_observations: readonly ObservationRecord[]
  readonly updated_at: string
  readonly version: number
}

/** Namespace watermark vector tracking contiguous committed and indexed positions. */
export interface WatermarkSnapshot {
  readonly namespace: QualifiedNamespace
  readonly committed_sequence: number
  readonly namespace_log_position: number
  readonly knowledge_watermark: number
  readonly index_watermark: number
}

/** Information density classification of a segmented span. */
export type SpanInformationClass = 'informative' | 'low_information' | 'procedural' | 'correction'

/** One contiguous validated message span produced by Stage 2. */
export interface EpisodeSpan {
  readonly span_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly revision: number
  readonly start_id: string
  readonly end_id: string
  readonly start_seq: number
  readonly end_seq: number
  readonly observation_ids: readonly string[]
  readonly state: 'provisional' | 'finalized'
  readonly goal_label: string
  readonly information_class: SpanInformationClass
  readonly boundary_evidence_ids: readonly string[]
  readonly decision_cutoff_seq: number
  readonly supersedes_span_id?: string | undefined
  readonly is_late_revision?: boolean | undefined
  readonly created_at: string
}

/** Membership in one independently sufficient, revision-local assertion support set. */
export interface SourceDerivationGroup {
  /** Stable hash of the member spans in this set. */
  readonly id: string
  /** Number of distinct exact spans that must remain available. */
  readonly member_count: number
}

/** Verified Unicode code-point span reference into an authoritative observation or Layer 0 passage. */
export interface SourceRef {
  readonly observation_id: string
  readonly passage_id?: string | undefined
  /** Inclusive 0-based Unicode code-point offset. */
  readonly start: number
  /** Exclusive Unicode code-point offset. */
  readonly end: number
  /** Digest of the observation generation used for these offsets. */
  readonly source_content_hash: string
  /** Verified offsets in stored canonical text or the submitted literal text. */
  readonly source_coordinate_space?: 'canonical_v1' | 'literal_v2' | undefined
  /** The derived statement depends on this observation. Its deletion purges the fact. */
  readonly required_for_derivation?: true | undefined
  /** All members of one group must survive. Any complete group can support the assertion. */
  readonly derivation_groups?: readonly SourceDerivationGroup[] | undefined
  readonly original_source_id?: string | undefined
  readonly evidence_family_id?: string | undefined
  readonly tool_result_path?: string | undefined
}

/** Distinct action predicate state preventing plans from impersonating completed executions. */
export type ActionOutcomePredicate = 'suggested' | 'executed' | 'succeeded' | 'failed' | 'user_confirmed'

/** One grounded claim inside an episode summary. */
export interface SummaryClaim {
  readonly text: string
  readonly epistemic_kind: EpistemicKind
  readonly action_predicate?: ActionOutcomePredicate | undefined
  readonly source_refs: readonly SourceRef[]
}

/** Experimental FSRS state tracked separately from fact validity and utility. */
export interface FsrsMemoryState {
  readonly algorithm: 'FSRS-6' | 'FSRS-7'
  readonly stability_days: number
  readonly stability_short_days?: number | undefined
  readonly difficulty: number
  readonly last_reviewed_at: string | null
  readonly state_version: number
  readonly parameter_hash: string
}

/** Retrieval chunk derived from an overlong episode; never counted as independent evidence. */
export interface EpisodeChunk {
  readonly chunk_id: string
  readonly parent_episode_id: string
  readonly parent_episode_revision: number
  readonly chunk_index: number
  readonly text: string
  readonly start_code_point: number
  readonly end_code_point: number
  readonly source_refs: readonly SourceRef[]
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  /** Always true so downstream stages never treat chunks as independent evidence or FSRS cards. */
  readonly is_chunk: true
}

/** Durable encoded episodic memory record. */
export interface EpisodeRecord {
  readonly episode_id: string
  readonly revision: number
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly span_id: string
  readonly start_seq: number
  readonly end_seq: number
  readonly observation_ids: readonly string[]
  readonly title: string
  /** Restricted cue title safe for causal prediction without leaking episode outcome (Ch. 13.1, 14.1). */
  readonly prediction_cue_title: string
  readonly summary: string
  readonly summary_claims: readonly SummaryClaim[]
  readonly entities: readonly string[]
  readonly key_identifiers: readonly string[]
  readonly time_anchors: readonly NormalizedTimestamp[]
  readonly unresolved: readonly string[]
  readonly search_text: string
  readonly content_hash: string
  readonly processing_status: ProcessingStatus
  readonly retention_status: RetentionStatus
  readonly embedding_space_id: string | null
  readonly embedding_vector?: readonly number[] | undefined
  readonly chunks: readonly EpisodeChunk[]
  readonly multimodal_refs: readonly MultimodalEvidenceRef[]
  readonly fsrs_state: FsrsMemoryState | null
  readonly model_run_ids: readonly string[]
  readonly event_start_time: string | null
  readonly event_end_time: string | null
  readonly created_at: string
  readonly supersedes_episode_id?: string | undefined
}

/** Six structured proposition relations beyond 3-way textual NLI. */
export type PropositionRelation =
  | 'equivalent'
  | 'refines'
  | 'contradicts'
  | 'temporally_supersedes'
  | 'independent'
  | 'unknown'

/** Six typed knowledge consolidation actions. */
export type KnowledgeActionKind = 'new' | 'reinforce' | 'update' | 'invalidate' | 'noop' | 'defer'

/** Slot cardinality distinguishing single-value and multi-value predicates. */
export type SlotCardinality = 'single' | 'multiple'

/** Polarity of a normalized proposition (v4 Phase C dual-polarity). */
export type PropositionPolarity = 'positive' | 'negative' | 'neutral'

/** Structured proposition preserving qualifiers, modality, polarity, and cardinality. */
export interface NormalizedProposition {
  readonly subject_id: string
  readonly predicate: string
  readonly value: unknown
  readonly statement: string
  readonly polarity: PropositionPolarity
  readonly modality: string
  readonly qualifiers: Readonly<Record<string, unknown>>
  readonly category: string
  readonly cardinality: SlotCardinality
  readonly epistemic_kind: EpistemicKind
}

/** One candidate knowledge operation proposed by calibrator, extractor, or API client. */
export interface ProposedKnowledgeAction {
  readonly kind: KnowledgeActionKind
  readonly target_fact_id: string | null
  readonly expected_target_revision?: number | undefined
  readonly proposition: NormalizedProposition
  readonly relation_to_prior: PropositionRelation
  readonly valid_from: string | null
  readonly valid_to: string | null
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly source_refs: readonly SourceRef[]
  readonly reason_code:
    | 'new_evidence'
    | 'confirmation'
    | 'state_change'
    | 'correction'
    | 'insufficient_evidence'
  readonly change_type?: 'supersedes' | 'corrects' | undefined
  readonly brief_justification: string
  readonly uncertainty: 'low' | 'medium' | 'high'
  readonly mandatory_constraint?: boolean | undefined
  /** Optional conflict policy allowing disputed candidates to coexist cleanly in a single-value slot. */
  readonly on_conflict?: 'reject' | 'record_disputed' | undefined
  /** On a withdrawal that decides a conflict: the statement kept instead. The withdrawn fact stays as `superseded`. */
  readonly lost_to?: string | undefined
  /**
   * Names of the qualifiers that narrow where a single-valued claim applies. When present, the claim's slot is its
   * subject, predicate and these qualifiers; the other qualifiers are stored and do not separate claims. When absent,
   * every qualifier is part of the slot. Ignored for `multiple` cardinality.
   */
  readonly applicability_qualifiers?: readonly string[] | undefined
  /** Reject a filtered withdrawal if its target was pinned after selection. */
  readonly require_unpinned?: true | undefined
}

/** Durable bitemporal fact version persisted by Stage 4. */
export interface FactVersionRecord {
  readonly fact_id: string
  readonly revision: number
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly slot_key: string
  readonly proposition_key: string
  readonly cardinality: SlotCardinality
  readonly subject_id: string
  readonly predicate: string
  readonly value: unknown
  readonly qualifiers: Readonly<Record<string, unknown>>
  readonly polarity: PropositionPolarity
  readonly modality: string
  readonly category: string
  readonly epistemic_kind: EpistemicKind
  readonly epistemic_status: EpistemicStatus
  readonly retention_status: RetentionStatus
  readonly statement: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly source_refs: readonly SourceRef[]
  /** Witnesses for this revision's end or retraction, separate from the fact's assertion sources. */
  readonly closure_source_refs?: readonly SourceRef[] | undefined
  readonly independent_evidence_families: readonly string[]
  readonly fact_confidence: number | null
  readonly confidence_kind: 'not_calibrated' | 'calibrated'
  readonly judge_confidence?: number | null | undefined
  readonly supersedes_fact_id: string | null
  /** Multi-target non-destructive state evolution predecessors (`V9 UPDATE`). */
  readonly supersedes_fact_ids?: readonly string[] | undefined
  /** Non-destructive state extension predecessors (`V9 EXTEND`). */
  readonly extends_fact_ids?: readonly string[] | undefined
  readonly change_type?: 'supersedes' | 'corrects' | undefined
  readonly relation_kind?: MemoryRelationKind | undefined
  readonly is_latest?: boolean | undefined
  readonly source_memcell_id?: string | null | undefined
  readonly memory_kind?: 'fact' | 'preference' | 'experience' | 'constraint' | undefined
  readonly mandatory_constraint: boolean
  readonly model_run_id: string | null
  readonly embedding_space_id?: string | null | undefined
  readonly embedding_vector?: readonly number[] | undefined
  readonly fsrs_state?: FsrsMemoryState | null | undefined
}

/** Valid-time query predicate for bitemporal filtering (`DATA-01`). */
export interface ValidTimeFilter {
  readonly relation: 'at' | 'before' | 'after' | 'between' | 'any'
  readonly at_utc?: string | undefined
  readonly from_utc?: string | undefined
  readonly to_utc?: string | undefined
  readonly anchor_fact_id?: string | undefined
}

/** Procedural validation status writable only by an authenticated trusted verifier. */
export type ProcedureValidationStatus = 'candidate' | 'sandbox_validated' | 'in_use' | 'deprecated'

/** Executable procedural skill contract. */
export interface ProceduralMemoryRecord {
  readonly procedure_id: string
  readonly revision: number
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly goal_type: string
  readonly preconditions: readonly string[]
  readonly environment_fingerprint: string
  readonly tool_contract: Readonly<Record<string, string>>
  readonly steps: readonly string[]
  readonly postconditions: readonly string[]
  readonly failure_signals: readonly string[]
  readonly recovery: readonly string[]
  readonly support_runs: readonly string[]
  readonly counterexamples: readonly string[]
  readonly validation_status: ProcedureValidationStatus
  readonly validated_by_principal_id: string | null
  readonly cost_estimate: {
    readonly estimated_tokens: number
    readonly estimated_ms: number
    readonly source: string
  }
  readonly policy_requirements: readonly string[]
  readonly retention_status: RetentionStatus
  readonly created_at: string
  readonly updated_at: string
}

/** One retrieved memory candidate carrying separate score channels. */
export interface RetrievalCandidate {
  readonly memory_version_id: string
  readonly object_id: string
  readonly revision: number
  readonly object_kind:
    | 'fact'
    | 'episode'
    | 'procedure'
    | 'raw_observation'
    | 'raw_passage'
    | 'trajectory'
    | 'memcell'
    | 'mental_model'
  readonly namespace: QualifiedNamespace
  readonly text: string
  /** Raw source records preserve an utterance or tool return before interpretation. */
  readonly epistemic_kind: EpistemicKind | 'source_record'
  readonly epistemic_status: EpistemicStatus | 'unassessed'
  readonly valid_from: string | null
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_id?: string | undefined
  readonly speaker_identity_kind?: 'declared' | 'role' | 'unavailable' | undefined
  readonly speaker_role?: ObservationRecord['speaker_role'] | undefined
  readonly epistemic_role?: EpistemicSpeakerRole | undefined
  /** Live observation lineage, including sources without a verified textual span. */
  readonly source_observation_ids?: readonly string[] | undefined
  readonly source_refs: readonly SourceRef[]
  readonly mandatory_constraint: boolean
  readonly channel_ranks: {
    readonly bm25?: number | undefined
    readonly dense?: number | undefined
    readonly graph_ppr?: number | undefined
  }
  readonly rrf_score: number
  readonly retrieval_relevance_score: number
  readonly rerank_logit?: number | undefined
  readonly rerank_degraded: boolean
  readonly activation_weight: number
  readonly utility_estimate: number | null
  readonly final_rank_score: number
  readonly matched_chunk_offsets?: readonly { readonly start: number; readonly end: number }[] | undefined
  readonly is_counter_evidence?: boolean | undefined
  readonly graph_path?: readonly string[] | undefined
  readonly environment_fingerprint?: string | undefined
  readonly preconditions?: readonly string[] | undefined
  readonly validation_status?: ProcedureValidationStatus | undefined
  readonly memcell_id?: string | undefined
  readonly superseded_fact_ids?: readonly string[] | undefined
  /** Fact dependencies of a derived view, when the store tracks them. */
  readonly source_fact_ids?: readonly string[] | undefined
  readonly mental_model_key?: string | undefined
  readonly mental_model_kind?: MentalModelKind | undefined
  readonly title?: string | undefined
  readonly relation_kind?: MemoryRelationKind | undefined
}

/** Authenticated reader and primary namespace bound to a newly issued Context Pack. */
export interface ExposureReceiptReader {
  readonly principal_id: string
  readonly actor_type: 'user' | 'agent' | 'service' | 'verifier'
  readonly namespace: QualifiedNamespace
}

/** Source identity and the exact marked intervals in an issued reader body. */
export interface PresentedSourceSpan {
  readonly ref: string
  readonly memory_version_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly start: number
  readonly end: number
  readonly source_content_hash: string
  readonly offset_unit: 'unicode_code_point'
  /** Absent for an archived receipt without an original coordinate attestation. */
  readonly source_coordinate_space?: 'canonical_v1' | 'literal_v2' | undefined
  readonly rendered_start: number
  readonly rendered_end: number
  readonly header_start: number
  readonly header_end: number
  readonly excerpt_sha256: string
}

/** Ranked evidence group whose exact source intervals are covered by the reader output. */
export interface PresentedSourceGroup {
  readonly anchor_memory_version_id: string
  readonly member_memory_version_ids: readonly string[]
  /** Exact displayed parts supporting one independently sufficient assertion group. */
  readonly assertion?: {
    readonly fact_version_id: string
    readonly derivation_group_id: string
    readonly members: readonly {
      readonly ref: string
      readonly start: number
      readonly end: number
    }[]
  } | undefined
}

/** Exact reader output identity, without retaining content in the exposure record. */
export interface ReaderEvidenceReceipt {
  readonly reader_presented_ids: readonly string[]
  readonly presented_source_spans: readonly PresentedSourceSpan[]
  readonly presented_source_groups: readonly PresentedSourceGroup[]
  readonly presented_rendered_sha256: string
  readonly supporting_navigation_ids: readonly string[]
}

/** Linearization and exposure receipt written inside the final read gate transaction. */
export interface ExposureReceipt {
  readonly exposure_receipt_id: string
  readonly query_id: string
  readonly context_pack_id: string
  readonly linearized_at: string
  readonly scope_epochs: Readonly<Record<string, number>>
  readonly retrieved_ids: readonly string[]
  readonly presented_ids: readonly string[]
  /** Versions rendered to the reader. Missing on legacy receipts. */
  readonly reader_presented_ids?: readonly string[] | undefined
  readonly reader_evidence?: ReaderEvidenceReceipt | undefined
  readonly removed_at_gate_ids: readonly string[]
}

/** Five-component feedback vector `(r, p, u, v, y_t)`. */
export interface FeedbackItemVector {
  readonly memory_version_id: string
  /** Query relevance score from reranker or judge; null when unobserved. */
  readonly relevance: number | null
  /** Whether the item was actually presented in the Context Pack (1 or 0). */
  readonly presented: boolean
  /** Whether usage evidence exists (`true`, `false`, or `unknown` when unobserved). */
  readonly utilized: true | false | 'unknown'
  /** Factual validity assessment (`supported | contradicted | outdated | unknown`). */
  readonly factual_validity: 'supported' | 'contradicted' | 'outdated' | 'unknown'
  /** Bounded attributed reward in `[reward_min, reward_max]` or null when unobserved. */
  readonly attributed_reward: number | null
  /** Optional explicit FSRS probe rating (1=Again, 2=Hard, 3=Good, 4=Easy). */
  readonly fsrs_probe_rating?: 1 | 2 | 3 | 4 | undefined
  readonly attribution_method: 'citation' | 'tool_outcome' | 'explicit_user' | 'judge' | 'counterfactual_loo' | 'unknown'
  readonly evidence_refs: readonly string[]
}

/** Incoming feedback event supporting revisions and late arrival. */
export interface FeedbackEvent {
  readonly feedback_event_id: string
  readonly revision: number
  readonly supersedes_feedback_id?: string | undefined
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly task_run_id: string
  readonly task_family: string
  readonly environment_version: string
  readonly query_id: string
  readonly context_pack_id: string
  readonly model_version: string
  readonly task_outcome: 'success' | 'partial' | 'failure' | 'unknown'
  readonly feedback_source: 'user_explicit' | 'environment_verifier' | 'tool_result' | 'offline_judge'
  readonly judge_version?: string | undefined
  readonly items: readonly FeedbackItemVector[]
  readonly factual_correction?: {
    readonly target_fact_id: string
    readonly correction_statement: string
    readonly source_observation_ids: readonly string[]
  } | undefined
  readonly observed_at: string
}

/** Immutable audit entry for a single logical FSRS review and revision. */
export interface ReviewHistoryEntry {
  readonly review_id: string
  readonly revision: number
  readonly superseded: boolean
  readonly tenant_id: string
  readonly memory_id: string
  readonly rating: 1 | 2 | 3 | 4
  readonly state_version_before: number
  readonly state_version_after: number
  readonly reviewed_at: string
  readonly feedback_ref: string
  readonly algorithm_fingerprint: string
  readonly state_before: FsrsMemoryState
  readonly state_after: FsrsMemoryState
}

/** Task-family scoped utility state stored independently from truth and FSRS. */
export interface MemoryUtilityRecord {
  readonly tenant_id: string
  readonly memory_id: string
  readonly task_family: string
  readonly environment_version: string
  readonly feedback_count: number
  readonly utility_estimate: number
  readonly policy_version: string
  readonly updated_at: string
}

/** Recursive dependency closure computed by `LIFE-02`. */
export interface DeletionClosure {
  readonly root_ids: readonly string[]
  readonly observation_ids: readonly string[]
  readonly episode_ids: readonly string[]
  readonly chunk_ids: readonly string[]
  readonly passage_ids?: readonly string[] | undefined
  readonly trajectory_ids?: readonly string[] | undefined
  readonly memcell_ids?: readonly string[] | undefined
  readonly mental_model_ids?: readonly string[] | undefined
  readonly fact_ids_to_purge: readonly string[]
  readonly fact_ids_to_revalidate: readonly string[]
  readonly relation_edge_ids: readonly string[]
  readonly cache_keys_invalidated: number
}

/** Relation edge projected into the authorized knowledge graph. */
export interface GraphRelationEdge {
  readonly edge_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly source_id: string
  readonly target_id: string
  readonly relation:
    | 'mentions'
    | 'supports'
    | 'contradicts'
    | 'supersedes'
    | 'updates'
    | 'extends'
    | 'derives'
    | 'derived_from'
    | 'same_source'
    | 'related_to'
  readonly valid_from: string | null
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly recorded_to: string | null
  readonly epistemic_status: EpistemicStatus
  readonly retention_status: RetentionStatus
  readonly source_refs: readonly SourceRef[]
  /** Original author-entered relation label, when one was supplied. */
  readonly label?: string | undefined
  /** Same-scope fact authorizing this edge and contributing its source citations. */
  readonly fact_id?: string | undefined
  readonly multi_valued?: boolean | undefined
  /** Valid and transaction times of a direct edge invalidation. */
  readonly invalidated_at?: string | undefined
  readonly invalidation_recorded_at?: string | undefined
  readonly weight: number
}

/** Authorized graph projection returned by `GET /v1/graph`. */
export interface GraphProjectionResult {
  readonly namespace: QualifiedNamespace
  readonly center_id: string | null
  readonly max_hops: number
  readonly nodes: readonly {
    readonly id: string
    readonly kind: 'entity' | 'episode' | 'fact' | 'observation'
    readonly label: string
    readonly epistemic_status?: EpistemicStatus | undefined
  }[]
  readonly edges: readonly GraphRelationEdge[]
  readonly truncated: boolean
}

/** Durable background job record. */
export interface MemoryJobRecord {
  readonly tenant_id: string
  readonly job_id: string
  readonly job_type:
    | 'segment'
    | 'encode'
    | 'consolidate'
    | 'fast_path_extract'
    | 'revalidate'
    | 'delete_closure'
    | 'maintenance_replay'
  readonly idempotency_key: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly status: 'pending' | 'running' | 'retry' | 'succeeded' | 'dead' | 'cancelled'
  readonly available_at: string
  readonly leased_until: string | null
  readonly lease_owner: string | null
  readonly fence: number
  readonly attempts: number
  readonly result_ref: Readonly<Record<string, unknown>> | null
  readonly last_error?: string | undefined
}

/** Job creation fields. Omit availability to use the storage clock and make the job immediately claimable. */
export type EnqueueMemoryJobInput = Omit<
  MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref' | 'available_at'
> & { readonly available_at?: string | undefined }

/** A source interval of one session whose derivation was given up. */
export interface RejectedPieceInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
}

/** A recorded {@link RejectedPieceInput}, identified by the job row that holds it. */
export interface RejectedPiece extends RejectedPieceInput {
  readonly job_id: string
}

/** Scope and lease settings for claiming one durable source derivation trigger. */
export interface ClaimRetainJobInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly worker_id: string
  readonly lease_duration_ms: number
  readonly job_types?: readonly ('segment' | 'encode')[]
  readonly session_id?: string
}

/** Authoritative job scope from the claimed storage row. */
export interface ClaimedRetainJob extends MemoryJobRecord {
  readonly namespace: QualifiedNamespace
}

/** Settle the current lease after an idempotent projection step. */
export interface SettleRetainJobInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly job_id: string
  readonly worker_id: string
  readonly fence: number
  readonly outcome: RetainSettlement
}

/** Audited ModelRun metadata per Section 20.3. */
export interface ModelRunRecord {
  readonly run_id: string
  readonly tenant_id: string
  readonly task_type: string
  readonly model_id: string
  readonly model_revision: string
  readonly served_name: string
  readonly prompt_version: string
  readonly schema_version: string
  readonly input_source_ids: readonly string[]
  readonly input_hash: string
  /** Effective request temperature, or null when the provider selects it. */
  readonly temperature: number | null
  readonly max_output_tokens: number
  readonly attempt: number
  readonly status: 'succeeded' | 'failed' | 'repaired'
  readonly validation_status: 'validated' | 'rejected' | 'deferred'
  readonly usage: { readonly input_tokens: number; readonly output_tokens: number }
  readonly latency_ms: number | null
  readonly cache_hit: boolean
  readonly created_at: string
}

interface StorageSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  /**
   * Limit candidates to authoritative fact revisions visible at the recorded cutoff.
   * Active mode also requires open valid and recorded intervals.
   */
  readonly factCandidates?: 'active' | 'current_revision' | undefined
  /** When true, exclude ended or superseded facts without restricting other object kinds. */
  readonly activeOnly?: boolean | undefined
}

/** Lexical search across authorized memory records. */
export interface StorageBm25SearchInput extends StorageSearchInput {
  readonly query: string
}

/** Dense search within one authorized embedding space. */
export interface StorageDenseSearchInput extends StorageSearchInput {
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  /** When supplied, only score these facts. An empty list matches none. */
  readonly fact_ids?: readonly string[] | undefined
}

/** Ranked search hit returned by FTS5 BM25 or space-isolated dense vector search. */
export interface StorageSearchHit {
  readonly memory_version_id: string
  readonly object_id: string
  readonly revision: number
  readonly object_kind: 'fact' | 'episode' | 'procedure' | 'raw_passage' | 'trajectory' | 'memcell' | 'mental_model'
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
}

/** Scope authorization recorded before reading sources for a derived write. */
export interface RetainScopeFence {
  readonly expected_scope_epoch: number
  readonly expected_acl_version?: number | undefined
}

/** Scope and source fence for an observation window. */
export interface RetainMemCellFence extends RetainScopeFence {
  readonly observation_ids: readonly string[]
}

/** Input passed when atomically committing one observation in Stage 1. */
export interface AtomicIngestCommitInput {
  readonly observation: ObservationRecord
  /** Maximum code points per lossless source span, resolved by the intake owner. */
  readonly source_span_max_codepoints?: number | undefined
  /** Optional UAX #29 discourse spans precomputed against the bound embedding model token ceiling. */
  readonly source_discourse_spans?: readonly AtomicDiscourseSpan[] | undefined
  /** Native adoption must still have the authorization epoch that admitted the Session source. */
  readonly expected_scope_epoch?: number | undefined
  /** Trusted Session recording instant, or null for unknown. Omit for ordinary ingest. */
  readonly native_source_recorded_at?: string | null | undefined
  /** Explicit contributions from a direct storage caller. The store owns sequence, history, and version. */
  readonly working_state?: WorkingState | undefined
  /** Pure update applied to the stored state and sequenced observation while committing. */
  readonly reduce_working_state?: ((previous: WorkingState | null, observation: ObservationRecord) => WorkingState) | undefined
  readonly enqueue_segmentation_job: boolean
  /** Queue and identify source-backed Retain work for the owning worker. */
  readonly retain_projection?: true
  readonly fast_path_instruction?: 'remember' | 'correct' | 'forget' | undefined
}

/** Result of an atomic observation commit transaction. */
export interface AtomicIngestCommitResult {
  readonly observation: ObservationRecord
  /** Committed original source availability in the same transaction. */
  readonly source_materialization?: 'searchable_text' | 'locator_only' | undefined
  readonly dedup_hit: boolean
  readonly watermarks: WatermarkSnapshot
  readonly segmentation_job_id: string | null
  /** Durable dense projection job for a committed searchable source atom. */
  readonly source_embedding_job_id?: string | undefined
  readonly fast_path_job_id: string | null
  readonly working_state_version: number
}

/** Input passed when committing Stage 4 consolidation actions atomically. */
export interface AtomicConsolidationCommitInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly episode_id: string | null
  readonly episode_revision?: number | undefined
  readonly pipeline_version: string
  readonly expected_scope_epoch: number
  readonly expected_acl_version?: number | undefined
  /** Identifies the same prepared Retain write across retries within the authorized scope. */
  readonly retain_action_key?: string | undefined
  readonly source_observation_ids: readonly string[]
  readonly actions: readonly {
    readonly action: ProposedKnowledgeAction
    /** Explicit witness for an update or invalidation of the target slice. */
    readonly closure_source_refs?: readonly SourceRef[] | undefined
    /** Check a new successor's slot without creating a closure witness for a historical assertion. */
    readonly enforce_successor_slot?: true
    /** Stable ID for a newly created fact or successor when the caller owns replay. */
    readonly new_fact_id?: string | undefined
    /** Authored qualifiers when Retain adds a generated qualifier for physical fact identity. */
    readonly canonical_claim_qualifiers?: Readonly<Record<string, unknown>>
    /** Preserve the predecessor’s claim identity when replaying a same-slot legacy update. */
    readonly inherit_canonical_claim_slot?: true
    /**
     * `hypothesis` preserves a newly authored hypothesis without treating it as a supported claim; `disputed` keeps
     * the successor of a disputed value out of the supported slot.
     */
    readonly new_epistemic_status?: 'hypothesis' | 'disputed'
    /** Keep a plan-owned multiple-cardinality or hypothesized fact distinct from equivalent propositions. */
    readonly on_equivalent_exists?: 'create_distinct' | 'reject'
    readonly slot_key: string
    readonly proposition_key: string
    readonly independent_families: readonly string[]
    readonly embedding_space_id?: string | null | undefined
    readonly embedding_vector?: readonly number[] | undefined
    readonly model_run_id: string | null
    readonly source_memcell_id?: string | null | undefined
    readonly memory_kind?: FactVersionRecord['memory_kind']
    readonly relation_kind?: FactVersionRecord['relation_kind']
  }[]
  readonly now_iso: string
}

/** Why the exclusive sourced fallback could not authorize a new current fact. */
export type RetainFallbackDeferralReason = 'slot_overlap' | 'legacy_occurrence_unknown'

/** Durable outcome of committing one independently sourced fallback action. */
export type RetainFallbackCommitResult =
  | { readonly status: 'committed'; readonly fact: FactVersionRecord }
  | { readonly status: 'deferred'; readonly reason: RetainFallbackDeferralReason }

/** Registered embedding space metadata enforcing zero space mixing (Section 9.10). */
export interface EmbeddedEmbeddingSpace {
  readonly tenant_id: string
  readonly embedding_space_id: string
  readonly model_id: string
  readonly model_revision: string
  readonly tokenizer_revision: string
  readonly dimensions: number
  readonly pooling: string
  readonly normalize: boolean
  readonly query_template_version: string
  readonly document_template_version: string
  readonly status: 'shadow' | 'active' | 'draining' | 'retired'
  readonly created_at: string
}

/** Auditable contiguous projection offset state (Section 19.6). */
export interface EmbeddedProjectionOffset {
  readonly tenant_id: string
  readonly index_name: string
  readonly namespace: QualifiedNamespace
  readonly contiguous_position: number
  readonly completed_positions: readonly number[]
  readonly failed_positions: readonly number[]
  readonly last_error: string | null
  readonly updated_at: string
}

/** Recorded-time fence carried by a revoked observation or passage into backup replay. */
export interface FactClosureFence {
  readonly fact_id: string
  readonly prior_revision: number
  readonly revised_revision: number
  readonly recorded_cutoff: string
}

/** External durable tombstone record for backup/restore non-resurrection replay (Section 18.4). */
export interface DurableEmbeddedTombstone {
  readonly tenant_id: string
  readonly tombstone_id: string
  readonly namespace: QualifiedNamespace
  readonly target_type:
    | 'observation'
    | 'episode'
    | 'fact'
    | 'procedure'
    | 'scope'
    | 'feedback'
    | 'passage'
    | 'trajectory'
    | 'memcell'
    | 'mental_model'
    | 'v9_episode'
    | 'v9_synthesis'
  readonly target_id: string
  /** Optional revision scope for `v9_synthesis` tombstones; `null` or omitted applies to all revisions. */
  readonly target_revision?: number | null | undefined
  readonly deletion_epoch: number
  readonly authorized_request_id: string
  readonly deleted_at: string
  /** Fences from the same tenant, namespace, and deletion epoch as this witness tombstone. */
  readonly closure_fences?: readonly FactClosureFence[] | undefined
}

/** Configurable ingestion extraction mode controlling Layer 0 vs LLM consolidation cost (Ch. 4.4.1). */
export type ExtractionMode = 'local_only' | 'salience' | 'comprehensive'

/** Schema-derived epistemic speaker role separating user assertions from assistant suggestions and tool outputs. */
export type EpistemicSpeakerRole =
  | 'user_stated'
  | 'assistant_suggested'
  | 'tool_observed'
  | 'system_declared'
  | 'external_quoted'

/** Anchored temporal reference resolved from an observation without overwriting the original expression. */
export interface ResolvedTimeAnchor {
  readonly original_expression: string
  readonly resolved_utc_iso: string
  readonly interval_start_utc_iso?: string | undefined
  readonly interval_end_utc_iso?: string | undefined
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly resolution_method: 'iso_literal' | 'library_parser' | 'llm_structured' | 'observation_clock'
}

/** Layer 0 lossless indexed passage committed synchronously on Stage 1 ingest. */
export interface RawPassageRecord {
  readonly passage_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly session_id: string
  readonly sequence: number
  readonly passage_ordinal: number
  /** Inclusive 0-based Unicode code-point offset into the source observation content. */
  readonly start_code_point: number
  /** Exclusive Unicode code-point offset into the source observation content. */
  readonly end_code_point: number
  /** Inclusive 0-based UTF-16 code-unit offset into the source observation content. */
  readonly char_start: number
  /** Exclusive UTF-16 code-unit offset into the source observation content. */
  readonly char_end: number
  readonly speaker_id: string
  readonly speaker_role: 'user' | 'assistant' | 'tool' | 'system' | 'external'
  readonly source_kind: SourceKind
  readonly epistemic_role: EpistemicSpeakerRole
  readonly event_time: string | null
  readonly recorded_at: string
  readonly resolved_time_anchors: readonly ResolvedTimeAnchor[]
  /** Lossless original passage slice without synthetic header text. */
  readonly text: string
  /** Metadata-anchored search text (`[date: ...] [speaker: ...] [scope: ...] <text>`) indexed by BM25 and dense channels. */
  readonly indexed_text: string
  readonly content_hash: string
  readonly retention_status: RetentionStatus
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  readonly embedding_model_fingerprint?: string | undefined
  readonly created_at: string
  /** Effective instant when all claims grounded exclusively in this L0 unit were superseded or invalidated. */
  readonly superseded_at?: string | null | undefined
  /** Fact identifier that superseded or invalidated the claims on this L0 unit. */
  readonly superseded_by_fact_id?: string | null | undefined
  /** Number of currently active L2 assertions citing this L0 unit. */
  readonly active_claim_ref_count?: number | undefined
}

/** Execution outcome for an environment or workflow trajectory record. */
export type TrajectoryOutcome = 'succeeded' | 'failed' | 'partial' | 'unknown'

/** Structured environment/workflow trajectory step preserving preconditions, actions, outcomes, and pitfalls. */
export interface TrajectoryRecord {
  readonly trajectory_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly episode_id: string | null
  readonly session_id: string
  readonly sequence: number
  readonly environment_id: string
  readonly domain: string
  readonly goal: string
  readonly state_before: string
  readonly action_taken: string
  readonly state_after: string
  readonly outcome: TrajectoryOutcome
  readonly pitfall_or_constraint: string | null
  readonly preconditions: readonly string[]
  readonly source_refs: readonly SourceRef[]
  readonly content_hash: string
  readonly retention_status: RetentionStatus
  readonly event_time: string | null
  readonly recorded_at: string
}

/** Ranked Layer 0 passage search hit returned by BM25 or dense passage search. */
export interface PassageSearchHit {
  readonly memory_version_id: string
  readonly passage_id: string
  readonly observation_id: string
  readonly session_id: string
  readonly sequence: number
  readonly passage_ordinal: number
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly passage: RawPassageRecord
}

/** Input passed when committing deterministic Layer 0 passages for an observation. */
export interface CommitRawPassagesInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly passages: readonly RawPassageRecord[]
}

/** Result of committing Layer 0 passages idempotently. */
export interface CommitRawPassagesResult {
  readonly committed: readonly RawPassageRecord[]
  readonly inserted_count: number
  readonly dedup_count: number
}

/** Stable position in a scoped source embedding walk. */
export interface SourceEmbeddingCursor {
  readonly passage_id: string
  readonly start_code_point: number
}

/** Read one bounded page of active sources and their existing encoding for one space. */
export interface SourceEmbeddingPageInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id?: string | undefined
  readonly after?: SourceEmbeddingCursor | undefined
  readonly embedding_space_id: string
  readonly limit: number
}

/** One source encoding candidate loaded with the authoritative unmodified span text. */
export interface SourceEmbeddingPageRow extends SourceEmbeddingCursor {
  readonly observation_id: string
  readonly text: string
  readonly content_hash: string
  readonly speaker_id: string
  readonly speaker_identity_kind?: 'declared' | 'role' | 'unavailable' | undefined
  readonly speaker_role: RawPassageRecord['speaker_role']
  readonly event_time: string | null
  readonly model_fingerprint: string | null
}

/** Input passed when asynchronously attaching dense vectors to committed Layer 0 passages. */
export interface UpsertPassageEmbeddingsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly expected_scope_epoch?: number | undefined
  readonly expected_acl_version?: number | undefined
  readonly embeddings: readonly {
    readonly passage_id: string
    readonly vector: readonly number[]
    /** Exact stored source span hash for fenced asynchronous writes. */
    readonly expected_content_hash?: string | undefined
  }[]
}

/** Authorized source locators use Unicode code-point offsets in the original observation. */
export interface SourcePassageLookupInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly sources: readonly {
    readonly namespace: QualifiedNamespace
    readonly observation_id: string
    readonly start?: number | undefined
    readonly end?: number | undefined
  }[]
  /** A named proof with exact coordinates may be recorded later than the fact's valid time. */
  readonly source_time: { readonly kind: 'event'; readonly valid_time: ValidTimeFilter }
    | { readonly kind: 'verified_fact_proof' }
  readonly recorded_time_cutoff: string
  readonly limit: number
}

/** Input for lexical (BM25/FTS) search over Layer 0 raw passages. */
export interface PassageBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
  /** Select canonical original spans. Otherwise prefer an eligible published segmentation with original-only fallback. */
  readonly source_atoms_only?: true | undefined
}

/** Input for dense vector search over Layer 0 raw passages bound to one embedding space. */
export interface PassageDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
  /** Select canonical original spans. Otherwise prefer an eligible published segmentation with original-only fallback. */
  readonly source_atoms_only?: true | undefined
  readonly source_model_fingerprint?: string | undefined
}

/** Input for fetching `±window_radius` neighboring passages around a session sequence anchor. */
export interface FetchPassageWindowInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly center_sequence: number
  readonly window_radius: number
  readonly recorded_time_cutoff: string
  readonly max_passages: number
  /** Optional source event cutoff applied before selecting neighbors. */
  readonly valid_time?: ValidTimeFilter | undefined
  /** Select canonical original spans. Otherwise prefer an eligible published segmentation with original-only fallback. */
  readonly source_atoms_only?: true | undefined
}

/** Input for structured environment/workflow trajectory retrieval. */
export interface TrajectorySearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly environment_id?: string | undefined
  readonly domain?: string | undefined
  readonly outcome?: TrajectoryOutcome | undefined
  readonly preconditions?: readonly string[] | undefined
  readonly recorded_time_cutoff: string
  readonly limit: number
}

/** Semantic memory link kind for v3 reconciliation (`updates` / `extends` / `derives`). */
export type MemoryRelationKind = 'updates' | 'extends' | 'derives'

/** Classification of consolidated v3/v4 Mental Models. */
export type MentalModelKind = 'profile' | 'entity' | 'topic' | 'timeline' | 'environment'

/** Coherent multi-turn dialogue window persisted by v3 Retain (`MC:<memcell_id>:v1`). */
export interface MemCellRecord {
  readonly memcell_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  /** Zero-based chronological offset of a fragment within an oversized observation. */
  readonly fragment_index?: number | undefined
  readonly observation_ids: readonly string[]
  readonly source_event_ids: readonly string[]
  readonly time_start: string | null
  readonly time_end: string | null
  /** Clean natural-language dialogue window (`[YYYY-MM-DD HH:MM] Speaker: ...` lines). */
  readonly text: string
  readonly content_hash: string
  readonly retention_status: RetentionStatus
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  readonly embedding_model_fingerprint?: string | undefined
  /** Fact IDs extracted from this MemCell that were later superseded or invalidated (v4 Pollution Shield). */
  readonly superseded_fact_ids?: readonly string[] | undefined
  /** Ordered Retain batch identities completed using this first passage. Absent on legacy rows. */
  readonly completed_retain_batch_keys?: readonly string[] | undefined
  readonly created_at: string
}

/** Exact half-open observation coordinates within one immutable source passage. */
export interface SceneCue {
  readonly observation_id: string
  readonly passage_id: string
  readonly passage_content_hash: string
  readonly start: number
  readonly end: number
}

/** Independently evidenced scene membership or its current compact navigation cues. */
export interface SceneCueProjection {
  readonly kind: 'member' | 'selection'
  readonly cues: readonly SceneCue[]
}

/** Consolidated evolving reflection page grounded in active facts, MemCells, and observations (`MM:<model_id>:v1`). */
export interface MentalModelRecord {
  readonly model_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  /**
   * Stable key within `(tenant_id, namespace)`, e.g. `scope_profile`, `scope_timeline`,
   * `entity:<identifier hash>`, `topic:scene:<scene hash>:<member hash>`, or `env:<identifier hash>`.
   */
  readonly model_key: string
  readonly model_kind: MentalModelKind
  readonly title: string
  readonly content: string
  readonly source_fact_ids: readonly string[]
  readonly source_memcell_ids: readonly string[]
  readonly source_observation_ids: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly content_hash: string
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  /** Running L2-normalized cluster centroid vector for online vector-clustered `topic` MemScenes (v4). */
  readonly centroid_vector?: readonly number[] | undefined
  /** Number of clustered MemCells assimilated into this topic MemScene (v4). */
  readonly cluster_count?: number | undefined
  /** Source-addressed navigation metadata. Absent on older Mental Models. */
  readonly scene_projection?: SceneCueProjection | undefined
  readonly updated_at: string
}

/** Ranked v3 MemCell search hit returned by BM25/FTS or dense vector search. */
export interface MemCellSearchHit {
  readonly memory_version_id: string
  readonly memcell_id: string
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly memcell: MemCellRecord
}

/** Ranked v3 MentalModel search hit returned by BM25/FTS or dense vector search. */
export interface MentalModelSearchHit {
  readonly memory_version_id: string
  readonly model_id: string
  readonly model_key: string
  readonly model_kind: MentalModelKind
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly model: MentalModelRecord
}

/** Result of committing one v3 MemCell idempotently by `(tenant_id, namespace, content_hash)`. */
export interface CommitMemCellResult {
  readonly memcell: MemCellRecord
  readonly dedup_hit: boolean
}

/** Input passed when attaching or updating dense vectors on active v3 MemCells. */
export interface UpsertMemCellEmbeddingsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly embeddings: readonly {
    readonly memcell_id: string
    readonly vector: readonly number[]
  }[]
}

/** Input for lexical (BM25/FTS) search over active, non-tombstoned v3 MemCells. */
export interface MemCellBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for dense vector search over active, non-tombstoned v3 MemCells bound to one embedding space. */
export interface MemCellDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for listing consolidated Mental Models in authorized scopes. */
export interface ListMentalModelsInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly model_kind?: MentalModelKind | undefined
  readonly model_key?: string | undefined
  /** Match the supplied model identities in the authorized scopes. */
  readonly model_ids?: readonly string[] | undefined
  /** Restrict to models whose `model_key` starts with this literal prefix (no wildcard semantics). */
  readonly model_key_prefix?: string | undefined
  /** Seek immutable memberships of this exact scene key before the recorded cutoff. */
  readonly scene_key?: string | undefined
  readonly dirty_only?: boolean | undefined
  /** Exclude models written after this snapshot before applying the limit. */
  readonly recorded_time_cutoff?: string | undefined
  readonly limit?: number | undefined
}

/** Input for lexical (BM25/FTS) search over active, non-tombstoned v3 Mental Models. */
export interface MentalModelBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly model_kind?: MentalModelKind | undefined
  /** Exclude stored model kinds before the candidate cap. */
  readonly exclude_model_kinds?: readonly MentalModelKind[] | undefined
  /** Restrict search to cross-session scene memberships. */
  readonly scene_documents_only?: true | undefined
  /** Exclude navigational scene records before ranking ordinary Mental Models. */
  readonly exclude_scene_documents?: true | undefined
}

/** Input for dense vector search over active, non-tombstoned v3 Mental Models bound to one embedding space. */
export interface MentalModelDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly model_kind?: MentalModelKind | undefined
  /** Exclude stored model kinds before the candidate cap. */
  readonly exclude_model_kinds?: readonly MentalModelKind[] | undefined
  /** Restrict search to cross-session scene memberships. */
  readonly scene_documents_only?: true | undefined
  /** Exclude navigational scene records before ranking ordinary Mental Models. */
  readonly exclude_scene_documents?: true | undefined
}

/** Input for marking Mental Models dirty when referenced facts, MemCells, or observations change. */
export interface MarkMentalModelsDirtyInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly fact_ids?: readonly string[] | undefined
  readonly memcell_ids?: readonly string[] | undefined
  readonly observation_ids?: readonly string[] | undefined
}

/** Input for closing `valid_to` on conflicting active entity graph edges (Graphiti Edge Invalidation). */
export interface InvalidateGraphEdgesInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly source_id: string
  readonly relation?: string | undefined
  /** Skip invalidation when this replacement edge was already committed. */
  readonly replacement_edge_id?: string | undefined
  readonly valid_to: string
  readonly now_iso: string
}

/** Input for first-class temporal-range search over active MemCells and facts (v4 Phase B). */
export interface TimeRangeSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  /** Inclusive UTC window start. Fact validity ends are exclusive. */
  readonly start_utc: string
  /** Inclusive UTC window end. Explicit occurrences without a validity end use their start time. */
  readonly end_utc: string
  /** Include evidence visible at this system-time cutoff. Omit to use live evidence. */
  readonly recorded_time_cutoff?: string | undefined
  readonly activeOnly?: boolean | undefined
  readonly limit?: number | undefined
}

/** Result returned by first-class temporal-range search (v4 Phase B). */
export interface TimeRangeSearchResult {
  readonly memcells: readonly MemCellRecord[]
  readonly facts: readonly FactVersionRecord[]
}

/** Input for fetching immediately adjacent MemCells (`±radius`) within the same session (v4 Phase D). */
export interface AdjacentMemCellsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly anchor_seq_start: number
  readonly anchor_seq_end: number
  readonly anchor_fragment_index?: number | undefined
  readonly radius: number
  readonly limit?: number | undefined
}

/** A fact graph view with independent valid-time and recorded-time cutoffs. */
export interface FactReadSnapshot {
  readonly valid_at_utc: string
  readonly recorded_at_utc: string
}

/** Options for reading fact IDs from the current state or an explicit view. */
export interface FactByIdReadOptions {
  readonly activeOnly?: boolean | undefined
  /** When set, the closed and open intervals at this view determine visibility. */
  readonly snapshot?: FactReadSnapshot | undefined
}

/** Input for listing all currently active facts matching exact normalized `subject_ids` (v4 Phase A). */
export interface ListActiveFactsBySubjectInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly subject_ids: readonly string[]
  /** Compare identifiers verbatim when true. Default trims and lowercases both identifiers using the backend's text rules. */
  readonly match_exact?: boolean | undefined
  /** If supplied, exclude rows that begin after this instant on either time axis. */
  readonly read_at_utc?: string | undefined
  /** Use both historical intervals instead of filtering on current active status. */
  readonly snapshot?: FactReadSnapshot | undefined
  readonly limit?: number | undefined
}

/** Input for marking source MemCells as containing superseded/invalidated claims (v4 Pollution Shield). */
export interface MarkMemCellsSupersededInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly memcell_ids: readonly string[]
  readonly superseded_fact_id: string
}

/** One stored deletion: when it ran and what its closure removed, as ids and counts. */
export interface StoredDeletionReceipt {
  readonly receipt_id: string
  readonly deletion_epoch: number
  readonly completed_at: string
  readonly fact_ids: readonly string[]
  readonly episodes_count: number
  readonly chunks_count: number
  readonly edges_count: number
  readonly observations_count: number
  readonly revalidated_count: number
}

/** Proposed exposure that a read finalization checks against current versions, scopes and source revocations. */
export interface ReadFinalizationInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_id: string
  readonly context_pack_id: string
  readonly reader: ExposureReceiptReader
  readonly retrieved_ids: readonly string[]
  readonly presented_ids: readonly string[]
  /** Render the admitted selection and identify exactly the versions delivered to the reader. */
  readonly resolve_reader_presented_ids?: ((admittedIds: readonly string[]) => readonly string[]) | undefined
  readonly resolve_reader_evidence?: ((admittedIds: readonly string[]) => ReaderEvidenceReceipt) | undefined
  readonly proof_candidate_log_positions?: Readonly<Record<string, number>> | undefined
  readonly candidate_namespaces?: Readonly<Record<string, QualifiedNamespace>> | undefined
  readonly candidate_revisions?: Readonly<Record<string, number>> | undefined
  /** Present the primary selection only if every required mental-model revision is live. */
  readonly complete_presentation?: {
    readonly mental_model_revisions: Readonly<Record<string, number>>
    readonly fallback_presented_ids: readonly string[]
  } | undefined
  readonly now_iso: string
}

/** Targets and request metadata of one deletion closure. */
export interface DeletionClosureRequest {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly request_id: string
  readonly observation_ids: readonly string[]
  readonly episode_ids: readonly string[]
  readonly fact_ids: readonly string[]
  readonly delete_entire_namespace: boolean
  readonly now_iso: string
}

/** Epoch, closure, cancelled jobs and revalidated facts of one executed deletion. */
export interface DeletionClosureOutcome {
  readonly deletion_epoch: number
  readonly closure: DeletionClosure
  readonly cancelled_job_ids: readonly string[]
  readonly revalidated_fact_ids: readonly string[]
}

/** Revision chain of one fact, episode or procedure with its source observations. */
export interface MemoryHistoryRecord {
  readonly object_kind: 'fact' | 'episode' | 'procedure'
  readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
  readonly source_observations: readonly ObservationRecord[]
}
