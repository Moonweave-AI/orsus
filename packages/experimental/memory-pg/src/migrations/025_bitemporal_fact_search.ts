/** Search exact fact revisions at independent valid-time bounds and recorded cutoffs. */

function factLexicalQuery(textCondition: string): string {
  return `SELECT sd.object_type, sd.object_id, sd.object_revision, sd.chunk_index, sd.scope_id, pdb.score(sd.doc_id)::real
  FROM memory.search_documents sd
  WHERE sd.tenant_id === v_tenant AND sd.status === 'active'
    AND (${textCondition}) AND sd.scope_id = ANY(v_effective_scopes)
    AND (p_active_only IS NULL OR sd.object_type = 'fact')
    AND (p_object_types IS NULL OR cardinality(p_object_types) = 0 OR sd.object_type = ANY(p_object_types))
    AND (p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 OR sd.entity_ids && p_entity_ids)
    AND CASE WHEN sd.object_type = 'fact' THEN memory.retain_fact_candidate_is_live(
      v_tenant, sd.scope_id, sd.object_id, sd.object_revision, p_valid_at, p_recorded_at, COALESCE(p_active_only, false),
      p_valid_from, p_valid_to
    ) ELSE p_active_only IS NULL
      AND (p_valid_at IS NULL OR ((sd.valid_from IS NULL OR sd.valid_from <= p_valid_at)
        AND (sd.valid_to IS NULL OR p_valid_at < sd.valid_to)))
      AND ((p_recorded_at IS NULL AND sd.recorded_to IS NULL)
        OR (sd.recorded_from <= p_recorded_at AND (sd.recorded_to IS NULL OR p_recorded_at < sd.recorded_to)))
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = v_tenant AND ((t.target_type = sd.object_type AND t.target_id = sd.object_id)
          OR (t.target_type = 'scope' AND t.scope_id = sd.scope_id))
      )
    END
  ORDER BY 6 DESC, sd.object_id ASC, sd.object_revision DESC, sd.chunk_index ASC
  LIMIT p_top_k;`
}

/** Add range-aware authoritative predicates for lexical and vector candidates before their limits. */
export const MIGRATION_025_BITEMPORAL_FACT_SEARCH_SQL = `
CREATE FUNCTION memory.retain_fact_candidate_is_live(
  p_tenant_id text, p_scope_id text, p_fact_id text, p_revision bigint,
  p_valid_at timestamptz, p_recorded_at timestamptz, p_active_only boolean,
  p_valid_from timestamptz, p_valid_to timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM memory.fact_versions f
    WHERE f.tenant_id = p_tenant_id AND f.namespace = p_scope_id AND f.fact_id = p_fact_id AND f.revision = p_revision
      AND p_tenant_id = memory.current_tenant_id() AND memory.scope_allowed(p_scope_id)
      AND f.retention_status = 'active'
      AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
      AND (p_valid_at IS NULL OR (f.valid_from <= p_valid_at AND (f.valid_to IS NULL OR p_valid_at < f.valid_to)))
      AND (p_valid_from IS NULL OR f.valid_to IS NULL OR p_valid_from < f.valid_to)
      AND (p_valid_to IS NULL OR f.valid_from < p_valid_to)
      AND ((p_recorded_at IS NULL AND f.recorded_to IS NULL)
        OR (f.recorded_from <= p_recorded_at AND (f.recorded_to IS NULL OR p_recorded_at < f.recorded_to)))
      AND (NOT p_active_only OR (f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest AND f.epistemic_status <> 'superseded'))
      AND NOT EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = f.tenant_id AND (
          (t.target_type = 'fact' AND t.target_id = f.fact_id)
          OR (t.target_type = 'scope' AND t.scope_id = f.namespace)
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.fact_closure_witnesses w
        WHERE w.tenant_id = f.tenant_id AND w.scope_id = f.namespace AND w.fact_id = f.fact_id AND w.revision = f.revision
          AND (EXISTS (
            SELECT 1 FROM memory.tombstones t
            WHERE t.tenant_id = w.tenant_id AND t.target_type = 'observation' AND t.target_id = w.witness_id
          ) OR EXISTS (
            SELECT 1 FROM memory.layer0_tombstones t
            WHERE t.tenant_id = w.tenant_id AND t.target_type = 'passage' AND t.target_id = w.witness_id
          ) OR EXISTS (
            SELECT 1 FROM memory.observations o
            WHERE o.tenant_id = w.tenant_id AND o.namespace = w.scope_id AND o.observation_id = w.witness_id
              AND o.retention_status IN ('tombstoned', 'purged')
          ))
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.v3_tombstones t
        WHERE t.tenant_id = f.tenant_id AND t.target_type = 'memcell' AND t.target_id = f.source_memcell_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM memory.memcells c
        WHERE c.tenant_id = f.tenant_id AND c.namespace = f.namespace AND c.memcell_id = f.source_memcell_id
          AND c.retention_status IN ('tombstoned', 'purged')
      )
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(f.source_refs) src(ref)
        JOIN memory.layer0_tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'passage'
          AND t.target_id = src.ref->>'passageId'
      )
      AND NOT EXISTS (
        WITH RECURSIVE assertion_versions(kind, id, revision, original_id) AS (
          SELECT 'fact'::text, f.fact_id, f.revision, NULL::text
          UNION
          SELECT e.parent_type, e.parent_id, e.parent_revision, e.original_source_id
          FROM assertion_versions a
          JOIN memory.evidence_edges e ON e.tenant_id = f.tenant_id AND e.scope_id = f.namespace
            AND e.child_type = a.kind AND e.child_id = a.id AND e.child_revision = a.revision
          WHERE e.relation IN ('supports', 'derived_from')
        ), observation_lineage(id) AS (
          (
            SELECT src.ref->>'observationId' FROM jsonb_array_elements(f.source_refs) src(ref)
            UNION SELECT src.ref->>'originalSourceId' FROM jsonb_array_elements(f.source_refs) src(ref)
            UNION SELECT a.id FROM assertion_versions a WHERE a.kind = 'observation'
            UNION SELECT a.original_id FROM assertion_versions a WHERE a.original_id IS NOT NULL
            UNION SELECT unnest(c.observation_ids) FROM memory.memcells c
              WHERE c.tenant_id = f.tenant_id AND c.namespace = f.namespace AND c.memcell_id = f.source_memcell_id
          )
          UNION
          SELECT o.parent_observation_id FROM observation_lineage l
          JOIN memory.observations o ON o.tenant_id = f.tenant_id AND o.namespace = f.namespace AND o.observation_id = l.id
          WHERE o.parent_observation_id IS NOT NULL
        )
        SELECT 1 FROM assertion_versions a
        LEFT JOIN memory.memory_object_versions v ON v.tenant_id = f.tenant_id AND v.scope_id = f.namespace
          AND v.object_type = a.kind AND v.object_id = a.id AND v.object_revision = a.revision
        WHERE v.retention_status IN ('tombstoned', 'purged') OR EXISTS (
          SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = f.tenant_id AND t.target_type = a.kind AND t.target_id = a.id
        )
        UNION ALL
        SELECT 1 FROM observation_lineage l
        LEFT JOIN memory.observations o ON o.tenant_id = f.tenant_id AND o.namespace = f.namespace AND o.observation_id = l.id
        WHERE o.retention_status IN ('tombstoned', 'purged') OR EXISTS (
          SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = f.tenant_id AND t.target_type = 'observation'
            AND t.target_id IN (l.id, o.metadata->>'original_source_id')
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION memory.retain_fact_candidate_is_live(
  text, text, text, bigint, timestamptz, timestamptz, boolean, timestamptz, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.retain_fact_candidate_is_live(
  text, text, text, bigint, timestamptz, timestamptz, boolean, timestamptz, timestamptz
)
  TO memory_app, memory_readonly;

CREATE FUNCTION memory.search_bitemporal_bm25(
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
SET search_path = pg_catalog, public, pg_temp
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
    RETURN QUERY ${factLexicalQuery('sd.search_text ||| p_text_query OR sd.title ||| p_text_query OR sd.search_text_code ||| p_code_query')}
  ELSIF v_has_text THEN
    RETURN QUERY ${factLexicalQuery('sd.search_text ||| p_text_query OR sd.title ||| p_text_query')}
  ELSE
    RETURN QUERY ${factLexicalQuery('sd.search_text_code ||| p_code_query')}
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

CREATE OR REPLACE FUNCTION memory.retain_fact_candidate_is_live(
  p_tenant_id text, p_scope_id text, p_fact_id text, p_revision bigint,
  p_valid_at timestamptz, p_recorded_at timestamptz, p_active_only boolean
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT memory.retain_fact_candidate_is_live(
    p_tenant_id, p_scope_id, p_fact_id, p_revision, p_valid_at, p_recorded_at, p_active_only, NULL, NULL
  );
$$;
`
