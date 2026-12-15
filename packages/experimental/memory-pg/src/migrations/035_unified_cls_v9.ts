/**
 * Monotonic migration 035: OrsusMem V9 Unified CLS schema (`raw_passages` supersession counters,
 * `v9_episodes`, `memory_entity_incidences`, `v9_syntheses`, space-isolated embeddings,
 * ParadeDB BM25 functions, RLS policies, and UAX #29 client discourse span coordination).
 * @module @moonweaveai/orsus-experimental-memory-pg/src/migrations/035_unified_cls_v9
 */

function searchV9Episodes(match: string): string {
  return `SELECT e.episode_id, pdb.score(e.doc_id)::real AS bm25_score
    FROM memory.v9_episodes e
    WHERE e.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND e.retention_status OPERATOR(pg_catalog.===) 'active'
      AND ${match}
      AND e.namespace = ANY(v_effective_scopes)
      AND e.recorded_from <= p_recorded
      AND (e.recorded_to IS NULL OR p_recorded < e.recorded_to)
      AND (p_end_utc IS NULL OR e.valid_from <= p_end_utc)
      AND (p_start_utc IS NULL OR e.valid_to IS NULL OR p_start_utc < e.valid_to)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v9_tombstones vt
        WHERE vt.tenant_id = v_tenant AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant AND t.target_type = 'scope' AND t.scope_id = e.namespace
      )
    ORDER BY bm25_score DESC, e.episode_id ASC LIMIT p_limit;`
}

function searchV9Syntheses(match: string): string {
  return `SELECT s.synthesis_id, s.revision, pdb.score(s.doc_id)::real AS bm25_score
    FROM memory.v9_syntheses s
    WHERE s.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND s.retention_status OPERATOR(pg_catalog.===) 'active'
      AND ${match}
      AND s.is_latest
      AND s.namespace = ANY(v_effective_scopes)
      AND s.recorded_from <= p_recorded
      AND (s.recorded_to IS NULL OR p_recorded < s.recorded_to)
      AND (p_end_utc IS NULL OR s.valid_from <= p_end_utc)
      AND (p_start_utc IS NULL OR s.valid_to IS NULL OR p_start_utc < s.valid_to)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v9_tombstones vt
        WHERE vt.tenant_id = v_tenant AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant AND t.target_type = 'scope' AND t.scope_id = s.namespace
      )
    ORDER BY bm25_score DESC, s.synthesis_id ASC LIMIT p_limit;`
}

/** PostgreSQL migration 035 implementing OrsusMem V9 Unified CLS tables, RLS, and BM25 search. */
export const MIGRATION_035_UNIFIED_CLS_V9_SQL = `
ALTER TABLE memory.raw_passages ADD COLUMN IF NOT EXISTS superseded_at timestamptz NULL;
ALTER TABLE memory.raw_passages ADD COLUMN IF NOT EXISTS superseded_by_fact_id text NULL;
ALTER TABLE memory.raw_passages ADD COLUMN IF NOT EXISTS active_claim_ref_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_raw_passages_bitemporal_v9
  ON memory.raw_passages (tenant_id, namespace, retention_status, recorded_at, superseded_at);

ALTER TABLE memory.fact_versions ADD COLUMN IF NOT EXISTS supersedes_fact_ids text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE memory.fact_versions ADD COLUMN IF NOT EXISTS extends_fact_ids text[] NOT NULL DEFAULT '{}'::text[];

CREATE OR REPLACE FUNCTION memory.materialize_source_passages_after_observation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $on_ingest$
BEGIN
  IF current_setting('app.v9_client_discourse_spans', true) = '1' THEN
    RETURN NULL;
  END IF;
  IF NEW.parent_observation_id IS NULL AND NEW.content IS NOT NULL THEN
    PERFORM memory.materialize_source_passages(
      NEW.tenant_id, NEW.namespace, NEW.observation_id,
      coalesce(nullif(current_setting('app.source_span_max_codepoints', true), '')::bigint, 768)
    );
  END IF;
  RETURN NULL;
END $on_ingest$;

CREATE TABLE IF NOT EXISTS memory.v9_episodes (
  doc_id              text PRIMARY KEY,
  episode_id          text NOT NULL,
  tenant_id           text NOT NULL,
  namespace           text NOT NULL,
  session_id          text NOT NULL,
  seq_start           integer NOT NULL CHECK (seq_start >= 0),
  seq_end             integer NOT NULL CHECK (seq_end >= seq_start),
  valid_from          timestamptz NOT NULL,
  valid_to            timestamptz NULL,
  recorded_from       timestamptz NOT NULL,
  recorded_to         timestamptz NULL,
  narrative_text      text NOT NULL,
  search_text_code    text NOT NULL DEFAULT '',
  support_groups_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  community_key       text NULL,
  retention_status    text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  content_sha256      text NOT NULL,
  UNIQUE (tenant_id, episode_id),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_v9_episodes_eligible
  ON memory.v9_episodes (tenant_id, namespace, retention_status, recorded_from, valid_from, valid_to);

CREATE INDEX IF NOT EXISTS v9_episodes_bm25_idx
  ON memory.v9_episodes
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (retention_status::pdb.literal),
    (narrative_text::pdb.icu),
    (search_text_code::pdb.source_code)
  );

CREATE TABLE IF NOT EXISTS memory.v9_episode_embeddings (
  tenant_id          text NOT NULL,
  episode_id         text NOT NULL,
  embedding_space_id text NOT NULL,
  namespace          text NOT NULL,
  model_fingerprint  text NOT NULL,
  dimensions         integer NOT NULL CHECK (dimensions > 0),
  vector_1024        vector(1024),
  vector_raw         vector,
  l2_norm            double precision NOT NULL CHECK (l2_norm > 0),
  vector_sha256      text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, episode_id, embedding_space_id),
  FOREIGN KEY (tenant_id, episode_id)
    REFERENCES memory.v9_episodes (tenant_id, episode_id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_v9_episode_embeddings_space
  ON memory.v9_episode_embeddings (tenant_id, embedding_space_id, namespace);

CREATE TABLE IF NOT EXISTS memory.memory_entity_incidences (
  tenant_id        text NOT NULL,
  namespace        text NOT NULL,
  entity_norm      text NOT NULL,
  entity_display   text NOT NULL,
  fact_version_id  text NOT NULL,
  fact_id          text NOT NULL,
  revision         integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  relation_label   text NOT NULL,
  endpoint_role    text NOT NULL CHECK (endpoint_role IN ('source', 'target')),
  valid_from       timestamptz NOT NULL,
  valid_to         timestamptz NULL,
  recorded_from    timestamptz NOT NULL,
  recorded_to      timestamptz NULL,
  retention_status text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  PRIMARY KEY (tenant_id, namespace, entity_norm, fact_version_id, relation_label, endpoint_role),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_entity_inc_lookup
  ON memory.memory_entity_incidences (tenant_id, namespace, entity_norm, retention_status, recorded_from, valid_to);

CREATE INDEX IF NOT EXISTS idx_entity_inc_fact
  ON memory.memory_entity_incidences (tenant_id, namespace, fact_version_id);

CREATE INDEX IF NOT EXISTS idx_entity_inc_fact_id
  ON memory.memory_entity_incidences (tenant_id, namespace, fact_id);

CREATE TABLE IF NOT EXISTS memory.v9_syntheses (
  doc_id               text PRIMARY KEY,
  synthesis_id         text NOT NULL,
  tenant_id            text NOT NULL,
  namespace            text NOT NULL,
  community_key        text NOT NULL,
  revision             integer NOT NULL CHECK (revision >= 1),
  is_latest            boolean NOT NULL DEFAULT true,
  valid_from           timestamptz NOT NULL,
  valid_to             timestamptz NULL,
  recorded_from        timestamptz NOT NULL,
  recorded_to          timestamptz NULL,
  covered_log_position bigint NOT NULL DEFAULT 0 CHECK (covered_log_position >= 0),
  summary_text         text NOT NULL,
  search_text_code     text NOT NULL DEFAULT '',
  support_groups_json  jsonb NOT NULL DEFAULT '[]'::jsonb,
  dirty                boolean NOT NULL DEFAULT false,
  retention_status     text NOT NULL DEFAULT 'active'
    CHECK (retention_status IN ('active', 'archived', 'tombstoned', 'purged')),
  UNIQUE (tenant_id, synthesis_id, revision),
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_v9_syntheses_scope
  ON memory.v9_syntheses (tenant_id, namespace, community_key, retention_status, dirty);

CREATE INDEX IF NOT EXISTS v9_syntheses_bm25_idx
  ON memory.v9_syntheses
  USING bm25 (
    doc_id,
    (tenant_id::pdb.literal),
    (namespace::pdb.literal),
    (retention_status::pdb.literal),
    (summary_text::pdb.icu),
    (search_text_code::pdb.source_code)
  );

CREATE TABLE IF NOT EXISTS memory.v9_synthesis_embeddings (
  tenant_id          text NOT NULL,
  synthesis_id       text NOT NULL,
  revision           integer NOT NULL CHECK (revision >= 1),
  embedding_space_id text NOT NULL,
  namespace          text NOT NULL,
  model_fingerprint  text NOT NULL,
  dimensions         integer NOT NULL CHECK (dimensions > 0),
  vector_1024        vector(1024),
  vector_raw         vector,
  l2_norm            double precision NOT NULL CHECK (l2_norm > 0),
  vector_sha256      text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, synthesis_id, revision, embedding_space_id),
  FOREIGN KEY (tenant_id, synthesis_id, revision)
    REFERENCES memory.v9_syntheses (tenant_id, synthesis_id, revision)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, namespace)
    REFERENCES memory.scope_state (tenant_id, scope_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_v9_synthesis_embeddings_space
  ON memory.v9_synthesis_embeddings (tenant_id, embedding_space_id, namespace);

CREATE TABLE IF NOT EXISTS memory.v9_tombstones (
  tenant_id      text NOT NULL,
  tombstone_id   text NOT NULL,
  scope_id       text NOT NULL,
  target_type    text NOT NULL CHECK (target_type IN ('v9_episode', 'v9_synthesis')),
  target_id      text NOT NULL,
  deletion_epoch bigint NOT NULL CHECK (deletion_epoch >= 0),
  deleted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, tombstone_id)
);

CREATE INDEX IF NOT EXISTS idx_v9_tombstones_target
  ON memory.v9_tombstones (tenant_id, target_type, target_id);

-- RLS Policies & Least-Privilege Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON
  memory.v9_episodes,
  memory.v9_episode_embeddings,
  memory.memory_entity_incidences,
  memory.v9_syntheses,
  memory.v9_synthesis_embeddings,
  memory.v9_tombstones
TO memory_app;

GRANT SELECT ON
  memory.v9_episodes,
  memory.v9_episode_embeddings,
  memory.memory_entity_incidences,
  memory.v9_syntheses,
  memory.v9_synthesis_embeddings,
  memory.v9_tombstones
TO memory_readonly;

ALTER TABLE memory.v9_episodes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v9_episodes;
CREATE POLICY tenant_scope_isolation ON memory.v9_episodes
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.v9_episode_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.v9_episode_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v9_episode_embeddings;
CREATE POLICY tenant_scope_isolation ON memory.v9_episode_embeddings
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.memory_entity_incidences ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.memory_entity_incidences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.memory_entity_incidences;
CREATE POLICY tenant_scope_isolation ON memory.memory_entity_incidences
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.v9_syntheses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v9_syntheses;
CREATE POLICY tenant_scope_isolation ON memory.v9_syntheses
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.v9_synthesis_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.v9_synthesis_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v9_synthesis_embeddings;
CREATE POLICY tenant_scope_isolation ON memory.v9_synthesis_embeddings
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

ALTER TABLE memory.v9_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.v9_tombstones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_scope_isolation ON memory.v9_tombstones;
CREATE POLICY tenant_scope_isolation ON memory.v9_tombstones
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id));

CREATE OR REPLACE FUNCTION memory.search_v9_episodes_bm25(
  p_text text, p_code text, p_scopes text[], p_recorded timestamptz,
  p_start_utc timestamptz, p_end_utc timestamptz, p_limit integer
) RETURNS TABLE (episode_id text, bm25_score real)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $search$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[] := p_scopes;
  v_has_text boolean := COALESCE(btrim(p_text), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_limit IS NULL OR p_limit <= 0 OR (NOT v_has_text AND NOT v_has_code) THEN
    RETURN;
  END IF;
  IF v_allowed_scopes IS NOT NULL THEN
    SELECT COALESCE(array_agg(s), '{}'::text[]) INTO v_effective_scopes
    FROM unnest(p_scopes) AS s WHERE s = ANY(v_allowed_scopes);
  END IF;
  IF v_effective_scopes IS NULL OR cardinality(v_effective_scopes) = 0 THEN
    RETURN;
  END IF;
  IF v_has_text AND v_has_code THEN
    RETURN QUERY ${searchV9Episodes('(e.narrative_text OPERATOR(pg_catalog.|||) p_text OR e.search_text_code OPERATOR(pg_catalog.|||) p_code)')}
  ELSIF v_has_text THEN
    RETURN QUERY ${searchV9Episodes('e.narrative_text OPERATOR(pg_catalog.|||) p_text')}
  ELSE
    RETURN QUERY ${searchV9Episodes('e.search_text_code OPERATOR(pg_catalog.|||) p_code')}
  END IF;
END
$search$;

REVOKE ALL ON FUNCTION memory.search_v9_episodes_bm25(
  text, text, text[], timestamptz, timestamptz, timestamptz, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_v9_episodes_bm25(
  text, text, text[], timestamptz, timestamptz, timestamptz, integer
) TO memory_app, memory_readonly;

CREATE OR REPLACE FUNCTION memory.search_v9_syntheses_bm25(
  p_text text, p_code text, p_scopes text[], p_recorded timestamptz,
  p_start_utc timestamptz, p_end_utc timestamptz, p_limit integer
) RETURNS TABLE (synthesis_id text, revision integer, bm25_score real)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $search$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[] := p_scopes;
  v_has_text boolean := COALESCE(btrim(p_text), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_limit IS NULL OR p_limit <= 0 OR (NOT v_has_text AND NOT v_has_code) THEN
    RETURN;
  END IF;
  IF v_allowed_scopes IS NOT NULL THEN
    SELECT COALESCE(array_agg(s), '{}'::text[]) INTO v_effective_scopes
    FROM unnest(p_scopes) AS s WHERE s = ANY(v_allowed_scopes);
  END IF;
  IF v_effective_scopes IS NULL OR cardinality(v_effective_scopes) = 0 THEN
    RETURN;
  END IF;
  IF v_has_text AND v_has_code THEN
    RETURN QUERY ${searchV9Syntheses('(s.summary_text OPERATOR(pg_catalog.|||) p_text OR s.search_text_code OPERATOR(pg_catalog.|||) p_code)')}
  ELSIF v_has_text THEN
    RETURN QUERY ${searchV9Syntheses('s.summary_text OPERATOR(pg_catalog.|||) p_text')}
  ELSE
    RETURN QUERY ${searchV9Syntheses('s.search_text_code OPERATOR(pg_catalog.|||) p_code')}
  END IF;
END
$search$;

REVOKE ALL ON FUNCTION memory.search_v9_syntheses_bm25(
  text, text, text[], timestamptz, timestamptz, timestamptz, integer
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_v9_syntheses_bm25(
  text, text, text[], timestamptz, timestamptz, timestamptz, integer
) TO memory_app, memory_readonly;
`
