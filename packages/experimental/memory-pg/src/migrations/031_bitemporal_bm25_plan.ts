/** Retain exact revision eligibility in the scored ParadeDB query. */

function bitemporalLexicalQuery(match: string): string {
  return `SELECT sd.object_type, sd.object_id, sd.object_revision, sd.chunk_index, sd.scope_id, pdb.score(sd.doc_id)::real AS bm25_score
    FROM memory.search_documents sd
    WHERE sd.tenant_id OPERATOR(pg_catalog.===) v_tenant AND sd.status OPERATOR(pg_catalog.===) 'active'
      AND (${match}) AND sd.scope_id = ANY(v_effective_scopes)
      AND (p_active_only IS NULL OR sd.object_type = 'fact')
      AND (p_object_types IS NULL OR cardinality(p_object_types) = 0 OR sd.object_type = ANY(p_object_types))
      AND (p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 OR sd.entity_ids && p_entity_ids)
      AND memory.bitemporal_search_document_is_live(
        v_tenant, sd.scope_id, sd.object_type, sd.object_id, sd.object_revision,
        sd.valid_from, sd.valid_to, sd.recorded_from, sd.recorded_to,
        p_valid_at, p_recorded_at, p_active_only, p_valid_from, p_valid_to
      )
    ORDER BY bm25_score DESC, sd.object_id ASC, sd.object_revision DESC, sd.chunk_index ASC
    LIMIT p_top_k;`
}

const textMatch = 'sd.search_text OPERATOR(pg_catalog.|||) p_text_query OR sd.title OPERATOR(pg_catalog.|||) p_text_query'
const codeMatch = 'sd.search_text_code OPERATOR(pg_catalog.|||) p_code_query'

/** PostgreSQL migration 031. Keep revision admission as a row filter in the scored scan. */
export const MIGRATION_031_BITEMPORAL_BM25_PLAN_SQL = `
CREATE FUNCTION memory.bitemporal_search_document_is_live(
  p_tenant text, p_scope text, p_kind text, p_id text, p_revision bigint,
  p_doc_valid_from timestamptz, p_doc_valid_to timestamptz, p_doc_recorded_from timestamptz, p_doc_recorded_to timestamptz,
  p_valid_at timestamptz, p_recorded_at timestamptz, p_active_only boolean,
  p_valid_from timestamptz, p_valid_to timestamptz
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $eligible$
  SELECT CASE WHEN p_kind = 'fact' THEN memory.retain_fact_candidate_is_live(
    p_tenant, p_scope, p_id, p_revision, p_valid_at, p_recorded_at, COALESCE(p_active_only, false), p_valid_from, p_valid_to
  ) ELSE p_active_only IS NULL
    AND (p_valid_at IS NULL OR ((p_doc_valid_from IS NULL OR p_doc_valid_from <= p_valid_at)
      AND (p_doc_valid_to IS NULL OR p_valid_at < p_doc_valid_to)))
    AND ((p_recorded_at IS NULL AND p_doc_recorded_to IS NULL)
      OR (p_doc_recorded_from <= p_recorded_at AND (p_doc_recorded_to IS NULL OR p_recorded_at < p_doc_recorded_to)))
    AND NOT EXISTS (
      SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = p_tenant
        AND ((t.target_type = p_kind AND t.target_id = p_id) OR (t.target_type = 'scope' AND t.scope_id = p_scope))
    )
  END;
$eligible$;
REVOKE ALL ON FUNCTION memory.bitemporal_search_document_is_live(
  text,text,text,text,bigint,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,boolean,timestamptz,timestamptz
) FROM PUBLIC;

CREATE OR REPLACE FUNCTION memory.search_bitemporal_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_entity_ids text[],
  p_valid_at timestamptz,
  p_recorded_at timestamptz,
  p_top_k integer,
  p_active_only boolean,
  p_valid_from timestamptz,
  p_valid_to timestamptz,
  p_object_types text[]
)
RETURNS TABLE (
  object_type text,
  object_id text,
  object_revision bigint,
  chunk_index integer,
  scope_id text,
  bm25_score real
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[];
  v_has_text boolean := COALESCE(btrim(p_text_query), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code_query), '') <> '';
BEGIN
  IF v_tenant IS NULL OR p_top_k IS NULL OR p_top_k <= 0 OR NOT (v_has_text OR v_has_code) THEN
    RETURN;
  END IF;
  SELECT ARRAY(SELECT s FROM unnest(p_scope_ids) s WHERE v_allowed_scopes IS NULL OR s = ANY(v_allowed_scopes))
  INTO v_effective_scopes;
  IF cardinality(v_effective_scopes) = 0 THEN
    RETURN;
  END IF;

  IF v_has_text AND v_has_code THEN
    RETURN QUERY ${bitemporalLexicalQuery(`${textMatch} OR ${codeMatch}`)}
  ELSIF v_has_text THEN
    RETURN QUERY ${bitemporalLexicalQuery(textMatch)}
  ELSE
    RETURN QUERY ${bitemporalLexicalQuery(codeMatch)}
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION memory.search_bitemporal_bm25(
  text, text, text[], text[], timestamptz, timestamptz, integer, boolean, timestamptz, timestamptz, text[]
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_bitemporal_bm25(
  text, text, text[], text[], timestamptz, timestamptz, integer, boolean, timestamptz, timestamptz, text[]
)
  TO memory_app, memory_readonly;
`
