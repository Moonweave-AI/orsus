/**
 * Monotonic migration 004: v3 MemCells (coherent multi-turn dialogue windows),
 * consolidated Mental Models (evolving reflection pages), ParadeDB BM25 + pgvector HNSW
 * indexes, `v3_tombstones`, `fact_versions.is_latest` / `relation_kind` columns,
 * Graphiti edge relation types (`updates`/`extends`/`derives`), least-privilege RLS policies,
 * and fail-closed `SECURITY DEFINER` BM25 search functions.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/migrations/004_memcells_and_mental_models
 */

/**
 * Migration 004 SQL adding `memcells`, `memcell_embeddings`, `mental_models`,
 * `mental_model_embeddings`, `v3_tombstones`, bitemporal current-state columns on
 * `fact_versions`, extended graph relation types, RLS policies, and fail-closed
 * `SECURITY DEFINER` BM25 search functions.
 */
export const MIGRATION_004_V3_SQL = `
ALTER TABLE memory.fact_versions
  ADD COLUMN IF NOT EXISTS is_latest boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS relation_kind text,
  ADD COLUMN IF NOT EXISTS source_memcell_id text,
  ADD COLUMN IF NOT EXISTS memory_kind text;

UPDATE memory.fact_versions
SET is_latest = false
WHERE recorded_to IS NOT NULL
   OR valid_to IS NOT NULL
   OR epistemic_status IN ('superseded', 'invalidated');

CREATE INDEX IF NOT EXISTS fact_versions_active_latest_idx
  ON memory.fact_versions (tenant_id, namespace, is_latest, recorded_to, valid_to)
  WHERE retention_status = 'active';

ALTER TABLE memory.relation_edges
  DROP CONSTRAINT IF EXISTS relation_edges_relation_type_check;
ALTER TABLE memory.relation_edges
  ADD CONSTRAINT relation_edges_relation_type_check CHECK (
    relation_type IN (
      'mentions', 'supports', 'contradicts', 'supersedes',
      'updates', 'extends', 'derives', 'derived_from', 'same_source', 'related_to'
    )
  );

CREATE TABLE IF NOT EXISTS memory.memcells (
  doc_id                      text PRIMARY KEY,
  tenant_id                   text NOT NULL,
  memcell_id                  text NOT NULL,
  namespace                   text NOT NULL,
  session_id                  text NOT NULL,
  seq_start                   bigint NOT NULL CHECK (seq_start >= 0),
  seq_end                     bigint NOT NULL CHECK (seq_end >= seq_start),
  observation_ids             text[] NOT NULL DEFAULT '{}'::text[],
  source_event_ids            text[] NOT NULL DEFAULT '{}'::text[],
  time_start                  timestamptz,
  time_end                    timestamptz,
  text                        text NOT NULL,
  search_text_code            text NOT NULL DEFAULT '',
  content_hash                text NOT NULL,
  retention_status            text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id          text NOT NULL DEFAULT '',
  embedding_model_fingerprint text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, memcell_id),
  UNIQUE (tenant_id, namespace, content_hash),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS memcells_session_idx
  ON memory.memcells (tenant_id, namespace, session_id, seq_start, seq_end);

CREATE INDEX IF NOT EXISTS memcells_obs_gin_idx
  ON memory.memcells USING gin (observation_ids);

CREATE INDEX IF NOT EXISTS memcells_bm25_idx
  ON memory.memcells
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (session_id::pdb.literal),
    (retention_status::pdb.literal),
    (text::pdb.icu),
    (search_text_code::pdb.source_code),
    time_start,
    time_end,
    created_at
  );

CREATE TABLE IF NOT EXISTS memory.memcell_embeddings (
  tenant_id          text NOT NULL,
  memcell_id         text NOT NULL,
  embedding_space_id text NOT NULL,
  namespace          text NOT NULL,
  model_fingerprint  text NOT NULL,
  dimensions         integer NOT NULL CHECK (dimensions > 0),
  vector_1024        vector(1024),
  halfvec_2048       halfvec(2048),
  vector_raw         vector,
  l2_norm            double precision NOT NULL CHECK (l2_norm > 0),
  vector_sha256      text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, memcell_id, embedding_space_id),
  FOREIGN KEY (tenant_id, memcell_id)
    REFERENCES memory.memcells (tenant_id, memcell_id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS memcell_embeddings_space_idx
  ON memory.memcell_embeddings (tenant_id, embedding_space_id, namespace);

CREATE INDEX IF NOT EXISTS memcell_embeddings_vec1024_hnsw
  ON memory.memcell_embeddings
  USING hnsw (vector_1024 vector_cosine_ops)
  WHERE vector_1024 IS NOT NULL;

CREATE INDEX IF NOT EXISTS memcell_embeddings_hv2048_hnsw
  ON memory.memcell_embeddings
  USING hnsw (halfvec_2048 halfvec_cosine_ops)
  WHERE halfvec_2048 IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory.mental_models (
  doc_id                 text PRIMARY KEY,
  tenant_id              text NOT NULL,
  model_id               text NOT NULL,
  namespace              text NOT NULL,
  model_key              text NOT NULL,
  model_kind             text NOT NULL CHECK (model_kind IN ('profile', 'entity', 'topic')),
  title                  text NOT NULL,
  content                text NOT NULL,
  search_text            text NOT NULL DEFAULT '',
  search_text_code       text NOT NULL DEFAULT '',
  source_fact_ids        text[] NOT NULL DEFAULT '{}'::text[],
  source_memcell_ids     text[] NOT NULL DEFAULT '{}'::text[],
  source_observation_ids text[] NOT NULL DEFAULT '{}'::text[],
  version                integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  dirty                  boolean NOT NULL DEFAULT false,
  content_hash           text NOT NULL,
  retention_status       text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  embedding_space_id     text NOT NULL DEFAULT '',
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, model_id),
  UNIQUE (tenant_id, namespace, model_key),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS mental_models_kind_idx
  ON memory.mental_models (tenant_id, namespace, model_kind, dirty, updated_at DESC);

CREATE INDEX IF NOT EXISTS mental_models_facts_gin_idx
  ON memory.mental_models USING gin (source_fact_ids);

CREATE INDEX IF NOT EXISTS mental_models_memcells_gin_idx
  ON memory.mental_models USING gin (source_memcell_ids);

CREATE INDEX IF NOT EXISTS mental_models_obs_gin_idx
  ON memory.mental_models USING gin (source_observation_ids);

CREATE INDEX IF NOT EXISTS mental_models_bm25_idx
  ON memory.mental_models
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (model_kind::pdb.literal),
    (retention_status::pdb.literal),
    (search_text::pdb.icu),
    (search_text_code::pdb.source_code),
    updated_at
  );

CREATE TABLE IF NOT EXISTS memory.mental_model_embeddings (
  tenant_id          text NOT NULL,
  model_id           text NOT NULL,
  embedding_space_id text NOT NULL,
  namespace          text NOT NULL,
  dimensions         integer NOT NULL CHECK (dimensions > 0),
  vector_1024        vector(1024),
  halfvec_2048       halfvec(2048),
  vector_raw         vector,
  l2_norm            double precision NOT NULL CHECK (l2_norm > 0),
  vector_sha256      text NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, model_id, embedding_space_id),
  FOREIGN KEY (tenant_id, model_id)
    REFERENCES memory.mental_models (tenant_id, model_id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS mental_model_embeddings_space_idx
  ON memory.mental_model_embeddings (tenant_id, embedding_space_id, namespace);

CREATE INDEX IF NOT EXISTS mental_model_embeddings_vec1024_hnsw
  ON memory.mental_model_embeddings
  USING hnsw (vector_1024 vector_cosine_ops)
  WHERE vector_1024 IS NOT NULL;

CREATE INDEX IF NOT EXISTS mental_model_embeddings_hv2048_hnsw
  ON memory.mental_model_embeddings
  USING hnsw (halfvec_2048 halfvec_cosine_ops)
  WHERE halfvec_2048 IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory.v3_tombstones (
  tenant_id             text NOT NULL,
  tombstone_id          text NOT NULL,
  scope_id              text NOT NULL,
  target_type           text NOT NULL CHECK (target_type IN ('memcell', 'mental_model')),
  target_id             text NOT NULL,
  deletion_epoch        bigint NOT NULL CHECK (deletion_epoch >= 1),
  authorized_request_id text NOT NULL,
  reason                text NOT NULL DEFAULT 'user_erasure',
  deleted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, tombstone_id),
  FOREIGN KEY (tenant_id, scope_id)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS v3_tombstones_target_idx
  ON memory.v3_tombstones (tenant_id, target_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  memory.memcells,
  memory.memcell_embeddings,
  memory.mental_models,
  memory.mental_model_embeddings,
  memory.v3_tombstones
TO memory_app;

GRANT SELECT ON
  memory.memcells,
  memory.memcell_embeddings,
  memory.mental_models,
  memory.mental_model_embeddings,
  memory.v3_tombstones
TO memory_readonly;

-- RLS policies: ENABLE without FORCE on ParadeDB-indexed tables (memcells, mental_models)
-- so SECURITY DEFINER BM25 functions can use ParadeDB custom scans while direct memory_app
-- queries stay strictly RLS-enforced.
ALTER TABLE memory.memcells ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.memcells;
CREATE POLICY tenant_scope_isolation ON memory.memcells
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.mental_models ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.mental_models;
CREATE POLICY tenant_scope_isolation ON memory.mental_models
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.memcell_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.memcell_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.memcell_embeddings;
CREATE POLICY tenant_scope_isolation ON memory.memcell_embeddings
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.mental_model_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.mental_model_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.mental_model_embeddings;
CREATE POLICY tenant_scope_isolation ON memory.mental_model_embeddings
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.v3_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.v3_tombstones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v3_tombstones;
CREATE POLICY tenant_scope_isolation ON memory.v3_tombstones
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id));

CREATE OR REPLACE FUNCTION memory.search_memcells_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_session_id text,
  p_recorded_at timestamptz,
  p_top_k integer
)
RETURNS TABLE (
  memcell_id text,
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
    SELECT mc.memcell_id, pdb.score(mc.doc_id)::real AS bm25_score
    FROM memory.memcells mc
    WHERE mc.tenant_id === v_tenant
      AND mc.retention_status === 'active'
      AND (mc.text ||| p_text_query OR mc.search_text_code ||| p_code_query)
      AND mc.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR mc.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR mc.created_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
          )
      )
    ORDER BY bm25_score DESC, mc.memcell_id ASC
    LIMIT p_top_k;
  ELSIF v_has_text THEN
    RETURN QUERY
    SELECT mc.memcell_id, pdb.score(mc.doc_id)::real AS bm25_score
    FROM memory.memcells mc
    WHERE mc.tenant_id === v_tenant
      AND mc.retention_status === 'active'
      AND mc.text ||| p_text_query
      AND mc.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR mc.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR mc.created_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
          )
      )
    ORDER BY bm25_score DESC, mc.memcell_id ASC
    LIMIT p_top_k;
  ELSE
    RETURN QUERY
    SELECT mc.memcell_id, pdb.score(mc.doc_id)::real AS bm25_score
    FROM memory.memcells mc
    WHERE mc.tenant_id === v_tenant
      AND mc.retention_status === 'active'
      AND mc.search_text_code ||| p_code_query
      AND mc.namespace = ANY(v_effective_scopes)
      AND (p_session_id IS NULL OR mc.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR mc.created_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
          )
      )
    ORDER BY bm25_score DESC, mc.memcell_id ASC
    LIMIT p_top_k;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION memory.search_mental_models_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_model_kind text,
  p_recorded_at timestamptz,
  p_top_k integer
)
RETURNS TABLE (
  model_id text,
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
    SELECT mm.model_id, pdb.score(mm.doc_id)::real AS bm25_score
    FROM memory.mental_models mm
    WHERE mm.tenant_id === v_tenant
      AND mm.retention_status === 'active'
      AND (mm.search_text ||| p_text_query OR mm.search_text_code ||| p_code_query)
      AND mm.namespace = ANY(v_effective_scopes)
      AND (p_model_kind IS NULL OR mm.model_kind = p_model_kind)
      AND (p_recorded_at IS NULL OR mm.updated_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant
          AND (
            (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
            OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
            OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
          )
      )
    ORDER BY bm25_score DESC, mm.model_id ASC
    LIMIT p_top_k;
  ELSIF v_has_text THEN
    RETURN QUERY
    SELECT mm.model_id, pdb.score(mm.doc_id)::real AS bm25_score
    FROM memory.mental_models mm
    WHERE mm.tenant_id === v_tenant
      AND mm.retention_status === 'active'
      AND mm.search_text ||| p_text_query
      AND mm.namespace = ANY(v_effective_scopes)
      AND (p_model_kind IS NULL OR mm.model_kind = p_model_kind)
      AND (p_recorded_at IS NULL OR mm.updated_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant
          AND (
            (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
            OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
            OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
          )
      )
    ORDER BY bm25_score DESC, mm.model_id ASC
    LIMIT p_top_k;
  ELSE
    RETURN QUERY
    SELECT mm.model_id, pdb.score(mm.doc_id)::real AS bm25_score
    FROM memory.mental_models mm
    WHERE mm.tenant_id === v_tenant
      AND mm.retention_status === 'active'
      AND mm.search_text_code ||| p_code_query
      AND mm.namespace = ANY(v_effective_scopes)
      AND (p_model_kind IS NULL OR mm.model_kind = p_model_kind)
      AND (p_recorded_at IS NULL OR mm.updated_at <= p_recorded_at)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones vt
        WHERE vt.tenant_id = v_tenant
          AND (
            (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
            OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
            OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
            OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
          )
      )
    ORDER BY bm25_score DESC, mm.model_id ASC
    LIMIT p_top_k;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION memory.search_memcells_bm25(text, text, text[], text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_memcells_bm25(text, text, text[], text, timestamptz, integer) TO memory_app, memory_readonly;

REVOKE ALL ON FUNCTION memory.search_mental_models_bm25(text, text, text[], text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_mental_models_bm25(text, text, text[], text, timestamptz, integer) TO memory_app, memory_readonly;
`
