/**
 * Monotonic migration 038: Q03 r3 dual-engine parity and fencing schema (`v9_tombstones.target_revision`,
 * revision-scoped `search_v9_syntheses_bm25`, `deletion_receipts` exact closure/cancelled ID arrays,
 * `prune_grouped_fact_assertions_returning`, and `retain_checkpoints` reservation ownership columns).
 * @module @moonweaveai/orsus-experimental-memory-pg/src/migrations/038_q03_r3_parity_and_fences
 */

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
          AND (vt.target_revision IS NULL OR vt.target_revision = s.revision)
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant AND t.target_type = 'scope' AND t.scope_id = s.namespace
      )
    ORDER BY bm25_score DESC, s.synthesis_id ASC LIMIT p_limit;`
}

/** PostgreSQL migration 038 for revision-scoped tombstones, deletion receipts, grouped pruning return, and reservation leases. */
export const MIGRATION_038_Q03_R3_PARITY_AND_FENCES_SQL = `
ALTER TABLE memory.v9_tombstones
  ADD COLUMN IF NOT EXISTS target_revision bigint NULL;

CREATE INDEX IF NOT EXISTS idx_v9_tombstones_target_rev
  ON memory.v9_tombstones (tenant_id, target_type, target_id, target_revision);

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

ALTER TABLE memory.deletion_receipts
  ADD COLUMN IF NOT EXISTS closure_observation_ids text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS closure_episode_ids text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS closure_fact_ids text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS closure_relation_edge_ids text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS cancelled_job_ids text[] NOT NULL DEFAULT '{}'::text[];

CREATE OR REPLACE FUNCTION memory.prune_grouped_fact_assertions_returning(p_tenant text, p_scopes text[])
RETURNS TABLE (fact_id text, revision bigint)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $prune$
  WITH selected AS MATERIALIZED (
    SELECT f.namespace, f.fact_id, f.revision, memory.select_fact_assertion_refs(
      p_tenant, f.namespace, f.source_refs, f.recorded_from
    ) AS refs
    FROM memory.affected_grouped_fact_assertions(p_tenant, p_scopes) hit
    JOIN memory.fact_versions f ON f.tenant_id = p_tenant AND f.namespace = hit.scope_id AND f.fact_id = hit.fact_id
      AND f.revision = hit.revision AND f.retention_status IN ('active','archived')
    WHERE NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = p_tenant
      AND ((t.target_type = 'fact' AND t.target_id = f.fact_id) OR (t.target_type = 'scope' AND t.scope_id = f.namespace)))
  ), amended AS (
    UPDATE memory.fact_versions f SET source_refs = s.refs,
      statement = CASE WHEN s.refs = '[]'::jsonb THEN '[PURGED]' ELSE f.statement END,
      value = CASE WHEN s.refs = '[]'::jsonb THEN 'null'::jsonb ELSE f.value END,
      retention_status = CASE WHEN s.refs = '[]'::jsonb THEN 'purged' ELSE f.retention_status END,
      epistemic_status = CASE WHEN s.refs = '[]'::jsonb THEN 'invalidated' ELSE f.epistemic_status END,
      is_latest = f.is_latest AND s.refs <> '[]'::jsonb,
      recorded_to = CASE WHEN s.refs = '[]'::jsonb
        THEN COALESCE(f.recorded_to, GREATEST(clock_timestamp(), f.recorded_from + interval '1 microsecond')) ELSE f.recorded_to END,
      closure_source_refs = CASE WHEN s.refs = '[]'::jsonb THEN '[]'::jsonb ELSE f.closure_source_refs END,
      closure_dependency_ids = CASE WHEN s.refs = '[]'::jsonb THEN '{}'::text[] ELSE f.closure_dependency_ids END
    FROM selected s WHERE f.tenant_id = p_tenant AND f.namespace = s.namespace
      AND f.fact_id = s.fact_id AND f.revision = s.revision AND f.source_refs IS DISTINCT FROM s.refs
    RETURNING f.namespace, f.fact_id, f.revision, f.source_refs, f.retention_status
  ), redacted AS MATERIALIZED (
    SELECT namespace, fact_id, revision FROM amended WHERE retention_status = 'purged'
  ), objects AS (
    UPDATE memory.memory_object_versions v SET retention_status = 'purged', content_hash = NULL
    FROM redacted r WHERE v.tenant_id = p_tenant AND v.scope_id = r.namespace
      AND v.object_type = 'fact' AND v.object_id = r.fact_id AND v.object_revision = r.revision
  ), docs AS (
    DELETE FROM memory.search_documents d USING redacted r WHERE d.tenant_id = p_tenant AND d.scope_id = r.namespace
      AND d.object_type = 'fact' AND d.object_id = r.fact_id AND d.object_revision = r.revision
  ), vectors AS (
    DELETE FROM memory.embedding_records e USING redacted r WHERE e.tenant_id = p_tenant AND e.namespace = r.namespace
      AND e.object_type = 'fact' AND e.object_id = r.fact_id AND e.object_revision = r.revision
  ), edges AS (
    DELETE FROM memory.evidence_edges e USING amended a WHERE e.tenant_id = p_tenant AND e.scope_id = a.namespace
      AND ((e.child_type = 'fact' AND e.child_id = a.fact_id AND e.child_revision = a.revision
        AND (a.retention_status = 'purged' OR (e.parent_type = 'observation' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(a.source_refs) AS r(ref) WHERE ref->>'observationId' = e.parent_id
        ))))
        OR (a.retention_status = 'purged' AND e.parent_type = 'fact' AND e.parent_id = a.fact_id AND e.parent_revision = a.revision))
  ), kept_edges AS (
    SELECT e.edge_id, (
      SELECT ref FROM jsonb_array_elements(a.source_refs) WITH ORDINALITY AS r(ref, ordinal)
      WHERE ref->>'observationId' = e.parent_id
      ORDER BY (ref->>'passageId' IS NOT DISTINCT FROM e.source_offsets->>'passageId'
        AND ref->>'start' = e.source_offsets->>'start' AND ref->>'end' = e.source_offsets->>'end') DESC NULLS LAST, ordinal
      LIMIT 1
    ) AS ref
    FROM amended a JOIN memory.evidence_edges e ON e.tenant_id = p_tenant AND e.scope_id = a.namespace
      AND e.child_type = 'fact' AND e.child_id = a.fact_id AND e.child_revision = a.revision AND e.parent_type = 'observation'
    WHERE a.retention_status <> 'purged'
  ), adjusted_edges AS (
    UPDATE memory.evidence_edges e SET source_offsets = kept.ref
    FROM kept_edges kept WHERE e.tenant_id = p_tenant AND e.edge_id = kept.edge_id AND kept.ref IS NOT NULL
  ), model_runs AS (
    DELETE FROM memory.model_runs m USING redacted r WHERE m.tenant_id = p_tenant AND m.scope_id = r.namespace
      AND ('F:' || r.fact_id || ':v' || r.revision::text) = ANY(m.input_source_ids)
  )
  SELECT fact_id, revision FROM redacted
$prune$;

REVOKE ALL ON FUNCTION memory.prune_grouped_fact_assertions_returning(text, text[]) FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.prune_grouped_fact_assertions_returning(text, text[]) TO memory_app;

ALTER TABLE memory.retain_checkpoints
  ADD COLUMN IF NOT EXISTS reservation_owner text NULL,
  ADD COLUMN IF NOT EXISTS reservation_expires_at timestamptz NULL;
`
