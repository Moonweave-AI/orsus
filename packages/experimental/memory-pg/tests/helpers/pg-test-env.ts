/** Real PostgreSQL test environment helpers and deterministic async Promise-latch barriers. */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { createPgMemoryEngine } from '../../src/engine.ts'
import type { PgMemoryEngine } from '../../src/engine.ts'
import type { PgConnectionConfig, TenantContext } from '../../src/types.ts'

/** Deterministic single-use Promise latch used to hold one transaction while another executes. */
export interface AsyncLatch {
  /** Resolves when `release()` is invoked. */
  readonly promise: Promise<void>
  /** Unblock every waiter suspended on `promise`. */
  readonly release: () => void
  /** True once `release()` has been called. */
  readonly isReleased: () => boolean
}

/**
 * Create a deterministic Promise latch for interleaving real PostgreSQL transactions at
 * exact lock acquisition or pre-commit checkpoints without timing races.
 * @returns Latch object with `promise`, `release()`, and `isReleased()`.
 */
export function createLatch(): AsyncLatch {
  let released = false
  let resolveFn: () => void = () => {}
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve
  })
  return {
    promise,
    release: () => {
      if (!released) {
        released = true
        resolveFn()
      }
    },
    isReleased: () => released,
  }
}

/**
 * Create a unique per-test tenant context so concurrent or repeated test runs never collide.
 * @param prefix - Human-readable test prefix.
 * @param scopeSet - Optional restricted scope set for RLS testing.
 * @returns Isolated tenant context.
 */
export function createTestTenant(prefix: string, scopeSet?: readonly string[]): TenantContext {
  const tenantId = `test_${prefix}_${randomBytes(6).toString('hex')}`
  return scopeSet !== undefined ? { tenantId, scopeSet } : { tenantId }
}

/**
 * Read connection settings pointing to the real ParadeDB PG17 container started by `memory-system/infra`.
 * @param overrides - Optional connection overrides (e.g. `database` for backup restore verification).
 * @returns PostgreSQL connection configuration.
 */
export function getTestPgConfig(
  overrides: Partial<PgConnectionConfig> = {},
): PgConnectionConfig {
  return {
    host: process.env.MEMORY_PG_HOST ?? '127.0.0.1',
    port: Number(process.env.MEMORY_PG_PORT ?? '5439'),
    database: process.env.POSTGRES_DB ?? 'agent_memory',
    appUser: process.env.MEMORY_PG_APP_USER ?? 'memory_app',
    appPassword: process.env.MEMORY_PG_APP_PASSWORD ?? 'memory_app_dev',
    migratorUser: process.env.MEMORY_PG_MIGRATOR_USER ?? 'memory_migrator',
    migratorPassword: process.env.MEMORY_PG_MIGRATOR_PASSWORD ?? 'memory_migrator_dev',
    maxPoolSize: 16,
    statementTimeoutMs: 15_000,
    ...overrides,
  }
}

/**
 * Resolve the Docker server used by the test connection before invoking backup commands.
 * @returns Explicit container name or the single container publishing the configured test port.
 */
export async function getTestPgContainer(): Promise<string> {
  const explicit = process.env.MEMORY_PG_CONTAINER
  if (explicit) return explicit
  const { port } = getTestPgConfig()
  const { stdout } = await promisify(execFile)('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'])
  const [container, ...others] = stdout.trim().split('\n').filter(Boolean)
  if (container === undefined || others.length > 0) {
    throw new Error(`Set MEMORY_PG_CONTAINER for the PostgreSQL test server on port ${port}`)
  }
  return container
}

/**
 * Create a `PgMemoryEngine` connected to the real ParadeDB container and ensure migrations are applied.
 * @param overrides - Optional connection overrides.
 * @returns Migrated `PgMemoryEngine` ready for live integration tests.
 */
export async function createMigratedTestEngine(
  overrides: Partial<PgConnectionConfig> = {},
): Promise<PgMemoryEngine> {
  const engine = createPgMemoryEngine(getTestPgConfig(overrides))
  await engine.migrate()
  return engine
}

/** Isolated throwaway PostgreSQL database and migrated engine scoped to a single backup/restore test. */
export interface IsolatedTestDatabase {
  readonly container: string
  readonly database: string
  readonly engine: PgMemoryEngine
  readonly cleanup: () => Promise<void>
}

/**
 * Create a fresh, empty PostgreSQL database initialized with the container's extensions and roles
 * so tests never mutate or dump the shared `agent_memory` database.
 * @param prefix - Short lowercase identifier prefix for the temporary database name.
 * @param overrides - Optional connection pool or timeout overrides applied to the isolated engine.
 * @returns Isolated database metadata, migrated engine, and idempotent cleanup disposer.
 */
export async function createIsolatedTestDatabase(
  prefix: string,
  overrides: Partial<PgConnectionConfig> = {},
): Promise<IsolatedTestDatabase> {
  const execFileAsync = promisify(execFile)
  const container = await getTestPgContainer()
  const database = `memory_test_${prefix}_${randomBytes(4).toString('hex')}`
  await execFileAsync('docker', ['exec', container, 'createdb', '-U', 'postgres', database])
  try {
    await execFileAsync('docker', [
      'exec',
      container,
      'psql',
      '-U',
      'postgres',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql',
    ])
    const engine = await createMigratedTestEngine({ ...overrides, database })
    let cleaned = false
    return {
      container,
      database,
      engine,
      cleanup: async () => {
        if (cleaned) return
        cleaned = true
        try {
          await engine.close()
        } finally {
          await execFileAsync('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', database])
        }
      },
    }
  } catch (error: unknown) {
    await execFileAsync('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', database])
    throw error
  }
}

/**
 * Generate a deterministic unit-normalized vector of length `dim` with concentrated energy at
 * `peakIndex` (and optional small orthogonal perturbation) for reproducible pgvector tests.
 * @param dim - Vector dimensionality (e.g. 1024 or 2048).
 * @param peakIndex - Primary basis coordinate.
 * @param secondaryIndex - Optional secondary coordinate for controlled cosine similarity.
 * @param secondaryWeight - Weight on `secondaryIndex`.
 * @returns Unit-norm numeric vector of length `dim`.
 */
export function makeUnitBasisVector(
  dim: number,
  peakIndex: number,
  secondaryIndex?: number,
  secondaryWeight = 0.1,
): number[] {
  const vec = new Array<number>(dim).fill(0)
  vec[peakIndex % dim] = 1
  if (secondaryIndex !== undefined) {
    vec[secondaryIndex % dim] = (vec[secondaryIndex % dim] ?? 0) + secondaryWeight
  }
  let sumSq = 0
  for (const v of vec) sumSq += v * v
  const norm = Math.sqrt(sumSq)
  return vec.map(v => v / norm)
}

/**
 * Wait until a specific PostgreSQL predicate holds by polling with a bounded deadline
 * (used only to confirm a second transaction is actually waiting on a PG lock in `pg_locks`).
 * @param check - Async boolean check.
 * @param timeoutMs - Maximum wait duration.
 */
export async function waitUntil(
  check: () => Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25)
    })
  }
  throw new Error(`waitUntil timed out after ${String(timeoutMs)}ms`)
}
