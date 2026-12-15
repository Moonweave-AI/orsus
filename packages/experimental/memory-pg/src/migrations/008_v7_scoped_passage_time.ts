/** Passage lexical search with event-time and system-time filters applied before the result limit. */

function createPassageSearch(spec: {
  readonly functionName: string
  readonly table: string
  readonly id: string
  readonly lexicalColumn: string
  readonly recordedColumn: string
  readonly firstEvent: string
  readonly lastEvent: string
  readonly tombstoneTable: string
  readonly tombstoneType: string
  readonly observationPredicate: string
}): string {
  const signature = 'text, text, text[], text, timestamptz, integer, timestamptz, timestamptz'
  const select = (lexicalMatch: string): string => `
    RETURN QUERY
    SELECT p.${spec.id}, pdb.score(p.doc_id)::real AS bm25_score
    FROM memory.${spec.table} p
    WHERE p.tenant_id OPERATOR(pg_catalog.===) v_tenant
      AND p.retention_status OPERATOR(pg_catalog.===) 'active'
      AND (${lexicalMatch})
      AND p.namespace = ANY(v_scopes)
      AND (p_session_id IS NULL OR p.session_id = p_session_id)
      AND (p_recorded_at IS NULL OR p.${spec.recordedColumn} <= p_recorded_at)
      AND (p_earliest_event IS NULL OR ${spec.firstEvent} >= p_earliest_event)
      AND (p_latest_event IS NULL OR ${spec.lastEvent} <= p_latest_event)
      AND NOT EXISTS (
        SELECT 1 FROM memory.${spec.tombstoneTable} dt
        WHERE dt.tenant_id = v_tenant AND dt.target_type = '${spec.tombstoneType}' AND dt.target_id = p.${spec.id}
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND ((t.target_type = 'observation' AND ${spec.observationPredicate})
            OR (t.target_type = 'scope' AND t.scope_id = p.namespace))
      )
    ORDER BY bm25_score DESC, p.${spec.id} ASC
    LIMIT p_top_k;`
  const matchText = `p.${spec.lexicalColumn} OPERATOR(pg_catalog.|||) p_text_query`
  const matchCode = 'p.search_text_code OPERATOR(pg_catalog.|||) p_code_query'

  return `
CREATE FUNCTION memory.${spec.functionName}(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_session_id text,
  p_recorded_at timestamptz,
  p_top_k integer,
  p_earliest_event timestamptz,
  p_latest_event timestamptz
)
RETURNS TABLE (${spec.id} text, bm25_score real)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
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

  SELECT array_agg(s)
  INTO v_scopes
  FROM unnest(p_scope_ids) AS s
  WHERE v_allowed IS NULL OR s = ANY(v_allowed);

  IF v_scopes IS NULL OR cardinality(v_scopes) = 0 THEN
    RETURN;
  END IF;

  IF v_has_text AND v_has_code THEN
    ${select(`${matchText} OR ${matchCode}`)}
  ELSIF v_has_text THEN
    ${select(matchText)}
  ELSE
    ${select(matchCode)}
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION memory.${spec.functionName}(${signature}) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.${spec.functionName}(${signature}) TO memory_app, memory_readonly;
`
}

/** Adds bounded overloads while preserving the existing six-argument search functions. */
export const MIGRATION_008_SQL = createPassageSearch({
  functionName: 'search_memcells_bm25',
  table: 'memcells',
  id: 'memcell_id',
  lexicalColumn: 'text',
  recordedColumn: 'created_at',
  firstEvent: 'COALESCE(p.time_start, p.created_at)',
  lastEvent: 'COALESCE(p.time_end, p.time_start, p.created_at)',
  tombstoneTable: 'v3_tombstones',
  tombstoneType: 'memcell',
  observationPredicate: 't.target_id = ANY(p.observation_ids)',
}) + createPassageSearch({
  functionName: 'search_passages_bm25',
  table: 'raw_passages',
  id: 'passage_id',
  lexicalColumn: 'indexed_text',
  recordedColumn: 'recorded_at',
  firstEvent: 'COALESCE(p.event_time, p.recorded_at)',
  lastEvent: 'COALESCE(p.event_time, p.recorded_at)',
  tombstoneTable: 'layer0_tombstones',
  tombstoneType: 'passage',
  observationPredicate: 't.target_id = p.observation_id',
})
