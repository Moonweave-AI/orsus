/** Initial PostgreSQL + pgvector + ParadeDB BM25 schema migration for the Agent Memory System. */

/**
 * Complete DDL for all authoritative memory tables, typed object-version registry,
 * bitemporal `btree_gist` exclusion constraints, isolated `embedding_spaces` and
 * HNSW indexes (`vector(1024)` and `halfvec(2048)`), ParadeDB BM25 index, durable
 * job/outbox queues, contiguous projection watermarks, feedback/review ledgers,
 * and deletion tombstones/receipts (Specification Sections 9.6, 10, 14, 15, 17-19, 21-22).
 */
export const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS memory.schema_migrations (
  version text PRIMARY KEY,
  name text NOT NULL,
  checksum_sha256 text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- 1. Scope control rows (Section 19.5): pre-created per (tenant_id, scope_id) so
--    FOR SHARE / FOR UPDATE locks serialize consolidation, deletion, and read gates.
CREATE TABLE IF NOT EXISTS memory.scope_state (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  namespace_kind text NOT NULL CHECK (
    namespace_kind IN ('user', 'project', 'session', 'team', 'agent_private', 'environment')
  ),
  deletion_epoch bigint NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  acl_version bigint NOT NULL DEFAULT 1 CHECK (acl_version >= 1),
  read_barrier_until timestamptz,
  ingestion_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_id)
);

-- 1b. Dedicated monotonic per-namespace change-log counter table (Section 19.6).
--     Kept separate from scope_state so concurrent transactions holding scope_state
--     FOR SHARE never attempt a FOR SHARE -> FOR UPDATE lock upgrade deadlock.
CREATE TABLE IF NOT EXISTS memory.namespace_log_counters (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  next_position bigint NOT NULL DEFAULT 0 CHECK (next_position >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_id),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 2. Unified typed object-version registry (Section 19.10): enforces referential
--    integrity across polymorphic edges, embeddings, search docs, outbox, and exposures.
CREATE TABLE IF NOT EXISTS memory.memory_object_versions (
  tenant_id text NOT NULL,
  object_type text NOT NULL CHECK (
    object_type IN ('observation', 'episode', 'fact', 'procedure')
  ),
  object_id text NOT NULL,
  object_revision bigint NOT NULL CHECK (object_revision >= 1),
  scope_id text NOT NULL,
  content_hash text,
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, object_type, object_id, object_revision),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS memory_object_versions_scope_idx
  ON memory.memory_object_versions (tenant_id, scope_id, object_type, retention_status);

-- 3. Observations (Sections 10.1, 11, 19.2, 19.3).
CREATE TABLE IF NOT EXISTS memory.observations (
  tenant_id text NOT NULL,
  observation_id text NOT NULL,
  namespace text NOT NULL,
  owner_id text NOT NULL,
  session_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 0),
  source_id text NOT NULL,
  source_event_id text NOT NULL,
  dedup_key text NOT NULL,
  event_time timestamptz,
  raw_event_time text,
  received_at timestamptz NOT NULL DEFAULT now(),
  time_precision text NOT NULL DEFAULT 'instant' CHECK (
    time_precision IN ('instant', 'minute', 'hour', 'day', 'month', 'year', 'interval', 'unknown')
  ),
  time_basis text NOT NULL DEFAULT 'utc',
  time_quality text NOT NULL DEFAULT 'exact' CHECK (
    time_quality IN ('exact', 'approximate', 'client_clock', 'imported', 'inferred', 'unknown')
  ),
  speaker_id text NOT NULL,
  speaker_role text NOT NULL CHECK (
    speaker_role IN ('user', 'assistant', 'tool', 'system', 'external')
  ),
  source_kind text NOT NULL CHECK (
    source_kind IN (
      'direct_statement',
      'quote',
      'tool_result',
      'agent_output',
      'document',
      'imported_record',
      'external_event',
      'explicit_correction'
    )
  ),
  modality text NOT NULL DEFAULT 'text' CHECK (
    modality IN ('text', 'image', 'audio', 'video', 'structured', 'multimodal')
  ),
  content text,
  object_uri text,
  content_sha256 text NOT NULL,
  parent_observation_id text,
  tool_execution_id text,
  acl_version bigint NOT NULL DEFAULT 1,
  retention_policy_id text NOT NULL DEFAULT 'default',
  processing_status text NOT NULL DEFAULT 'buffered' CHECK (
    processing_status IN ('buffered', 'provisional', 'finalized', 'encoded', 'consolidated')
  ),
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  namespace_log_position bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (tenant_id, observation_id),
  UNIQUE (tenant_id, source_id, source_event_id),
  UNIQUE (tenant_id, session_id, seq),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (retention_status = 'purged' OR content IS NOT NULL OR object_uri IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS observations_session_seq_idx
  ON memory.observations (tenant_id, namespace, session_id, seq);

-- 4. Session state (Sections 11, 12, 19.2).
CREATE TABLE IF NOT EXISTS memory.session_state (
  tenant_id text NOT NULL,
  session_id text NOT NULL,
  namespace text NOT NULL,
  last_committed_seq bigint NOT NULL DEFAULT 0 CHECK (last_committed_seq >= 0),
  segmentation_cursor_seq bigint NOT NULL DEFAULT 0 CHECK (segmentation_cursor_seq >= 0),
  carry_from_observation_id text,
  provisional_tail jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  lease_owner text,
  leased_until timestamptz,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, session_id),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 5. Working state for read-your-writes recent window (Section 11).
CREATE TABLE IF NOT EXISTS memory.working_state (
  tenant_id text NOT NULL,
  session_id text NOT NULL,
  namespace text NOT NULL,
  active_goal text,
  constraints jsonb NOT NULL DEFAULT '[]'::jsonb,
  pending_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  unresolved_questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  recent_observation_ids text[] NOT NULL DEFAULT '{}'::text[],
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, session_id),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 6. Episode spans (Sections 12, 19.2) with btree_gist non-overlap for finalized spans.
CREATE TABLE IF NOT EXISTS memory.episode_spans (
  tenant_id text NOT NULL,
  span_id text NOT NULL,
  namespace text NOT NULL,
  session_id text NOT NULL,
  start_seq bigint NOT NULL CHECK (start_seq >= 0),
  end_seq bigint NOT NULL CHECK (end_seq >= start_seq),
  decision_cutoff_seq bigint NOT NULL CHECK (decision_cutoff_seq >= end_seq),
  goal_label text,
  information_class text NOT NULL DEFAULT 'general',
  span_status text NOT NULL DEFAULT 'provisional' CHECK (
    span_status IN ('provisional', 'finalized', 'revised', 'superseded')
  ),
  boundary_evidence_ids text[] NOT NULL DEFAULT '{}'::text[],
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, span_id),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CONSTRAINT episode_spans_finalized_no_overlap_excl
    EXCLUDE USING gist (
      tenant_id WITH =,
      session_id WITH =,
      int8range(start_seq, end_seq, '[]') WITH &&
    )
    WHERE (span_status = 'finalized')
);

-- 7. Episodes (Sections 10.2, 13, 19.2).
CREATE TABLE IF NOT EXISTS memory.episodes (
  tenant_id text NOT NULL,
  episode_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  namespace text NOT NULL,
  span_id text,
  session_id text NOT NULL,
  start_seq bigint NOT NULL CHECK (start_seq >= 0),
  end_seq bigint NOT NULL CHECK (end_seq >= start_seq),
  observation_ids text[] NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  summary_claims jsonb NOT NULL DEFAULT '[]'::jsonb,
  entities text[] NOT NULL DEFAULT '{}'::text[],
  time_anchors jsonb NOT NULL DEFAULT '[]'::jsonb,
  unresolved jsonb NOT NULL DEFAULT '[]'::jsonb,
  content_hash text NOT NULL,
  event_start_time timestamptz,
  event_end_time timestamptz,
  processing_status text NOT NULL DEFAULT 'encoded' CHECK (
    processing_status IN ('finalized', 'encoded', 'consolidated', 'active')
  ),
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  pipeline_version text NOT NULL DEFAULT 'v1',
  model_run_ids text[] NOT NULL DEFAULT '{}'::text[],
  embedding_version text,
  fsrs_state jsonb,
  fsrs_version bigint NOT NULL DEFAULT 0 CHECK (fsrs_version >= 0),
  recorded_from timestamptz NOT NULL DEFAULT now(),
  recorded_to timestamptz,
  PRIMARY KEY (tenant_id, episode_id, revision),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (recorded_to IS NULL OR recorded_to > recorded_from)
);

CREATE INDEX IF NOT EXISTS episodes_namespace_current_idx
  ON memory.episodes (tenant_id, namespace, session_id)
  WHERE recorded_to IS NULL;

-- 8. Fact versions (Sections 10.2, 10.4, 14, 19.2-19.4, 24.3) with bitemporal
--    intervals and btree_gist single-value slot exclusion constraint.
CREATE TABLE IF NOT EXISTS memory.fact_versions (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  fact_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  slot_key text NOT NULL,
  proposition_key text NOT NULL,
  cardinality text NOT NULL CHECK (cardinality IN ('single', 'multiple')),
  subject_id text NOT NULL,
  predicate text NOT NULL,
  value jsonb NOT NULL,
  qualifiers jsonb NOT NULL DEFAULT '{}'::jsonb,
  polarity text NOT NULL CHECK (polarity IN ('positive', 'negative')),
  modality text NOT NULL DEFAULT 'asserted',
  category text NOT NULL DEFAULT 'general',
  epistemic_kind text NOT NULL CHECK (
    epistemic_kind IN (
      'reported_fact',
      'observed_fact',
      'inference',
      'opinion',
      'plan',
      'prediction',
      'hypothesis',
      'decision'
    )
  ),
  epistemic_status text NOT NULL CHECK (
    epistemic_status IN (
      'supported',
      'disputed',
      'invalidated',
      'superseded',
      'deferred',
      'pending_revalidation',
      'unsupported'
    )
  ),
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  statement text NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  time_precision text NOT NULL DEFAULT 'instant',
  time_basis text NOT NULL DEFAULT 'utc',
  recorded_from timestamptz NOT NULL DEFAULT now(),
  recorded_to timestamptz,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence double precision,
  confidence_kind text NOT NULL DEFAULT 'not_calibrated',
  judge_confidence double precision,
  supersedes_fact_id text,
  supersedes_revision bigint,
  relation_to_prior text,
  mandatory_constraint boolean NOT NULL DEFAULT false,
  model_run_id text,
  fsrs_state jsonb,
  fsrs_version bigint NOT NULL DEFAULT 0 CHECK (fsrs_version >= 0),
  PRIMARY KEY (tenant_id, fact_id, revision),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (recorded_to IS NULL OR recorded_to > recorded_from),
  CONSTRAINT fact_versions_single_slot_valid_excl
    EXCLUDE USING gist (
      tenant_id WITH =,
      namespace WITH =,
      slot_key WITH =,
      tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
    )
    WHERE (
      recorded_to IS NULL
      AND epistemic_status = 'supported'
      AND cardinality = 'single'
      AND retention_status IN ('active', 'archived')
    )
);

CREATE INDEX IF NOT EXISTS current_fact_lookup
  ON memory.fact_versions (tenant_id, namespace, slot_key)
  WHERE recorded_to IS NULL;

CREATE INDEX IF NOT EXISTS fact_versions_bitemporal_idx
  ON memory.fact_versions (tenant_id, namespace, valid_from, valid_to, recorded_from, recorded_to);

-- 9. Procedure versions (Sections 19.2, 21).
CREATE TABLE IF NOT EXISTS memory.procedure_versions (
  tenant_id text NOT NULL,
  procedure_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  namespace text NOT NULL,
  goal_type text NOT NULL,
  title text NOT NULL,
  preconditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  environment_fingerprint text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  postconditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  failure_signals jsonb NOT NULL DEFAULT '[]'::jsonb,
  recovery jsonb NOT NULL DEFAULT '[]'::jsonb,
  support_runs text[] NOT NULL DEFAULT '{}'::text[],
  counterexamples jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation_status text NOT NULL DEFAULT 'candidate' CHECK (
    validation_status IN ('candidate', 'verified', 'deprecated', 'invalidated')
  ),
  verified_by text,
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  recorded_from timestamptz NOT NULL DEFAULT now(),
  recorded_to timestamptz,
  PRIMARY KEY (tenant_id, procedure_id, revision),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (validation_status <> 'verified' OR verified_by IS NOT NULL),
  CHECK (recorded_to IS NULL OR recorded_to > recorded_from)
);

-- 10. Evidence edges (Sections 14, 18.4, 19.2, 19.10).
CREATE TABLE IF NOT EXISTS memory.evidence_edges (
  tenant_id text NOT NULL,
  edge_id text NOT NULL,
  scope_id text NOT NULL,
  parent_type text NOT NULL CHECK (parent_type IN ('observation', 'episode', 'fact', 'procedure')),
  parent_id text NOT NULL,
  parent_revision bigint NOT NULL CHECK (parent_revision >= 1),
  child_type text NOT NULL CHECK (child_type IN ('observation', 'episode', 'fact', 'procedure')),
  child_id text NOT NULL,
  child_revision bigint NOT NULL CHECK (child_revision >= 1),
  relation text NOT NULL CHECK (
    relation IN (
      'supports',
      'refutes',
      'derived_from',
      'mentions',
      'supersedes',
      'corrects',
      'same_source',
      'related_to',
      'included_in'
    )
  ),
  original_source_id text NOT NULL,
  evidence_family_id text NOT NULL,
  source_offsets jsonb,
  weight double precision NOT NULL DEFAULT 1.0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, edge_id),
  UNIQUE (
    tenant_id,
    parent_type,
    parent_id,
    parent_revision,
    child_type,
    child_id,
    child_revision,
    relation
  ),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, parent_type, parent_id, parent_revision)
    REFERENCES memory.memory_object_versions (tenant_id, object_type, object_id, object_revision)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, child_type, child_id, child_revision)
    REFERENCES memory.memory_object_versions (tenant_id, object_type, object_id, object_revision)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS evidence_edges_parent_idx
  ON memory.evidence_edges (tenant_id, parent_type, parent_id, parent_revision);

CREATE INDEX IF NOT EXISTS evidence_edges_child_idx
  ON memory.evidence_edges (tenant_id, child_type, child_id, child_revision);

-- 11. Entity aliases (Sections 10.1, 19.2).
CREATE TABLE IF NOT EXISTS memory.entity_aliases (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  entity_id text NOT NULL,
  normalized_alias text NOT NULL,
  raw_alias text NOT NULL,
  normalization_rule text NOT NULL DEFAULT 'nfkc_lower_trim',
  entity_type text NOT NULL DEFAULT 'generic',
  disambiguation_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, namespace, entity_id, normalized_alias),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 12. Relation edges for authorized graph projection (Sections 15.8, 19.2).
CREATE TABLE IF NOT EXISTS memory.relation_edges (
  tenant_id text NOT NULL,
  edge_id text NOT NULL,
  namespace text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('entity', 'observation', 'episode', 'fact', 'procedure')),
  source_id text NOT NULL,
  source_revision bigint NOT NULL DEFAULT 1,
  target_type text NOT NULL CHECK (target_type IN ('entity', 'observation', 'episode', 'fact', 'procedure')),
  target_id text NOT NULL,
  target_revision bigint NOT NULL DEFAULT 1,
  relation_type text NOT NULL CHECK (
    relation_type IN ('mentions', 'supports', 'contradicts', 'supersedes', 'derived_from', 'same_source', 'related_to')
  ),
  evidence_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  epistemic_status text NOT NULL DEFAULT 'supported',
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'archived', 'tombstoned', 'purged')
  ),
  weight double precision NOT NULL DEFAULT 1.0 CHECK (weight >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, edge_id),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE INDEX IF NOT EXISTS relation_edges_lookup_idx
  ON memory.relation_edges (tenant_id, namespace, source_type, source_id, relation_type)
  WHERE retention_status = 'active';

-- 13. Embedding spaces & isolated embedding records (Sections 9.6.2, 9.10, 15.4, 19.2).
CREATE TABLE IF NOT EXISTS memory.embedding_spaces (
  tenant_id text NOT NULL,
  embedding_space_id text NOT NULL,
  model_id text NOT NULL,
  model_revision text NOT NULL CHECK (
    model_revision <> '' AND model_revision <> 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
  ),
  tokenizer_revision text NOT NULL CHECK (
    tokenizer_revision <> '' AND tokenizer_revision <> 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'
  ),
  dimensions integer NOT NULL CHECK (dimensions > 0),
  storage_type text NOT NULL CHECK (
    storage_type IN ('vector_1024', 'halfvec_2048', 'vector_generic')
  ),
  pooling text NOT NULL,
  normalize boolean NOT NULL DEFAULT true,
  query_template_version text NOT NULL,
  document_template_version text NOT NULL,
  max_input_tokens integer NOT NULL CHECK (max_input_tokens > 0),
  output_dtype text NOT NULL CHECK (output_dtype IN ('float32', 'float16', 'bfloat16')),
  distance_metric text NOT NULL DEFAULT 'cosine' CHECK (
    distance_metric IN ('cosine', 'inner_product', 'l2')
  ),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('shadow', 'active', 'draining', 'retired')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, embedding_space_id),
  CHECK (
    (storage_type = 'vector_1024' AND dimensions = 1024)
    OR (storage_type = 'halfvec_2048' AND dimensions = 2048)
    OR (storage_type = 'vector_generic')
  )
);

CREATE TABLE IF NOT EXISTS memory.embedding_records (
  tenant_id text NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('observation', 'episode', 'fact', 'procedure')),
  object_id text NOT NULL,
  object_revision bigint NOT NULL CHECK (object_revision >= 1),
  embedding_space_id text NOT NULL,
  chunk_index integer NOT NULL DEFAULT 0 CHECK (chunk_index >= 0),
  namespace text NOT NULL,
  dimensions integer NOT NULL CHECK (dimensions > 0),
  vector_1024 vector(1024),
  halfvec_2048 halfvec(2048),
  vector_raw vector,
  vector_sha256 text NOT NULL,
  l2_norm double precision NOT NULL CHECK (l2_norm > 0.000001),
  chunk_text_hash text NOT NULL,
  valid_from timestamptz,
  valid_to timestamptz,
  recorded_from timestamptz NOT NULL DEFAULT now(),
  recorded_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, object_type, object_id, object_revision)
    REFERENCES memory.memory_object_versions (tenant_id, object_type, object_id, object_revision)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, embedding_space_id)
    REFERENCES memory.embedding_spaces (tenant_id, embedding_space_id)
    ON DELETE RESTRICT,
  CHECK (vector_1024 IS NOT NULL OR halfvec_2048 IS NOT NULL OR vector_raw IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS embedding_records_space_filter_idx
  ON memory.embedding_records (tenant_id, embedding_space_id, namespace, object_type);

CREATE INDEX IF NOT EXISTS embedding_records_vec1024_hnsw_idx
  ON memory.embedding_records
  USING hnsw (vector_1024 vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE (vector_1024 IS NOT NULL);

CREATE INDEX IF NOT EXISTS embedding_records_halfvec2048_hnsw_idx
  ON memory.embedding_records
  USING hnsw (halfvec_2048 halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE (halfvec_2048 IS NOT NULL);

-- 14. ParadeDB BM25 search documents (Sections 9.6.1, 15.3): CJK/ICU + code + keywords.
CREATE TABLE IF NOT EXISTS memory.search_documents (
  doc_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('observation', 'episode', 'fact', 'procedure')),
  object_id text NOT NULL,
  object_revision bigint NOT NULL CHECK (object_revision >= 1),
  chunk_index integer NOT NULL DEFAULT 0 CHECK (chunk_index >= 0),
  title text NOT NULL DEFAULT '',
  search_text text NOT NULL,
  search_text_code text NOT NULL DEFAULT '',
  entity_ids text[] NOT NULL DEFAULT '{}'::text[],
  status text NOT NULL DEFAULT 'active',
  epistemic_status text NOT NULL DEFAULT 'supported',
  valid_from timestamptz,
  valid_to timestamptz,
  recorded_from timestamptz NOT NULL DEFAULT now(),
  recorded_to timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_type, object_id, object_revision, chunk_index),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, object_type, object_id, object_revision)
    REFERENCES memory.memory_object_versions (tenant_id, object_type, object_id, object_revision)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS search_documents_bm25_idx
  ON memory.search_documents
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (scope_id::pdb.literal),
    (object_type::pdb.literal),
    (status::pdb.literal),
    (epistemic_status::pdb.literal),
    (entity_ids::pdb.literal),
    (title::pdb.icu),
    (search_text::pdb.icu),
    (search_text_code::pdb.source_code),
    valid_from,
    valid_to,
    recorded_from,
    recorded_to
  );

-- 15. Namespace change log (Section 19.6): monotonic gap-free per-namespace positions.
CREATE TABLE IF NOT EXISTS memory.namespace_change_log (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  position bigint NOT NULL CHECK (position >= 1),
  event_type text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  object_revision bigint NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_id, position),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 16. Projection offsets & per-position audit ledger (Section 19.6: contiguous prefix).
CREATE TABLE IF NOT EXISTS memory.projection_offsets (
  tenant_id text NOT NULL,
  index_name text NOT NULL,
  scope_id text NOT NULL,
  contiguous_position bigint NOT NULL DEFAULT 0 CHECK (contiguous_position >= 0),
  completed_positions bigint[] NOT NULL DEFAULT '{}'::bigint[],
  failed_positions bigint[] NOT NULL DEFAULT '{}'::bigint[],
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, index_name, scope_id),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS memory.projection_log_status (
  tenant_id text NOT NULL,
  index_name text NOT NULL,
  scope_id text NOT NULL,
  position bigint NOT NULL CHECK (position >= 1),
  outcome text NOT NULL CHECK (
    outcome IN ('applied', 'noop', 'rejected_by_policy', 'failed')
  ),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  error_message text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, index_name, scope_id, position),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 17. Durable job queue (Sections 19.2, 19.3, 19.8).
CREATE TABLE IF NOT EXISTS memory.jobs (
  tenant_id text NOT NULL,
  job_id text NOT NULL,
  scope_id text NOT NULL,
  job_type text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  priority integer NOT NULL DEFAULT 100,
  status text NOT NULL CHECK (
    status IN ('pending', 'running', 'retry', 'succeeded', 'dead', 'cancelled')
  ),
  available_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_owner text,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  last_error text,
  result_ref jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, job_id),
  UNIQUE (tenant_id, job_type, idempotency_key),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS jobs_claim_idx
  ON memory.jobs (tenant_id, available_at, priority, job_id)
  WHERE status IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS jobs_running_lease_idx
  ON memory.jobs (tenant_id, leased_until)
  WHERE status = 'running';

-- 18. Transactional outbox (Sections 19.2, 19.3, 19.9).
CREATE TABLE IF NOT EXISTS memory.outbox (
  tenant_id text NOT NULL,
  event_id text NOT NULL,
  scope_id text NOT NULL,
  object_type text NOT NULL,
  object_id text NOT NULL,
  object_revision bigint NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  namespace_position bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS outbox_undispatched_idx
  ON memory.outbox (tenant_id, created_at, event_id)
  WHERE dispatched_at IS NULL;

-- 19. Tombstones & deletion receipts (Sections 18.4, 19.2, 19.5).
CREATE TABLE IF NOT EXISTS memory.tombstones (
  tenant_id text NOT NULL,
  tombstone_id text NOT NULL,
  scope_id text NOT NULL,
  target_type text NOT NULL CHECK (
    target_type IN ('observation', 'episode', 'fact', 'procedure', 'scope', 'feedback')
  ),
  target_id text NOT NULL,
  target_revision bigint,
  deletion_epoch bigint NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id text NOT NULL,
  reason text NOT NULL DEFAULT 'user_requested',
  deleted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, tombstone_id),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS tombstones_target_idx
  ON memory.tombstones (tenant_id, target_type, target_id);

CREATE INDEX IF NOT EXISTS tombstones_scope_epoch_idx
  ON memory.tombstones (tenant_id, scope_id, deletion_epoch);

CREATE TABLE IF NOT EXISTS memory.deletion_receipts (
  tenant_id text NOT NULL,
  receipt_id text NOT NULL,
  authorized_request_id text NOT NULL,
  scope_ids text[] NOT NULL,
  tombstone_ids text[] NOT NULL,
  deletion_epochs jsonb NOT NULL,
  status text NOT NULL CHECK (
    status IN ('tombstoned', 'propagating', 'completed', 'completed_with_survivors')
  ),
  purged_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  revalidated_fact_ids text[] NOT NULL DEFAULT '{}'::text[],
  backup_retention_notice text NOT NULL,
  external_control_boundary_notice text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (tenant_id, receipt_id),
  UNIQUE (tenant_id, authorized_request_id)
);

-- 20. Model runs ledger & cache (Sections 19.2, 20.3, 20.4).
CREATE TABLE IF NOT EXISTS memory.model_runs (
  tenant_id text NOT NULL,
  model_run_id text NOT NULL,
  scope_id text,
  task_type text NOT NULL,
  model_id text NOT NULL,
  model_revision text NOT NULL,
  served_name text NOT NULL,
  runtime_image_digest text NOT NULL,
  prompt_version text NOT NULL,
  schema_version text NOT NULL,
  input_source_ids text[] NOT NULL DEFAULT '{}'::text[],
  input_hash text NOT NULL,
  cache_key text,
  temperature double precision,
  max_output_tokens integer,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  status text NOT NULL,
  output_ref text,
  cached_output jsonb,
  validation_status text NOT NULL,
  usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  latency_ms double precision,
  cost_usd double precision,
  cache_hit boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, model_run_id)
);

CREATE INDEX IF NOT EXISTS model_runs_cache_key_idx
  ON memory.model_runs (tenant_id, cache_key)
  WHERE cache_key IS NOT NULL;

-- 21. Retrieval runs & memory exposures (Sections 15-17, 19.2, 19.5).
CREATE TABLE IF NOT EXISTS memory.retrieval_runs (
  tenant_id text NOT NULL,
  query_id text NOT NULL,
  scope_set text[] NOT NULL,
  raw_query text NOT NULL,
  parsed_plan jsonb NOT NULL,
  policy_version text NOT NULL,
  budget jsonb NOT NULL,
  watermarks jsonb NOT NULL DEFAULT '{}'::jsonb,
  linearized_scope_epochs jsonb NOT NULL DEFAULT '{}'::jsonb,
  linearized_at timestamptz,
  unresolved_gaps jsonb NOT NULL DEFAULT '[]'::jsonb,
  degraded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, query_id)
);

CREATE TABLE IF NOT EXISTS memory.memory_exposures (
  tenant_id text NOT NULL,
  query_id text NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('observation', 'episode', 'fact', 'procedure')),
  object_id text NOT NULL,
  object_revision bigint NOT NULL CHECK (object_revision >= 1),
  scope_id text NOT NULL,
  bm25_rank integer,
  dense_rank integer,
  rrf_rank integer,
  rerank_rank integer,
  rerank_score double precision,
  retrieved boolean NOT NULL DEFAULT true,
  presented boolean NOT NULL DEFAULT false,
  presented_tokens integer NOT NULL DEFAULT 0 CHECK (presented_tokens >= 0),
  used boolean,
  beneficial boolean,
  filtered_out_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, query_id, object_type, object_id, object_revision),
  FOREIGN KEY (tenant_id, query_id)
    REFERENCES memory.retrieval_runs (tenant_id, query_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, object_type, object_id, object_revision)
    REFERENCES memory.memory_object_versions (tenant_id, object_type, object_id, object_revision)
    ON DELETE RESTRICT,
  CHECK (NOT presented OR retrieved),
  CHECK (used IS NULL OR NOT used OR presented),
  CHECK (beneficial IS NULL OR NOT beneficial OR used IS TRUE)
);

-- 22. Feedback events, review history, utility, consolidation completions (Sections 14.7, 17, 19.2-19.3).
CREATE TABLE IF NOT EXISTS memory.feedback_events (
  tenant_id text NOT NULL,
  feedback_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  scope_id text NOT NULL,
  task_run_id text NOT NULL,
  query_id text,
  supersedes_feedback_id text,
  supersedes_revision bigint,
  source_type text NOT NULL,
  task_outcome text NOT NULL CHECK (
    task_outcome IN ('success', 'partial', 'failure', 'unknown')
  ),
  explicit_correction jsonb,
  attribution jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  processed_at timestamptz,
  retention_status text NOT NULL DEFAULT 'active' CHECK (
    retention_status IN ('active', 'tombstoned', 'purged')
  ),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, feedback_id, revision),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS feedback_events_active_idx
  ON memory.feedback_events (tenant_id, feedback_id)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS memory.review_history (
  tenant_id text NOT NULL,
  review_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  scope_id text NOT NULL,
  memory_type text NOT NULL CHECK (memory_type IN ('episode', 'fact', 'procedure')),
  memory_id text NOT NULL,
  state_version_before bigint NOT NULL,
  state_version_after bigint NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 4),
  reviewed_at timestamptz NOT NULL,
  feedback_ref text NOT NULL,
  feedback_revision bigint NOT NULL DEFAULT 1,
  algorithm_fingerprint text NOT NULL,
  state_before jsonb NOT NULL,
  state_after jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  superseded_by_revision bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, review_id, revision),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS review_history_active_idx
  ON memory.review_history (tenant_id, review_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS review_history_memory_timeline_idx
  ON memory.review_history (tenant_id, memory_type, memory_id, reviewed_at, review_id)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS memory.memory_utility (
  tenant_id text NOT NULL,
  memory_type text NOT NULL CHECK (memory_type IN ('episode', 'fact', 'procedure')),
  memory_id text NOT NULL,
  task_family text NOT NULL,
  environment_version text NOT NULL,
  scope_id text NOT NULL,
  observed_feedback_count bigint NOT NULL DEFAULT 0 CHECK (observed_feedback_count >= 0),
  utility_estimate double precision,
  policy_version text NOT NULL DEFAULT 'utility.v1',
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  checkpoint_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, memory_type, memory_id, task_family, environment_version),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT,
  CHECK (observed_feedback_count > 0 OR utility_estimate IS NULL)
);

CREATE TABLE IF NOT EXISTS memory.consolidation_completions (
  tenant_id text NOT NULL,
  episode_id text NOT NULL,
  episode_revision bigint NOT NULL CHECK (episode_revision >= 1),
  pipeline_version text NOT NULL,
  scope_id text NOT NULL,
  job_id text,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, episode_id, episode_revision, pipeline_version),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

-- 23. Write policies & audit log (Section 22.5).
CREATE TABLE IF NOT EXISTS memory.write_policies (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  policy_version text NOT NULL,
  policy_document jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_id, policy_version),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS memory.audit_log (
  tenant_id text NOT NULL,
  audit_id text NOT NULL,
  scope_id text,
  actor_id text NOT NULL,
  action_type text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  input_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  candidates_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  commit_diff jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, audit_id)
);

CREATE INDEX IF NOT EXISTS audit_log_target_idx
  ON memory.audit_log (tenant_id, target_type, target_id, created_at DESC);
`
