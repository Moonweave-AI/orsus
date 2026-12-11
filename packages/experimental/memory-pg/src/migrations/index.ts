/** Ordered checksummed PostgreSQL schema migrations executed under the `memory_migrator` owner role. */

import type { PoolClient } from 'pg'
import { ConflictError } from '../errors.ts'
import { sha256Hex } from '../hashing.ts'
import { MIGRATION_001_SQL } from './001_initial_schema.ts'
import { MIGRATION_002_RLS_SQL } from './002_rls_policies.ts'
import { MIGRATION_003_LAYER0_SQL } from './003_layer0_passages_and_trajectories.ts'
import { MIGRATION_004_V3_SQL } from './004_memcells_and_mental_models.ts'

/** One immutable schema migration unit. */
export interface SqlMigration {
  readonly version: string
  readonly name: string
  readonly sql: string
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
 * @returns Lists of newly applied and previously applied migration versions.
 */
export async function runMigrations(client: PoolClient): Promise<MigrationRunSummary> {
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
        await client.query(migration.sql)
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
