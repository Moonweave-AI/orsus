/** Ordered checksummed PostgreSQL schema migrations executed under the `memory_migrator` owner role. */

import type { PoolClient } from 'pg'
import { ConflictError } from '../errors.ts'
import { sha256Hex } from '../hashing.ts'
import { MIGRATION_001_SQL } from './001_initial_schema.ts'
import { MIGRATION_002_RLS_SQL } from './002_rls_policies.ts'
import { MIGRATION_003_LAYER0_SQL } from './003_layer0_passages_and_trajectories.ts'
import { MIGRATION_004_V3_SQL } from './004_memcells_and_mental_models.ts'
import { MIGRATION_005_V4_SQL } from './005_v4_temporal_memscenes_and_shield.ts'
import { MIGRATION_006_SQL } from './006_v6_retain_batch_completion.ts'
import { MIGRATION_007_SQL } from './007_v7_retain_checkpoints.ts'
import { MIGRATION_008_SQL } from './008_v7_scoped_passage_time.ts'
import { MIGRATION_009_SQL } from './009_v7_retain_plan.ts'
import { MIGRATION_010_SQL } from './010_v7_context_pack_receipts.ts'
import { MIGRATION_011_WORKING_STATE_SOURCES_SQL } from './011_working_state_sources.ts'
import { MIGRATION_012_FACT_CONTROLS_SQL } from './012_fact_controls.ts'
import { MIGRATION_013_FACT_RECORDING_PAGES_SQL } from './013_fact_recording_pages.ts'
import { MIGRATION_014_SCOPED_SESSIONS_SQL } from './014_scoped_sessions.ts'
import { MIGRATION_015_RUNTIME_HISTORY_GRANTS_SQL } from './015_runtime_history_grants.ts'
import { MIGRATION_016_READER_FEEDBACK_EXPOSURE_SQL } from './016_reader_feedback_exposure.ts'
import { MIGRATION_017_FACT_CLOSURE_SOURCES_SQL } from './017_fact_closure_sources.ts'
import { MIGRATION_018_INDEX_FACT_CLOSURE_WITNESSES_SQL } from './018_index_fact_closure_witnesses.ts'
import { MIGRATION_019_RETAIN_WINDOW_SOURCE_RECEIPTS_SQL } from './019_retain_window_source_receipts.ts'
import { MIGRATION_020_INDEX_DENSE_CANDIDATES_SQL } from './020_index_dense_candidates.ts'
import { backfillTrajectorySearch021, MIGRATION_021_TRAJECTORY_SEARCH_SQL } from './021_trajectory_search.ts'
import { MIGRATION_022_OBSERVATION_PROJECTION_RECEIPT_TIME_SQL } from './022_observation_projection_receipt_time.ts'
import { backfillSourcePassages023, MIGRATION_023_SOURCE_PASSAGES_SQL } from './023_source_passages.ts'
import { MIGRATION_024_READER_EVIDENCE_SQL } from './024_reader_evidence.ts'
import { MIGRATION_025_BITEMPORAL_FACT_SEARCH_SQL } from './025_bitemporal_fact_search.ts'
import { MIGRATION_026_LITERAL_OBSERVATION_TEXT_SQL } from './026_literal_observation_text.ts'
import { MIGRATION_027_RETAIN_WORKER_ORDER_SQL } from './027_retain_worker_order.ts'
import { MIGRATION_028_SCENE_CUES_SQL } from './028_scene_cues.ts'
import { MIGRATION_029_MENTAL_MODEL_NAVIGATION_BM25_SQL } from './029_mental_model_navigation_bm25.ts'
import { MIGRATION_030_SOURCE_PASSAGE_BM25_SQL } from './030_source_passage_bm25.ts'
import { MIGRATION_031_BITEMPORAL_BM25_PLAN_SQL } from './031_bitemporal_bm25_plan.ts'
import { MIGRATION_032_CACHED_BM25_PLANS_SQL } from './032_cached_bm25_plans.ts'
import { MIGRATION_033_PASSAGE_PUBLICATION_VIEW_SQL } from './033_passage_publication_view.ts'
import { MIGRATION_034_FACT_ASSERTION_GROUPS_SQL } from './034_fact_assertion_groups.ts'
import { MIGRATION_035_UNIFIED_CLS_V9_SQL } from './035_unified_cls_v9.ts'
import { MIGRATION_036_FACT_LINEAGE_SQL } from './036_fact_lineage.ts'
import { MIGRATION_037_B1_TRUST_AND_FENCES_SQL } from './037_b1_trust_and_fences.ts'
import { MIGRATION_038_Q03_R3_PARITY_AND_FENCES_SQL } from './038_q03_r3_parity_and_fences.ts'

/** One immutable schema migration unit. */
export interface SqlMigration {
  readonly version: string
  readonly name: string
  readonly sql: string
  readonly backfill?: (client: PoolClient, sourceSpanMaxCodePoints?: number) => Promise<void>
}

/** Ordered list of all PostgreSQL schema and RLS migrations. */
export const MEMORY_PG_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: '001',
    name: 'initial_schema',
    sql: MIGRATION_001_SQL,
  },
  {
    version: '002',
    name: 'rls_policies',
    sql: MIGRATION_002_RLS_SQL,
  },
  {
    version: '003',
    name: 'layer0_passages_and_trajectories',
    sql: MIGRATION_003_LAYER0_SQL,
  },
  {
    version: '004',
    name: 'memcells_and_mental_models',
    sql: MIGRATION_004_V3_SQL,
  },
  {
    version: '005',
    name: 'v4_temporal_memscenes_and_shield',
    sql: MIGRATION_005_V4_SQL,
  },
  {
    version: '006',
    name: 'v6_retain_batch_completion',
    sql: MIGRATION_006_SQL,
  },
  {
    version: '007',
    name: 'v7_retain_checkpoints',
    sql: MIGRATION_007_SQL,
  },
  {
    version: '008',
    name: 'v7_scoped_passage_time',
    sql: MIGRATION_008_SQL,
  },
  {
    version: '009',
    name: 'v7_retain_plan',
    sql: MIGRATION_009_SQL,
  },
  {
    version: '010',
    name: 'v7_context_pack_receipts',
    sql: MIGRATION_010_SQL,
  },
  {
    version: '011',
    name: 'working_state_sources',
    sql: MIGRATION_011_WORKING_STATE_SOURCES_SQL,
  },
  {
    version: '012',
    name: 'fact_controls',
    sql: MIGRATION_012_FACT_CONTROLS_SQL,
  },
  {
    version: '013',
    name: 'fact_recording_pages',
    sql: MIGRATION_013_FACT_RECORDING_PAGES_SQL,
  },
  {
    version: '014',
    name: 'scoped_sessions',
    sql: MIGRATION_014_SCOPED_SESSIONS_SQL,
  },
  {
    version: '015',
    name: 'runtime_history_grants',
    sql: MIGRATION_015_RUNTIME_HISTORY_GRANTS_SQL,
  },
  {
    version: '016',
    name: 'reader_feedback_exposure',
    sql: MIGRATION_016_READER_FEEDBACK_EXPOSURE_SQL,
  },
  {
    version: '017',
    name: 'fact_closure_sources',
    sql: MIGRATION_017_FACT_CLOSURE_SOURCES_SQL,
  },
  {
    version: '018',
    name: 'index_fact_closure_witnesses',
    sql: MIGRATION_018_INDEX_FACT_CLOSURE_WITNESSES_SQL,
  },
  {
    version: '019',
    name: 'retain_window_source_receipts',
    sql: MIGRATION_019_RETAIN_WINDOW_SOURCE_RECEIPTS_SQL,
  },
  {
    version: '020',
    name: 'index_dense_candidates',
    sql: MIGRATION_020_INDEX_DENSE_CANDIDATES_SQL,
  },
  {
    version: '021',
    name: 'trajectory_search_and_effective_time',
    sql: MIGRATION_021_TRAJECTORY_SEARCH_SQL,
    backfill: backfillTrajectorySearch021,
  },
  {
    version: '022',
    name: 'observation_projection_receipt_time',
    sql: MIGRATION_022_OBSERVATION_PROJECTION_RECEIPT_TIME_SQL,
  },
  {
    version: '023',
    name: 'source_passages',
    sql: MIGRATION_023_SOURCE_PASSAGES_SQL,
    backfill: backfillSourcePassages023,
  },
  {
    version: '024',
    name: 'reader_evidence',
    sql: MIGRATION_024_READER_EVIDENCE_SQL,
  },
  {
    version: '025',
    name: 'bitemporal_fact_search',
    sql: MIGRATION_025_BITEMPORAL_FACT_SEARCH_SQL,
  },
  {
    version: '026',
    name: 'literal_observation_text',
    sql: MIGRATION_026_LITERAL_OBSERVATION_TEXT_SQL,
  },
  {
    version: '027',
    name: 'retain_worker_order',
    sql: MIGRATION_027_RETAIN_WORKER_ORDER_SQL,
  },
  {
    version: '028',
    name: 'scene_cues',
    sql: MIGRATION_028_SCENE_CUES_SQL,
  },
  {
    version: '029',
    name: 'mental_model_navigation_bm25',
    sql: MIGRATION_029_MENTAL_MODEL_NAVIGATION_BM25_SQL,
  },
  {
    version: '030',
    name: 'source_passage_bm25',
    sql: MIGRATION_030_SOURCE_PASSAGE_BM25_SQL,
  },
  {
    version: '031',
    name: 'bitemporal_bm25_plan',
    sql: MIGRATION_031_BITEMPORAL_BM25_PLAN_SQL,
  },
  {
    version: '032',
    name: 'cached_bm25_plans',
    sql: MIGRATION_032_CACHED_BM25_PLANS_SQL,
  },
  {
    version: '033',
    name: 'passage_publication_view',
    sql: MIGRATION_033_PASSAGE_PUBLICATION_VIEW_SQL,
  },
  {
    version: '034',
    name: 'fact_assertion_groups',
    sql: MIGRATION_034_FACT_ASSERTION_GROUPS_SQL,
  },
  {
    version: '035',
    name: 'unified_cls_v9',
    sql: MIGRATION_035_UNIFIED_CLS_V9_SQL,
  },
  {
    version: '036',
    name: 'fact_lineage',
    sql: MIGRATION_036_FACT_LINEAGE_SQL,
  },
  {
    version: '037',
    name: 'b1_trust_and_fences',
    sql: MIGRATION_037_B1_TRUST_AND_FENCES_SQL,
  },
  {
    version: '038',
    name: 'q03_r3_parity_and_fences',
    sql: MIGRATION_038_Q03_R3_PARITY_AND_FENCES_SQL,
  },
]

/** Summary returned after running schema migrations. */
export interface MigrationRunSummary {
  readonly applied: readonly string[]
  readonly alreadyApplied: readonly string[]
}

/**
 * Apply all pending migrations idempotently inside per-migration transactions using the
 * schema-owner migration client, verifying checksum integrity of previously applied versions.
 * @param client - `PoolClient` authenticated as `memory_migrator` (table owner).
 * @param sourceSpanMaxCodePoints - Resolved maximum source span size for data backfill.
 * @returns Lists of newly applied and previously applied migration versions.
 */
export async function runMigrations(client: PoolClient, sourceSpanMaxCodePoints?: number): Promise<MigrationRunSummary> {
  // Serialize concurrent startup migration calls across replicas/workers via a PG advisory lock.
  await client.query('SELECT pg_advisory_lock(hashtext(\'orsus_memory_pg_schema_migrations\'))')
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS memory.schema_migrations (
        version text PRIMARY KEY,
        name text NOT NULL,
        checksum_sha256 text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `)

    const existingRes = await client.query<{ version: string; checksum_sha256: string }>(
      'SELECT version, checksum_sha256 FROM memory.schema_migrations ORDER BY version ASC',
    )
    const existing = new Map(existingRes.rows.map(r => [r.version, r.checksum_sha256]))

    const applied: string[] = []
    const alreadyApplied: string[] = []

    for (const migration of MEMORY_PG_MIGRATIONS) {
      const checksum = sha256Hex(migration.sql)
      const recorded = existing.get(migration.version)
      if (recorded !== undefined) {
        if (recorded !== checksum) {
          throw new ConflictError(
            `Migration ${migration.version} (${migration.name}) checksum mismatch against applied schema`,
            { version: migration.version, expected: recorded, actual: checksum },
          )
        }
        alreadyApplied.push(migration.version)
        continue
      }

      await client.query('BEGIN')
      try {
        await client.query('SET LOCAL statement_timeout = 0; SET LOCAL max_parallel_maintenance_workers = 0; SET LOCAL max_parallel_workers_per_gather = 0')
        await client.query(migration.sql)
        await migration.backfill?.(client, sourceSpanMaxCodePoints)
        await client.query(
          `INSERT INTO memory.schema_migrations (version, name, checksum_sha256)
           VALUES ($1, $2, $3)`,
          [migration.version, migration.name, checksum],
        )
        await client.query('COMMIT')
        applied.push(migration.version)
      } catch (error) {
        try {
          await client.query('ROLLBACK')
        } catch (_rollbackErr) {
          // Ignore rollback errors after failed DDL statement.
        }
        throw error
      }
    }

    return { applied, alreadyApplied }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext(\'orsus_memory_pg_schema_migrations\'))')
  }
}

export { MIGRATION_001_SQL } from './001_initial_schema.ts'
export { MIGRATION_002_RLS_SQL } from './002_rls_policies.ts'
export { MIGRATION_003_LAYER0_SQL } from './003_layer0_passages_and_trajectories.ts'
export { MIGRATION_004_V3_SQL } from './004_memcells_and_mental_models.ts'
