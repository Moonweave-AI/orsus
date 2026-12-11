/**
 * Monotonic migration 003: Layer 0 lossless raw passages, ParadeDB BM25 indexes,
 * space-isolated pgvector passage embeddings, structured environment/workflow trajectories,
 * Layer 0 tombstone ledger, and least-privilege RLS policies + SECURITY DEFINER BM25 functions.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/migrations/003_layer0_passages_and_trajectories
 */

/**
 * Migration 003 SQL adding `raw_passages`, `passage_embeddings`, `trajectories`,
 * `layer0_tombstones`, ParadeDB BM25 + pgvector HNSW indexes, RLS policies, and
 * fail-closed `SECURITY DEFINER` search functions.
 */
export const MIGRATION_003_LAYER0_SQL = `
CREATE TABLE IF NOT EXISTS memory.raw_passages (
  doc_id                      text PRIMARY KEY,
  tenant_id                   text NOT NULL,
  passage_id                  text NOT NULL,
  namespace                   text NOT NULL,
  observation_id              text NOT NULL,
  session_id                  text NOT NULL,
  sequence                    bigint NOT NULL CHECK (sequence >= 0),
  passage_ordinal             integer NOT NULL CHECK (passage_ordinal >= 0),
  start_code_point            integer NOT NULL CHECK (start_code_point >= 0),
  end_code_point              integer NOT NULL CHECK (end_code_point >= start_code_point),
  char_start                  integer NOT NULL CHECK (char_start >= 0),
  char_end                    integer NOT NULL CHECK (char_end >= char_start),
  speaker_id                  text NOT NULL,
  speaker_role                text NOT NULL,
  source_kind                 text NOT NULL,
  epistemic_role              text NOT NULL,
  event_time                  timestamptz,
  recorded_at                 timestamptz NOT NULL,
  resolved_time_anchors       jsonb NOT NULL DEFAULT '[]'::jsonb,
  text                        text NOT NULL,
  indexed_text                text NOT NULL,
  search_text_code            text NOT NULL DEFAULT '',
  content_hash                text NOT NULL,
  retention_status            text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id          text NOT NULL DEFAULT '',
  embedding_model_fingerprint text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, passage_id),
  UNIQUE (tenant_id, namespace, observation_id, passage_ordinal),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS raw_passages_window_idx
  ON memory.raw_passages (tenant_id, namespace, session_id, sequence, passage_ordinal);

CREATE INDEX IF NOT EXISTS raw_passages_obs_idx
  ON memory.raw_passages (tenant_id, observation_id);

CREATE INDEX IF NOT EXISTS raw_passages_hash_idx
  ON memory.raw_passages (tenant_id, namespace, content_hash);

CREATE INDEX IF NOT EXISTS raw_passages_bm25_idx
  ON memory.raw_passages
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (session_id::pdb.literal),
    (retention_status::pdb.literal),
    (indexed_text::pdb.icu),
    (search_text_code::pdb.source_code),
    event_time,
    recorded_at
  );

CREATE TABLE IF NOT EXISTS memory.passage_embeddings (
  tenant_id          text NOT NULL,
  passage_id         text NOT NULL,
  embedding_space_id text NOT NULL,
  namespace          text NOT NULL,
  observation_id     text NOT NULL,
  model_fingerprint  text NOT NULL,
  dimensions         integer NOT NULL CHECK (dimensions > 0),
  vector_1024        vector(1024),
  halfvec_2048       halfvec(2048),
  vector_raw         vector,
  l2_norm            double precision NOT NULL CHECK (l2_norm > 0),
  vector_sha256      text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, passage_id, embedding_space_id),
  FOREIGN KEY (tenant_id, passage_id)
    REFERENCES memory.raw_passages (tenant_id, passage_id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS passage_embeddings_space_idx
  ON memory.passage_embeddings (tenant_id, embedding_space_id, namespace);

CREATE INDEX IF NOT EXISTS passage_embeddings_obs_idx
  ON memory.passage_embeddings (tenant_id, observation_id);

CREATE INDEX IF NOT EXISTS passage_embeddings_hnsw_1024_idx
  ON memory.passage_embeddings
  USING hnsw (vector_1024 vector_cosine_ops)
  WHERE vector_1024 IS NOT NULL;

CREATE INDEX IF NOT EXISTS passage_embeddings_hnsw_2048_idx
  ON memory.passage_embeddings
  USING hnsw (halfvec_2048 halfvec_cosine_ops)
  WHERE halfvec_2048 IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory.trajectories (
  doc_id                text PRIMARY KEY,
  tenant_id             text NOT NULL,
  trajectory_id         text NOT NULL,
  namespace             text NOT NULL,
  observation_id        text NOT NULL,
  episode_id            text,
  session_id            text NOT NULL,
  sequence              bigint NOT NULL CHECK (sequence >= 0),
  environment_id        text NOT NULL,
  domain                text NOT NULL,
  goal                  text NOT NULL,
  state_before          text NOT NULL,
  action_taken          text NOT NULL,
  state_after           text NOT NULL,
  outcome               text NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'partial', 'unknown')),
  pitfall_or_constraint text,
  preconditions         text[] NOT NULL DEFAULT '{}'::text[],
  source_refs           jsonb NOT NULL DEFAULT '[]'::jsonb,
  content_hash          text NOT NULL,
  search_text           text NOT NULL,
  search_text_code      text NOT NULL DEFAULT '',
  retention_status      text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  event_time            timestamptz,
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, trajectory_id),
  UNIQUE (tenant_id, namespace, content_hash),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS trajectories_env_idx
  ON memory.trajectories (tenant_id, namespace, environment_id, domain, outcome);

CREATE INDEX IF NOT EXISTS trajectories_obs_idx
  ON memory.trajectories (tenant_id, observation_id);

CREATE INDEX IF NOT EXISTS trajectories_bm25_idx
  ON memory.trajectories
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (environment_id::pdb.literal),
    (domain::pdb.literal),
    (outcome::pdb.literal),
    (retention_status::pdb.literal),
    (search_text::pdb.icu),
    (search_text_code::pdb.source_code),
    recorded_at
  );

CREATE TABLE IF NOT EXISTS memory.layer0_tombstones (
  tenant_id             text NOT NULL,
  tombstone_id          text NOT NULL,
  scope_id              text NOT NULL,
  target_type           text NOT NULL CHECK (target_type IN ('passage', 'trajectory')),
  target_id             text NOT NULL,
  deletion_epoch        bigint NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id text NOT NULL,
  reason                text NOT NULL DEFAULT 'deletion_closure',
  deleted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, tombstone_id)
);

CREATE INDEX IF NOT EXISTS layer0_tombstones_target_idx
  ON memory.layer0_tombstones (tenant_id, target_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  memory.raw_passages,
  memory.passage_embeddings,
  memory.trajectories,
  memory.layer0_tombstones
TO memory_app;

GRANT SELECT ON
  memory.raw_passages,
  memory.passage_embeddings,
  memory.trajectories,
  memory.layer0_tombstones
TO memory_readonly;

-- RLS policies: ENABLE without FORCE on ParadeDB-indexed tables (raw_passages, trajectories)
-- matching search_documents so SECURITY DEFINER BM25 functions can invoke ParadeDB's custom scan
-- while direct memory_app queries remain strictly RLS-enforced.
ALTER TABLE memory.raw_passages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.raw_passages;
CREATE POLICY tenant_scope_isolation ON memory.raw_passages
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.trajectories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.trajectories;
CREATE POLICY tenant_scope_isolation ON memory.trajectories
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.passage_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.passage_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.passage_embeddings;
CREATE POLICY tenant_scope_isolation ON memory.passage_embeddings
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.layer0_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.layer0_tombstones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.layer0_tombstones;
CREATE POLICY tenant_scope_isolation ON memory.layer0_tombstones
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id));

CREATE OR REPLACE FUNCTION memory.search_passages_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_session_id text,
  p_recorded_at timestamptz,
  p_top_k integer
)
RETURNS TABLE (
  passage_id text,
  bm25_score real
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = memory, public
AS $$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[];
  v_has_text boolean := COALESCE(btrim(p_text_query), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code_query), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_top_k IS NULL OR p_top_k <= 0 THEN
    RETURN;
  END IF;
  IF NOT v_has_text AND NOT v_has_code THEN
    RETURN;
  END IF;

  IF v_allowed_scopes IS NULL THEN
    v_effective_scopes := p_scope_ids;
  ELSE
    SELECT COALESCE(array_agg(s), '{}'::text[])
    INTO v_effective_scopes
    FROM unnest(p_scope_ids) AS s
    WHERE s = ANY(v_allowed_scopes);
  END IF;

  IF v_effective_scopes IS NULL OR cardinality(v_effective_scopes) = 0 THEN
    RETURN;
  END IF;

  IF v_has_text AND v_has_code THEN
    RETURN QUERY
    SELECT rp.passage_id, pdb.score(rp.doc_id)::real AS bm25_score
    FROM memory.raw_passages rp
    WHERE rp.tenant_id === v_tenant
      AND rp.retention_status === 'active'
      AND (rp.indexed_text ||| p_text_query OR rp.search_text_code ||| p_code_query)
      AND rp.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR rp.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR rp.recorded_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.layer0_tombstones lt
        WHERE lt.tenant_id = v_tenant AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = rp.observation_id)
            OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
          )
      )
    ORDER BY bm25_score DESC, rp.passage_id ASC
    LIMIT p_top_k;
  ELSIF v_has_text THEN
    RETURN QUERY
    SELECT rp.passage_id, pdb.score(rp.doc_id)::real AS bm25_score
    FROM memory.raw_passages rp
    WHERE rp.tenant_id === v_tenant
      AND rp.retention_status === 'active'
      AND rp.indexed_text ||| p_text_query
      AND rp.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR rp.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR rp.recorded_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.layer0_tombstones lt
        WHERE lt.tenant_id = v_tenant AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = rp.observation_id)
            OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
          )
      )
    ORDER BY bm25_score DESC, rp.passage_id ASC
    LIMIT p_top_k;
  ELSE
    RETURN QUERY
    SELECT rp.passage_id, pdb.score(rp.doc_id)::real AS bm25_score
    FROM memory.raw_passages rp
    WHERE rp.tenant_id === v_tenant
      AND rp.retention_status === 'active'
      AND rp.search_text_code ||| p_code_query
      AND rp.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR rp.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR rp.recorded_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.layer0_tombstones lt
        WHERE lt.tenant_id = v_tenant AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = rp.observation_id)
            OR (t.target_type = 'scope' AND t.scope_id = rp.namespace)
          )
      )
    ORDER BY bm25_score DESC, rp.passage_id ASC
    LIMIT p_top_k;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION memory.search_passages_bm25(text, text, text[], text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_passages_bm25(text, text, text[], text, timestamptz, integer) TO memory_app, memory_readonly;

CREATE OR REPLACE FUNCTION memory.search_trajectories_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_environment_id text,
  p_domain text,
  p_outcome text,
  p_recorded_at timestamptz,
  p_top_k integer
)
RETURNS TABLE (
  trajectory_id text,
  bm25_score real
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = memory, public
AS $$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[];
  v_has_text boolean := COALESCE(btrim(p_text_query), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code_query), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_top_k IS NULL OR p_top_k <= 0 THEN
    RETURN;
  END IF;
  IF NOT v_has_text AND NOT v_has_code THEN
    RETURN;
  END IF;

  IF v_allowed_scopes IS NULL THEN
    v_effective_scopes := p_scope_ids;
  ELSE
    SELECT COALESCE(array_agg(s), '{}'::text[])
    INTO v_effective_scopes
    FROM unnest(p_scope_ids) AS s
    WHERE s = ANY(v_allowed_scopes);
  END IF;

  IF v_effective_scopes IS NULL OR cardinality(v_effective_scopes) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT tr.trajectory_id, pdb.score(tr.doc_id)::real AS bm25_score
  FROM memory.trajectories tr
  WHERE tr.tenant_id === v_tenant
    AND tr.retention_status === 'active'
    AND (
      (v_has_text AND tr.search_text ||| p_text_query)
      OR (v_has_code AND tr.search_text_code ||| p_code_query)
    )
    AND tr.namespace = ANY(v_effective_scopes)
    AND (p_environment_id IS NULL OR tr.environment_id = p_environment_id)
    AND (p_domain IS NULL OR tr.domain = p_domain)
    AND (p_outcome IS NULL OR tr.outcome = p_outcome)
    AND (p_recorded_at IS NULL OR tr.recorded_at <= p_recorded_at)
    AND NOT EXISTS (
      SELECT 1 FROM memory.layer0_tombstones lt
      WHERE lt.tenant_id = v_tenant AND lt.target_type = 'trajectory' AND lt.target_id = tr.trajectory_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM memory.tombstones t
      WHERE t.tenant_id = v_tenant
        AND (
          (t.target_type = 'observation' AND t.target_id = tr.observation_id)
          OR (t.target_type = 'scope' AND t.scope_id = tr.namespace)
        )
    )
  ORDER BY bm25_score DESC, tr.trajectory_id ASC
  LIMIT p_top_k;
END;
$$;
REVOKE ALL ON FUNCTION memory.search_trajectories_bm25(text, text, text[], text, text, text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_trajectories_bm25(text, text, text[], text, text, text, timestamptz, integer) TO memory_app, memory_readonly;
`
