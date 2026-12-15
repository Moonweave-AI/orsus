/** Use bounded ParadeDB matches for authorized canonical source passages. */

function searchSourcePassages(match: string): string {
  return `SELECT rp.passage_id, pdb.score(rp.doc_id)::real AS bm25_score
    FROM memory.raw_passages rp
    WHERE rp.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND rp.retention_status OPERATOR(pg_catalog.===) 'active'
      AND ${match}
      AND rp.source_atom AND rp.namespace = ANY(v_effective_scopes)
      AND (p_session IS NULL OR rp.session_id = p_session)
      AND (p_recorded IS NULL OR rp.recorded_at <= p_recorded)
      AND (p_earliest IS NULL OR coalesce(rp.event_time, rp.recorded_at) >= p_earliest)
      AND (p_latest IS NULL OR coalesce(rp.event_time, rp.recorded_at) <= p_latest)
      AND EXISTS (
        SELECT 1 FROM memory.observations o
        WHERE o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace AND o.observation_id = rp.observation_id
          AND o.retention_status = 'active' AND o.parent_observation_id IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM memory.tombstones t
            WHERE t.tenant_id = v_tenant AND t.target_type = 'observation'
              AND t.target_id IN (o.observation_id, o.metadata->>'original_source_id')
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.layer0_tombstones t
        WHERE t.tenant_id = v_tenant AND t.target_type = 'passage' AND t.target_id = rp.passage_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant AND t.target_type = 'scope' AND t.scope_id = rp.namespace
      )
    ORDER BY bm25_score DESC, rp.passage_id ASC LIMIT p_limit;`
}

/** PostgreSQL migration 030. Choose a ParadeDB operator branch before planning the scored search. */
export const MIGRATION_030_SOURCE_PASSAGE_BM25_SQL = `
CREATE OR REPLACE FUNCTION memory.search_source_passages_bm25(
  p_text text, p_code text, p_scopes text[], p_session text, p_recorded timestamptz,
  p_limit integer, p_earliest timestamptz, p_latest timestamptz
) RETURNS TABLE (passage_id text, bm25_score real)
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
    RETURN QUERY ${searchSourcePassages('(rp.indexed_text OPERATOR(pg_catalog.|||) p_text OR rp.search_text_code OPERATOR(pg_catalog.|||) p_code)')}
  ELSIF v_has_text THEN
    RETURN QUERY ${searchSourcePassages('rp.indexed_text OPERATOR(pg_catalog.|||) p_text')}
  ELSE
    RETURN QUERY ${searchSourcePassages('rp.search_text_code OPERATOR(pg_catalog.|||) p_code')}
  END IF;
END
$search$;
REVOKE ALL ON FUNCTION memory.search_source_passages_bm25(
  text,text,text[],text,timestamptz,integer,timestamptz,timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_source_passages_bm25(
  text,text,text[],text,timestamptz,integer,timestamptz,timestamptz
) TO memory_app, memory_readonly;
`
