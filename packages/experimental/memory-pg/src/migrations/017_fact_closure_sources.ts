/** Record the observation spans that support a fact revision's closure, independently of assertion evidence. */
export const MIGRATION_017_FACT_CLOSURE_SOURCES_SQL = `
ALTER TABLE memory.fact_versions
  ADD COLUMN closure_source_refs jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(closure_source_refs) = 'array'),
  ADD COLUMN closure_dependency_ids text[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX fact_versions_closure_witness_idx
  ON memory.fact_versions USING gin (closure_dependency_ids)
  WHERE closure_dependency_ids <> '{}'::text[];

ALTER TABLE memory.tombstones
  ADD COLUMN IF NOT EXISTS closure_fences jsonb NOT NULL DEFAULT '[]'::jsonb;
DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'memory.tombstones'::regclass AND conname = 'tombstones_closure_fences_array'
  ) THEN
    ALTER TABLE memory.tombstones ADD CONSTRAINT tombstones_closure_fences_array
      CHECK (jsonb_typeof(closure_fences) = 'array');
  END IF;
END $constraint$;

ALTER TABLE memory.retain_checkpoints
  ADD COLUMN unresolved_transition_count bigint
  CHECK (unresolved_transition_count >= 0),
  ADD COLUMN window_unresolved_transition_count bigint
  CHECK (window_unresolved_transition_count >= 0);

CREATE FUNCTION memory.revoke_fact_closure_versions(p_tenant_id text, p_scope_ids text[], p_tombstone_ids text[])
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
      'fact_id', f.fact_id, 'prior_revision', f.revision - 1, 'revised_revision', f.revision, 'recorded_cutoff', f.recorded_from
    )) AS fences
    FROM memory.tombstones t
    JOIN memory.fact_versions f ON f.tenant_id = t.tenant_id AND f.namespace = t.scope_id
      AND f.closure_dependency_ids <> '{}'::text[]
      AND f.closure_dependency_ids @> ARRAY[t.target_id]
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

REVOKE ALL ON FUNCTION memory.revoke_fact_closure_versions(text, text[], text[]) FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.revoke_fact_closure_versions(text, text[], text[]) TO memory_app;

CREATE FUNCTION memory.guard_fact_projection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  revision_status text;
  revision_scope text;
  authority_recorded_to timestamptz;
BEGIN
  IF NEW.object_type = 'fact' THEN
    IF TG_TABLE_NAME = 'search_documents' THEN
      revision_scope := NEW.scope_id;
    ELSE
      revision_scope := NEW.namespace;
    END IF;
    PERFORM 1 FROM memory.scope_state s
    WHERE s.tenant_id = NEW.tenant_id AND s.scope_id = revision_scope FOR SHARE;
    SELECT mov.retention_status INTO revision_status
    FROM memory.memory_object_versions mov
    WHERE mov.tenant_id = NEW.tenant_id AND mov.object_type = 'fact'
      AND mov.scope_id = revision_scope
      AND mov.object_id = NEW.object_id AND mov.object_revision = NEW.object_revision;
    IF revision_status IS NULL THEN
      RAISE EXCEPTION 'Fact projection requires an exact revision in the selected scope' USING ERRCODE = '23503';
    END IF;
    IF revision_status IN ('tombstoned', 'purged') THEN
      RETURN NULL;
    END IF;
    SELECT f.recorded_to INTO authority_recorded_to
    FROM memory.fact_versions f
    WHERE f.tenant_id = NEW.tenant_id AND f.namespace = revision_scope
      AND f.fact_id = NEW.object_id AND f.revision = NEW.object_revision;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fact projection requires an authoritative fact version' USING ERRCODE = '23503';
    END IF;
    NEW.recorded_to := LEAST(NEW.recorded_to, authority_recorded_to);
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION memory.guard_fact_projection() FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.guard_fact_projection() TO memory_app;

CREATE TRIGGER guard_fact_projection
  BEFORE INSERT OR UPDATE ON memory.search_documents
  FOR EACH ROW EXECUTE FUNCTION memory.guard_fact_projection();
CREATE TRIGGER guard_fact_projection
  BEFORE INSERT OR UPDATE ON memory.embedding_records
  FOR EACH ROW EXECUTE FUNCTION memory.guard_fact_projection();
`
