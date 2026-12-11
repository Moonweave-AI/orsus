/**
 * Standalone domain types for `@moonweaveai/orsus-experimental-memory-embedded`.
 * Structurally compatible with `MemoryStoragePort` in `@moonweaveai/orsus-experimental-memory-pipeline`
 * without creating circular package dependencies.
 */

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

/** Durable normalized observation persisted by Stage 1. */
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

/** Pending tool or agent action retained in Working State. */
export interface WorkingPendingAction {
  readonly action_id: string
  readonly tool_execution_id?: string | undefined
  readonly description: string
  readonly status: 'pending' | 'completed' | 'failed'
  readonly observation_id: string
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
  readonly constraints: readonly WorkingConstraint[]
  readonly pending_actions: readonly WorkingPendingAction[]
  readonly unresolved_questions: readonly string[]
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

/** Verified Unicode code-point span reference into an authoritative observation or Layer 0 passage. */
export interface SourceRef {
  readonly observation_id: string
  readonly passage_id?: string | undefined
  readonly start: number
  readonly end: number
  readonly source_content_hash: string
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

/** Polarity of a normalized proposition. */
export type PropositionPolarity = 'positive' | 'negative'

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
  readonly mental_model_key?: string | undefined
  readonly mental_model_kind?: MentalModelKind | undefined
  readonly title?: string | undefined
  readonly relation_kind?: MemoryRelationKind | undefined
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
  readonly removed_at_gate_ids: readonly string[]
}

/** Five-component feedback vector `(r, p, u, v, y_t)`. */
export interface FeedbackItemVector {
  readonly memory_version_id: string
  readonly relevance: number | null
  readonly presented: boolean
  readonly utilized: true | false | 'unknown'
  readonly factual_validity: 'supported' | 'contradicted' | 'outdated' | 'unknown'
  readonly attributed_reward: number | null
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

/** Input passed when atomically committing one observation in Stage 1. */
export interface AtomicIngestCommitInput {
  readonly observation: ObservationRecord
  readonly working_state: WorkingState
  readonly enqueue_segmentation_job: boolean
  readonly fast_path_instruction?: 'remember' | 'correct' | 'forget' | undefined
}

/** Result of an atomic observation commit transaction. */
export interface AtomicIngestCommitResult {
  readonly observation: ObservationRecord
  readonly dedup_hit: boolean
  readonly watermarks: WatermarkSnapshot
  readonly segmentation_job_id: string | null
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
  readonly source_observation_ids: readonly string[]
  readonly actions: readonly {
    readonly action: ProposedKnowledgeAction
    readonly slot_key: string
    readonly proposition_key: string
    readonly independent_families: readonly string[]
    readonly embedding_space_id?: string | null | undefined
    readonly embedding_vector?: readonly number[] | undefined
    readonly model_run_id: string | null
  }[]
  readonly now_iso: string
}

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
  readonly target_id: string
  readonly deletion_epoch: number
  readonly authorized_request_id: string
  readonly deleted_at: string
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
  readonly start_code_point: number
  readonly end_code_point: number
  readonly char_start: number
  readonly char_end: number
  readonly speaker_id: string
  readonly speaker_role: 'user' | 'assistant' | 'tool' | 'system' | 'external'
  readonly source_kind: SourceKind
  readonly epistemic_role: EpistemicSpeakerRole
  readonly event_time: string | null
  readonly recorded_at: string
  readonly resolved_time_anchors: readonly ResolvedTimeAnchor[]
  readonly text: string
  readonly indexed_text: string
  readonly content_hash: string
  readonly retention_status: RetentionStatus
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  readonly embedding_model_fingerprint?: string | undefined
  readonly created_at: string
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

/** Input passed when asynchronously attaching dense vectors to committed Layer 0 passages. */
export interface UpsertPassageEmbeddingsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly embeddings: readonly {
    readonly passage_id: string
    readonly vector: readonly number[]
  }[]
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

/** Classification of consolidated v3 Mental Models. */
export type MentalModelKind = 'profile' | 'entity' | 'topic'

/** Coherent multi-turn dialogue window persisted by v3 Retain (`MC:<memcell_id>:v1`). */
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
  readonly text: string
  readonly content_hash: string
  readonly retention_status: RetentionStatus
  readonly embedding_space_id: string
  readonly embedding_vector?: readonly number[] | undefined
  readonly embedding_model_fingerprint?: string | undefined
  readonly created_at: string
}

/** Consolidated evolving reflection page grounded in active facts, MemCells, and observations (`MM:<model_id>:v1`). */
export interface MentalModelRecord {
  readonly model_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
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
  readonly dirty_only?: boolean | undefined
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
  readonly valid_to: string
  readonly now_iso: string
}
