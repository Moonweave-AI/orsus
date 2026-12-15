/** Repair observation projection clocks from the persisted receipt. */

/** Migration 022. The existing derived rows retain their identities and content. */
export const MIGRATION_022_OBSERVATION_PROJECTION_RECEIPT_TIME_SQL = `
CREATE POLICY migration_observation_clock ON memory.observations
  FOR SELECT TO memory_migrator USING (retention_status = 'active');
CREATE POLICY migration_observation_clock ON memory.tombstones
  FOR SELECT TO memory_migrator USING (target_type IN ('scope', 'observation'));
CREATE POLICY migration_observation_clock_read ON memory.search_documents
  FOR SELECT TO memory_migrator USING (object_type = 'observation' AND object_revision = 1 AND status = 'active'
    AND recorded_to IS NULL AND valid_to IS NULL);
CREATE POLICY migration_observation_clock_write ON memory.search_documents
  FOR UPDATE TO memory_migrator USING (object_type = 'observation' AND object_revision = 1 AND status = 'active'
    AND recorded_to IS NULL AND valid_to IS NULL)
  WITH CHECK (object_type = 'observation' AND object_revision = 1 AND status = 'active'
    AND recorded_to IS NULL AND valid_to IS NULL);
CREATE POLICY migration_observation_clock_read ON memory.embedding_records
  FOR SELECT TO memory_migrator USING (object_type = 'observation' AND object_revision = 1
    AND recorded_to IS NULL AND valid_to IS NULL);
CREATE POLICY migration_observation_clock_write ON memory.embedding_records
  FOR UPDATE TO memory_migrator USING (object_type = 'observation' AND object_revision = 1
    AND recorded_to IS NULL AND valid_to IS NULL)
  WITH CHECK (object_type = 'observation' AND object_revision = 1
    AND recorded_to IS NULL AND valid_to IS NULL);

WITH eligible AS NOT MATERIALIZED (
  SELECT o.tenant_id, o.namespace, o.observation_id, o.received_at,
    COALESCE(o.event_time, o.received_at) AS valid_from
  FROM memory.observations o
  WHERE o.retention_status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM memory.tombstones t
      WHERE t.tenant_id = o.tenant_id AND t.scope_id = o.namespace
        AND (t.target_type = 'scope' OR (t.target_type = 'observation'
          AND t.target_id IN (o.observation_id, o.parent_observation_id, o.metadata->>'original_source_id')))
    )
), lexical AS (
  UPDATE memory.search_documents d SET recorded_from = o.received_at, valid_from = o.valid_from
  FROM eligible o
  WHERE d.tenant_id = o.tenant_id AND d.scope_id = o.namespace AND d.object_id = o.observation_id
    AND d.object_type = 'observation' AND d.object_revision = 1 AND d.status = 'active'
    AND d.recorded_to IS NULL AND d.valid_to IS NULL
    AND (d.recorded_from, d.valid_from) IS DISTINCT FROM (o.received_at, o.valid_from)
)
UPDATE memory.embedding_records e SET recorded_from = o.received_at, valid_from = o.valid_from
FROM eligible o
WHERE e.tenant_id = o.tenant_id AND e.namespace = o.namespace AND e.object_id = o.observation_id
  AND e.object_type = 'observation' AND e.object_revision = 1
  AND e.recorded_to IS NULL AND e.valid_to IS NULL
  AND (e.recorded_from, e.valid_from) IS DISTINCT FROM (o.received_at, o.valid_from);

DROP POLICY migration_observation_clock_write ON memory.embedding_records;
DROP POLICY migration_observation_clock_read ON memory.embedding_records;
DROP POLICY migration_observation_clock_write ON memory.search_documents;
DROP POLICY migration_observation_clock_read ON memory.search_documents;
DROP POLICY migration_observation_clock ON memory.tombstones;
DROP POLICY migration_observation_clock ON memory.observations;
`
