/**
 * Shared domain contracts for the 8-stage verifiable Agent Memory pipeline, REST API,
 * multi-agent handoff, procedural skill contracts, and telemetry.
 * Strictly separates processing, epistemic, and retention states as well as relevance,
 * activation, utility, and fact confidence per Sections 10, 18.2, and 28.1.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/types
 */

// ---------------------------------------------------------------------------
// Namespaces, Principals, Scope & Config (Ch. 10.3, 21.1, 26.1, 26.2)
// ---------------------------------------------------------------------------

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

/** Authenticated principal resolved exclusively by server auth (never overridden by client body). */
export interface PrincipalContext {
  readonly tenant_id: string
  readonly principal_id: string
  readonly actor_type: 'user' | 'agent' | 'service' | 'verifier'
  readonly allowed_namespaces: readonly QualifiedNamespace[]
  readonly writable_namespaces: readonly QualifiedNamespace[]
  readonly deletable_namespaces: readonly QualifiedNamespace[]
  readonly acl_version: number
  /** True only when this principal is an authenticated trusted verification service (Ch. 4.8, 21.3). */
  readonly is_trusted_verifier?: boolean | undefined
}

/** Authorized scope bound to one request or durable object. */
export interface AuthorizedScope {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly acl_version: number
}

/** Unified Orsus Memory v3 operational configuration (zero arithmetic semantic gates). */
export interface PipelineConfig {
  readonly schema_version: 'memory-system.v3'
  readonly pipeline_version: 'pipeline.v3'
  /** Operational MemCell windowing and batched LLM Retain bounds. */
  readonly retain: {
    readonly window_target_tokens: number
    readonly window_max_tokens: number
    readonly max_retain_concurrency: number
    readonly related_facts_top_k: number
    readonly max_observation_bytes: number
    readonly working_state_max_recent: number
    readonly working_state_max_constraints: number
    readonly working_state_max_pending: number
    readonly working_state_max_unresolved: number
  }
  /** Operational Reflect / Mental Model consolidation bounds. */
  readonly reflect: {
    readonly min_new_facts: number
    readonly entity_min_facts: number
    readonly max_entity_models_per_run: number
  }
  /** Operational 4-way Recall & MemR3 reflective loop bounds. */
  readonly recall: {
    readonly candidate_per_branch: number
    readonly rrf_k: 30 | 60
    readonly rerank_candidates: number
    readonly rerank_max_item_tokens: number
    readonly reranker_model: string
    readonly max_recall_rounds: number
    readonly max_context_tokens: number
    readonly graph_max_hops: number
    readonly graph_max_nodes: number
  }
  /** Embedding space, timeouts, and structured generation output token limits. */
  readonly runtime: {
    readonly embedding_space_id: string
    readonly embedding_dim: number
    readonly llm_deadline_ms: number
    readonly rerank_deadline_ms: number
    readonly retain_max_output_tokens: number
    readonly reflect_max_output_tokens: number
    readonly recall_max_output_tokens: number
  }
  /** Archival and maintenance structural bounds. */
  readonly maintenance: {
    readonly max_replay_jobs_per_run: number
    readonly max_replay_token_budget: number
    readonly archive_inactive_days: number
  }
}

/** Legacy profile identifier alias retained only for external API health display. */
export type AlgorithmProfileId = 'unified_v3'

// ---------------------------------------------------------------------------
// Time, Sources, Epistemic & Lifecycle Enums (Ch. 4.4, 10, 18.2, 28.1)
// ---------------------------------------------------------------------------

/** Explicit time precision attached to normalized UTC timestamps (Ch. 10.1, 10.2). */
export type TimePrecision = 'instant' | 'minute' | 'hour' | 'day' | 'month' | 'year' | 'interval' | 'unknown'

/** Basis describing how a timestamp was derived (Ch. 10.2). */
export type TimeBasis =
  | 'event_timestamp'
  | 'received_timestamp'
  | 'user_local_calendar_day'
  | 'relative_expression'
  | 'inferred_interval'
  | 'unknown'

/** Quality classification for observed timestamps (Ch. 10.1). */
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

/** Source classification distinguishing direct assertions from quotes, tools, and agent outputs (Ch. 11.1). */
export type SourceKind =
  | 'direct_statement'
  | 'quote'
  | 'tool_result'
  | 'agent_output'
  | 'external_doc'
  | 'imported_record'
  | 'multimodal_transcript'

/** Epistemic classification preventing inferences/predictions from self-confirming into facts (Ch. 4.4.2). */
export type EpistemicKind =
  | 'reported_fact'
  | 'observed_fact'
  | 'inference'
  | 'opinion'
  | 'plan'
  | 'prediction'
  | 'declared_policy'

/** Processing lifecycle dimension separated from epistemic and retention status (Ch. 18.2). */
export type ProcessingStatus = 'buffered' | 'provisional' | 'finalized' | 'encoded' | 'consolidated' | 'active'

/** Epistemic validity status separated from processing and retention status (Ch. 18.2). */
export type EpistemicStatus = 'hypothesis' | 'supported' | 'disputed' | 'superseded' | 'invalidated'

/** Retention lifecycle dimension separated from processing and epistemic status (Ch. 18.2). */
export type RetentionStatus = 'active' | 'archived' | 'tombstoned' | 'purged'

/** Write controller action space defined in MATH-009 (Ch. 4.4.1). */
export type WriteAction = 'keep_raw' | 'encode_episode' | 'propose_fact' | 'defer' | 'ignore_derived'

/** Unified v3 extraction mode — LLM-native Retain + Reflect. */
export type ExtractionMode = 'unified_llm'

/** Reflective recall sufficiency status returned by the un-gated MemR3 verifier (v3). */
export type RecallSufficiencyStatus = 'sufficient' | 'need_more' | 'no_evidence'

/** Result of flushing one session into MemCells and running batched LLM Retain (v3). */
export interface FlushSessionResult {
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly memcells: readonly MemCellRecord[]
  readonly added_facts: readonly FactVersionRecord[]
  readonly updated_facts: readonly FactVersionRecord[]
  readonly extended_facts: readonly FactVersionRecord[]
  readonly invalidated_fact_ids: readonly string[]
  readonly edges_created: number
  readonly edges_invalidated: number
  readonly model_run_ids: readonly string[]
}

/** Result of running Reflect consolidation to update scope profile and entity Mental Models (v3). */
export interface ReflectScopeResult {
  readonly namespace: QualifiedNamespace
  readonly updated_models: readonly MentalModelRecord[]
  readonly skipped_reason?: string | undefined
  readonly model_run_ids: readonly string[]
}

/** Schema-derived epistemic speaker role separating user assertions from assistant suggestions and tool outputs. */
export type EpistemicSpeakerRole =
  | 'user_stated'
  | 'assistant_suggested'
  | 'tool_observed'
  | 'system_declared'
  | 'external_quoted'

/** Anchored temporal reference resolved from an observation without overwriting the original expression (Ch. 10.1, 10.2). */
export interface ResolvedTimeAnchor {
  readonly original_expression: string
  readonly resolved_utc_iso: string
  readonly interval_start_utc_iso?: string | undefined
  readonly interval_end_utc_iso?: string | undefined
  readonly time_precision: TimePrecision
  readonly time_basis: TimeBasis
  readonly resolution_method: 'iso_literal' | 'library_parser' | 'llm_structured' | 'observation_clock'
}

/** Layer 0 lossless indexed passage committed synchronously on Stage 1 ingest (Ch. 10.1, 11.1). */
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
}

/** Execution outcome for an environment or workflow trajectory record (Ch. 13.3, 21.3). */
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

/** Semantic memory relation edges connecting evolving facts and consolidated knowledge (v3). */
export type MemoryRelationKind = 'updates' | 'extends' | 'derives'

/** Classification of consolidated Mental Model reflection pages (v3). */
export type MentalModelKind = 'profile' | 'entity' | 'topic'

/** Coherent multi-turn session dialogue window persisted verbatim with BM25 and dense vectors (v3). */
export interface MemCellRecord {
  readonly memcell_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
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
  readonly created_at: string
}

/** Consolidated evolving reflection page grounded in active facts, MemCells, and observations (v3). */
export interface MentalModelRecord {
  readonly model_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  /** Stable key within `(tenant_id, namespace)`, e.g. `scope_profile`, `entity:<canonical>`, `topic:<slug>`. */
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
  readonly updated_at: string
}

/** Explicit versioned write policy record per AdaMem adaptation (Ch. 4.4.1). */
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

// ---------------------------------------------------------------------------
// Stage 1: Ingestion, Dedup & Working State (Ch. 10.1, 11)
// ---------------------------------------------------------------------------

/** Multimodal or embodied media reference attached to an observation or episode (Ch. 13.3). */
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

/** Durable normalized observation persisted by Stage 1 (Ch. 10.1, 11). */
export interface ObservationRecord {
  readonly schema_version: 'observation.v1'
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

/** Client request payload for `POST /v1/observations` (Ch. 11.1, 20.1). */
export interface IngestObservationRequest {
  readonly schema_version?: string | undefined
  readonly request_id?: string | undefined
  readonly idempotency_key: string
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly source_id: string
  readonly source_event_id: string
  readonly event_time?: string | null | undefined
  readonly time_precision?: TimePrecision | undefined
  readonly time_basis?: TimeBasis | undefined
  readonly time_quality?: TimeQuality | undefined
  readonly original_time_expression?: string | undefined
  readonly speaker_id: string
  readonly speaker_role: 'user' | 'assistant' | 'tool' | 'system' | 'external'
  readonly source_kind?: SourceKind | undefined
  readonly modality?: ObservationRecord['modality'] | undefined
  readonly content?: string | null | undefined
  readonly object_uri?: string | null | undefined
  readonly parent_observation_id?: string | null | undefined
  readonly original_source_id?: string | undefined
  readonly evidence_family_id?: string | undefined
  readonly tool_execution_id?: string | null | undefined
  readonly tool_call_id?: string | undefined
  readonly tool_phase?: 'call' | 'result' | undefined
  readonly multimodal_refs?: readonly MultimodalEvidenceRef[] | undefined
  readonly retention_policy_id?: string | undefined
  readonly explicit_instruction?: 'remember' | 'correct' | 'forget' | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

/** Pending tool or agent action retained in Working State until result arrives (Ch. 12.4). */
export interface WorkingPendingAction {
  readonly action_id: string
  readonly tool_execution_id?: string | undefined
  readonly description: string
  readonly status: 'pending' | 'completed' | 'failed'
  readonly observation_id: string
  readonly created_at: string
}

/** Active constraint held in Working State with explicit source reference (Ch. 12.4). */
export interface WorkingConstraint {
  readonly constraint_id: string
  readonly text: string
  readonly priority: 'current_instruction' | 'project_constraint' | 'user_long_term' | 'inferred'
  readonly observation_id: string
  readonly expires_with_task: boolean
}

/** Short-term working state providing read-your-writes before background indexing completes (Ch. 11.1, 12.4). */
export interface WorkingState {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly active_goal: string | null
  readonly constraints: readonly WorkingConstraint[]
  readonly pending_actions: readonly WorkingPendingAction[]
  readonly unresolved_questions: readonly string[]
  readonly recent_observations: readonly ObservationRecord[]
  readonly updated_at: string
  readonly version: number
}

/** Namespace watermark vector tracking contiguous committed and indexed positions (Ch. 11.1, 19.6). */
export interface WatermarkSnapshot {
  readonly namespace: QualifiedNamespace
  readonly committed_sequence: number
  readonly namespace_log_position: number
  readonly knowledge_watermark: number
  readonly index_watermark: number
}

/** Receipt returned by `POST /v1/observations` (Ch. 11.1, 20.1). */
export interface IngestReceipt {
  readonly observation_id: string
  readonly dedup_hit: boolean
  readonly write_action: WriteAction
  readonly sequence: number
  readonly watermarks: WatermarkSnapshot
  readonly segmentation_job_id: string | null
  readonly fast_path_job_id: string | null
  readonly fast_path_converged?: boolean | undefined
  readonly working_state_version: number
  readonly accepted_at: string
  readonly passage_ids?: readonly string[] | undefined
  readonly trajectory_ids?: readonly string[] | undefined
  readonly write_policy_salience?: number | undefined
}

/** Request payload for `POST /v1/observations:batch` (Ch. 20.1). */
export interface BatchIngestRequest {
  readonly request_id?: string | undefined
  readonly import_id: string
  readonly source_id: string
  readonly items: readonly IngestObservationRequest[]
}

/** Per-item status inside a batch ingestion receipt. */
export interface BatchIngestItemResult {
  readonly index: number
  readonly source_event_id: string
  readonly status: 'ok' | 'duplicate' | 'conflict' | 'error'
  readonly receipt?: IngestReceipt | undefined
  readonly error?: { readonly code: string; readonly message: string } | undefined
}

/** Response returned by `POST /v1/observations:batch` (Ch. 20.1). */
export interface BatchIngestReceipt {
  readonly import_id: string
  readonly total: number
  readonly succeeded: number
  readonly duplicates: number
  readonly failed: number
  readonly results: readonly BatchIngestItemResult[]
  readonly watermarks: readonly WatermarkSnapshot[]
}

// ---------------------------------------------------------------------------
// Stage 2: Event Boundaries & Progressive Segmentation (Ch. 12)
// ---------------------------------------------------------------------------

/** Information density classification of a segmented span (Ch. 12.2, 12.3). */
export type SpanInformationClass = 'informative' | 'low_information' | 'procedural' | 'correction'

/** One contiguous, validated message span produced by Stage 2 (Ch. 12.2, 12.3). */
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

/** Output of Stage 2 progressive segmentation for one session window. */
export interface SegmentationResult {
  readonly session_id: string
  readonly decision_cutoff_seq: number
  readonly finalized_spans: readonly EpisodeSpan[]
  readonly provisional_span: EpisodeSpan | null
  readonly carry_from_id: string | null
  readonly next_segment_start_seq: number
  readonly late_revisions: readonly EpisodeSpan[]
  readonly encode_job_ids: readonly string[]
}

// ---------------------------------------------------------------------------
// Stage 3: Event Encoding & Multimodal Evidence (Ch. 10.2, 13)
// ---------------------------------------------------------------------------

/** Verified Unicode code-point span reference into an authoritative observation (Ch. 10.2, 13.1). */
export interface SourceRef {
  readonly observation_id: string
  /** Inclusive 0-based Unicode code-point offset. */
  readonly start: number
  /** Exclusive Unicode code-point offset. */
  readonly end: number
  /** SHA-256 of canonical source content at citation creation time. */
  readonly source_content_hash: string
  readonly original_source_id?: string | undefined
  readonly evidence_family_id?: string | undefined
  readonly tool_result_path?: string | undefined
  readonly passage_id?: string | undefined
}

/** Distinct action predicate state preventing plans from impersonating completed executions (Ch. 13.1). */
export type ActionOutcomePredicate = 'suggested' | 'executed' | 'succeeded' | 'failed' | 'user_confirmed'

/** One grounded claim inside an episode summary (Ch. 13.1, 25.3). */
export interface SummaryClaim {
  readonly text: string
  readonly epistemic_kind: EpistemicKind
  readonly action_predicate?: ActionOutcomePredicate | undefined
  readonly source_refs: readonly SourceRef[]
}

/** Experimental FSRS state tracked separately from fact validity and utility (Ch. 6, 13.1, 17.4). */
export interface FsrsMemoryState {
  readonly algorithm: 'FSRS-6' | 'FSRS-7'
  readonly stability_days: number
  readonly stability_short_days?: number | undefined
  readonly difficulty: number
  readonly last_reviewed_at: string | null
  readonly state_version: number
  readonly parameter_hash: string
}

/** Retrieval chunk derived from an overlong episode; never counted as independent evidence (Ch. 13.2). */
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

/** Durable encoded episodic memory record (Ch. 10.2, 13). */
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

// ---------------------------------------------------------------------------
// Stage 4: Predict-Calibrate & Knowledge Formation (Ch. 10.2, 14)
// ---------------------------------------------------------------------------

/** Strictly isolated consolidation protocol variants (Ch. 4.3, 14.1). */
export type ConsolidationProtocol =
  | 'causal_prediction'
  | 'inductive'
  | 'cold_start_grounded'
  | 'direct_extraction'

/** Six structured proposition relations beyond 3-way textual NLI (SEM-01, Ch. 14.3). */
export type PropositionRelation =
  | 'equivalent'
  | 'refines'
  | 'contradicts'
  | 'temporally_supersedes'
  | 'independent'
  | 'unknown'

/** Six typed knowledge consolidation actions (Ch. 14.5). */
export type KnowledgeActionKind = 'new' | 'reinforce' | 'update' | 'invalidate' | 'noop' | 'defer'

/** Slot cardinality distinguishing single-value and multi-value predicates (Ch. 14.3, 19.4). */
export type SlotCardinality = 'single' | 'multiple'

/** Polarity of a normalized proposition. */
export type PropositionPolarity = 'positive' | 'negative'

/** Structured proposition shell preserving qualifiers, modality, polarity, and cardinality (Ch. 10.2, 14.3). */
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

/** Deterministic 5-gate acceptance breakdown per SEM-02 (Ch. 14.4). */
export interface AcceptGatesResult {
  readonly v_schema: 0 | 1
  readonly v_evidence: 0 | 1
  readonly v_scope: 0 | 1
  readonly v_temporal: 0 | 1
  readonly v_version: 0 | 1
  readonly accepted: boolean
  readonly failed_gates: readonly string[]
}

/** Hypothetical prediction produced strictly before observing event outcome in causal mode (Ch. 14.1, 25.4). */
export interface PredictionRecord {
  readonly prediction_id: string
  readonly protocol: 'causal_prediction' | 'inductive'
  readonly episode_id: string
  readonly prediction_created_at: string
  readonly outcome_observed_at: string
  readonly allowed_cue: string
  readonly prior_fact_ids: readonly string[]
  readonly predictions: readonly {
    readonly statement: string
    readonly prior_fact_ids: readonly string[]
    readonly hypothetical: true
  }[]
  readonly unpredictable_requirements: readonly string[]
  readonly model_run_id: string
}

/** One candidate knowledge operation proposed by calibrator, extractor, or API client (Ch. 14.2, 20.1). */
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
}

/** Durable bitemporal fact version persisted by Stage 4 (Ch. 10.2, 10.4, 19.3). */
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
  readonly independent_evidence_families: readonly string[]
  readonly fact_confidence: number | null
  readonly confidence_kind: 'not_calibrated' | 'calibrated'
  readonly judge_confidence?: number | null | undefined
  readonly supersedes_fact_id: string | null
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

/** Result of running Stage 4 consolidation on an episode or proposal batch. */
export interface ConsolidationResult {
  readonly episode_id: string | null
  readonly protocol: ConsolidationProtocol
  readonly prediction: PredictionRecord | null
  readonly committed_facts: readonly FactVersionRecord[]
  readonly deferred_actions: readonly { readonly action: ProposedKnowledgeAction; readonly reason: string }[]
  readonly rejected_actions: readonly { readonly action: ProposedKnowledgeAction; readonly gates: AcceptGatesResult }[]
  readonly noop_count: number
  readonly model_run_ids: readonly string[]
}

// ---------------------------------------------------------------------------
// Stage 5: QueryPlan, Multi-Channel Retrieval & MemR3 Controller (Ch. 4.4.3, 15)
// ---------------------------------------------------------------------------

/** Structured query intent classes (Ch. 15.1). */
export type QueryIntent =
  | 'current_fact'
  | 'historical_decision'
  | 'exact_quote'
  | 'preference'
  | 'procedural'
  | 'multi_hop'

/** Retrieval channel identifiers (Ch. 15.1, 15.2). */
export type SearchChannel =
  | 'semantic_current'
  | 'semantic_history'
  | 'episodic'
  | 'procedural'
  | 'raw_evidence'
  | 'raw_passages'
  | 'trajectory'
  | 'graph_ppr'

/** Multi-dimensional retrieval budget — never summed across heterogeneous units (Ch. 4.4.3, 15.1). */
export interface RetrievalBudget {
  readonly max_rounds: number
  readonly memory_tokens: number
  readonly deadline_ms: number
  readonly max_calls: number
  readonly stall_limit: number
}

/** Remaining budget vector `b_k = (b_tok, b_sec, b_call)` (MATH-010, MATH-013). */
export interface RemainingBudgetVector {
  readonly remaining_tokens: number
  readonly remaining_seconds: number
  readonly remaining_calls: number
}

/** Valid-time query predicate for bitemporal filtering (DATA-01, Ch. 15.1). */
export interface ValidTimeFilter {
  readonly relation: 'at' | 'before' | 'after' | 'between' | 'any'
  readonly at_utc?: string | undefined
  readonly from_utc?: string | undefined
  readonly to_utc?: string | undefined
  readonly anchor_fact_id?: string | undefined
}

/** Structured query plan preserving raw_query and bounded rewrites (Ch. 15.1). */
export interface QueryPlan {
  readonly query_id: string
  readonly raw_query: string
  readonly rewrites: readonly string[]
  readonly intent: QueryIntent
  readonly scope: AuthorizedScope
  readonly authorized_namespaces: readonly QualifiedNamespace[]
  readonly entities: readonly string[]
  readonly required_evidence: readonly string[]
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly channels: readonly SearchChannel[]
  readonly budget: RetrievalBudget
  readonly policy_version: string
  readonly task_family: string
  readonly bypass_fsrs_activation: boolean
}

/** MemR3 executable read controller actions (MATH-012 + Ch. 25.10 terminal `ask_user`). */
export type ReadAction = 'retrieve' | 'bridge_retrieve' | 'expand_source' | 'reflect' | 'answer' | 'abstain' | 'ask_user'

/** One retrieved memory candidate carrying separate score channels (never conflated!). */
export interface RetrievalCandidate {
  readonly memory_version_id: string
  readonly object_id: string
  readonly revision: number
  readonly object_kind: 'fact' | 'episode' | 'procedure' | 'raw_observation' | 'raw_passage' | 'trajectory' | 'memcell' | 'mental_model'
  readonly layer?: 0 | 1 | 2 | undefined
  readonly namespace: QualifiedNamespace
  readonly text: string
  readonly epistemic_kind: EpistemicKind
  readonly epistemic_status: EpistemicStatus
  readonly valid_from: string | null
  readonly valid_to: string | null
  readonly recorded_from: string
  readonly source_refs: readonly SourceRef[]
  readonly mandatory_constraint: boolean
  readonly channel_ranks: {
    readonly bm25?: number | undefined
    readonly dense?: number | undefined
    readonly graph_ppr?: number | undefined
    readonly raw_passages?: number | undefined
    readonly trajectory?: number | undefined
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
  readonly passage_id?: string | undefined
  readonly memcell_id?: string | undefined
  readonly mental_model_key?: string | undefined
  readonly mental_model_kind?: MentalModelKind | undefined
  readonly title?: string | undefined
  readonly relation_kind?: MemoryRelationKind | undefined
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_role?: ObservationRecord['speaker_role'] | undefined
  readonly epistemic_role?: EpistemicSpeakerRole | undefined
}

/** Explicit MemR3 evidence & gap state `χ_k = (q_0, E_k, G_k, V_k, b_k)` (MATH-010). */
export interface EvidenceGapState {
  readonly round: number
  readonly raw_query: string
  readonly evidence: readonly RetrievalCandidate[]
  readonly counter_evidence: readonly RetrievalCandidate[]
  readonly unresolved_gaps: readonly string[]
  readonly visited_ids: readonly string[]
  readonly remaining_budget: RemainingBudgetVector
  readonly stall_rounds: number
  readonly terminal_action: ReadAction | null
  readonly stop_reason: string | null
}

/** Per-stage cost & latency breakdown per MATH-014 (Ch. 4.4.4). */
export interface QueryCostBreakdown {
  readonly route_ms: number
  readonly retrieve_ms: number
  readonly expand_ms: number
  readonly rerank_ms: number
  readonly pack_ms: number
  readonly verify_ms: number
  readonly tokens_used: number
  readonly model_calls: number
}

/** Timeline status label for one entry in a chronological supersession chain (Ch. 5.6 / MATH-030, MATH-031). */
export type ChronologicalEntryLabel =
  | 'earlier'
  | 'superseded'
  | 'current_latest'
  | 'scheduled_future'
  | 'not_yet_recorded'

/** One chronological update chain contrasting the latest valid fact against superseded historical versions. */
export interface ChronologicalUpdateChain {
  readonly fact_id: string
  readonly subject_id: string
  readonly predicate: string
  readonly latest_statement: string
  readonly latest_valid_from: string
  readonly superseded_entries: readonly {
    readonly fact_id: string
    readonly revision: number
    readonly statement: string
    readonly valid_from: string
    readonly valid_to: string | null
    readonly epistemic_status: EpistemicStatus
    readonly timeline_status?: ChronologicalEntryLabel | undefined
  }[]
  readonly timeline_entries?: readonly {
    readonly fact_id: string
    readonly revision: number
    readonly statement: string
    readonly valid_from: string
    readonly valid_to: string | null
    readonly recorded_from: string
    readonly epistemic_status: EpistemicStatus
    readonly timeline_status: ChronologicalEntryLabel
  }[] | undefined
}

/** Complete output of Stage 5 multi-channel retrieval (`POST /v1/memory:search`). */
export interface RetrievalResult {
  readonly query_id: string
  readonly plan: QueryPlan
  readonly candidates: readonly RetrievalCandidate[]
  readonly counter_evidence: readonly RetrievalCandidate[]
  readonly chronological_chains?: readonly ChronologicalUpdateChain[] | undefined
  readonly evidence_state: EvidenceGapState
  readonly recall_status?: RecallSufficiencyStatus | undefined
  readonly follow_up_queries_used?: readonly string[] | undefined
  readonly watermarks: readonly WatermarkSnapshot[]
  readonly degraded_channels: readonly string[]
  readonly cost: QueryCostBreakdown
}

// ---------------------------------------------------------------------------
// Stage 6: Context Pack, Read Linearization & Answer Verification (Ch. 16)
// ---------------------------------------------------------------------------

/** Exact tokenizer budget breakdown per CTX-01 (Ch. 16.1). */
export interface ContextBudgetBreakdown {
  readonly c_ctx: number
  readonly b_sys: number
  readonly b_user: number
  readonly b_tools: number
  readonly b_recent: number
  readonly b_out: number
  readonly b_margin: number
  readonly b_mem: number
}

/** One item packed into a Context Pack with explicit version and source citations (Ch. 16.3). */
export interface ContextPackItem {
  readonly ref: string
  readonly memory_version_id: string
  readonly object_kind: 'fact' | 'episode' | 'procedure' | 'raw_observation' | 'raw_passage' | 'trajectory' | 'memcell' | 'mental_model'
  readonly layer?: 0 | 1 | 2 | undefined
  readonly text: string
  readonly epistemic_kind: EpistemicKind
  readonly valid_time: readonly [string | null, string | null]
  readonly source_refs: readonly string[]
  readonly token_count: number
  readonly mandatory: boolean
  readonly is_counter_evidence?: boolean | undefined
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_role?: ObservationRecord['speaker_role'] | undefined
  readonly epistemic_role?: EpistemicSpeakerRole | undefined
  readonly memcell_id?: string | undefined
  readonly mental_model_key?: string | undefined
  readonly mental_model_kind?: MentalModelKind | undefined
  readonly title?: string | undefined
}

/** Linearization & exposure receipt written inside the final read gate transaction (Ch. 16.3, 19.5). */
export interface ExposureReceipt {
  readonly exposure_receipt_id: string
  readonly query_id: string
  readonly context_pack_id: string
  readonly linearized_at: string
  readonly scope_epochs: Readonly<Record<string, number>>
  readonly retrieved_ids: readonly string[]
  readonly presented_ids: readonly string[]
  readonly removed_at_gate_ids: readonly string[]
}

/** Context Pack returned by `POST /v1/context:build` (Ch. 16.3, 20.1). */
export interface ContextPack {
  readonly context_pack_id: string
  readonly query_id: string
  readonly memory_snapshot: string
  readonly mental_models?: readonly ContextPackItem[] | undefined
  readonly mandatory_constraints: readonly ContextPackItem[]
  readonly facts: readonly ContextPackItem[]
  readonly episodes: readonly ContextPackItem[]
  readonly procedures: readonly ContextPackItem[]
  readonly raw_evidence: readonly ContextPackItem[]
  readonly conflicts: readonly ContextPackItem[]
  readonly chronological_chains?: readonly ChronologicalUpdateChain[] | undefined
  readonly unresolved: readonly string[]
  readonly abstention_required?: boolean | undefined
  readonly working_state_summary: WorkingState | null
  readonly rendered_untrusted_section: string
  readonly token_count: number
  readonly budget: ContextBudgetBreakdown
  readonly retrieval_policy_version: string
  readonly source_watermark: number
  readonly index_watermark: number
  readonly exposure_receipt: ExposureReceipt
}

/** Four-state answer verification verdict (Ch. 16.4). */
export type AnswerVerificationVerdict = 'supported' | 'contradicted' | 'unsupported' | 'not_checked'

/** Result of verifying an agent answer and its live citations against a Context Pack (Ch. 16.4). */
export interface AnswerVerificationResult {
  readonly query_id: string
  readonly context_pack_id: string
  readonly overall_verdict: AnswerVerificationVerdict
  readonly claims: readonly {
    readonly statement: string
    readonly verdict: AnswerVerificationVerdict
    readonly cited_refs: readonly string[]
    readonly missing_or_revoked_refs: readonly string[]
    readonly reason: string
  }[]
  readonly used_memory_version_ids: readonly string[]
  readonly verified_at: string
}

// ---------------------------------------------------------------------------
// Stage 7: Feedback Attribution, Utility & Gated FSRS (Ch. 6.10, 17)
// ---------------------------------------------------------------------------

/** Five-component feedback vector `(r, p, u, v, y_t)` per FB-01 (Ch. 17.1). */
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

/** Incoming feedback event supporting revisions and late arrival (`POST /v1/feedback`, Ch. 17.3). */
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

/** Result of evaluating the 9-step deterministic FSRS gate (Ch. 6.10). */
export interface FsrsGateCheckResult {
  readonly allowed: boolean
  readonly failed_step?: number | undefined
  readonly reason: string
  readonly routed_to_replay_queue?: boolean | undefined
}

/** Immutable audit entry for a single logical FSRS review and revision (Ch. 17.3, 19.3). */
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

/** Task-family scoped utility state stored independently from truth and FSRS (Ch. 4.4.5, 17.5). */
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

/** Receipt returned by `POST /v1/feedback` (Ch. 17.2, 20.1). */
export interface FeedbackReceipt {
  readonly feedback_event_id: string
  readonly revision: number
  readonly duplicate: boolean
  readonly merged_item_count: number
  readonly revalidation_job_ids: readonly string[]
  readonly updated_utilities: readonly MemoryUtilityRecord[]
  readonly fsrs_results: readonly {
    readonly memory_version_id: string
    readonly gate: FsrsGateCheckResult
    readonly review_entry?: ReviewHistoryEntry | undefined
  }[]
  readonly replayed_from_checkpoint: boolean
}

// ---------------------------------------------------------------------------
// Stage 8: Replay, Maintenance, Archival & Deletion Closure (Ch. 18)
// ---------------------------------------------------------------------------

/** Maintenance queue task kinds with independent budgets (Ch. 18.1). */
export type MaintenanceTaskKind =
  | 'unfinished_consolidation'
  | 'duplicate_fact_check'
  | 'staleness_recheck'
  | 'conflict_review'
  | 'cross_episode_procedure'
  | 'embedding_migration'
  | 'graph_rebuild'
  | 'orphan_cleanup'
  | 'deletion_propagation'

/** Replay candidate scored via LIFE-01 (Ch. 18.1). */
export interface ReplayCandidate {
  readonly memory_id: string
  readonly task_kind: MaintenanceTaskKind
  readonly importance: number
  readonly gap_value: number
  readonly conflict_value: number
  readonly drift_value: number
  readonly cost_estimate: number
  readonly replay_priority_score: number
}

/** Archive eligibility decision protecting mandatory constraints and sole evidence (Ch. 18.3). */
export interface ArchiveDecision {
  readonly memory_id: string
  readonly allowed: boolean
  readonly protection_reason?: 'mandatory_constraint' | 'sole_active_evidence' | 'historical_explanation' | 'audit_minimum' | undefined
}

/** Deletion request submitted to `POST /v1/memories:forget` (Ch. 18.4, 20.1). */
export interface DeletionRequest {
  readonly request_id: string
  readonly idempotency_key: string
  readonly namespace: QualifiedNamespace
  readonly target_observation_ids?: readonly string[] | undefined
  readonly target_episode_ids?: readonly string[] | undefined
  readonly target_fact_ids?: readonly string[] | undefined
  readonly delete_entire_namespace?: boolean | undefined
  readonly reason: string
}

/** Recursive dependency closure computed by LIFE-02 (Ch. 18.4). */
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

/** Honest deletion completion receipt separating local purge from retention-bounded backups (Ch. 18.4). */
export interface DeletionReceipt {
  readonly deletion_receipt_id: string
  readonly request_id: string
  readonly namespace: QualifiedNamespace
  readonly deletion_epoch: number
  readonly read_barrier_active: boolean
  readonly closure: DeletionClosure
  readonly cancelled_job_ids: readonly string[]
  readonly revalidated_fact_ids: readonly string[]
  readonly purged_projections: readonly (
    | 'raw_observations'
    | 'raw_passages'
    | 'trajectories'
    | 'memcells'
    | 'mental_models'
    | 'episodes'
    | 'chunks'
    | 'facts'
    | 'vectors'
    | 'bm25'
    | 'graph'
    | 'model_cache'
  )[]
  readonly backup_retention_notice: string
  readonly external_bytes_notice: string
  readonly completed_at: string
}

// ---------------------------------------------------------------------------
// Multi-Agent Handoff & Procedural Skill Contracts (Ch. 21)
// ---------------------------------------------------------------------------

/** Cross-agent structured artifact handoff preserving original source lineage (Ch. 21.1). */
export interface AgentHandoffArtifact {
  readonly task_id: string
  readonly artifact_id: string
  readonly artifact_revision: number
  readonly from_agent_id: string
  readonly to_agent_id: string
  readonly conclusion: string
  readonly evidence_refs: readonly SourceRef[]
  readonly original_source_ids: readonly string[]
  readonly unresolved: readonly string[]
  readonly scope: AuthorizedScope
  readonly produced_at: string
}

/** Procedural validation status writable ONLY by an authenticated trusted verifier (Ch. 4.8, 21.3). */
export type ProcedureValidationStatus = 'candidate' | 'sandbox_validated' | 'in_use' | 'deprecated'

/** Executable procedural skill contract defined in Sections 4.4.7 and 21.3. */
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

// ---------------------------------------------------------------------------
// Graph, History, Jobs & Health Contracts (Ch. 19.2, 20.1)
// ---------------------------------------------------------------------------

/** Relation edge projected into the authorized knowledge graph (Ch. 15.8, 19.2). */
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
  readonly weight: number
}

/** Authorized graph projection returned by `GET /v1/graph` (Ch. 20.1). */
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

/** Durable background job state returned by `GET /v1/jobs/{id}` (Ch. 19.3, 20.1). */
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

/** Readiness probe response returned by `GET /v1/health/ready` (Ch. 20.1). */
export interface HealthReadinessReport {
  readonly status: 'ready' | 'degraded' | 'not_ready'
  readonly profile: AlgorithmProfileId
  readonly pipeline_version: string
  readonly components: {
    readonly database: { readonly ready: boolean; readonly latency_ms?: number | undefined; readonly detail?: string | undefined }
    readonly models: { readonly ready: boolean; readonly degraded?: boolean | undefined; readonly detail?: string | undefined }
    readonly indexes: { readonly ready: boolean; readonly detail?: string | undefined }
  }
  readonly checked_at: string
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
  readonly temperature: number
  readonly max_output_tokens: number
  readonly attempt: number
  readonly status: 'succeeded' | 'failed' | 'repaired'
  readonly validation_status: 'validated' | 'rejected' | 'deferred'
  readonly usage: { readonly input_tokens: number; readonly output_tokens: number }
  readonly latency_ms: number | null
  readonly cache_hit: boolean
  readonly created_at: string
}
