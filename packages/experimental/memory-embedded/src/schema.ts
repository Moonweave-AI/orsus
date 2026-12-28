/** Embedded node:sqlite schema, forward-only migrations, WAL configuration, and BEGIN IMMEDIATE helper. */

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateAngularIndex, registerAngularSignatures, separateSourceAngularPartitionInTx } from './angular-index-storage.ts'
import {
  resolveEmbeddedMemoryConfig,
  type EmbeddedJournalMode,
  type OpenEmbeddedDbOptions,
  type ResolvedEmbeddedMemorySpec,
} from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import { passageScopeToken } from './lexical.ts'
import { colNumber, isPlainRecord, parseJsonObject, queryOneRow } from './row-parsers.ts'
import { migrateSourcePassagesInTx } from './source-atoms.ts'
import { migrateTrajectorySearchInTx, registerTrajectoryPreconditions } from './trajectory-index.ts'
import { migrateUnifiedClsV9InTx } from './v9-unified-cls.ts'

export type { EmbeddedJournalMode, OpenEmbeddedDbOptions, ResolvedEmbeddedMemorySpec }

/** Monotonic schema version written by `@moonweaveai/orsus-experimental-memory-embedded`. */
export const EMBEDDED_SCHEMA_VERSION = 23

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  singleton      INTEGER PRIMARY KEY CHECK (singleton = 1),
  schema_version INTEGER NOT NULL,
  product        TEXT NOT NULL DEFAULT 'orsus',
  created_at     TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;

-- 1. Scope control rows (Section 19.5): deletion_epoch, acl_version, read_barrier_until, monotonic log counter.
CREATE TABLE IF NOT EXISTS scope_state (
  tenant_id         TEXT NOT NULL,
  namespace         TEXT NOT NULL,
  deletion_epoch    INTEGER NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  acl_version       INTEGER NOT NULL DEFAULT 1 CHECK (acl_version >= 1),
  read_barrier_until TEXT,
  ingestion_enabled INTEGER NOT NULL DEFAULT 1 CHECK (ingestion_enabled IN (0, 1)),
  next_log_position INTEGER NOT NULL DEFAULT 0 CHECK (next_log_position >= 0),
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace)
) STRICT;

-- 2. Observations (Stage 1, IN-01 dedup & 409 conflict, monotonic session seq).
CREATE TABLE IF NOT EXISTS observations (
  tenant_id                TEXT NOT NULL,
  observation_id           TEXT NOT NULL,
  namespace                TEXT NOT NULL,
  owner_id                 TEXT NOT NULL,
  session_id               TEXT NOT NULL,
  sequence                 INTEGER NOT NULL CHECK (sequence >= 0),
  source_id                TEXT NOT NULL,
  source_event_id          TEXT NOT NULL,
  dedup_key                TEXT NOT NULL,
  event_time               TEXT,
  received_at              TEXT NOT NULL,
  time_precision           TEXT NOT NULL DEFAULT 'instant',
  time_basis               TEXT NOT NULL DEFAULT 'event_timestamp',
  time_quality             TEXT NOT NULL DEFAULT 'client_reported',
  original_time_expression TEXT,
  speaker_id               TEXT NOT NULL,
  speaker_role             TEXT NOT NULL,
  source_kind              TEXT NOT NULL,
  modality                 TEXT NOT NULL DEFAULT 'text',
  content                  TEXT,
  object_uri               TEXT,
  content_sha256           TEXT NOT NULL,
  parent_observation_id    TEXT,
  original_source_id       TEXT NOT NULL,
  evidence_family_id       TEXT NOT NULL,
  tool_execution_id        TEXT,
  tool_call_id             TEXT,
  tool_phase               TEXT,
  multimodal_refs_json     TEXT,
  acl_version              INTEGER NOT NULL DEFAULT 1,
  retention_policy_id      TEXT NOT NULL DEFAULT 'default',
  idempotency_key          TEXT NOT NULL,
  retention_status         TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  namespace_log_position   INTEGER,
  metadata_json            TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, observation_id),
  UNIQUE (tenant_id, dedup_key),
  UNIQUE (tenant_id, source_id, source_event_id),
  UNIQUE (tenant_id, namespace, session_id, sequence),
  CHECK (retention_status = 'purged' OR content IS NOT NULL OR object_uri IS NOT NULL)
) STRICT;

CREATE INDEX IF NOT EXISTS observations_session_idx
  ON observations (tenant_id, namespace, session_id, sequence);

-- 3. Session state & Working State (read-your-writes, segmentation cursor, provisional tail).
CREATE TABLE IF NOT EXISTS session_state (
  tenant_id              TEXT NOT NULL,
  namespace              TEXT NOT NULL,
  session_id             TEXT NOT NULL,
  last_committed_seq     INTEGER NOT NULL DEFAULT 0 CHECK (last_committed_seq >= 0),
  next_segment_start_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_segment_start_seq >= 1),
  provisional_span_json  TEXT,
  version                INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  fence                  INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
  updated_at             TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, session_id)
) STRICT;

CREATE TABLE IF NOT EXISTS working_state (
  tenant_id  TEXT NOT NULL,
  namespace  TEXT NOT NULL,
  session_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, session_id)
) STRICT;

-- 4. Episode spans & Episodes & Episode chunks.
CREATE TABLE IF NOT EXISTS episode_spans (
  tenant_id        TEXT NOT NULL,
  span_id          TEXT NOT NULL,
  namespace        TEXT NOT NULL,
  session_id       TEXT NOT NULL,
  revision         INTEGER NOT NULL DEFAULT 1,
  start_seq        INTEGER NOT NULL,
  end_seq          INTEGER NOT NULL CHECK (end_seq >= start_seq),
  state            TEXT NOT NULL CHECK (state IN ('provisional', 'finalized')),
  is_late_revision INTEGER NOT NULL DEFAULT 0,
  span_json        TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  PRIMARY KEY (tenant_id, span_id, revision)
) STRICT;

CREATE INDEX IF NOT EXISTS episode_spans_session_idx
  ON episode_spans (tenant_id, namespace, session_id, state, start_seq);

CREATE TABLE IF NOT EXISTS episodes (
  tenant_id          TEXT NOT NULL,
  episode_id         TEXT NOT NULL,
  revision           INTEGER NOT NULL CHECK (revision >= 1),
  namespace          TEXT NOT NULL,
  session_id         TEXT NOT NULL,
  retention_status   TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id TEXT,
  created_at         TEXT NOT NULL,
  record_json        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, episode_id, revision)
) STRICT;

CREATE INDEX IF NOT EXISTS episodes_ns_idx
  ON episodes (tenant_id, namespace, retention_status, created_at DESC);

CREATE TABLE IF NOT EXISTS episode_chunks (
  tenant_id          TEXT NOT NULL,
  chunk_id           TEXT NOT NULL,
  parent_episode_id  TEXT NOT NULL,
  parent_revision    INTEGER NOT NULL,
  namespace          TEXT NOT NULL,
  chunk_index        INTEGER NOT NULL,
  start_code_point   INTEGER NOT NULL,
  end_code_point     INTEGER NOT NULL,
  embedding_space_id TEXT NOT NULL,
  text               TEXT NOT NULL,
  chunk_json         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, chunk_id)
) STRICT;

CREATE INDEX IF NOT EXISTS episode_chunks_parent_idx
  ON episode_chunks (tenant_id, parent_episode_id, parent_revision);

-- 5. Bitemporal fact_versions (Sections 10.4, 14.5, 19.3, 19.4, 24.3).
CREATE TABLE IF NOT EXISTS fact_versions (
  tenant_id           TEXT NOT NULL,
  fact_id             TEXT NOT NULL,
  revision            INTEGER NOT NULL CHECK (revision >= 1),
  namespace           TEXT NOT NULL,
  slot_key            TEXT NOT NULL,
  proposition_key     TEXT NOT NULL,
  cardinality         TEXT NOT NULL CHECK (cardinality IN ('single', 'multiple')),
  subject_id          TEXT NOT NULL,
  predicate           TEXT NOT NULL,
  epistemic_kind      TEXT NOT NULL,
  epistemic_status    TEXT NOT NULL CHECK (epistemic_status IN ('hypothesis', 'supported', 'disputed', 'superseded', 'invalidated')),
  retention_status    TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  statement           TEXT NOT NULL,
  valid_from          TEXT NOT NULL,
  valid_to            TEXT,
  recorded_from       TEXT NOT NULL,
  recorded_to         TEXT,
  supersedes_fact_id  TEXT,
  mandatory_constraint INTEGER NOT NULL DEFAULT 0 CHECK (mandatory_constraint IN (0, 1)),
  embedding_space_id  TEXT,
  needs_revalidation  INTEGER NOT NULL DEFAULT 0 CHECK (needs_revalidation IN (0, 1)),
  record_json         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, fact_id, revision)
) STRICT;

CREATE INDEX IF NOT EXISTS fact_versions_slot_idx
  ON fact_versions (tenant_id, namespace, slot_key)
  WHERE recorded_to IS NULL;

CREATE INDEX IF NOT EXISTS fact_versions_ns_idx
  ON fact_versions (tenant_id, namespace, retention_status, valid_from);

-- 6. Procedure versions (trusted-verifier guard enforced in DB CHECK too!).
CREATE TABLE IF NOT EXISTS procedure_versions (
  tenant_id                 TEXT NOT NULL,
  procedure_id              TEXT NOT NULL,
  revision                  INTEGER NOT NULL CHECK (revision >= 1),
  namespace                 TEXT NOT NULL,
  goal_type                 TEXT NOT NULL,
  environment_fingerprint   TEXT NOT NULL,
  validation_status         TEXT NOT NULL CHECK (validation_status IN ('candidate', 'sandbox_validated', 'in_use', 'deprecated')),
  validated_by_principal_id TEXT,
  retention_status          TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  record_json               TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  PRIMARY KEY (tenant_id, procedure_id, revision),
  CHECK (validation_status NOT IN ('sandbox_validated', 'in_use') OR validated_by_principal_id IS NOT NULL)
) STRICT;

-- 7. Evidence edges & entity aliases & authorized graph relation edges.
CREATE TABLE IF NOT EXISTS evidence_edges (
  tenant_id          TEXT NOT NULL,
  edge_id            TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  parent_type        TEXT NOT NULL CHECK (parent_type IN ('observation', 'episode', 'fact', 'procedure')),
  parent_id          TEXT NOT NULL,
  child_type         TEXT NOT NULL CHECK (child_type IN ('observation', 'episode', 'fact', 'procedure')),
  child_id           TEXT NOT NULL,
  relation           TEXT NOT NULL,
  original_source_id TEXT NOT NULL,
  evidence_family_id TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, edge_id),
  UNIQUE (tenant_id, parent_type, parent_id, child_type, child_id, relation)
) STRICT;

CREATE INDEX IF NOT EXISTS evidence_edges_parent_idx ON evidence_edges (tenant_id, parent_type, parent_id);
CREATE INDEX IF NOT EXISTS evidence_edges_child_idx ON evidence_edges (tenant_id, child_type, child_id);

CREATE TABLE IF NOT EXISTS entity_aliases (
  tenant_id        TEXT NOT NULL,
  namespace        TEXT NOT NULL,
  entity_id        TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  raw_alias        TEXT NOT NULL,
  entity_type      TEXT NOT NULL DEFAULT 'generic',
  created_at       TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, entity_id, normalized_alias)
) STRICT;

CREATE TABLE IF NOT EXISTS relation_edges (
  tenant_id        TEXT NOT NULL,
  edge_id          TEXT NOT NULL,
  namespace        TEXT NOT NULL,
  source_id        TEXT NOT NULL,
  target_id        TEXT NOT NULL,
  relation         TEXT NOT NULL CHECK (relation IN ('mentions', 'supports', 'contradicts', 'supersedes', 'derived_from', 'same_source', 'related_to')),
  epistemic_status TEXT NOT NULL,
  retention_status TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  valid_from       TEXT,
  valid_to         TEXT,
  recorded_from    TEXT NOT NULL,
  recorded_to      TEXT,
  weight           REAL NOT NULL DEFAULT 1.0,
  edge_json        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, edge_id)
) STRICT;

CREATE INDEX IF NOT EXISTS relation_edges_ns_idx
  ON relation_edges (tenant_id, namespace, retention_status, source_id);

-- 8. Space-isolated embedding spaces & Float32 BLOB vector records (Section 9.6.2 & 9.10).
CREATE TABLE IF NOT EXISTS embedding_spaces (
  tenant_id                 TEXT NOT NULL,
  embedding_space_id        TEXT NOT NULL,
  model_id                  TEXT NOT NULL,
  model_revision            TEXT NOT NULL CHECK (model_revision <> '' AND model_revision <> 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'),
  tokenizer_revision        TEXT NOT NULL CHECK (tokenizer_revision <> '' AND tokenizer_revision <> 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'),
  dimensions                INTEGER NOT NULL CHECK (dimensions > 0),
  pooling                   TEXT NOT NULL,
  normalize                 INTEGER NOT NULL DEFAULT 1 CHECK (normalize IN (0, 1)),
  query_template_version    TEXT NOT NULL,
  document_template_version TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('shadow', 'active', 'draining', 'retired')),
  created_at                TEXT NOT NULL,
  PRIMARY KEY (tenant_id, embedding_space_id)
) STRICT;

CREATE TABLE IF NOT EXISTS embedding_records (
  tenant_id          TEXT NOT NULL,
  object_kind        TEXT NOT NULL CHECK (object_kind IN ('fact', 'episode', 'procedure')),
  object_id          TEXT NOT NULL,
  revision           INTEGER NOT NULL CHECK (revision >= 1),
  chunk_index        INTEGER NOT NULL DEFAULT 0 CHECK (chunk_index >= 0),
  chunk_start        INTEGER,
  chunk_end          INTEGER,
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0.000001),
  vector_sha256      TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, object_kind, object_id, revision, chunk_index, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS embedding_records_space_idx
  ON embedding_records (tenant_id, embedding_space_id, namespace, object_kind);

-- 9. SQLite FTS5 BM25 virtual table (CJK bigram + code identifier fields).
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5 (
  doc_key     UNINDEXED,
  tenant_id   UNINDEXED,
  namespace   UNINDEXED,
  object_kind UNINDEXED,
  object_id   UNINDEXED,
  revision    UNINDEXED,
  chunk_start UNINDEXED,
  chunk_end   UNINDEXED,
  cjk_text,
  code_text,
  tokenize = 'unicode61 tokenchars ''_.-:/'''
);

-- 10. Namespace change log, contiguous projection_offsets, projection_log_status, jobs, outbox.
CREATE TABLE IF NOT EXISTS namespace_change_log (
  tenant_id       TEXT NOT NULL,
  namespace       TEXT NOT NULL,
  position        INTEGER NOT NULL CHECK (position >= 1),
  event_type      TEXT NOT NULL,
  object_type     TEXT NOT NULL,
  object_id       TEXT NOT NULL,
  object_revision INTEGER NOT NULL,
  payload_json    TEXT NOT NULL DEFAULT '{}',
  committed_at    TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, position)
) STRICT;

CREATE TABLE IF NOT EXISTS projection_offsets (
  tenant_id                TEXT NOT NULL,
  index_name               TEXT NOT NULL,
  namespace                TEXT NOT NULL,
  contiguous_position      INTEGER NOT NULL DEFAULT 0 CHECK (contiguous_position >= 0),
  completed_positions_json TEXT NOT NULL DEFAULT '[]',
  failed_positions_json    TEXT NOT NULL DEFAULT '[]',
  last_error               TEXT,
  updated_at               TEXT NOT NULL,
  PRIMARY KEY (tenant_id, index_name, namespace)
) STRICT;

CREATE TABLE IF NOT EXISTS projection_log_status (
  tenant_id     TEXT NOT NULL,
  index_name    TEXT NOT NULL,
  namespace     TEXT NOT NULL,
  position      INTEGER NOT NULL CHECK (position >= 1),
  outcome       TEXT NOT NULL CHECK (outcome IN ('applied', 'noop', 'rejected_by_policy', 'failed')),
  attempts      INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (tenant_id, index_name, namespace, position)
) STRICT;

CREATE TABLE IF NOT EXISTS jobs (
  tenant_id       TEXT NOT NULL,
  job_id          TEXT NOT NULL,
  namespace       TEXT NOT NULL DEFAULT '',
  job_type        TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'running', 'retry', 'succeeded', 'dead', 'cancelled')),
  available_at    TEXT NOT NULL,
  leased_until    TEXT,
  lease_owner     TEXT,
  fence           INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts    INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  result_ref_json TEXT,
  last_error      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, job_id),
  UNIQUE (tenant_id, job_type, idempotency_key)
) STRICT;

CREATE INDEX IF NOT EXISTS jobs_claim_idx ON jobs (tenant_id, status, available_at, job_id);

CREATE TABLE IF NOT EXISTS outbox (
  tenant_id          TEXT NOT NULL,
  event_id           TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  object_type        TEXT NOT NULL,
  object_id          TEXT NOT NULL,
  object_revision    INTEGER NOT NULL,
  event_type         TEXT NOT NULL,
  payload_json       TEXT NOT NULL DEFAULT '{}',
  namespace_position INTEGER,
  created_at         TEXT NOT NULL,
  dispatched_at      TEXT,
  PRIMARY KEY (tenant_id, event_id)
) STRICT;

-- 11. Tombstones, deletion receipts, model_runs, retrieval_runs, memory_exposures.
CREATE TABLE IF NOT EXISTS tombstones (
  tenant_id             TEXT NOT NULL,
  tombstone_id          TEXT NOT NULL,
  namespace             TEXT NOT NULL,
  target_type           TEXT NOT NULL CHECK (target_type IN ('observation', 'episode', 'fact', 'procedure', 'scope', 'feedback')),
  target_id             TEXT NOT NULL,
  deletion_epoch        INTEGER NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id TEXT NOT NULL,
  deleted_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tombstone_id)
) STRICT;

CREATE INDEX IF NOT EXISTS tombstones_target_idx ON tombstones (tenant_id, target_id);

CREATE TABLE IF NOT EXISTS deletion_receipts (
  tenant_id             TEXT NOT NULL,
  receipt_id            TEXT NOT NULL,
  authorized_request_id TEXT NOT NULL,
  namespace             TEXT NOT NULL,
  deletion_epoch        INTEGER NOT NULL,
  closure_json          TEXT NOT NULL,
  cancelled_jobs_json   TEXT NOT NULL,
  revalidated_json      TEXT NOT NULL,
  completed_at          TEXT NOT NULL,
  PRIMARY KEY (tenant_id, receipt_id),
  UNIQUE (tenant_id, authorized_request_id)
) STRICT;

CREATE TABLE IF NOT EXISTS model_runs (
  tenant_id             TEXT NOT NULL,
  run_id                TEXT NOT NULL,
  task_type             TEXT NOT NULL,
  input_source_ids_json TEXT NOT NULL DEFAULT '[]',
  cache_key             TEXT,
  record_json           TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, run_id)
) STRICT;

CREATE TABLE IF NOT EXISTS retrieval_runs (
  tenant_id         TEXT NOT NULL,
  query_id          TEXT NOT NULL,
  context_pack_id   TEXT NOT NULL,
  linearized_at     TEXT NOT NULL,
  scope_epochs_json TEXT NOT NULL,
  receipt_json      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, query_id, context_pack_id)
) STRICT;

CREATE TABLE IF NOT EXISTS memory_exposures (
  tenant_id         TEXT NOT NULL,
  query_id          TEXT NOT NULL,
  context_pack_id   TEXT NOT NULL,
  memory_version_id TEXT NOT NULL,
  retrieved         INTEGER NOT NULL DEFAULT 1 CHECK (retrieved IN (0, 1)),
  presented         INTEGER NOT NULL DEFAULT 0 CHECK (presented IN (0, 1)),
  used              INTEGER CHECK (used IS NULL OR used IN (0, 1)),
  beneficial        INTEGER CHECK (beneficial IS NULL OR beneficial IN (0, 1)),
  removed_reason    TEXT,
  CHECK (presented = 0 OR retrieved = 1),
  CHECK (used IS NULL OR used = 0 OR presented = 1),
  CHECK (beneficial IS NULL OR beneficial = 0 OR used = 1),
  PRIMARY KEY (tenant_id, query_id, context_pack_id, memory_version_id)
) STRICT;

-- 12. Feedback events, FSRS state & review_history, memory_utility, write_policies, audit_log.
CREATE TABLE IF NOT EXISTS feedback_events (
  tenant_id         TEXT NOT NULL,
  feedback_event_id TEXT NOT NULL,
  revision          INTEGER NOT NULL CHECK (revision >= 1),
  namespace         TEXT NOT NULL,
  task_run_id       TEXT NOT NULL,
  is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  processed_at      TEXT,
  event_json        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, feedback_event_id, revision)
) STRICT;

CREATE TABLE IF NOT EXISTS fsrs_states (
  tenant_id     TEXT NOT NULL,
  memory_id     TEXT NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 0 CHECK (state_version >= 0),
  state_json    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (tenant_id, memory_id)
) STRICT;

CREATE TABLE IF NOT EXISTS review_history (
  tenant_id            TEXT NOT NULL,
  review_id            TEXT NOT NULL,
  revision             INTEGER NOT NULL CHECK (revision >= 1),
  memory_id            TEXT NOT NULL,
  superseded           INTEGER NOT NULL DEFAULT 0 CHECK (superseded IN (0, 1)),
  reviewed_at          TEXT NOT NULL,
  state_version_before INTEGER NOT NULL,
  state_version_after  INTEGER NOT NULL,
  entry_json           TEXT NOT NULL,
  PRIMARY KEY (tenant_id, review_id, revision)
) STRICT;

CREATE INDEX IF NOT EXISTS review_history_mem_idx
  ON review_history (tenant_id, memory_id, superseded, reviewed_at, review_id);

CREATE TABLE IF NOT EXISTS memory_utility (
  tenant_id           TEXT NOT NULL,
  memory_id           TEXT NOT NULL,
  task_family         TEXT NOT NULL,
  environment_version TEXT NOT NULL,
  feedback_count      INTEGER NOT NULL CHECK (feedback_count >= 0),
  utility_estimate    REAL,
  policy_version      TEXT NOT NULL,
  version             INTEGER NOT NULL DEFAULT 1,
  checkpoint_json     TEXT NOT NULL DEFAULT '{}',
  updated_at          TEXT NOT NULL,
  PRIMARY KEY (tenant_id, memory_id, task_family, environment_version),
  CHECK (feedback_count > 0 OR utility_estimate IS NULL)
) STRICT;

CREATE TABLE IF NOT EXISTS write_policies (
  tenant_id   TEXT NOT NULL,
  namespace   TEXT NOT NULL,
  policy_id   TEXT NOT NULL,
  version     INTEGER NOT NULL,
  policy_json TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace)
) STRICT;

CREATE TABLE IF NOT EXISTS audit_log (
  tenant_id   TEXT NOT NULL,
  audit_id    TEXT NOT NULL,
  namespace   TEXT,
  actor_id    TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL,
  PRIMARY KEY (tenant_id, audit_id)
) STRICT;

CREATE TABLE IF NOT EXISTS legacy_migration_receipts (
  legacy_path   TEXT PRIMARY KEY,
  backup_path   TEXT NOT NULL,
  migrated_at   TEXT NOT NULL,
  summary_json  TEXT NOT NULL
) STRICT;
`

const SCHEMA_V2_SQL = `
-- Forward migration v2: Layer 0 lossless raw passages, FTS5 BM25, space-isolated passage embeddings,
-- structured environment/workflow trajectories, and Layer 0 tombstone ledger.
CREATE TABLE IF NOT EXISTS raw_passages (
  tenant_id                   TEXT NOT NULL,
  passage_id                  TEXT NOT NULL,
  namespace                   TEXT NOT NULL,
  observation_id              TEXT NOT NULL,
  session_id                  TEXT NOT NULL,
  sequence                    INTEGER NOT NULL CHECK (sequence >= 0),
  passage_ordinal             INTEGER NOT NULL CHECK (passage_ordinal >= 0),
  start_code_point            INTEGER NOT NULL CHECK (start_code_point >= 0),
  end_code_point              INTEGER NOT NULL CHECK (end_code_point >= start_code_point),
  char_start                  INTEGER NOT NULL CHECK (char_start >= 0),
  char_end                    INTEGER NOT NULL CHECK (char_end >= char_start),
  speaker_id                  TEXT NOT NULL,
  speaker_role                TEXT NOT NULL,
  source_kind                 TEXT NOT NULL,
  epistemic_role              TEXT NOT NULL,
  event_time                  TEXT,
  recorded_at                 TEXT NOT NULL,
  resolved_time_anchors_json  TEXT NOT NULL DEFAULT '[]',
  text                        TEXT NOT NULL,
  indexed_text                TEXT NOT NULL,
  content_hash                TEXT NOT NULL,
  retention_status            TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id          TEXT NOT NULL DEFAULT '',
  embedding_model_fingerprint TEXT,
  created_at                  TEXT NOT NULL,
  record_json                 TEXT NOT NULL,
  PRIMARY KEY (tenant_id, passage_id),
  UNIQUE (tenant_id, namespace, observation_id, passage_ordinal)
) STRICT;

CREATE INDEX IF NOT EXISTS raw_passages_window_idx
  ON raw_passages (tenant_id, namespace, session_id, sequence, passage_ordinal);

CREATE INDEX IF NOT EXISTS raw_passages_obs_idx
  ON raw_passages (tenant_id, observation_id);

CREATE INDEX IF NOT EXISTS raw_passages_hash_idx
  ON raw_passages (tenant_id, namespace, content_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5 (
  passage_id     UNINDEXED,
  tenant_id      UNINDEXED,
  namespace      UNINDEXED,
  observation_id UNINDEXED,
  session_id     UNINDEXED,
  sequence       UNINDEXED,
  cjk_text,
  code_text,
  tokenize = 'unicode61 tokenchars ''_.-:/'''
);

CREATE TABLE IF NOT EXISTS passage_embeddings (
  tenant_id          TEXT NOT NULL,
  passage_id         TEXT NOT NULL,
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  observation_id     TEXT NOT NULL,
  model_fingerprint  TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0.0),
  vector_sha256      TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, passage_id, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS passage_embeddings_space_idx
  ON passage_embeddings (tenant_id, embedding_space_id, namespace);

CREATE INDEX IF NOT EXISTS passage_embeddings_obs_idx
  ON passage_embeddings (tenant_id, observation_id);

CREATE TABLE IF NOT EXISTS trajectories (
  tenant_id             TEXT NOT NULL,
  trajectory_id         TEXT NOT NULL,
  namespace             TEXT NOT NULL,
  observation_id        TEXT NOT NULL,
  episode_id            TEXT,
  session_id            TEXT NOT NULL,
  sequence              INTEGER NOT NULL CHECK (sequence >= 0),
  environment_id        TEXT NOT NULL,
  domain                TEXT NOT NULL,
  goal                  TEXT NOT NULL,
  outcome               TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'partial', 'unknown')),
  content_hash          TEXT NOT NULL,
  retention_status      TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  event_time            TEXT,
  recorded_at           TEXT NOT NULL,
  record_json           TEXT NOT NULL,
  PRIMARY KEY (tenant_id, trajectory_id),
  UNIQUE (tenant_id, namespace, content_hash)
) STRICT;

CREATE INDEX IF NOT EXISTS trajectories_env_idx
  ON trajectories (tenant_id, namespace, environment_id, domain, outcome);

CREATE INDEX IF NOT EXISTS trajectories_obs_idx
  ON trajectories (tenant_id, observation_id);

CREATE VIRTUAL TABLE IF NOT EXISTS trajectories_fts USING fts5 (
  trajectory_id UNINDEXED,
  tenant_id     UNINDEXED,
  namespace     UNINDEXED,
  cjk_text,
  code_text,
  tokenize = 'unicode61 tokenchars ''_.-:/'''
);

CREATE TABLE IF NOT EXISTS layer0_tombstones (
  tenant_id             TEXT NOT NULL,
  tombstone_id          TEXT NOT NULL,
  namespace             TEXT NOT NULL,
  target_type           TEXT NOT NULL CHECK (target_type IN ('passage', 'trajectory')),
  target_id             TEXT NOT NULL,
  deletion_epoch        INTEGER NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id TEXT NOT NULL,
  deleted_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tombstone_id)
) STRICT;

CREATE INDEX IF NOT EXISTS layer0_tombstones_target_idx
  ON layer0_tombstones (tenant_id, target_id);
`

const SCHEMA_V3_SQL = `
-- 29. v3 MemCells (coherent multi-turn dialogue windows, MC:<memcell_id>:v1).
CREATE TABLE IF NOT EXISTS memcells (
  tenant_id                   TEXT NOT NULL,
  memcell_id                  TEXT NOT NULL,
  namespace                   TEXT NOT NULL,
  session_id                  TEXT NOT NULL,
  seq_start                   INTEGER NOT NULL CHECK (seq_start >= 0),
  seq_end                     INTEGER NOT NULL CHECK (seq_end >= seq_start),
  time_start                  TEXT,
  time_end                    TEXT,
  text                        TEXT NOT NULL,
  content_hash                TEXT NOT NULL,
  retention_status            TEXT NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id          TEXT NOT NULL DEFAULT '',
  embedding_model_fingerprint TEXT,
  created_at                  TEXT NOT NULL,
  record_json                 TEXT NOT NULL,
  PRIMARY KEY (tenant_id, memcell_id),
  UNIQUE (tenant_id, namespace, content_hash)
) STRICT;

CREATE INDEX IF NOT EXISTS memcells_session_idx
  ON memcells (tenant_id, namespace, session_id, seq_start, seq_end);

CREATE INDEX IF NOT EXISTS memcells_created_idx
  ON memcells (tenant_id, namespace, created_at);

-- 30. v3 MemCell FTS5 index (multilingual CJK/Kana/Hangul n-gram + code tokens).
CREATE VIRTUAL TABLE IF NOT EXISTS memcells_fts USING fts5(
  memcell_id UNINDEXED,
  tenant_id UNINDEXED,
  namespace UNINDEXED,
  session_id UNINDEXED,
  cjk_text,
  code_text,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- 31. v3 MemCell dense embeddings isolated by embedding_space_id.
CREATE TABLE IF NOT EXISTS memcell_embeddings (
  tenant_id          TEXT NOT NULL,
  memcell_id         TEXT NOT NULL,
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  model_fingerprint  TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0),
  vector_sha256      TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, memcell_id, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS memcell_embeddings_space_idx
  ON memcell_embeddings (tenant_id, embedding_space_id, namespace);

-- 32. v3 Consolidated Mental Models (evolving reflection pages, MM:<model_id>:v1).
CREATE TABLE IF NOT EXISTS mental_models (
  tenant_id          TEXT NOT NULL,
  model_id           TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  model_key          TEXT NOT NULL,
  model_kind         TEXT NOT NULL CHECK (model_kind IN ('profile', 'entity', 'topic')),
  title              TEXT NOT NULL,
  content            TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  dirty              INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  content_hash       TEXT NOT NULL,
  retention_status   TEXT NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id TEXT NOT NULL DEFAULT '',
  updated_at         TEXT NOT NULL,
  record_json        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, model_id),
  UNIQUE (tenant_id, namespace, model_key)
) STRICT;

CREATE INDEX IF NOT EXISTS mental_models_kind_idx
  ON mental_models (tenant_id, namespace, model_kind, dirty, updated_at);

-- 33. v3 Mental Model FTS5 index.
CREATE VIRTUAL TABLE IF NOT EXISTS mental_models_fts USING fts5(
  model_id UNINDEXED,
  tenant_id UNINDEXED,
  namespace UNINDEXED,
  model_kind UNINDEXED,
  cjk_text,
  code_text,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- 34. v3 Mental Model dense embeddings isolated by embedding_space_id.
CREATE TABLE IF NOT EXISTS mental_model_embeddings (
  tenant_id          TEXT NOT NULL,
  model_id           TEXT NOT NULL,
  embedding_space_id TEXT NOT NULL,
  namespace          TEXT NOT NULL,
  dimensions         INTEGER NOT NULL CHECK (dimensions > 0),
  vector_blob        BLOB NOT NULL,
  l2_norm            REAL NOT NULL CHECK (l2_norm > 0),
  vector_sha256      TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  PRIMARY KEY (tenant_id, model_id, embedding_space_id)
) STRICT;

CREATE INDEX IF NOT EXISTS mental_model_embeddings_space_idx
  ON mental_model_embeddings (tenant_id, embedding_space_id, namespace);

-- 35. Dedicated v3 tombstones (preserves v1/v2 tombstone CHECK constraints unmodified).
CREATE TABLE IF NOT EXISTS v3_tombstones (
  tenant_id             TEXT NOT NULL,
  tombstone_id          TEXT NOT NULL,
  namespace             TEXT NOT NULL,
  target_type           TEXT NOT NULL CHECK (target_type IN ('memcell', 'mental_model')),
  target_id             TEXT NOT NULL,
  deletion_epoch        INTEGER NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id TEXT NOT NULL,
  deleted_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tombstone_id)
) STRICT;

CREATE INDEX IF NOT EXISTS v3_tombstones_target_idx
  ON v3_tombstones (tenant_id, target_id);

-- 36. Expand relation_edges CHECK constraint forward-only to include v3 semantic link kinds
--     ('updates', 'extends', 'derives') while preserving all existing rows verbatim.
CREATE TABLE IF NOT EXISTS relation_edges_v3 (
  tenant_id        TEXT NOT NULL,
  edge_id          TEXT NOT NULL,
  namespace        TEXT NOT NULL,
  source_id        TEXT NOT NULL,
  target_id        TEXT NOT NULL,
  relation         TEXT NOT NULL CHECK (
    relation IN (
      'mentions', 'supports', 'contradicts', 'supersedes',
      'updates', 'extends', 'derives', 'derived_from', 'same_source', 'related_to'
    )
  ),
  epistemic_status TEXT NOT NULL,
  retention_status TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  valid_from       TEXT,
  valid_to         TEXT,
  recorded_from    TEXT NOT NULL,
  recorded_to      TEXT,
  weight           REAL NOT NULL DEFAULT 1.0,
  edge_json        TEXT NOT NULL,
  PRIMARY KEY (tenant_id, edge_id)
) STRICT;

INSERT OR IGNORE INTO relation_edges_v3
SELECT tenant_id, edge_id, namespace, source_id, target_id, relation,
       epistemic_status, retention_status, valid_from, valid_to,
       recorded_from, recorded_to, weight, edge_json
FROM relation_edges;

DROP TABLE relation_edges;
ALTER TABLE relation_edges_v3 RENAME TO relation_edges;

CREATE INDEX IF NOT EXISTS relation_edges_ns_idx
  ON relation_edges (tenant_id, namespace, retention_status);
`

const SCHEMA_V4_SQL = `
-- 37. v4 Composite temporal-range and subject indexes on memcells & fact_versions.
CREATE INDEX IF NOT EXISTS memcells_temporal_idx
  ON memcells (tenant_id, namespace, time_start, time_end);

CREATE INDEX IF NOT EXISTS fact_versions_temporal_idx
  ON fact_versions (tenant_id, namespace, valid_from, valid_to);

CREATE INDEX IF NOT EXISTS fact_versions_subject_idx
  ON fact_versions (tenant_id, namespace, subject_id);

-- 38. Rebuild mental_models forward-only with expanded v4 model_kind CHECK
--     ('profile', 'entity', 'topic', 'timeline', 'environment'), centroid_vector_blob,
--     and cluster_count while preserving every existing v3 row verbatim.
CREATE TABLE IF NOT EXISTS mental_models_v4 (
  tenant_id            TEXT NOT NULL,
  model_id             TEXT NOT NULL,
  namespace            TEXT NOT NULL,
  model_key            TEXT NOT NULL,
  model_kind           TEXT NOT NULL CHECK (model_kind IN ('profile', 'entity', 'topic', 'timeline', 'environment')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  dirty                INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  content_hash         TEXT NOT NULL,
  retention_status     TEXT NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id   TEXT NOT NULL DEFAULT '',
  centroid_vector_blob BLOB,
  cluster_count        INTEGER NOT NULL DEFAULT 1 CHECK (cluster_count >= 1),
  updated_at           TEXT NOT NULL,
  record_json          TEXT NOT NULL,
  PRIMARY KEY (tenant_id, model_id),
  UNIQUE (tenant_id, namespace, model_key)
) STRICT;

INSERT OR IGNORE INTO mental_models_v4 (
  tenant_id, model_id, namespace, model_key, model_kind, title, content,
  version, dirty, content_hash, retention_status, embedding_space_id,
  centroid_vector_blob, cluster_count, updated_at, record_json
)
SELECT tenant_id, model_id, namespace, model_key, model_kind, title, content,
       version, dirty, content_hash, retention_status, embedding_space_id,
       NULL, 1, updated_at, record_json
FROM mental_models;

DROP TABLE mental_models;
ALTER TABLE mental_models_v4 RENAME TO mental_models;

CREATE INDEX IF NOT EXISTS mental_models_kind_idx
  ON mental_models (tenant_id, namespace, model_kind, dirty, updated_at);
`

const SCHEMA_V5_SQL = `
CREATE TABLE IF NOT EXISTS retain_checkpoints (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq_start INTEGER NOT NULL CHECK (seq_start > 0),
  seq_end INTEGER NOT NULL CHECK (seq_end >= seq_start),
  passage_target_tokens INTEGER NOT NULL CHECK (passage_target_tokens > 0),
  passage_max_tokens INTEGER NOT NULL CHECK (passage_max_tokens >= passage_target_tokens),
  completed_memcell_ids_json TEXT,
  reservation_owner TEXT,
  reservation_expires_at TEXT,
  PRIMARY KEY (tenant_id, namespace, session_id)
) STRICT;
`

const SCHEMA_V6_SQL = `
CREATE TABLE IF NOT EXISTS retain_action_receipts (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  action_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, action_key)
) STRICT;
`

const SCHEMA_V7_SQL = `
ALTER TABLE scope_state ADD COLUMN fact_control_epoch INTEGER NOT NULL DEFAULT 0 CHECK (fact_control_epoch >= 0);
CREATE TABLE fact_controls (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  pinned INTEGER CHECK (pinned IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, namespace, fact_id)
) STRICT;
CREATE INDEX fact_controls_paused_scope ON fact_controls (tenant_id, namespace) WHERE paused = 1;
`

const SCHEMA_V8_SQL = `
CREATE INDEX IF NOT EXISTS fact_versions_live_recording_page_idx
  ON fact_versions (tenant_id, namespace, unixepoch(recorded_from, 'subsec'), fact_id, revision)
  WHERE retention_status = 'active' AND recorded_to IS NULL AND valid_to IS NULL AND is_latest = 1
    AND epistemic_status NOT IN ('superseded', 'invalidated') AND needs_revalidation = 0;
`

const SCHEMA_V9_SQL = `
CREATE TABLE IF NOT EXISTS fact_closure_witnesses (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('observation', 'passage')),
  source_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 2),
  PRIMARY KEY (tenant_id, namespace, source_type, source_id, fact_id, revision)
) STRICT;
CREATE INDEX IF NOT EXISTS fact_closure_witnesses_revision_idx
  ON fact_closure_witnesses (tenant_id, namespace, fact_id, revision);

CREATE TABLE IF NOT EXISTS fact_closure_fences (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  tombstone_id TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  prior_revision INTEGER NOT NULL CHECK (prior_revision >= 1),
  revised_revision INTEGER NOT NULL CHECK (revised_revision = prior_revision + 1),
  recorded_cutoff TEXT NOT NULL,
  PRIMARY KEY (tenant_id, tombstone_id, fact_id, revised_revision)
) STRICT;
`

const SCHEMA_V10_SQL = `
ALTER TABLE fact_versions ADD COLUMN canonical_claim_slot_key TEXT;
CREATE INDEX fact_versions_current_claim_slot_idx
  ON fact_versions (tenant_id, namespace, canonical_claim_slot_key, julianday(valid_from))
  WHERE recorded_to IS NULL AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived');
CREATE INDEX fact_versions_legacy_claim_subject_idx
  ON fact_versions (tenant_id, namespace, lower(trim(subject_id)), lower(trim(predicate)), julianday(valid_from))
  WHERE canonical_claim_slot_key IS NULL
    AND recorded_to IS NULL AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived');
ALTER TABLE retain_action_receipts ADD COLUMN fallback_deferral TEXT
  CHECK (fallback_deferral IS NULL OR fallback_deferral IN ('slot_overlap', 'legacy_occurrence_unknown'));
ALTER TABLE retain_checkpoints ADD COLUMN source_summary_json TEXT
  CHECK (source_summary_json IS NULL OR (json_valid(source_summary_json) AND json_type(source_summary_json) = 'object'));
ALTER TABLE retain_checkpoints ADD COLUMN source_summary_epoch INTEGER CHECK (source_summary_epoch >= 0);
CREATE TABLE retain_window_source_receipts (
  tenant_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  session_id TEXT NOT NULL,
  scope_epoch INTEGER NOT NULL CHECK (scope_epoch >= 0),
  seq_start INTEGER NOT NULL CHECK (seq_start >= 1),
  seq_end INTEGER NOT NULL CHECK (seq_end >= seq_start),
  receipt_json TEXT NOT NULL CHECK (json_valid(receipt_json) AND json_type(receipt_json) = 'object'),
  PRIMARY KEY (tenant_id, namespace, session_id, scope_epoch, seq_start, seq_end),
  FOREIGN KEY (tenant_id, namespace) REFERENCES scope_state (tenant_id, namespace) ON DELETE RESTRICT
) STRICT;
`

/**
 * Execute synchronous database work inside a `BEGIN IMMEDIATE` write-serialized transaction
 * (or nested `SAVEPOINT` if already inside an active transaction). Guarantees atomic commit
 * or clean rollback on error.
 * @param db - Open `node:sqlite` `DatabaseSync` connection.
 * @param body - Synchronous callback.
 * @returns Value returned by `body`.
 */
export function runImmediateTransaction<T>(db: DatabaseSync, body: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT orsus_embedded_nested' : 'BEGIN IMMEDIATE')
  try {
    const result = body()
    db.exec(nested ? 'RELEASE SAVEPOINT orsus_embedded_nested' : 'COMMIT')
    return result
  } catch (error: unknown) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO SAVEPOINT orsus_embedded_nested' : 'ROLLBACK')
        if (nested) db.exec('RELEASE SAVEPOINT orsus_embedded_nested')
      } catch (_rollbackErr: unknown) {
        // Original error takes priority if rollback fails on a closed handle.
      }
    }
    throw error
  }
}

/**
 * Make the deterministic subject lookup key used by SQLite for both stored and requested identifiers.
 * @param subject - Authored subject identifier.
 * @returns Trimmed subject identifier in Unicode lowercase.
 */
export function normalizeSubjectLookupKey(subject: string): string {
  return subject.trim().toLowerCase()
}

/**
 * Let SQLite measure the tables whose statistics are missing or outdated, reading a bounded part of each. Without
 * them it assumes that one or two equal columns leave about ten rows, while usually every row has the same tenant.
 * @param db - Open database with the current schema.
 */
function refreshStatistics(db: DatabaseSync): void {
  try {
    db.exec('PRAGMA optimize = 0x10012;')
  } catch (_error: unknown) {
    // A busy or damaged database answers the same queries without statistics; the next open measures again.
  }
}

/**
 * Open and initialize an embedded `node:sqlite` database file with WAL mode, foreign keys,
 * busy timeout, forward-only schema version validation, and current table statistics.
 * @param options - Database file path and SQLite PRAGMA options (or pre-resolved spec).
 * @returns Initialized `DatabaseSync` handle.
 */
export function openEmbeddedDatabase(options: OpenEmbeddedDbOptions | ResolvedEmbeddedMemorySpec): DatabaseSync {
  const spec: ResolvedEmbeddedMemorySpec = 'isMemory' in options ? options : resolveEmbeddedMemoryConfig(options)
  if (!spec.isMemory) {
    mkdirSync(dirname(spec.dbPath), { recursive: true })
  }
  const db = new DatabaseSync(spec.dbPath)

  try {
    registerAngularSignatures(db)
    registerTrajectoryPreconditions(db)
    db.function('orsus_subject_key_v1', { deterministic: true }, subject =>
      typeof subject === 'string' ? normalizeSubjectLookupKey(subject) : null)
    db.function('orsus_fact_text_v1', { deterministic: true }, (statement, subject, predicate, record) => {
      if (typeof statement !== 'string' || typeof subject !== 'string' || typeof predicate !== 'string') return null
      const qualifiers = parseJsonObject(record, 'fact_versions.record_json')['qualifiers']
      const entities = isPlainRecord(qualifiers) ? qualifiers['entities'] : undefined
      const names = Array.isArray(entities) ? entities.filter((item): item is string => typeof item === 'string') : []
      return normalizeSubjectLookupKey([statement, subject, predicate, ...names].join(' '))
    })
    db.function('orsus_passage_scope_v1', { deterministic: true }, (tenant, namespace) =>
      typeof tenant === 'string' && typeof namespace === 'string' ? passageScopeToken(tenant, namespace) : null)
    db.exec(`PRAGMA busy_timeout = ${String(spec.busyTimeoutMs)};`)
    db.exec('PRAGMA foreign_keys = ON;')
    db.exec(`PRAGMA journal_mode = ${spec.journalMode};`)
    if (spec.isMemory) {
      db.exec('PRAGMA temp_store = MEMORY;')
    } else {
      db.exec('PRAGMA synchronous = NORMAL;')
    }

    initializeEmbeddedSchema(db, spec)
    refreshStatistics(db)
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}

const SCHEMA_V13_SOURCE_PASSAGES_SQL = `
ALTER TABLE raw_passages RENAME TO raw_passages_v12;
CREATE TABLE IF NOT EXISTS raw_passages (
  tenant_id                   TEXT NOT NULL,
  passage_id                  TEXT NOT NULL,
  namespace                   TEXT NOT NULL,
  observation_id              TEXT NOT NULL,
  session_id                  TEXT NOT NULL,
  sequence                    INTEGER NOT NULL CHECK (sequence >= 0),
  passage_ordinal             INTEGER NOT NULL CHECK (passage_ordinal >= 0),
  start_code_point            INTEGER NOT NULL CHECK (start_code_point >= 0),
  end_code_point              INTEGER NOT NULL CHECK (end_code_point >= start_code_point),
  char_start                  INTEGER NOT NULL CHECK (char_start >= 0),
  char_end                    INTEGER NOT NULL CHECK (char_end >= char_start),
  speaker_id                  TEXT NOT NULL,
  speaker_role                TEXT NOT NULL,
  source_kind                 TEXT NOT NULL,
  epistemic_role              TEXT NOT NULL,
  event_time                  TEXT,
  recorded_at                 TEXT NOT NULL,
  resolved_time_anchors_json  TEXT NOT NULL DEFAULT '[]',
  text                        TEXT NOT NULL,
  indexed_text                TEXT NOT NULL,
  content_hash                TEXT NOT NULL,
  retention_status            TEXT NOT NULL DEFAULT 'active' CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id          TEXT NOT NULL DEFAULT '',
  embedding_model_fingerprint TEXT,
  created_at                  TEXT NOT NULL,
  record_json                 TEXT NOT NULL,
  source_atom                 INTEGER NOT NULL DEFAULT 0 CHECK (source_atom IN (0, 1)),
  PRIMARY KEY (tenant_id, passage_id),
  UNIQUE (tenant_id, namespace, observation_id, source_atom, passage_ordinal)
) STRICT;

-- Existing FTS and vector rows refer to stable passage IDs.
INSERT INTO raw_passages SELECT raw_passages_v12.*, 0 FROM raw_passages_v12;
DROP TABLE raw_passages_v12;
CREATE INDEX IF NOT EXISTS raw_passages_window_idx
  ON raw_passages (tenant_id, namespace, session_id, sequence, passage_ordinal);

CREATE INDEX IF NOT EXISTS raw_passages_obs_idx
  ON raw_passages (tenant_id, observation_id);

CREATE INDEX IF NOT EXISTS raw_passages_hash_idx
  ON raw_passages (tenant_id, namespace, content_hash);

CREATE INDEX raw_passages_source_seek_idx ON raw_passages
  (tenant_id, namespace, observation_id, start_code_point, passage_id)
  WHERE source_atom = 1 AND retention_status = 'active';
CREATE INDEX raw_passages_source_id_idx ON raw_passages
  (tenant_id, namespace, passage_id) WHERE source_atom = 1 AND retention_status = 'active';
CREATE INDEX IF NOT EXISTS mental_models_scene_key_idx
  ON mental_models (tenant_id, namespace, substr(model_key, 1, 77), updated_at DESC, model_key)
  WHERE retention_status = 'active' AND dirty = 0;

`

function migrateSourcePassagePostingsInTx(db: DatabaseSync): void {
  if (db.prepare('PRAGMA table_info(passages_fts)').all().some(column => column['name'] === 'source_scope')) return
  db.exec(`
    ALTER TABLE passages_fts RENAME TO passages_fts_v15;
    CREATE VIRTUAL TABLE passages_fts USING fts5 (
      passage_id UNINDEXED,
      tenant_id UNINDEXED,
      namespace UNINDEXED,
      observation_id UNINDEXED,
      session_id UNINDEXED,
      sequence UNINDEXED,
      cjk_text,
      code_text,
      source_scope,
      tokenize = 'unicode61 tokenchars ''_.-:/'''
    );
    INSERT INTO passages_fts (passage_id, tenant_id, namespace, observation_id, session_id, sequence, cjk_text, code_text, source_scope)
    SELECT f.passage_id, f.tenant_id, f.namespace, f.observation_id, f.session_id, f.sequence, f.cjk_text, f.code_text,
      CASE WHEN p.source_atom = 1 AND p.retention_status = 'active' THEN orsus_passage_scope_v1(p.tenant_id, p.namespace) END
    FROM passages_fts_v15 f
    JOIN raw_passages p ON p.tenant_id = f.tenant_id AND p.passage_id = f.passage_id AND p.namespace = f.namespace;
    DROP TABLE passages_fts_v15;
  `)
}

function initializeEmbeddedSchema(db: DatabaseSync, spec: ResolvedEmbeddedMemorySpec): void {
  runImmediateTransaction(db, () => {
    let storedVersion = 0
    const hasMeta = queryOneRow(db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    if (hasMeta !== undefined) {
      const row = queryOneRow(db, 'SELECT schema_version FROM meta WHERE singleton = 1')
      storedVersion = colNumber(row?.['schema_version'], 0)
      if (storedVersion > EMBEDDED_SCHEMA_VERSION) {
        throw new EmbeddedMemoryError(
          'VALIDATION_FAILED',
          `Embedded memory database schema version ${String(storedVersion)} is newer than supported version ${String(EMBEDDED_SCHEMA_VERSION)}`,
          { storedVersion, supportedVersion: EMBEDDED_SCHEMA_VERSION },
        )
      }
      if (storedVersion === EMBEDDED_SCHEMA_VERSION) {
        return
      }
    }

    const nowIso = new Date().toISOString()
    if (storedVersion < 1) {
      db.exec(SCHEMA_V1_SQL)
      db.prepare(
        `INSERT INTO meta (singleton, schema_version, product, created_at)
         VALUES (1, 1, 'orsus', ?)
         ON CONFLICT (singleton) DO UPDATE SET schema_version = excluded.schema_version`,
      ).run(nowIso)
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (1, 'initial_embedded_schema', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 2) {
      db.exec(SCHEMA_V2_SQL)
      db.prepare('UPDATE meta SET schema_version = 2 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (2, 'layer0_passages_and_trajectories', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 3) {
      db.exec(SCHEMA_V3_SQL)
      const cols = db.prepare('PRAGMA table_info(fact_versions)').all()
      const colNames = new Set(cols.map(c => (typeof c['name'] === 'string' ? c['name'] : '')))
      if (!colNames.has('is_latest')) {
        db.exec('ALTER TABLE fact_versions ADD COLUMN is_latest INTEGER NOT NULL DEFAULT 1;')
      }
      if (!colNames.has('relation_kind')) {
        db.exec('ALTER TABLE fact_versions ADD COLUMN relation_kind TEXT;')
      }
      db.prepare('UPDATE meta SET schema_version = 3 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (3, 'v3_memcells_and_mental_models', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 4) {
      db.exec(SCHEMA_V4_SQL)
      const mcCols = db.prepare('PRAGMA table_info(memcells)').all()
      const mcColNames = new Set(mcCols.map(c => (typeof c['name'] === 'string' ? c['name'] : '')))
      if (!mcColNames.has('superseded_fact_ids_json')) {
        db.exec("ALTER TABLE memcells ADD COLUMN superseded_fact_ids_json TEXT NOT NULL DEFAULT '[]';")
      }
      const factCols = db.prepare('PRAGMA table_info(fact_versions)').all()
      const factColNames = new Set(factCols.map(c => (typeof c['name'] === 'string' ? c['name'] : '')))
      if (!factColNames.has('polarity')) {
        db.exec("ALTER TABLE fact_versions ADD COLUMN polarity TEXT NOT NULL DEFAULT 'neutral';")
      }
      db.prepare('UPDATE meta SET schema_version = 4 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (4, 'v4_temporal_memscenes_and_shield', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 5) {
      db.exec(SCHEMA_V5_SQL)
      db.prepare('UPDATE meta SET schema_version = 5 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (5, 'v7_retain_checkpoints', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 6) {
      db.exec(SCHEMA_V6_SQL)
      const cols = new Set(db.prepare('PRAGMA table_info(retain_checkpoints)').all().map(row => row['name']))
      if (!cols.has('prepared_plan')) db.exec('ALTER TABLE retain_checkpoints ADD COLUMN prepared_plan TEXT')
      if (!cols.has('prepared_scope_epoch')) db.exec('ALTER TABLE retain_checkpoints ADD COLUMN prepared_scope_epoch INTEGER')
      db.prepare('UPDATE meta SET schema_version = 6 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (6, 'v7_retain_plan', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 7) {
      db.exec(SCHEMA_V7_SQL)
      db.prepare('UPDATE meta SET schema_version = 7 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (7, 'fact_controls', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 8) {
      db.exec(SCHEMA_V8_SQL)
      db.prepare('UPDATE meta SET schema_version = 8 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (8, 'fact_recording_pages', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 9) {
      db.exec(SCHEMA_V9_SQL)
      const cols = new Set(db.prepare('PRAGMA table_info(retain_checkpoints)').all().map(row => row['name']))
      if (!cols.has('unresolved_transition_count')) {
        db.exec('ALTER TABLE retain_checkpoints ADD COLUMN unresolved_transition_count INTEGER CHECK (unresolved_transition_count >= 0)')
      }
      if (!cols.has('window_unresolved_transition_count')) {
        db.exec('ALTER TABLE retain_checkpoints ADD COLUMN window_unresolved_transition_count INTEGER CHECK (window_unresolved_transition_count >= 0)')
      }
      db.prepare('UPDATE meta SET schema_version = 9 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (9, 'fact_closure_fences', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 10) {
      db.exec(SCHEMA_V10_SQL)
      db.prepare('UPDATE meta SET schema_version = 10 WHERE singleton = 1').run()
      db.prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
         VALUES (10, 'retain_window_source_receipts', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 11) {
      migrateAngularIndex(db)
      db.prepare('UPDATE meta SET schema_version = 11 WHERE singleton = 1').run()
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at)
         VALUES (11, 'angular_vector_index', ?)`,
      ).run(nowIso)
    }
    if (storedVersion < 12) {
      migrateTrajectorySearchInTx(db)
      db.exec(`CREATE INDEX IF NOT EXISTS fact_versions_normalized_subject_idx
        ON fact_versions (tenant_id, namespace, orsus_subject_key_v1(subject_id), valid_from DESC, fact_id ASC);
        CREATE INDEX IF NOT EXISTS memcells_temporal_effective_start_idx
          ON memcells (tenant_id, namespace, COALESCE(time_start, created_at), memcell_id)
          WHERE retention_status = 'active';`)
      db.prepare('UPDATE meta SET schema_version = 12 WHERE singleton = 1').run()
      db.prepare(`
        INSERT INTO schema_migrations (version, name, applied_at)
        VALUES (12, 'trajectory_search_subject_and_effective_time', ?)
      `).run(nowIso)
    }
    if (storedVersion < 13) {
      const existingColumns = db.prepare('PRAGMA table_info(raw_passages)').all()
      if (!existingColumns.some(column => column['name'] === 'source_atom')) db.exec(SCHEMA_V13_SOURCE_PASSAGES_SQL)
    }
    // The v13 backfill uses the current passage writer whenever a predecessor is upgraded directly.
    if (storedVersion < 16) migrateSourcePassagePostingsInTx(db)
    if (storedVersion < 13) {
      migrateSourcePassagesInTx(db, spec)
      separateSourceAngularPartitionInTx(db)
      db.prepare('UPDATE meta SET schema_version = 13 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (13, ?, ?)').run('source_passages', nowIso)
    }
    if (storedVersion < 14) {
      const columns = db.prepare('PRAGMA table_info(observations)').all()
      if (!columns.some(column => column['name'] === 'canonical_content_sha256')) {
        db.exec('ALTER TABLE observations ADD COLUMN canonical_content_sha256 TEXT')
      }
      db.prepare('UPDATE meta SET schema_version = 14 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (14, ?, ?)').run('literal_observation_text', nowIso)
    }
    if (storedVersion < 15) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS jobs_active_retain_session_idx
          ON jobs (tenant_id, namespace, json_extract(payload_json, '$.session_id'), json_extract(payload_json, '$.target_seq'))
          WHERE job_type = 'segment'
            AND status IN ('pending', 'running', 'retry')
            AND json_extract(payload_json, '$.projection') = 'retain.v8'
      `)
      db.prepare('UPDATE meta SET schema_version = 15 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (15, ?, ?)').run('retain_worker_order', nowIso)
    }
    if (storedVersion < 16) {
      db.prepare('UPDATE meta SET schema_version = 16 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (16, ?, ?)').run('source_passage_scope_postings', nowIso)
    }
    if (storedVersion < 17) {
      db.exec(`CREATE INDEX IF NOT EXISTS fact_evidence_original_source_idx
        ON evidence_edges (tenant_id, namespace, original_source_id, child_id)
        WHERE parent_type = 'observation' AND child_type = 'fact'`)
      db.prepare('UPDATE meta SET schema_version = 17 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (17, ?, ?)')
        .run('fact_support_original_source_lookup', nowIso)
    }
    if (storedVersion < 18) {
      migrateUnifiedClsV9InTx(db)
      db.prepare('UPDATE meta SET schema_version = 18 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (18, ?, ?)')
        .run('unified_cls_v9', nowIso)
    }
    if (storedVersion < 19) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS fact_versions_validity_page_idx
          ON fact_versions (tenant_id, unixepoch(valid_from, 'subsec') DESC, fact_id ASC, namespace);
        CREATE INDEX IF NOT EXISTS fact_versions_predecessor
          ON fact_versions (tenant_id, namespace, supersedes_fact_id)
          WHERE recorded_to IS NULL AND supersedes_fact_id IS NOT NULL;
      `)
      db.prepare('UPDATE meta SET schema_version = 19 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (19, ?, ?)')
        .run('fact_validity_pages_and_successors', nowIso)
    }
    if (storedVersion < 20) {
      db.exec(`CREATE INDEX IF NOT EXISTS fact_versions_literal_page_idx
        ON fact_versions (tenant_id, unixepoch(valid_from, 'subsec') DESC, fact_id ASC, namespace,
          orsus_fact_text_v1(statement, subject_id, predicate, record_json))`)
      db.prepare('UPDATE meta SET schema_version = 20 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (20, ?, ?)')
        .run('fact_literal_search_pages', nowIso)
    }
    if (storedVersion < 21) {
      const synCols = new Set(db.prepare('PRAGMA table_info(v9_syntheses)').all().map(r => (typeof r['name'] === 'string' ? r['name'] : '')))
      if (!synCols.has('trust')) {
        db.exec("ALTER TABLE v9_syntheses ADD COLUMN trust TEXT NOT NULL DEFAULT 'untrusted' CHECK (trust IN ('verified', 'internal', 'untrusted'))")
      }
      db.prepare('UPDATE meta SET schema_version = 21 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (21, ?, ?)')
        .run('v9_syntheses_trust_taint', nowIso)
    }
    if (storedVersion < 22) {
      const v9TombCols = new Set(db.prepare('PRAGMA table_info(v9_tombstones)').all().map(r => (typeof r['name'] === 'string' ? r['name'] : '')))
      if (!v9TombCols.has('target_revision')) {
        db.exec('ALTER TABLE v9_tombstones ADD COLUMN target_revision INTEGER')
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_v9_tombstones_target_rev
        ON v9_tombstones (tenant_id, target_type, target_id, target_revision)`)
      const cpCols = new Set(db.prepare('PRAGMA table_info(retain_checkpoints)').all().map(r => (typeof r['name'] === 'string' ? r['name'] : '')))
      if (!cpCols.has('reservation_owner')) {
        db.exec('ALTER TABLE retain_checkpoints ADD COLUMN reservation_owner TEXT')
      }
      if (!cpCols.has('reservation_expires_at')) {
        db.exec('ALTER TABLE retain_checkpoints ADD COLUMN reservation_expires_at TEXT')
      }
      db.prepare('UPDATE meta SET schema_version = 22 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (22, ?, ?)')
        .run('q03_r3_parity_and_fences', nowIso)
    }
    if (storedVersion < 23) {
      // The passage lookup of a long session could outlast every attempt, so those jobs start over once.
      db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, available_at = ?, leased_until = NULL, lease_owner = NULL,
          last_error = NULL, fence = fence + 1, updated_at = ?
        WHERE job_type = 'segment' AND json_extract(payload_json, '$.projection') = 'retain.v8'
          AND (status IN ('running', 'retry') OR (status = 'dead' AND last_error IN ('lease_expired', 'RETAIN_PROJECTION_FAILED')))`,
      ).run(nowIso, nowIso)
      db.prepare('UPDATE meta SET schema_version = 23 WHERE singleton = 1').run()
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (23, ?, ?)')
        .run('retry_interrupted_retain_jobs', nowIso)
    }
  })
}
