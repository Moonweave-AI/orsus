/** Index exact fact closure dependencies by tenant, scope and witness ID under application RLS. */
export const MIGRATION_018_INDEX_FACT_CLOSURE_WITNESSES_SQL = `
CREATE TABLE memory.fact_closure_witnesses (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  witness_id text NOT NULL,
  fact_id text NOT NULL,
  revision bigint NOT NULL,
  recorded_cutoff timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, scope_id, witness_id, fact_id, revision),
  FOREIGN KEY (tenant_id, scope_id) REFERENCES memory.scope_state (tenant_id, scope_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, fact_id, revision) REFERENCES memory.fact_versions (tenant_id, fact_id, revision) ON DELETE CASCADE
);
CREATE INDEX fact_closure_witnesses_revision_idx
  ON memory.fact_closure_witnesses (tenant_id, scope_id, fact_id, revision);

-- The temporary backfill policy applies only to the schema owner inside the migration transaction.
CREATE POLICY migration_closure_witness_backfill ON memory.fact_versions
  FOR SELECT TO memory_migrator USING (true);
INSERT INTO memory.fact_closure_witnesses (tenant_id, scope_id, witness_id, fact_id, revision, recorded_cutoff)
SELECT f.tenant_id, f.namespace, witness.witness_id, f.fact_id, f.revision, f.recorded_from
FROM memory.fact_versions f
CROSS JOIN LATERAL unnest(f.closure_dependency_ids) AS witness(witness_id)
WHERE f.retention_status IN ('active', 'archived')
ON CONFLICT DO NOTHING;
DROP POLICY migration_closure_witness_backfill ON memory.fact_versions;

ALTER TABLE memory.fact_closure_witnesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.fact_closure_witnesses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.fact_closure_witnesses
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id));

REVOKE ALL ON TABLE memory.fact_closure_witnesses FROM PUBLIC, memory_app, memory_readonly;
GRANT SELECT, INSERT, DELETE ON TABLE memory.fact_closure_witnesses TO memory_app;
GRANT SELECT ON TABLE memory.fact_closure_witnesses TO memory_readonly;

CREATE FUNCTION memory.sync_fact_closure_witnesses()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.tenant_id, OLD.namespace, OLD.fact_id, OLD.revision, OLD.recorded_from, OLD.closure_dependency_ids)
      = (NEW.tenant_id, NEW.namespace, NEW.fact_id, NEW.revision, NEW.recorded_from, NEW.closure_dependency_ids)
      AND (OLD.retention_status IN ('active', 'archived')) = (NEW.retention_status IN ('active', 'archived')) THEN
      RETURN NULL;
    END IF;
    DELETE FROM memory.fact_closure_witnesses w
    WHERE w.tenant_id = OLD.tenant_id AND w.scope_id = OLD.namespace
      AND w.fact_id = OLD.fact_id AND w.revision = OLD.revision;
  END IF;
  IF NEW.retention_status IN ('active', 'archived') THEN
    INSERT INTO memory.fact_closure_witnesses (tenant_id, scope_id, witness_id, fact_id, revision, recorded_cutoff)
    SELECT NEW.tenant_id, NEW.namespace, witness.witness_id, NEW.fact_id, NEW.revision, NEW.recorded_from
    FROM unnest(NEW.closure_dependency_ids) AS witness(witness_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION memory.sync_fact_closure_witnesses() FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.sync_fact_closure_witnesses() TO memory_app;

CREATE TRIGGER sync_fact_closure_witnesses
  AFTER INSERT OR UPDATE OF tenant_id, namespace, fact_id, revision, recorded_from, closure_dependency_ids, retention_status ON memory.fact_versions
  FOR EACH ROW EXECUTE FUNCTION memory.sync_fact_closure_witnesses();

CREATE OR REPLACE FUNCTION memory.revoke_fact_closure_versions(p_tenant_id text, p_scope_ids text[], p_tombstone_ids text[])
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  retired_count bigint;
BEGIN
  WITH observed_fences AS (
    SELECT t.tombstone_id, jsonb_agg(DISTINCT jsonb_build_object(
      'fact_id', w.fact_id, 'prior_revision', w.revision - 1, 'revised_revision', w.revision, 'recorded_cutoff', w.recorded_cutoff
    )) AS fences
    FROM memory.tombstones t
    JOIN memory.fact_closure_witnesses w
      ON w.tenant_id = t.tenant_id AND w.scope_id = t.scope_id AND w.witness_id = t.target_id
    WHERE t.tenant_id = p_tenant_id AND t.scope_id = ANY(p_scope_ids)
      AND t.tombstone_id = ANY(p_tombstone_ids) AND t.target_type = 'observation'
    GROUP BY t.tombstone_id
  )
  UPDATE memory.tombstones t
  SET closure_fences = (
    SELECT jsonb_agg(DISTINCT ref)
    FROM jsonb_array_elements(t.closure_fences || observed.fences) witness(ref)
  )
  FROM observed_fences observed
  WHERE t.tenant_id = p_tenant_id AND t.tombstone_id = observed.tombstone_id;

  WITH fences AS MATERIALIZED (
    SELECT t.tenant_id, t.scope_id, fence.fact_id, fence.prior_revision, min(fence.recorded_cutoff) AS recorded_cutoff
    FROM memory.tombstones t
    CROSS JOIN LATERAL jsonb_to_recordset(t.closure_fences) fence(fact_id text, prior_revision bigint, revised_revision bigint, recorded_cutoff timestamptz)
    WHERE t.tenant_id = p_tenant_id AND t.scope_id = ANY(p_scope_ids)
      AND t.tombstone_id = ANY(p_tombstone_ids) AND t.target_type = 'observation'
      AND fence.prior_revision >= 1 AND fence.revised_revision = fence.prior_revision + 1
      AND isfinite(fence.recorded_cutoff)
      AND NOT EXISTS (
        SELECT 1 FROM memory.fact_versions revised
        WHERE revised.tenant_id = t.tenant_id AND revised.namespace = t.scope_id
          AND revised.fact_id = fence.fact_id AND revised.revision = fence.revised_revision
          AND revised.recorded_from <> fence.recorded_cutoff
      )
    GROUP BY t.tenant_id, t.scope_id, fence.fact_id, fence.prior_revision
  ),
  bounded_versions AS (
    UPDATE memory.fact_versions f
    SET recorded_to = b.recorded_cutoff, is_latest = false
    FROM fences b
    WHERE f.tenant_id = b.tenant_id AND f.namespace = b.scope_id
      AND f.fact_id = b.fact_id AND f.revision = b.prior_revision
      AND f.recorded_from < b.recorded_cutoff AND (f.recorded_to IS NULL OR f.recorded_to > b.recorded_cutoff)
    RETURNING f.tenant_id, f.namespace, f.fact_id, f.revision, f.recorded_to
  ),
  bounded_documents AS (
    UPDATE memory.search_documents sd SET recorded_to = b.recorded_to
    FROM bounded_versions b
    WHERE sd.tenant_id = b.tenant_id AND sd.scope_id = b.namespace
      AND sd.object_type = 'fact' AND sd.object_id = b.fact_id AND sd.object_revision = b.revision
      AND (sd.recorded_to IS NULL OR sd.recorded_to > b.recorded_to)
  ),
  bounded_embeddings AS (
    UPDATE memory.embedding_records er SET recorded_to = b.recorded_to
    FROM bounded_versions b
    WHERE er.tenant_id = b.tenant_id AND er.namespace = b.namespace
      AND er.object_type = 'fact' AND er.object_id = b.fact_id AND er.object_revision = b.revision
      AND (er.recorded_to IS NULL OR er.recorded_to > b.recorded_to)
  )
  SELECT count(*) INTO retired_count FROM bounded_versions;

  WITH fences AS MATERIALIZED (
    SELECT DISTINCT t.tenant_id, t.scope_id, fence.fact_id, fence.revised_revision, fence.recorded_cutoff
    FROM memory.tombstones t
    CROSS JOIN LATERAL jsonb_to_recordset(t.closure_fences) fence(fact_id text, prior_revision bigint, revised_revision bigint, recorded_cutoff timestamptz)
    WHERE t.tenant_id = p_tenant_id AND t.scope_id = ANY(p_scope_ids)
      AND t.tombstone_id = ANY(p_tombstone_ids) AND t.target_type = 'observation'
      AND fence.revised_revision = fence.prior_revision + 1 AND isfinite(fence.recorded_cutoff)
  ),
  retired_versions AS (
    UPDATE memory.fact_versions f
    SET statement = '[PURGED]', value = 'null'::jsonb,
        source_refs = '[]'::jsonb, closure_source_refs = '[]'::jsonb, closure_dependency_ids = '{}'::text[],
        epistemic_status = 'invalidated', retention_status = 'purged',
        valid_to = NULL, is_latest = false,
        recorded_to = COALESCE(f.recorded_to, GREATEST(clock_timestamp(), f.recorded_from + interval '1 microsecond'))
    FROM fences b
    WHERE f.tenant_id = b.tenant_id AND f.namespace = b.scope_id
      AND f.fact_id = b.fact_id AND f.revision = b.revised_revision
      AND f.recorded_from = b.recorded_cutoff AND f.retention_status <> 'purged'
    RETURNING f.tenant_id, f.namespace, f.fact_id, f.revision
  ),
  retired_objects AS (
    UPDATE memory.memory_object_versions mov
    SET retention_status = 'purged', content_hash = NULL
    FROM retired_versions f
    WHERE mov.tenant_id = f.tenant_id AND mov.scope_id = f.namespace
      AND mov.object_type = 'fact' AND mov.object_id = f.fact_id AND mov.object_revision = f.revision
    RETURNING mov.tenant_id, mov.scope_id, mov.object_id, mov.object_revision
  ),
  retired_documents AS (
    DELETE FROM memory.search_documents sd USING retired_objects f
    WHERE sd.tenant_id = f.tenant_id AND sd.scope_id = f.scope_id
      AND sd.object_type = 'fact' AND sd.object_id = f.object_id AND sd.object_revision = f.object_revision
  ),
  retired_embeddings AS (
    DELETE FROM memory.embedding_records er USING retired_objects f
    WHERE er.tenant_id = f.tenant_id AND er.namespace = f.scope_id
      AND er.object_type = 'fact' AND er.object_id = f.object_id AND er.object_revision = f.object_revision
  ),
  retired_model_cache AS (
    DELETE FROM memory.model_runs mr USING retired_objects f
    WHERE mr.tenant_id = f.tenant_id AND (mr.scope_id IS NULL OR mr.scope_id = f.scope_id)
      AND mr.input_source_ids && ARRAY[f.object_id, format('F:%s:v%s', f.object_id, f.object_revision)]
  )
  SELECT count(*) INTO retired_count FROM retired_versions;
  RETURN retired_count;
END;
$function$;

DROP INDEX memory.fact_versions_closure_witness_idx;
`
