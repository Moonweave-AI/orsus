/**
 * Pipeline configuration, requests, and results. Shared observation, evidence, and storage
 * contracts are re-exported from the embedded memory package.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/types
 */

import type { RetainSessionSourceSummary, RetainWindowSourceReceipt } from '@moonweaveai/orsus-experimental-memory-embedded'
import type {
  AuthorizedScope,
  DeletionClosure as StoredDeletionClosure,
  EpistemicKind,
  EpistemicSpeakerRole,
  EpistemicStatus,
  ExposureReceipt,
  ExposureReceiptReader,
  FactVersionRecord,
  KnowledgeActionKind,
  MemCellRecord,
  MentalModelKind,
  MentalModelRecord,
  MultimodalEvidenceRef,
  NormalizedProposition,
  ObservationRecord,
  PresentedSourceGroup,
  PresentedSourceSpan,
  PropositionRelation,
  QualifiedNamespace,
  RetrievalCandidate as StoredRetrievalCandidate,
  SourceKind,
  SourceRef,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  ValidTimeFilter,
  WatermarkSnapshot,
} from '@moonweaveai/orsus-experimental-memory-embedded'

export type {
  ActionOutcomePredicate,
  AuthorizedScope,
  EpisodeChunk,
  EpisodeRecord,
  EpistemicKind,
  EpistemicSpeakerRole,
  EpistemicStatus,
  ExposureReceipt,
  ExposureReceiptReader,
  FactVersionRecord,
  FeedbackEvent,
  FeedbackItemVector,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  KnowledgeActionKind,
  MemCellRecord,
  EnqueueMemoryJobInput,
  MemoryJobRecord,
  MemoryNamespaceKind,
  MemoryRelationKind,
  MemoryUtilityRecord,
  MentalModelKind,
  MentalModelRecord,
  ModelRunRecord,
  MultimodalEvidenceRef,
  NormalizedProposition,
  NormalizedTimestamp,
  ObservationRecord,
  ProceduralMemoryRecord,
  PresentedSourceSpan,
  PresentedSourceGroup,
  ProcedureValidationStatus,
  ProcessingStatus,
  PropositionPolarity,
  PropositionRelation,
  QualifiedNamespace,
  RawPassageRecord,
  ResolvedTimeAnchor,
  RetainCheckpoint,
  RetainSessionSourceSummary,
  RetainWindowSourceReceipt,
  RetentionStatus,
  ReviewHistoryEntry,
  SlotCardinality,
  SourceKind,
  SourceRef,
  SummaryClaim,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  TrajectoryOutcome,
  TrajectoryRecord,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingConstraint,
  WorkingPendingAction,
  WorkingState,
} from '@moonweaveai/orsus-experimental-memory-embedded'

/** Authenticated principal resolved exclusively by server auth (never overridden by client body). */
export interface PrincipalContext {
  readonly tenant_id: string
  readonly principal_id: string
  readonly actor_type: ExposureReceiptReader['actor_type']
  readonly allowed_namespaces: readonly QualifiedNamespace[]
  readonly writable_namespaces: readonly QualifiedNamespace[]
  readonly deletable_namespaces: readonly QualifiedNamespace[]
  readonly acl_version: number
  /** True only when this principal is an authenticated trusted verification service (Ch. 4.8, 21.3). */
  readonly is_trusted_verifier?: boolean | undefined
}

/** Unified Orsus Memory v3 operational configuration (zero arithmetic semantic gates). */
export interface PipelineConfig {
  readonly schema_version: 'memory-system.v3'
  /** Algorithm identity of this engine release. Explicit configuration pins must match it. */
  readonly pipeline_version: 'pipeline.v9'
  /** Operational MemCell windowing and batched LLM Retain bounds. */
  readonly retain: {
    /** Preferred token size of one Writer extraction window. */
    readonly window_target_tokens: number
    /** Maximum tokens for serialized source units and read-only context in one Writer request. */
    readonly window_max_tokens: number
    /** Maximum concurrent Phase 1 extraction windows processed in parallel. */
    readonly max_parallel_windows: number
    /** Number of preceding read-only discourse units supplied as coreference context per window. */
    readonly recent_context_units: number
    /** Maximum current sentence spans sent in one Writer extraction request before auto-bisecting. */
    readonly window_max_spans: number
    readonly flush_observation_page_size: number
    /** Maximum sessions with cached Retain completion-report hints. */
    readonly session_hint_capacity: number
    /** Maximum turns loaded to prepare a single background Retain window. */
    readonly worker_observation_page_size: number
    /** Delay between supervised background Retain scans. */
    readonly worker_poll_ms: number
    /** Duration of a durable claim before another worker can resume it. */
    readonly worker_lease_ms: number
    /** Minimum delay before a failed derived step can be retried. */
    readonly worker_retry_ms: number
    /** Idle duration in milliseconds after a Session turn completes before triggering automatic `flushSession` (0 disables idle flush). */
    readonly idle_flush_ms: number
    /** Maximum wait budget in milliseconds for one lifecycle-triggered `flushSession` call before recording a timeout diagnostic. */
    readonly flush_deadline_ms: number
    /** Preferred token size of one retrievable passage MemCell cut from a batch. */
    readonly passage_target_tokens: number
    /** Upper token bound of one passage MemCell; longer single observations are split into text slices. */
    readonly passage_max_tokens: number
    /** Maximum Unicode code points per newly indexed original-text span. Existing source ranges retain their identities. */
    readonly source_span_max_codepoints: number
    readonly working_goal_max_chars: number
    readonly working_constraint_max_chars: number
    readonly working_unresolved_max_chars: number
    readonly working_action_max_chars: number
    readonly max_observation_bytes: number
    readonly working_state_max_recent: number
    readonly working_state_max_constraints: number
    readonly working_state_max_pending: number
    readonly working_state_max_unresolved: number
    /** Combine related, cited fragments in the extraction pass. */
    readonly synthesis_enabled: boolean
    /** Maximum preceding turns available to fact synthesis. */
    readonly synthesis_context_turns: number
    /** Input budget for one fact reconciliation call. */
    readonly reconcile_batch_max_input_tokens: number
    /** Maximum active facts fetched for subject reconciliation. */
    readonly reconcile_subject_fact_limit: number
    /** Maximum results from each retrieval branch and maximum offered fact references per candidate. */
    readonly reconcile_candidates_per_search: number
  }
  /** Operational Reflect / Mental Model consolidation bounds. */
  readonly reflect: {
    /** Maximum active facts loaded per scope reflection. */
    readonly active_fact_limit: number
    /** Maximum existing models loaded per kind for refresh and clustering. */
    readonly existing_models_per_kind_limit: number
    /** Maximum source MemCells fetched through each lookup. */
    readonly memcell_lookup_limit: number
    /** Maximum current fact statements included in one synthesis prompt. */
    readonly prompt_fact_limit: number
    /** Maximum current MemCell excerpts included in one synthesis prompt. */
    readonly prompt_memcell_limit: number
    /** Maximum characters in one MemCell excerpt. */
    readonly prompt_memcell_excerpt_chars: number
    /** Maximum source observations inspected for environment attribution. */
    readonly environment_observation_limit: number
    readonly max_entity_models_per_run: number
    readonly max_topic_models_per_run: number
    /** Maximum complete input tokens for one scene author call. */
    readonly scene_prompt_max_tokens: number
    /** Maximum indexed cue tokens for either a member or the current scene selection. */
    readonly scene_cue_max_tokens: number
    /** Whether to synthesize cross-session scenes from live passages. */
    readonly session_scenes_enabled: boolean
    /** Newly committed scope token volume that triggers asynchronous Phase 3 consolidation. */
    readonly consolidation_trigger_tokens: number
    /** Maximum input token budget per L3 community synthesis request before chronological splitting. */
    readonly community_max_input_tokens: number
  }
  /** Source discovery, graph navigation, reranking and reader limits. */
  readonly recall: {
    readonly update_chain_fact_limit: number
    readonly mental_model_candidate_limit: number
    readonly candidate_per_branch: number
    /** Positive safe integer smoothing constant for merging independent discovery rankings before source reranking. */
    readonly rrf_k: number
    /** Reader text encoding. Omission uses the model-port counter or the approximate fallback. */
    readonly reader_tokenizer: ReaderTokenizer
    readonly rerank_candidates: number
    /** Maximum ranked candidates returned to Compose (cross-encoder shortlist plus ordered RRF tail). */
    readonly max_returned_candidates: number
    readonly rerank_max_item_tokens: number
    /** Shared token limit for the complete rendered memory section supplied to the reader. */
    readonly max_context_tokens: number
    /** Total token allowance for embedding and reranking one query. */
    readonly max_retrieval_model_tokens: number
    readonly graph_max_hops: number
    readonly graph_max_nodes: number
    /** Maximum source events on each side of a direct hit in its session. Zero disables neighbors. */
    readonly source_neighbor_radius: number
    /** Maximum serialized tokens for a local same-session neighbor rerank window. */
    readonly local_window_max_tokens: number
    /** Maximum novel bridge entities queried in a bounded Round-2 retrieval sub-query. Zero disables it. */
    readonly bridge_subquery_max_entities: number
    /** Personalized PageRank continuation probability over the active entity–fact–passage graph. */
    readonly ppr_damping: number
    /** Softmax query temperature governing outgoing edge weights in query-aware PPR. */
    readonly ppr_query_temperature: number
    /** Personalized PageRank iteration cap. */
    readonly ppr_max_iterations: number
    /** Personalized PageRank L1 convergence tolerance. */
    readonly ppr_tolerance: number
    /** Maximum active facts in the source-backed graph for one seed list. */
    readonly ppr_graph_max_facts: number
    /** Number of dense fact matches used to find entity seeds. */
    readonly ppr_fact_seed_count: number
    /** Maximum entity seeds selected by aggregate dense fact similarity. */
    readonly ppr_entity_seed_count: number
    /** Maximum learned neighbors per restart entity. Zero disables learned graph edges. */
    readonly ppr_synonymy_max_neighbors: number
    /** Maximum distinct scoped names embedded in one Recall request. */
    readonly ppr_synonymy_max_entities: number
    /** Maximum authorized passages scored per graph search. */
    readonly ppr_graph_max_passages: number
    /** Maximum bounded schema-driven reflection gap-filling rounds (0 disables reflection). */
    readonly max_gap_rounds: number
    /** Maximum supplementary gap queries emitted per reflection round. */
    readonly max_gap_queries_per_round: number
    /** Number of top reranked facets used to evaluate the submodular facility-location objective. */
    readonly submodular_facet_count: number
    /** Cost exponent gamma in [0, 1] balancing coverage gain against marginal reader tokens. */
    readonly submodular_cost_exponent: number
  }
  /** Embedding space, timeouts, and structured generation output token limits. */
  readonly runtime: {
    readonly embedding_space_id: string
    readonly embedding_dim: number
    readonly llm_deadline_ms: number
    readonly rerank_deadline_ms: number
    readonly retain_max_output_tokens: number
    /** Maximum rejected Writer rows sampled in one diagnostic trace. */
    readonly writer_diagnostic_max_rows: number
    readonly reflect_max_output_tokens: number
    /** Maximum retry attempts for transient transport/rate-limit errors (0 disables retries). */
    readonly transient_retry_attempts: number
    /** Base delay in milliseconds for jittered exponential backoff retries. */
    readonly transient_retry_base_ms: number
  }
  /** Archival and maintenance structural bounds. */
  readonly maintenance: {
    readonly max_replay_jobs_per_run: number
    readonly max_replay_token_budget: number
    readonly archive_inactive_days: number
  }
}

// ---------------------------------------------------------------------------
// Retain and Reflect results
// ---------------------------------------------------------------------------

/** Write controller action space defined in MATH-009 (Ch. 4.4.1). */
export type WriteAction = 'keep_raw' | 'encode_episode' | 'propose_fact' | 'defer' | 'ignore_derived'

/** Processed or replayed session sequence interval with unresolved fact transitions. */
export interface UnresolvedTransitionWindow {
  readonly seq_start: number
  readonly seq_end: number
  readonly unresolved_transition_count: number
}

/** A model failure left the specified durable Retain interval pending. */
export interface RetainDerivationFailure {
  readonly code: 'LLM_NOT_CONFIGURED' | 'MODEL_UNAVAILABLE' | 'MODEL_OUTPUT_REJECTED'
  readonly seq_start: number
  readonly seq_end: number
}

/** Durable passage and fact results from a session flush, including unresolved transition counts. */
export interface FlushSessionResult {
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly memcells: readonly MemCellRecord[]
  readonly added_facts: readonly FactVersionRecord[]
  readonly updated_facts: readonly FactVersionRecord[]
  readonly extended_facts: readonly FactVersionRecord[]
  readonly invalidated_fact_ids: readonly string[]
  /** Source-backed transitions whose exact predecessor could not be established. */
  readonly unresolved_transition_count: number
  /** Partial windows included or replayed by this receipt. */
  readonly unresolved_transition_windows: readonly UnresolvedTransitionWindow[]
  /** Scope-generation cumulative unresolved transitions for this session. */
  readonly session_unresolved_transition_count: number
  readonly edges_created: number
  readonly edges_invalidated: number
  readonly model_run_ids: readonly string[]
  /** Available receipts for the accounted source intervals completed or replayed in this call. */
  readonly source_receipts?: readonly RetainWindowSourceReceipt[]
  /** Counts for the covered source intervals in the current scope epoch. */
  readonly session_source_summary?: RetainSessionSourceSummary
  readonly derivation_failure?: RetainDerivationFailure
  /** Number of Phase 1 extraction windows processed concurrently in this flush. */
  readonly write_parallel_windows?: number | undefined
  /** Number of L1 episodic narratives committed during this flush. */
  readonly episodes_committed?: number | undefined
}

/** Result of running Reflect consolidation to update scope profile and entity Mental Models (v3). */
export interface ReflectScopeResult {
  readonly namespace: QualifiedNamespace
  readonly updated_models: readonly MentalModelRecord[]
  readonly skipped_reason?: string | undefined
  readonly model_run_ids: readonly string[]
}

// ---------------------------------------------------------------------------
// Stage 1: Ingestion, Dedup & Working State (Ch. 10.1, 11)
// ---------------------------------------------------------------------------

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

/** Receipt returned by `POST /v1/observations` (Ch. 11.1, 20.1). */
export interface IngestReceipt {
  readonly observation_id: string
  /** Durable original evidence independently of derived Retain status. */
  readonly source_materialization?: 'searchable_text' | 'locator_only' | undefined
  /** Exact stored source digest to use when citing this observation. */
  readonly content_sha256: string
  /** Coordinate space of the committed observation, including when the call deduplicates. */
  readonly source_coordinate_space?: 'literal_v2' | 'canonical_v1'
  readonly dedup_hit: boolean
  readonly write_action: WriteAction
  readonly sequence: number
  readonly watermarks: WatermarkSnapshot
  readonly segmentation_job_id: string | null
  /** The HTTP host can service this queued job under its configured grants. */
  readonly derivation_scheduling?: 'queued' | 'worker_unavailable'
  /** Track the independently queued dense source projection when the input included searchable text. */
  readonly source_embedding_job_id?: string | undefined
  readonly fast_path_job_id: string | null
  /** True when the committed remember or correct directive has a complete Retain projection. */
  readonly fast_path_converged?: boolean | undefined
  /** Status of the requested fast path. An older covered interval can lack an exact receipt. */
  readonly fast_path_status?: 'converged' | 'partial' | 'not_converged' | 'unknown' | undefined
  /** Number of unresolved transitions in the reported windows, when positive. */
  readonly unresolved_transition_count?: number | undefined
  /** Partial windows reported by the explicit fast path or recovered from the committed checkpoint. */
  readonly unresolved_transition_windows?: FlushSessionResult['unresolved_transition_windows'] | undefined
  /** Cumulative unresolved transitions in the observed session projection, when positive. */
  readonly session_unresolved_transition_count?: number | undefined
  /** Authoritative disposition for this exact raw source, when its interval has a receipt. */
  readonly source_disposition?: RetainWindowSourceReceipt['source_dispositions'][number]['disposition']
  /** Fixed reason when an invalid model result prevented an authored decision. */
  readonly source_disposition_cause?: RetainWindowSourceReceipt['source_dispositions'][number]['cause']
  /** Authored windows observed by the explicit fast path or recovered for an idempotent replay. */
  readonly source_receipts?: readonly RetainWindowSourceReceipt[]
  /** Current-epoch session coverage, when observed during a flush or retry. */
  readonly session_source_summary?: RetainSessionSourceSummary
  /** The source was accepted. The requested derivation could not finish. */
  readonly derivation_failure?: RetainDerivationFailure | { readonly code: 'DERIVATION_OUTCOME_UNKNOWN' }
  readonly working_state_version: number
  readonly accepted_at: string
  readonly passage_ids?: readonly string[] | undefined
  readonly trajectory_ids?: readonly string[] | undefined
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
  /** Accepted items reporting a partial Retain projection. Also counted under raw acceptance. */
  readonly partial: number
  readonly results: readonly BatchIngestItemResult[]
  readonly watermarks: readonly WatermarkSnapshot[]
}

// ---------------------------------------------------------------------------
// Stage 4: Predict-Calibrate & Knowledge Formation (Ch. 10.2, 14)
// ---------------------------------------------------------------------------

/** One candidate knowledge operation proposed by calibrator, extractor, or API client (Ch. 14.2, 20.1). */
export interface ProposedKnowledgeAction {
  readonly kind: KnowledgeActionKind
  readonly target_fact_id: string | null
  /** Pin the current revision, or omit to select it inside the write transaction. */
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
  /** Single-value slots reject competing values unless the writer requests review. */
  readonly on_conflict?: 'reject' | 'record_disputed' | undefined
  /** Reject a filtered withdrawal if its target was pinned after selection. */
  readonly require_unpinned?: true | undefined
}

/** Outcome of a structured proposal or correction that passed validation. */
export interface ConsolidationResult {
  readonly protocol: 'inductive'
  readonly committed_facts: readonly FactVersionRecord[]
  readonly deferred_actions: readonly { readonly action: ProposedKnowledgeAction; readonly reason: string }[]
  readonly noop_count: number
}

// ---------------------------------------------------------------------------
// Query plan and retrieval execution
// ---------------------------------------------------------------------------

/** Direct sparse and dense retrieval lanes for the current request. */
export type RecallRetrievalMode = 'hybrid' | 'bm25_only' | 'dense_only'

/** Multi-dimensional retrieval budget — never summed across heterogeneous units (Ch. 4.4.3, 15.1). */
export interface RetrievalBudget {
  /** Maximum tokens in the complete rendered memory section. */
  readonly memory_tokens: number
  /** Maximum tokens available for query embedding, navigation and reranking. */
  readonly retrieval_model_tokens: number
  readonly deadline_ms: number
  readonly max_calls: number
}

/** Resolved search input, authorized time view, and enabled retrieval routes. */
export interface QueryPlan {
  readonly query_id: string
  readonly raw_query: string
  /** Explicit source-evidence or fact search mode; older plans default to source. */
  readonly evidence_mode?: 'source' | 'fact' | undefined
  readonly scope: AuthorizedScope
  readonly authorized_namespaces: readonly QualifiedNamespace[]
  readonly entities: readonly string[]
  readonly required_evidence: readonly string[]
  readonly valid_time: ValidTimeFilter
  /** Fact validity predicate for exact proofs. Older serialized plans use the event predicate. */
  readonly fact_valid_time?: ValidTimeFilter | undefined
  readonly recorded_time_cutoff: string
  readonly retrieval_mode: RecallRetrievalMode
  readonly graph_expansion: boolean
  readonly disable_reranker: boolean
  readonly include_mental_models: boolean
  readonly navigate_sources: boolean
  readonly budget: RetrievalBudget
  readonly policy_version: string
}

/** One exact source interval backed by an admitted fact revision at the query's valid time. */
export interface RecallSourceProofSpan {
  readonly fact_version_id: string
  readonly source_ref: SourceRef
  readonly text: string
}

/** One authoritative original passage included in the cross-encoder's chronological input. */
export interface ScoredSourceMember {
  readonly memory_version_id: string
  readonly namespace: QualifiedNamespace
  readonly source_ref: SourceRef
}

/** One independently sufficient set of exact original source parts for one assertion revision. */
export interface RecallAssertionSourceGroup {
  readonly fact_version_id: string
  readonly derivation_group_id: string
  readonly members: readonly ScoredSourceMember[]
  /** Relevance logit for this complete support set when evaluated by the cross-encoder. */
  readonly rerank_logit?: number | undefined
}

/** One retrieved memory candidate carrying separate score channels (never conflated!). */
export interface RetrievalCandidate extends StoredRetrievalCandidate {
  readonly layer?: 0 | 1 | 2 | undefined
  readonly channel_ranks: {
    readonly bm25?: number | undefined
    readonly dense?: number | undefined
    readonly graph_ppr?: number | undefined
    readonly raw_passages?: number | undefined
    readonly trajectory?: number | undefined
    readonly temporal?: number | undefined
    readonly adjacent?: number | undefined
    readonly exact_subject?: number | undefined
    /** Rank among candidates actually scored by the cross-encoder. */
    readonly rerank?: number | undefined
  }
  /** Exact source subspans admitted by fact validity when the original passage has a different event time. */
  readonly source_proof_spans?: readonly RecallSourceProofSpan[] | undefined
  /** Independently sufficient alternative support sets reached through this original source. */
  readonly source_assertion_groups?: readonly RecallAssertionSourceGroup[] | undefined
  /** Exact ordered original passages whose joint score beat the standalone source score. */
  readonly source_window?: readonly ScoredSourceMember[] | undefined
  /** Standalone score retained when a winning window cannot be displayed in full. */
  readonly source_singleton_rerank_logit?: number | undefined
  readonly passage_id?: string | undefined
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_role?: ObservationRecord['speaker_role'] | undefined
  readonly epistemic_role?: EpistemicSpeakerRole | undefined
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

/** Fact revision and citations used by Recall, the reader, and Memory Studio. */
export type ChronologicalFactVersion = Pick<FactVersionRecord,
  | 'fact_id' | 'revision' | 'namespace' | 'statement' | 'subject_id' | 'predicate'
  | 'valid_from' | 'valid_to' | 'recorded_from' | 'recorded_to' | 'supersedes_fact_id'
  | 'epistemic_kind' | 'epistemic_status' | 'retention_status' | 'mandatory_constraint' | 'source_refs'
>

/** The retrieved fact revision and each predecessor linked to it at the query snapshot. */
export interface ChronologicalUpdateChain {
  readonly current: ChronologicalFactVersion
  readonly superseded_entries: readonly (ChronologicalFactVersion & {
    readonly timeline_status: 'superseded' | 'corrected'
  })[]
}

/** Resource or frontier condition that ended Recall. */
export type RecallStopReason =
  | 'deadline'
  | 'model_token_budget'
  | 'model_call_budget'
  | 'candidate_limit'
  | 'candidate_pool_exhausted'

/** Resource accounting for a completed Recall. */
export interface RecallExecution {
  readonly stop_reason: RecallStopReason
  readonly remaining_budget: {
    readonly retrieval_model_tokens: number
    readonly model_calls: number
    readonly deadline_ms: number
  }
}

/** Temporal target classification resolved for a V9 query. */
export type QueryTemporalMode = 'point' | 'interval' | 'longitudinal' | 'current'

/** Homogeneous multi-scale candidate shared across Recall, Reflection, and CELF Packing (V9). */
export interface UnifiedMemoryCandidate {
  /** Stable versioned identity: `L0:<pid>:v1`, `L1:<eid>:v1`, `F:<fid>:v<r>`, or `L3:<sid>:v<r>`. */
  readonly node_id: string
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly granularity: 'source_unit' | 'episode' | 'assertion' | 'synthesis'
  /** Self-describing canonical text carrying event timestamp, speaker/scale, and literal content. */
  readonly canonical_text: string
  /** Raw underlying text without formatting prefix. */
  readonly raw_text: string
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
  /** Disjunctive-conjunctive source lineage groups preserving `D_closure` deletion semantics. */
  readonly support_groups: readonly (readonly SourceRef[])[]
  /** Exact UTF-16 / Unicode code-point span for lossless `L0` interval union. */
  readonly exact_span?: SourceRef | undefined
  /** Normalized embedding vector from the active space when available. */
  readonly embedding?: readonly number[] | undefined
  /** Predecessor fact IDs superseded by this record or linked to this `L0` span. */
  readonly supersedes_ids: readonly string[]
  /** Fact IDs extended by this record. */
  readonly extends_ids: readonly string[]
  readonly rrf_score: number
  readonly rerank_logit?: number | undefined
  readonly calibrated_relevance: number
  readonly channel_ranks: {
    readonly dense?: number | undefined
    readonly bm25?: number | undefined
    readonly temporal?: number | undefined
    readonly ppr?: number | undefined
    readonly gap_round?: number | undefined
  }
}

/** Complete output of Stage 5 retrieval (`POST /v1/memory:search`). */
export interface RetrievalResult {
  readonly query_id: string
  readonly plan: QueryPlan
  readonly candidates: readonly RetrievalCandidate[]
  readonly chronological_chains?: readonly ChronologicalUpdateChain[] | undefined
  readonly execution: RecallExecution
  readonly watermarks: readonly WatermarkSnapshot[]
  readonly degraded_channels: readonly string[]
  readonly cost: QueryCostBreakdown
  /** Dynamic query temporal mode resolved for this retrieval. */
  readonly query_temporal_mode?: QueryTemporalMode | undefined
  /** Dynamic temporal target interval `T_q = [start_utc, end_utc]`. */
  readonly query_temporal_window?: { readonly start_utc: string | null; readonly end_utc: string | null } | undefined
  /** Number of schema-driven evidence-gap reflection rounds executed. */
  readonly gap_rounds_used?: number | undefined
  /** Supplementary gap queries that remained unfilled after evidence-gap reflection. */
  readonly unresolved_gaps?: readonly string[] | undefined
  /** Homogeneous `L0`-`L3` candidates produced by V9 retrieval for single-pass CELF packing. */
  readonly unified_candidates?: readonly UnifiedMemoryCandidate[] | undefined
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

/** Memory allocation already reserved by the caller. */
export interface AllocatedMemoryBudget {
  readonly memory_tokens: number
}

/** One item packed into a Context Pack with explicit version and source citations (Ch. 16.3). */
export interface ContextPackItem {
  readonly ref: string
  readonly memory_version_id: string
  readonly object_kind: 'fact' | 'episode' | 'procedure' | 'raw_observation' | 'raw_passage' | 'trajectory' | 'memcell' | 'mental_model'
  readonly layer?: 0 | 1 | 2 | undefined
  readonly text: string
  readonly epistemic_kind: StoredRetrievalCandidate['epistemic_kind']
  /** Stored assessment of a projected fact at the selected revision. Earlier packs may omit it. */
  readonly epistemic_status?: FactVersionRecord['epistemic_status'] | undefined
  readonly valid_time: readonly [string | null, string | null]
  readonly source_refs: readonly string[]
  readonly token_count: number
  readonly mandatory: boolean
  readonly is_counter_evidence?: boolean | undefined
  readonly namespace?: QualifiedNamespace | undefined
  readonly object_id?: string | undefined
  readonly event_time?: string | null | undefined
  readonly recorded_at?: string | undefined
  readonly speaker_id?: string | undefined
  readonly speaker_identity_kind?: 'declared' | 'role' | 'unavailable' | undefined
  /** Exact reader-visible slice. The item text is the literal excerpt. */
  readonly source_span?: PresentedSourceSpan | undefined
  /** If present, this fact revision authorizes the cited excerpt at the requested validity time. */
  readonly proof_fact_version_id?: string | undefined
  readonly session_id?: string | undefined
  readonly sequence?: number | undefined
  readonly speaker_role?: ObservationRecord['speaker_role'] | undefined
  readonly epistemic_role?: EpistemicSpeakerRole | undefined
  /** Earlier fact assertions linked to this retained conversation excerpt. */
  readonly superseded_fact_ids?: readonly string[] | undefined
  readonly memcell_id?: string | undefined
  readonly mental_model_key?: string | undefined
  readonly mental_model_kind?: MentalModelKind | undefined
  readonly title?: string | undefined
}

/** Encoding used for reader text alone. */
export type ReaderTokenizer = 'model_port' | 'o200k_base'

/** Measurement of reader text only. Labels distinguish encoded text from approximate or unspecified counters. */
export type ReaderTokenMeasurement = 'gpt-tokenizer@4.1.2:o200k_base' | 'estimated:conservative-cjk' | 'model-port:unspecified'

/** Context Pack returned by `POST /v1/context:build` (Ch. 16.3, 20.1). */
export interface ContextPack {
  readonly context_pack_id: string
  readonly query_id: string
  readonly memory_snapshot: string
  /** Source excerpts or a typed fact projection. Older issued packs omitted this discriminator. */
  readonly evidence_mode?: 'source' | 'fact' | undefined
  /** Recorded-time snapshot used to retrieve the presented evidence. */
  readonly recorded_time_cutoff: string
  /** Valid-time predicate used to admit the source and any supporting fact revision. */
  readonly source_valid_time?: ValidTimeFilter | undefined
  /** Fact validity used for typed projections and narrowly reopened source proofs. */
  readonly fact_valid_time?: ValidTimeFilter | undefined
  /** Exact source slices included in the issued chronological reader text in display order. */
  readonly presented_source_spans?: readonly PresentedSourceSpan[] | undefined
  /** Elected ranked groups and each independently authorized member version. */
  readonly presented_source_groups?: readonly PresentedSourceGroup[] | undefined
  /** SHA-256 of the exact rendered reader body for the presented spans. */
  readonly presented_rendered_sha256?: string | undefined
  /** Live derived revisions used for navigation or shown as typed projections. */
  readonly supporting_navigation_ids?: readonly string[] | undefined
  /** Observation log placed first in the pack, in chronological order; absent when not admitted. */
  readonly observation_log?: readonly ContextPackItem[] | undefined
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
  /** Ranked and observation-log evidence IDs rendered in the reader text, in display order. */
  readonly reader_presented_ids: readonly string[]
  /** Reader guidance and the framed evidence, or an empty string when the budget cannot hold it. */
  readonly rendered_untrusted_section: string
  /** Token count of the emitted reader text, including guidance and delimiters. */
  readonly token_count: number
  /** How the count was measured. Older packs may omit the measurement identity. */
  readonly token_count_measurement?: ReaderTokenMeasurement | undefined
  readonly budget: ContextBudgetBreakdown | (AllocatedMemoryBudget & { readonly b_mem: number })
  readonly retrieval_policy_version: string
  readonly source_watermark: number
  readonly index_watermark: number
  readonly exposure_receipt: ExposureReceipt
  /** Opaque reader binding issued by Compose for citation verification on the same pipeline instance. */
  readonly citation_signature?: string | undefined
  /** Dynamic query temporal mode used when assembling this pack. */
  readonly query_temporal_mode?: QueryTemporalMode | undefined
  /** Number of evidence-gap reflection rounds executed before packing. */
  readonly gap_rounds_used?: number | undefined
  /** Counts of homogeneous records selected by CELF submodular packing across scales `L0`-`L3`. */
  readonly celf_selected_by_granularity?: Readonly<Record<'source_unit' | 'episode' | 'assertion' | 'synthesis', number>> | undefined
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
export interface DeletionClosure extends StoredDeletionClosure {
  /** Total purged edges when the durable receipt reports a count without edge IDs. */
  readonly relation_edges_purged_count?: number | undefined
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

// ---------------------------------------------------------------------------
// Health and readiness (Ch. 20.1)
// ---------------------------------------------------------------------------

/** Readiness probe response returned by `GET /v1/health/ready` (Ch. 20.1). */
export interface HealthReadinessReport {
  readonly status: 'ready' | 'degraded' | 'not_ready'
  readonly pipeline_version: string
  /** True when durable storage can still serve retained raw events and text even if models are unavailable. */
  readonly raw_events_retained?: boolean | undefined
  /** Unfinished (`pending`/`running`/`retry`) derivation jobs within the caller's authorized scope, when requested. */
  readonly pending_derivation_jobs?: number | undefined
  readonly components: {
    readonly database: { readonly ready: boolean; readonly latency_ms?: number | undefined; readonly detail?: string | undefined }
    readonly models: {
      readonly ready: boolean
      readonly degraded?: boolean | undefined
      readonly code?: 'OK' | 'MODEL_UNAVAILABLE' | undefined
      readonly detail?: string | undefined
    }
    readonly indexes: { readonly ready: boolean; readonly detail?: string | undefined }
  }
  readonly checked_at: string
}
