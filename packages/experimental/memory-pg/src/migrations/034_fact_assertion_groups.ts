/** Store alternative complete assertion support bundles separately from temporal closure witnesses. */

/** Migration 034 preserves earlier assertion formats and adds indexed revision-level erasure. */
export const MIGRATION_034_FACT_ASSERTION_GROUPS_SQL = `
ALTER TABLE memory.fact_versions ADD COLUMN assertion_grouped boolean NOT NULL DEFAULT false;
CREATE INDEX fact_versions_grouped_identity_idx ON memory.fact_versions (tenant_id, namespace, fact_id, revision)
  WHERE assertion_grouped;

CREATE FUNCTION memory.assertion_dependency_ids(p_refs jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog AS $ids$
  SELECT ARRAY(SELECT DISTINCT member.id
    FROM jsonb_array_elements(p_refs) AS r(ref)
    CROSS JOIN LATERAL unnest(ARRAY[ref->>'observationId', ref->>'originalSourceId', ref->>'passageId']) AS member(id)
    WHERE member.id IS NOT NULL)
$ids$;
CREATE INDEX fact_versions_assertion_dependency_idx ON memory.fact_versions
  USING gin (memory.assertion_dependency_ids(source_refs))
  WHERE source_refs <> '[]'::jsonb AND retention_status IN ('active','archived');
CREATE INDEX observations_scoped_original_assertion_idx ON memory.observations
  (tenant_id, namespace, (metadata->>'original_source_id'), observation_id);
CREATE INDEX observations_scoped_parent_assertion_idx ON memory.observations
  (tenant_id, namespace, parent_observation_id, observation_id) WHERE parent_observation_id IS NOT NULL;
CREATE INDEX evidence_edges_fact_original_assertion_idx ON memory.evidence_edges
  (tenant_id, scope_id, original_source_id, child_id, child_revision)
  WHERE child_type = 'fact' AND relation IN ('supports','derived_from');

CREATE FUNCTION memory.fact_assertion_ref_is_live(
  p_tenant text, p_scope text, p_ref jsonb, p_recorded timestamptz, p_exact boolean
) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $live$
  WITH span AS (
    SELECT CASE WHEN jsonb_typeof(p_ref->'start') = 'number' THEN (p_ref->>'start')::numeric END AS first_point,
      CASE WHEN jsonb_typeof(p_ref->'end') = 'number' THEN (p_ref->>'end')::numeric END AS last_point
  )
  SELECT EXISTS (
    SELECT 1 FROM memory.observations o CROSS JOIN span
    WHERE o.tenant_id = p_tenant AND o.namespace = p_scope AND o.observation_id = p_ref->>'observationId'
      AND o.retention_status IN ('active', 'archived')
      AND (NOT p_exact OR (o.content IS NOT NULL AND o.content_sha256 = p_ref->>'sourceContentHash'
        AND span.first_point = trunc(span.first_point) AND span.last_point = trunc(span.last_point)
        AND span.first_point >= 0 AND span.first_point < span.last_point AND span.last_point <= char_length(o.content)
        AND (p_ref->>'sourceCoordinateSpace' IS NULL OR p_ref->>'sourceCoordinateSpace' =
          CASE WHEN o.canonical_content_sha256 IS NULL THEN 'canonical_v1' ELSE 'literal_v2' END)
        AND (p_ref->>'originalSourceId' IS NULL
          OR p_ref->>'originalSourceId' = COALESCE(o.metadata->>'original_source_id', o.observation_id))))
      AND (
        WITH RECURSIVE ancestors(id) AS (
          SELECT o.observation_id
          UNION
          SELECT origin.parent_observation_id FROM ancestors a
          JOIN memory.observations origin ON origin.tenant_id = p_tenant AND origin.namespace = p_scope AND origin.observation_id = a.id
          WHERE origin.parent_observation_id IS NOT NULL
        )
        SELECT NOT bool_or(origin.observation_id IS NULL OR origin.retention_status IN ('tombstoned', 'purged')
            OR (p_exact AND p_recorded IS NOT NULL AND origin.received_at > p_recorded)
            OR EXISTS (
              SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = p_tenant AND t.scope_id = p_scope
                AND (t.target_type = 'scope' OR (t.target_type = 'observation'
                  AND t.target_id IN (a.id, origin.metadata->>'original_source_id', p_ref->>'originalSourceId')))
            ))
          AND (NOT p_exact OR bool_or(origin.observation_id IS NOT NULL AND origin.parent_observation_id IS NULL))
        FROM ancestors a
        LEFT JOIN memory.observations origin ON origin.tenant_id = p_tenant AND origin.namespace = p_scope AND origin.observation_id = a.id
      )
      AND (p_ref->>'passageId' IS NULL OR EXISTS (
        SELECT 1 FROM memory.raw_passages rp
        WHERE rp.tenant_id = p_tenant AND rp.namespace = p_scope AND rp.observation_id = o.observation_id
          AND rp.passage_id = p_ref->>'passageId' AND rp.retention_status IN ('active','archived')
          AND (NOT p_exact OR (rp.retention_status = 'active' AND (p_recorded IS NULL OR rp.recorded_at <= p_recorded)
            AND span.first_point >= rp.start_code_point AND span.last_point <= rp.end_code_point))
          AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones t WHERE t.tenant_id = p_tenant AND t.scope_id = p_scope
            AND t.target_type = 'passage' AND t.target_id = rp.passage_id)
      ))
  )
$live$;

CREATE FUNCTION memory.select_fact_assertion_refs(p_tenant text, p_scope text, p_refs jsonb, p_recorded timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $select$
  WITH refs AS MATERIALIZED (
    SELECT ref, ordinal, ref ? 'derivationGroups' AS grouped,
      memory.fact_assertion_ref_is_live(p_tenant, p_scope, ref, p_recorded, ref ? 'derivationGroups') AS live,
      jsonb_build_array(ref->>'observationId', ref->>'passageId', ref->'start', ref->'end', ref->>'sourceContentHash') AS member_key
    FROM jsonb_array_elements(p_refs) WITH ORDINALITY AS r(ref, ordinal)
  ), members AS MATERIALIZED (
    SELECT refs.ordinal, refs.member_key, refs.live, grp->>'id' AS group_id,
      CASE WHEN jsonb_typeof(grp->'memberCount') = 'number' THEN (grp->>'memberCount')::numeric END AS expected_count
    FROM refs CROSS JOIN LATERAL jsonb_array_elements(CASE
      WHEN jsonb_typeof(ref->'derivationGroups') = 'array' THEN ref->'derivationGroups' ELSE '[]'::jsonb END) AS g(grp)
  ), complete AS MATERIALIZED (
    SELECT group_id, min(expected_count) AS expected_count FROM members
    WHERE group_id ~ '^[0-9a-f]{64}$'
    GROUP BY group_id
    HAVING bool_and(live AND expected_count IS NOT NULL AND expected_count > 0) AND min(expected_count) = max(expected_count)
      AND count(DISTINCT member_key) = min(expected_count)
  ), legacy AS (
    SELECT COALESCE(bool_or(live) FILTER (WHERE NOT grouped), false)
      AND NOT COALESCE(bool_or(NOT live AND ref @> '{"requiredForDerivation":true}'::jsonb) FILTER (WHERE NOT grouped), false) AS kept
    FROM refs
  ), grouped_refs AS (
    SELECT r.ordinal, jsonb_set(r.ref, '{derivationGroups}', jsonb_agg(
      jsonb_build_object('id', c.group_id, 'memberCount', c.expected_count) ORDER BY c.group_id)) AS ref
    FROM refs r
    JOIN (SELECT DISTINCT ordinal, group_id FROM members) m USING (ordinal)
    JOIN complete c USING (group_id)
    GROUP BY r.ordinal, r.ref
  )
  SELECT COALESCE(jsonb_agg(kept.ref ORDER BY kept.ordinal), '[]'::jsonb)
  FROM (
    SELECT ordinal, ref FROM grouped_refs
    UNION ALL
    SELECT ordinal, ref FROM refs CROSS JOIN legacy WHERE NOT grouped AND live AND kept
  ) kept
$select$;

CREATE FUNCTION memory.set_fact_assertion_group_marker() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $marker$
BEGIN
  NEW.assertion_grouped := EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.source_refs) AS r(ref) WHERE ref ? 'derivationGroups');
  IF TG_OP = 'UPDATE' THEN
    NEW.assertion_grouped := NEW.assertion_grouped OR OLD.assertion_grouped;
  END IF;
  IF NEW.assertion_grouped AND NEW.retention_status IN ('active','archived') AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.source_refs) AS input(ref)
    WHERE ref ? 'derivationGroups' AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(memory.select_fact_assertion_refs(
        NEW.tenant_id, NEW.namespace, NEW.source_refs, NEW.recorded_from
      )) AS kept(ref) WHERE kept.ref @> input.ref
    )
  ) THEN
    RAISE EXCEPTION 'Assertion support groups must be complete and match available source spans' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$marker$;

CREATE TRIGGER set_fact_assertion_group_marker BEFORE INSERT OR UPDATE OF source_refs, assertion_grouped ON memory.fact_versions
FOR EACH ROW EXECUTE FUNCTION memory.set_fact_assertion_group_marker();

CREATE FUNCTION memory.affected_grouped_fact_assertions(p_tenant text, p_scopes text[])
RETURNS TABLE (scope_id text, fact_id text, revision bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $affected$
  WITH RECURSIVE revoked_observations(scope_id, id) AS (
    SELECT t.scope_id, t.target_id FROM memory.tombstones t
    WHERE t.tenant_id = p_tenant AND t.scope_id = ANY(p_scopes) AND t.target_type = 'observation'
    UNION
    SELECT r.scope_id, extension.id
    FROM revoked_observations r
    CROSS JOIN LATERAL (
      SELECT o.observation_id AS id FROM memory.observations o
      WHERE o.tenant_id = p_tenant AND o.namespace = r.scope_id AND o.parent_observation_id = r.id
      UNION
      SELECT o.observation_id FROM memory.observations o
      WHERE o.tenant_id = p_tenant AND o.namespace = r.scope_id AND o.metadata->>'original_source_id' = r.id
    ) extension
  ), removed AS MATERIALIZED (
    SELECT scope_id, id FROM revoked_observations
    UNION
    SELECT t.scope_id, t.target_id FROM memory.layer0_tombstones t
    WHERE t.tenant_id = p_tenant AND t.scope_id = ANY(p_scopes) AND t.target_type = 'passage'
  ), affected_scopes AS (
    SELECT scope_id, array_agg(id) AS ids FROM removed GROUP BY scope_id
  ), candidates AS (
    SELECT f.namespace, f.fact_id, f.revision
    FROM affected_scopes a JOIN memory.fact_versions f ON f.tenant_id = p_tenant AND f.namespace = a.scope_id
      AND f.retention_status IN ('active','archived') AND f.source_refs <> '[]'::jsonb
      AND memory.assertion_dependency_ids(f.source_refs) && a.ids
    UNION
    SELECT e.scope_id, e.child_id, e.child_revision
    FROM removed r JOIN memory.evidence_edges e ON e.tenant_id = p_tenant AND e.scope_id = r.scope_id
      AND e.original_source_id = r.id AND e.child_type = 'fact' AND e.relation IN ('supports','derived_from')
  )
  SELECT c.namespace, c.fact_id, c.revision FROM candidates c
  WHERE EXISTS (
    SELECT 1 FROM memory.fact_versions f
    WHERE f.tenant_id = p_tenant AND f.namespace = c.namespace AND f.fact_id = c.fact_id AND f.assertion_grouped
  )
$affected$;

CREATE FUNCTION memory.unsupported_grouped_fact_assertions(p_tenant text, p_scopes text[])
RETURNS TABLE (scope_id text, fact_id text, revision bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $unsupported$
  SELECT hit.scope_id, hit.fact_id, hit.revision
  FROM memory.affected_grouped_fact_assertions(p_tenant, p_scopes) hit
  JOIN memory.fact_versions f ON f.tenant_id = p_tenant AND f.namespace = hit.scope_id
    AND f.fact_id = hit.fact_id AND f.revision = hit.revision
  WHERE f.retention_status IN ('active','archived')
    AND memory.select_fact_assertion_refs(p_tenant, f.namespace, f.source_refs, f.recorded_from) = '[]'::jsonb
$unsupported$;

CREATE FUNCTION memory.prune_grouped_fact_assertions(p_tenant text, p_scopes text[])
RETURNS bigint LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $prune$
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
  SELECT count(*) FROM redacted
$prune$;

ALTER FUNCTION memory.retain_fact_candidate_is_live(
  text,text,text,bigint,timestamptz,timestamptz,boolean,timestamptz,timestamptz
) RENAME TO retain_legacy_fact_candidate_is_live;

CREATE FUNCTION memory.retain_fact_candidate_is_live(
  p_tenant_id text, p_scope_id text, p_fact_id text, p_revision bigint,
  p_valid_at timestamptz, p_recorded_at timestamptz, p_active_only boolean,
  p_valid_from timestamptz, p_valid_to timestamptz
) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $candidate$
  SELECT COALESCE((SELECT CASE WHEN f.assertion_grouped THEN
    f.retention_status = 'active'
    AND f.epistemic_status NOT IN ('invalidated','pending_revalidation')
    AND (p_valid_at IS NULL OR (f.valid_from <= p_valid_at AND (f.valid_to IS NULL OR p_valid_at < f.valid_to)))
    AND (p_valid_from IS NULL OR f.valid_to IS NULL OR p_valid_from < f.valid_to)
    AND (p_valid_to IS NULL OR f.valid_from < p_valid_to)
    AND ((p_recorded_at IS NULL AND f.recorded_to IS NULL)
      OR (f.recorded_from <= p_recorded_at AND (f.recorded_to IS NULL OR p_recorded_at < f.recorded_to)))
    AND (NOT p_active_only OR (f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest AND f.epistemic_status <> 'superseded'))
    AND memory.select_fact_assertion_refs(p_tenant_id, p_scope_id, f.source_refs, f.recorded_from) <> '[]'::jsonb
    AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = p_tenant_id
      AND t.scope_id = p_scope_id AND (t.target_type = 'scope' OR (t.target_type = 'fact' AND t.target_id = p_fact_id)))
    AND NOT EXISTS (
      SELECT 1 FROM memory.fact_closure_witnesses w
      WHERE w.tenant_id = p_tenant_id AND w.scope_id = p_scope_id AND w.fact_id = p_fact_id AND w.revision = p_revision
        AND (EXISTS (
          SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = w.tenant_id AND t.scope_id = w.scope_id
            AND t.target_type = 'observation' AND t.target_id = w.witness_id
        ) OR EXISTS (
          SELECT 1 FROM memory.layer0_tombstones t WHERE t.tenant_id = w.tenant_id AND t.scope_id = w.scope_id
            AND t.target_type = 'passage' AND t.target_id = w.witness_id
        ))
    )
  ELSE memory.retain_legacy_fact_candidate_is_live(
    p_tenant_id,p_scope_id,p_fact_id,p_revision,p_valid_at,p_recorded_at,p_active_only,p_valid_from,p_valid_to
  ) END
  FROM memory.fact_versions f WHERE f.tenant_id = p_tenant_id AND f.namespace = p_scope_id
    AND f.fact_id = p_fact_id AND f.revision = p_revision
    AND p_tenant_id = memory.current_tenant_id() AND memory.scope_allowed(p_scope_id)), false)
$candidate$;
REVOKE ALL ON FUNCTION memory.retain_fact_candidate_is_live(
  text,text,text,bigint,timestamptz,timestamptz,boolean,timestamptz,timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.retain_fact_candidate_is_live(
  text,text,text,bigint,timestamptz,timestamptz,boolean,timestamptz,timestamptz
) TO memory_app,memory_readonly;

REVOKE ALL ON FUNCTION memory.assertion_dependency_ids(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.assertion_dependency_ids(jsonb) TO memory_app, memory_readonly;
REVOKE ALL ON FUNCTION memory.fact_assertion_ref_is_live(text,text,jsonb,timestamptz,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION memory.select_fact_assertion_refs(text,text,jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION memory.set_fact_assertion_group_marker() FROM PUBLIC, memory_readonly;
REVOKE ALL ON FUNCTION memory.affected_grouped_fact_assertions(text,text[]) FROM PUBLIC, memory_readonly;
REVOKE ALL ON FUNCTION memory.unsupported_grouped_fact_assertions(text,text[]) FROM PUBLIC, memory_readonly;
REVOKE ALL ON FUNCTION memory.prune_grouped_fact_assertions(text,text[]) FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.fact_assertion_ref_is_live(text,text,jsonb,timestamptz,boolean),
  memory.select_fact_assertion_refs(text,text,jsonb,timestamptz) TO memory_app, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.set_fact_assertion_group_marker(),
  memory.affected_grouped_fact_assertions(text,text[]), memory.unsupported_grouped_fact_assertions(text,text[]),
  memory.prune_grouped_fact_assertions(text,text[]) TO memory_app;
`
