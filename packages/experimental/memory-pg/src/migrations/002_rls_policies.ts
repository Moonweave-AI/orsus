/** Row-Level Security (RLS) enforcement migration for all tenant-scoped tables. */

interface RlsTableSpec {
  readonly table: string
  readonly scopeColumn: 'scope_id' | 'namespace' | null
}

const RLS_TABLES: readonly RlsTableSpec[] = [
  { table: 'scope_state', scopeColumn: 'scope_id' },
  { table: 'namespace_log_counters', scopeColumn: 'scope_id' },
  { table: 'memory_object_versions', scopeColumn: 'scope_id' },
  { table: 'observations', scopeColumn: 'namespace' },
  { table: 'session_state', scopeColumn: 'namespace' },
  { table: 'working_state', scopeColumn: 'namespace' },
  { table: 'episode_spans', scopeColumn: 'namespace' },
  { table: 'episodes', scopeColumn: 'namespace' },
  { table: 'fact_versions', scopeColumn: 'namespace' },
  { table: 'procedure_versions', scopeColumn: 'namespace' },
  { table: 'evidence_edges', scopeColumn: 'scope_id' },
  { table: 'entity_aliases', scopeColumn: 'namespace' },
  { table: 'relation_edges', scopeColumn: 'namespace' },
  { table: 'embedding_spaces', scopeColumn: null },
  { table: 'embedding_records', scopeColumn: 'namespace' },
  { table: 'search_documents', scopeColumn: 'scope_id' },
  { table: 'namespace_change_log', scopeColumn: 'scope_id' },
  { table: 'projection_offsets', scopeColumn: 'scope_id' },
  { table: 'projection_log_status', scopeColumn: 'scope_id' },
  { table: 'jobs', scopeColumn: 'scope_id' },
  { table: 'outbox', scopeColumn: 'scope_id' },
  { table: 'tombstones', scopeColumn: 'scope_id' },
  { table: 'deletion_receipts', scopeColumn: null },
  { table: 'model_runs', scopeColumn: null },
  { table: 'retrieval_runs', scopeColumn: null },
  { table: 'memory_exposures', scopeColumn: 'scope_id' },
  { table: 'feedback_events', scopeColumn: 'scope_id' },
  { table: 'review_history', scopeColumn: 'scope_id' },
  { table: 'memory_utility', scopeColumn: 'scope_id' },
  { table: 'consolidation_completions', scopeColumn: 'scope_id' },
  { table: 'write_policies', scopeColumn: 'scope_id' },
  { table: 'audit_log', scopeColumn: null },
]

function buildRlsMigrationSql(): string {
  const statements: string[] = [
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA memory TO memory_app;',
    'GRANT SELECT ON ALL TABLES IN SCHEMA memory TO memory_readonly;',
    'REVOKE INSERT, UPDATE, DELETE ON memory.schema_migrations FROM memory_app;',
  ]

  for (const { table, scopeColumn } of RLS_TABLES) {
    const predicate = scopeColumn === null
      ? 'tenant_id = memory.current_tenant_id()'
      : `tenant_id = memory.current_tenant_id() AND memory.scope_allowed(${scopeColumn})`
    // Keep ENABLE ROW LEVEL SECURITY on search_documents so non-owner memory_app is always
    // bound by RLS on direct access, while omitting FORCE only on search_documents so the
    // locked-down SECURITY DEFINER memory.search_bm25() function can invoke ParadeDB's BM25
    // custom scan planner (PostgreSQL security_barrier otherwise blocks non-leakproof BM25 scans).
    statements.push(`ALTER TABLE memory.${table} ENABLE ROW LEVEL SECURITY;`)
    if (table !== 'search_documents') {
      statements.push(`ALTER TABLE memory.${table} FORCE ROW LEVEL SECURITY;`)
    }
    statements.push(
      `DROP POLICY IF EXISTS tenant_scope_isolation ON memory.${table};`,
      `CREATE POLICY tenant_scope_isolation ON memory.${table} USING (${predicate}) WITH CHECK (${predicate});`,
    )
  }

  statements.push(`
CREATE OR REPLACE FUNCTION memory.search_bm25(
  p_text_query text,
  p_code_query text,
  p_scope_ids text[],
  p_object_types text[],
  p_entity_ids text[],
  p_valid_at timestamptz,
  p_recorded_at timestamptz,
  p_top_k integer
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
SET search_path = memory, public
AS $$
DECLARE
  v_tenant text := memory.current_tenant_id();
  v_allowed_scopes text[] := memory.current_scope_set();
  v_effective_scopes text[];
  v_has_text boolean := COALESCE(btrim(p_text_query), '') <> '';
  v_has_code boolean := COALESCE(btrim(p_code_query), '') <> '';
BEGIN
  -- Fail closed when transaction-local RLS tenant context is unset.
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
    SELECT sd.object_type, sd.object_id, sd.object_revision, sd.chunk_index, sd.scope_id,
           pdb.score(sd.doc_id)::real AS bm25_score
    FROM memory.search_documents sd
    WHERE sd.tenant_id === v_tenant
      AND sd.status === 'active'
      AND (sd.search_text ||| p_text_query OR sd.title ||| p_text_query OR sd.search_text_code ||| p_code_query)
      AND sd.scope_id = ANY(v_effective_scopes)
      AND (p_object_types IS NULL OR cardinality(p_object_types) = 0 OR sd.object_type = ANY(p_object_types))
      AND (p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 OR sd.entity_ids && p_entity_ids)
      AND (p_valid_at IS NULL OR ((sd.valid_from IS NULL OR sd.valid_from <= p_valid_at) AND (sd.valid_to IS NULL OR p_valid_at < sd.valid_to)))
      AND (
        (p_recorded_at IS NULL AND sd.recorded_to IS NULL)
        OR (p_recorded_at IS NOT NULL AND sd.recorded_from <= p_recorded_at AND (sd.recorded_to IS NULL OR p_recorded_at < sd.recorded_to))
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = sd.object_type AND t.target_id = sd.object_id)
            OR (t.target_type = 'scope' AND t.scope_id = sd.scope_id)
          )
      )
    ORDER BY bm25_score DESC, sd.object_id ASC, sd.object_revision DESC, sd.chunk_index ASC
    LIMIT p_top_k;
  ELSIF v_has_text THEN
    RETURN QUERY
    SELECT sd.object_type, sd.object_id, sd.object_revision, sd.chunk_index, sd.scope_id,
           pdb.score(sd.doc_id)::real AS bm25_score
    FROM memory.search_documents sd
    WHERE sd.tenant_id === v_tenant
      AND sd.status === 'active'
      AND (sd.search_text ||| p_text_query OR sd.title ||| p_text_query)
      AND sd.scope_id = ANY(v_effective_scopes)
      AND (p_object_types IS NULL OR cardinality(p_object_types) = 0 OR sd.object_type = ANY(p_object_types))
      AND (p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 OR sd.entity_ids && p_entity_ids)
      AND (p_valid_at IS NULL OR ((sd.valid_from IS NULL OR sd.valid_from <= p_valid_at) AND (sd.valid_to IS NULL OR p_valid_at < sd.valid_to)))
      AND (
        (p_recorded_at IS NULL AND sd.recorded_to IS NULL)
        OR (p_recorded_at IS NOT NULL AND sd.recorded_from <= p_recorded_at AND (sd.recorded_to IS NULL OR p_recorded_at < sd.recorded_to))
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = sd.object_type AND t.target_id = sd.object_id)
            OR (t.target_type = 'scope' AND t.scope_id = sd.scope_id)
          )
      )
    ORDER BY bm25_score DESC, sd.object_id ASC, sd.object_revision DESC, sd.chunk_index ASC
    LIMIT p_top_k;
  ELSE
    RETURN QUERY
    SELECT sd.object_type, sd.object_id, sd.object_revision, sd.chunk_index, sd.scope_id,
           pdb.score(sd.doc_id)::real AS bm25_score
    FROM memory.search_documents sd
    WHERE sd.tenant_id === v_tenant
      AND sd.status === 'active'
      AND sd.search_text_code ||| p_code_query
      AND sd.scope_id = ANY(v_effective_scopes)
      AND (p_object_types IS NULL OR cardinality(p_object_types) = 0 OR sd.object_type = ANY(p_object_types))
      AND (p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 OR sd.entity_ids && p_entity_ids)
      AND (p_valid_at IS NULL OR ((sd.valid_from IS NULL OR sd.valid_from <= p_valid_at) AND (sd.valid_to IS NULL OR p_valid_at < sd.valid_to)))
      AND (
        (p_recorded_at IS NULL AND sd.recorded_to IS NULL)
        OR (p_recorded_at IS NOT NULL AND sd.recorded_from <= p_recorded_at AND (sd.recorded_to IS NULL OR p_recorded_at < sd.recorded_to))
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant
          AND (
            (t.target_type = sd.object_type AND t.target_id = sd.object_id)
            OR (t.target_type = 'scope' AND t.scope_id = sd.scope_id)
          )
      )
    ORDER BY bm25_score DESC, sd.object_id ASC, sd.object_revision DESC, sd.chunk_index ASC
    LIMIT p_top_k;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION memory.search_bm25(text, text, text[], text[], text[], timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_bm25(text, text, text[], text[], text[], timestamptz, timestamptz, integer) TO memory_app, memory_readonly;
`)

  return statements.join('\n')
}

/**
 * Migration 002 SQL enabling `FORCE ROW LEVEL SECURITY` and strict tenant/scope
 * policies on every tenant-scoped table in schema `memory` (Section 22.5).
 */
export const MIGRATION_002_RLS_SQL: string = buildRlsMigrationSql()
