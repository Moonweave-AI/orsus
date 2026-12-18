/** Shared setup for observation-bearing SQLite migration fixtures. */

import type { DatabaseSync } from 'node:sqlite'

/**
 * Drop the derived SQLite search index structures before seeding a pre-index schema.
 * @param db - disposable fixture database.
 */
export function removeIndexedSearchFixture(db: DatabaseSync): void {
  for (const table of ['embedding_records', 'passage_embeddings', 'memcell_embeddings', 'mental_model_embeddings']) {
    for (const operation of ['insert', 'delete', 'update']) {
      db.exec(`DROP TRIGGER IF EXISTS orsus_angular_v1_${table}_${operation}`)
    }
  }
  db.exec('DROP TRIGGER IF EXISTS orsus_angular_v1_passage_source_classification')
  db.exec('DROP TABLE IF EXISTS angular_vector_index_v1; DROP INDEX IF EXISTS embedding_records_fact_seek_idx')
  db.exec(`
    DROP TRIGGER IF EXISTS purge_trajectory_preconditions;
    DROP TRIGGER IF EXISTS index_trajectory_preconditions;
    DROP TABLE IF EXISTS trajectory_preconditions;
    DROP INDEX IF EXISTS trajectories_recent_idx;
    DROP INDEX IF EXISTS fact_versions_normalized_subject_idx;
    DROP INDEX IF EXISTS fact_versions_literal_page_idx;
    DROP INDEX IF EXISTS fact_versions_validity_page_idx;
    DROP INDEX IF EXISTS fact_versions_predecessor;
    DROP INDEX IF EXISTS memcells_temporal_effective_start_idx;
    DROP INDEX IF EXISTS jobs_active_retain_session_idx;
  `)
}

/**
 * Remove tables, indexes, and columns added after the requested version from a seeded test database.
 * @param db - disposable fixture database seeded at the current version.
 * @param version - historical version represented by the fixture.
 */
export function setHistoricalFixtureSchema(db: DatabaseSync, version: 1 | 2 | 3): void {
  removeIndexedSearchFixture(db)
  db.exec(`
    DROP INDEX IF EXISTS fact_versions_legacy_claim_subject_idx;
    DROP INDEX IF EXISTS fact_versions_current_claim_slot_idx;
    ALTER TABLE fact_versions DROP COLUMN canonical_claim_slot_key;
    DROP TABLE IF EXISTS fact_closure_fences;
    DROP TABLE IF EXISTS fact_closure_witnesses;
    DROP INDEX IF EXISTS fact_versions_live_recording_page_idx;
    DROP TABLE IF EXISTS fact_controls;
    ALTER TABLE scope_state DROP COLUMN fact_control_epoch;
    DROP TABLE IF EXISTS retain_action_receipts;
    DROP TABLE IF EXISTS retain_window_source_receipts;
    DROP TABLE IF EXISTS retain_checkpoints;
    DROP INDEX IF EXISTS memcells_temporal_idx;
    DROP INDEX IF EXISTS fact_versions_temporal_idx;
    DROP INDEX IF EXISTS fact_versions_subject_idx;
    ALTER TABLE fact_versions DROP COLUMN polarity;
  `)
  if (version === 3) {
    db.exec(`
      ALTER TABLE memcells DROP COLUMN superseded_fact_ids_json;
      ALTER TABLE mental_models DROP COLUMN centroid_vector_blob;
      ALTER TABLE mental_models DROP COLUMN cluster_count;
    `)
  } else {
    db.exec(`
      DROP TABLE IF EXISTS v3_tombstones;
      DROP TABLE IF EXISTS mental_model_embeddings;
      DROP TABLE IF EXISTS mental_models_fts;
      DROP TABLE IF EXISTS mental_models;
      DROP TABLE IF EXISTS memcell_embeddings;
      DROP TABLE IF EXISTS memcells_fts;
      DROP TABLE IF EXISTS memcells;
      ALTER TABLE fact_versions DROP COLUMN relation_kind;
      ALTER TABLE fact_versions DROP COLUMN is_latest;
    `)
  }
  if (version === 1) {
    db.exec(`
      DROP TABLE IF EXISTS layer0_tombstones;
      DROP TABLE IF EXISTS trajectories_fts;
      DROP TABLE IF EXISTS trajectories;
      DROP TABLE IF EXISTS passage_embeddings;
      DROP TABLE IF EXISTS passages_fts;
      DROP TABLE IF EXISTS raw_passages;
    `)
  }
  db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(version)
  db.prepare('UPDATE meta SET schema_version = ? WHERE singleton = 1').run(version)
}
