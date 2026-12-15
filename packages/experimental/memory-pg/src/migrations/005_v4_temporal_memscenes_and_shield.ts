/**
 * Migration 005: Orsus Memory v4 temporal-range indexes, subject-level active fact index,
 * Superseded-MemCell Pollution Shield (`superseded_fact_ids`), dual-polarity (`neutral`) facts,
 * structured `tool_output` observations, and 5-kind Mental Models (`profile | entity | topic | timeline | environment`)
 * with online vector-clustering centroids (`centroid_vector`, `cluster_count`).
 * Forward-only; leaves migrations `001`–`004` untouched.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/migrations/005_v4_temporal_memscenes_and_shield
 */

export const MIGRATION_005_V4_SQL = `
-- 1. Expand observations.source_kind CHECK constraint to support v4 'tool_output' alongside 'tool_result'.
ALTER TABLE memory.observations
  DROP CONSTRAINT IF EXISTS observations_source_kind_check;

ALTER TABLE memory.observations
  ADD CONSTRAINT observations_source_kind_check CHECK (
    source_kind IN (
      'direct_statement',
      'quote',
      'tool_result',
      'tool_output',
      'agent_output',
      'document',
      'imported_record',
      'external_event',
      'explicit_correction'
    )
  );

-- 2. Expand fact_versions.polarity CHECK constraint for dual-polarity preferences & neutral facts,
--    and add first-class composite temporal & normalized-subject indexes.
ALTER TABLE memory.fact_versions
  DROP CONSTRAINT IF EXISTS fact_versions_polarity_check;

ALTER TABLE memory.fact_versions
  ADD CONSTRAINT fact_versions_polarity_check CHECK (
    polarity IN ('positive', 'negative', 'neutral')
  );

CREATE INDEX IF NOT EXISTS fact_versions_temporal_idx
  ON memory.fact_versions (tenant_id, namespace, valid_from, valid_to);

CREATE INDEX IF NOT EXISTS fact_versions_subject_lower_idx
  ON memory.fact_versions (tenant_id, namespace, lower(btrim(subject_id)));

-- 3. Add Superseded-MemCell Pollution Shield column and composite temporal-range index on memcells.
ALTER TABLE memory.memcells
  ADD COLUMN IF NOT EXISTS superseded_fact_ids text[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX IF NOT EXISTS memcells_temporal_idx
  ON memory.memcells (tenant_id, namespace, time_start, time_end);

-- 4. Expand mental_models.model_kind CHECK constraint to all 5 v4 kinds
--    ('profile', 'entity', 'topic', 'timeline', 'environment') and add MemScene centroid columns.
ALTER TABLE memory.mental_models
  DROP CONSTRAINT IF EXISTS mental_models_model_kind_check;

ALTER TABLE memory.mental_models
  ADD CONSTRAINT mental_models_model_kind_check CHECK (
    model_kind IN ('profile', 'entity', 'topic', 'timeline', 'environment')
  );

ALTER TABLE memory.mental_models
  ADD COLUMN IF NOT EXISTS centroid_vector double precision[],
  ADD COLUMN IF NOT EXISTS cluster_count integer NOT NULL DEFAULT 1 CHECK (cluster_count >= 1);
`
