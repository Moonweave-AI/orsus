/** Apply mental model navigation filters inside the authorized ParadeDB search. */

function searchNavigation(match: string): string {
  return `SELECT mm.model_id, pdb.score(mm.doc_id)::real AS bm25_score
    FROM memory.mental_models mm
    WHERE mm.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND mm.retention_status OPERATOR(pg_catalog.===) 'active'
      AND ${match}
      AND mm.namespace = ANY(v_effective_scopes)
      AND (p_kind IS NULL OR mm.model_kind = p_kind)
      AND mm.model_kind <> ALL(p_excluded_kinds)
      AND (NOT p_scene_only OR (mm.model_kind = 'topic' AND mm.model_key LIKE 'topic:scene:%' AND NOT mm.dirty))
      AND (NOT p_exclude_scenes OR mm.model_key NOT LIKE 'topic:scene:%')
      AND (p_recorded IS NULL OR mm.updated_at <= p_recorded)
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones t WHERE t.tenant_id = v_tenant AND (
          (t.target_type = 'mental_model' AND t.target_id = mm.model_id)
          OR (t.target_type = 'memcell' AND t.target_id = ANY(mm.source_memcell_ids))
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = v_tenant AND (
          (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
          OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
          OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
        )
      )
    ORDER BY bm25_score DESC, mm.model_id ASC LIMIT p_limit;`
}

const combinedMatch = '(mm.search_text OPERATOR(pg_catalog.|||) p_text OR mm.search_text_code OPERATOR(pg_catalog.|||) p_code)'

/** Scoped lexical navigation over current mental model documents. */
export const MIGRATION_029_MENTAL_MODEL_NAVIGATION_BM25_SQL = `
CREATE FUNCTION memory.search_mental_model_navigation_bm25(
  p_text text, p_code text, p_scopes text[], p_kind text, p_recorded timestamptz, p_limit integer,
  p_excluded_kinds text[], p_scene_only boolean, p_exclude_scenes boolean
) RETURNS TABLE (model_id text, bm25_score real)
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
    RETURN QUERY ${searchNavigation(combinedMatch)}
  ELSIF v_has_text THEN
    RETURN QUERY ${searchNavigation('mm.search_text OPERATOR(pg_catalog.|||) p_text')}
  ELSE
    RETURN QUERY ${searchNavigation('mm.search_text_code OPERATOR(pg_catalog.|||) p_code')}
  END IF;
END
$search$;
REVOKE ALL ON FUNCTION memory.search_mental_model_navigation_bm25(
  text,text,text[],text,timestamptz,integer,text[],boolean,boolean
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_mental_model_navigation_bm25(
  text,text,text[],text,timestamptz,integer,text[],boolean,boolean
) TO memory_app, memory_readonly;
`
