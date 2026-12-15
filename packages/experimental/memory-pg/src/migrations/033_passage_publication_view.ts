/** Preserve one passage segmentation per observation in the ordinary Layer 0 read view. */

const matchText = 'p.indexed_text OPERATOR(pg_catalog.|||) p_text_query'
const matchCode = 'p.search_text_code OPERATOR(pg_catalog.|||) p_code_query'

function searchPublishedPassages(match: string): string {
  return `SELECT p.passage_id, pdb.score(p.doc_id)::real AS bm25_score
    FROM memory.raw_passages p
    WHERE p.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND p.retention_status OPERATOR(pg_catalog.===) 'active'
      AND (${match})
      AND p.namespace = ANY(v_scopes)
      AND (p_session_id IS NULL OR p.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR p.recorded_at <= p_recorded_at)
      AND (p_earliest_event IS NULL OR coalesce(p.event_time, p.recorded_at) >= p_earliest_event)
      AND (p_latest_event IS NULL OR coalesce(p.event_time, p.recorded_at) <= p_latest_event)
      AND NOT EXISTS (
        SELECT 1 FROM memory.layer0_tombstones t WHERE t.tenant_id = v_tenant
          AND t.target_type = 'passage' AND t.target_id = p.passage_id
      )
      AND memory.passage_visible_in_publication_view(
        p.tenant_id, p.namespace, p.session_id, p.observation_id, p.source_atom,
        p_recorded_at, p_earliest_event, p_latest_event)
    ORDER BY bm25_score DESC, p.passage_id ASC LIMIT p_top_k;`
}

/** Apply publication precedence through the same eligibility check used by dense and neighbor readers. */
export const MIGRATION_033_PASSAGE_PUBLICATION_VIEW_SQL = `
CREATE FUNCTION memory.passage_visible_in_publication_view(
  p_tenant text, p_scope text, p_session text, p_observation text, p_atom boolean,
  p_recorded timestamptz, p_earliest timestamptz, p_latest timestamptz,
  p_low_seq bigint DEFAULT NULL, p_high_seq bigint DEFAULT NULL
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $visible$
  SELECT p_tenant = memory.current_tenant_id() AND memory.scope_allowed(p_scope)
    AND EXISTS (
      SELECT 1 FROM memory.observations o WHERE o.tenant_id = p_tenant AND o.namespace = p_scope
        AND o.observation_id = p_observation AND o.retention_status IN ('active', 'archived')
        AND (NOT p_atom OR (o.retention_status = 'active' AND o.parent_observation_id IS NULL))
        AND NOT EXISTS (
          SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = p_tenant AND
            ((t.target_type = 'scope' AND t.scope_id = p_scope)
              OR (t.target_type = 'observation' AND t.target_id IN (p_observation, o.metadata->>'original_source_id')))
        )
    )
    AND (NOT p_atom OR NOT EXISTS (
      SELECT 1 FROM memory.raw_passages published
      WHERE published.tenant_id = p_tenant AND published.namespace = p_scope
        AND published.observation_id = p_observation AND published.session_id = p_session
        AND NOT published.source_atom AND published.retention_status = 'active'
        AND (p_low_seq IS NULL OR published.sequence >= p_low_seq)
        AND (p_high_seq IS NULL OR published.sequence <= p_high_seq)
        AND (p_recorded IS NULL OR published.recorded_at <= p_recorded)
        AND (p_earliest IS NULL OR coalesce(published.event_time, published.recorded_at) >= p_earliest)
        AND (p_latest IS NULL OR coalesce(published.event_time, published.recorded_at) <= p_latest)
        AND NOT EXISTS (
          SELECT 1 FROM memory.layer0_tombstones t WHERE t.tenant_id = p_tenant
            AND t.target_type = 'passage' AND t.target_id = published.passage_id
        )
    ))
$visible$;
REVOKE ALL ON FUNCTION memory.passage_visible_in_publication_view(
  text,text,text,text,boolean,timestamptz,timestamptz,timestamptz,bigint,bigint
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.passage_visible_in_publication_view(
  text,text,text,text,boolean,timestamptz,timestamptz,timestamptz,bigint,bigint
) TO memory_app, memory_readonly;

CREATE OR REPLACE FUNCTION memory.search_passages_bm25(
  p_text_query text, p_code_query text, p_scope_ids text[], p_session_id text, p_recorded_at timestamptz,
  p_top_k integer, p_earliest_event timestamptz, p_latest_event timestamptz
) RETURNS TABLE (passage_id text, bm25_score real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET plan_cache_mode = force_custom_plan AS $search$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed text[] := memory.current_scope_set();
  v_scopes text[];
  v_has_text boolean := COALESCE(btrim(p_text_query), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code_query), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_top_k IS NULL OR p_top_k <= 0 OR NOT (v_has_text OR v_has_code) THEN
    RETURN;
  END IF;

  SELECT array_agg(scope) INTO v_scopes FROM unnest(p_scope_ids) AS scope
    WHERE v_allowed IS NULL OR scope = ANY(v_allowed);
  IF v_scopes IS NULL OR cardinality(v_scopes) = 0 THEN
    RETURN;
  END IF;

  IF v_has_text AND v_has_code THEN
    RETURN QUERY ${searchPublishedPassages(matchText + ' OR ' + matchCode)}
  ELSIF v_has_text THEN
    RETURN QUERY ${searchPublishedPassages(matchText)}
  ELSE
    RETURN QUERY ${searchPublishedPassages(matchCode)}
  END IF;
END;
$search$;

CREATE OR REPLACE FUNCTION memory.search_passages_bm25(
  p_text_query text, p_code_query text, p_scope_ids text[], p_session_id text, p_recorded_at timestamptz, p_top_k integer
) RETURNS TABLE (passage_id text, bm25_score real)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $search$
  SELECT * FROM memory.search_passages_bm25(
    p_text_query, p_code_query, p_scope_ids, p_session_id, p_recorded_at, p_top_k, NULL, NULL)
$search$;
`
