/** Real PostgreSQL test environment helpers and deterministic async Promise-latch barriers. */

import { execFile, execFileSync } from 'node:child_process'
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

/** Docker label that `scripts/memory-pg-test-server.ts` puts on a disposable test server. */
export const MEMORY_PG_TEST_LABEL = { key: 'orsus.memory-pg.purpose', value: 'test' } as const

/** Disposable PostgreSQL test server named by the environment and verified through Docker. */
export interface TestPgServer {
  readonly host: string
  readonly port: number
  readonly container: string
}

/** Labels and published ports of a container, as `docker inspect` reports them. */
export interface TestPgContainerFacts {
  readonly labels: Readonly<Record<string, string>> | null
  readonly ports: Readonly<Record<string, ReadonlyArray<{ readonly HostIp: string; readonly HostPort: string }> | null>> | null
}

const inspectContainer = (container: string): TestPgContainerFacts => {
  const stdout = execFileSync('docker', ['inspect', '--format', '{{json .Config.Labels}}\t{{json .NetworkSettings.Ports}}', container], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const [labels = 'null', ports = 'null'] = stdout.trim().split('\t')
  return { labels: JSON.parse(labels) as TestPgContainerFacts['labels'], ports: JSON.parse(ports) as TestPgContainerFacts['ports'] }
}

/**
 * Resolve the test server from `MEMORY_PG_HOST`, `MEMORY_PG_PORT` and `MEMORY_PG_CONTAINER`. There is no default server:
 * the container must carry {@link MEMORY_PG_TEST_LABEL} and publish port 5432 at exactly the configured address, so the
 * suites' connections and the `docker exec` commands of their child processes reach the same disposable server.
 * @param env - Environment to read.
 * @param inspect - Reads the container's labels and published ports.
 * @returns The verified server.
 */
export function resolveTestPgServer(
  env: Readonly<Record<string, string | undefined>> = process.env,
  inspect: (container: string) => TestPgContainerFacts = inspectContainer,
): TestPgServer {
  const host = env.MEMORY_PG_HOST ?? '127.0.0.1'
  const port = env.MEMORY_PG_PORT ?? ''
  const container = env.MEMORY_PG_CONTAINER ?? ''
  if (port === '' || container === '') {
    throw new Error(
      'Memory PostgreSQL suites need a disposable test server: run `pnpm run memory-pg:test-server start` and export the '
      + 'MEMORY_PG_HOST, MEMORY_PG_PORT and MEMORY_PG_CONTAINER it prints. The suites have no default server.',
    )
  }
  let facts: TestPgContainerFacts
  try {
    facts = inspect(container)
  } catch (error: unknown) {
    throw new Error(`docker inspect ${container} failed; MEMORY_PG_CONTAINER must name a running test server`, { cause: error })
  }
  if (facts.labels?.[MEMORY_PG_TEST_LABEL.key] !== MEMORY_PG_TEST_LABEL.value) {
    throw new Error(`${container} lacks the label ${MEMORY_PG_TEST_LABEL.key}=${MEMORY_PG_TEST_LABEL.value}; refusing to use a server that is not a disposable test server`)
  }
  const bindings = facts.ports?.['5432/tcp'] ?? []
  if (!bindings.some(binding => binding.HostPort === port && [host, '0.0.0.0', ''].includes(binding.HostIp))) {
    throw new Error(`${container} does not publish 5432 at ${host}:${port}; MEMORY_PG_HOST and MEMORY_PG_PORT must name that container's port`)
  }
  return { host, port: Number(port), container }
}

let verifiedServer: { readonly key: string; readonly server: TestPgServer } | undefined

function verifiedTestPgServer(): TestPgServer {
  const key = [process.env.MEMORY_PG_HOST, process.env.MEMORY_PG_PORT, process.env.MEMORY_PG_CONTAINER].join('|')
  if (verifiedServer?.key !== key) verifiedServer = { key, server: resolveTestPgServer() }
  return verifiedServer.server
}

/**
 * Read connection settings for the verified disposable test server (see {@link resolveTestPgServer}).
 * @param overrides - Optional connection overrides (e.g. `database` for backup restore verification).
 * @returns PostgreSQL connection configuration.
 */
export function getTestPgConfig(
  overrides: Partial<PgConnectionConfig> = {},
): PgConnectionConfig {
  const server = verifiedTestPgServer()
  return {
    host: server.host,
    port: server.port,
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
 * Name the Docker container of the verified test server for backup and restore commands.
 * @returns The container named by `MEMORY_PG_CONTAINER`, after {@link resolveTestPgServer} verified it.
 */
export function getTestPgContainer(): string {
  return verifiedTestPgServer().container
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

/**
 * Run the server init script (extensions, roles, grants and RLS helpers) in one database of the test server. The script
 * rewrites cluster-wide role settings, and concurrent runs fail with `tuple concurrently updated`, so every run holds
 * the lock file `/tmp/orsus-memory-init.lock` inside the server's container (as `restore_with_tombstones.sh` does).
 * @param container - Container of the verified test server.
 * @param database - Database to initialize.
 */
export async function initializeTestDatabase(container: string, database: string): Promise<void> {
  await promisify(execFile)('docker', [
    'exec', container, 'flock', '/tmp/orsus-memory-init.lock',
    'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql',
  ])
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
  const container = getTestPgContainer()
  const database = `memory_test_${prefix}_${randomBytes(4).toString('hex')}`
  await execFileAsync('docker', ['exec', container, 'createdb', '-U', 'postgres', database])
  try {
    await initializeTestDatabase(container, database)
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
