/**
 * Schema + open-time helpers for the SQLite storage backend: the physical
 * layout version, monotonic transactional schema migrations with atomic
 * pre-migration file backups and rollback, the database open/configure
 * sequence (permissions, pragmas, version stamp/reject), and the unit metadata
 * tables. Unit record tables are created per descriptor in `unit.ts`.
 * @module @moonweaveai/orsus-storage-sqlite/schema
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { chmod, copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { StorageError } from '@moonweaveai/orsus-storage'

/**
 * The current on-disk physical layout version, stored in `PRAGMA user_version`.
 * Orthogonal to each unit's own `version` (stamped per unit in the `units`
 * row). Older versions migrate monotonically through
 * {@link STORAGE_SQLITE_MIGRATIONS}; future versions strictly reject.
 */
export const STORAGE_SQLITE_SCHEMA_VERSION = 2

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/** One monotonic physical-schema migration executed inside a `BEGIN IMMEDIATE` transaction. */
export interface StorageSqliteMigration {
  /** Exact `PRAGMA user_version` required immediately before this migration runs. */
  readonly fromVersion: number
  /** Next monotonic `PRAGMA user_version` (`fromVersion + 1`) stamped upon commit. */
  readonly toVersion: number
  /** Concise human-readable description recorded in `schema_migrations`. */
  readonly description: string
  /** Apply schema changes inside the caller's active transaction without issuing COMMIT or ROLLBACK. */
  readonly up: (db: DatabaseSync) => void
}

/** Optional overrides for {@link openDatabase}, primarily for deterministic migration testing. */
export interface OpenDatabaseOptions {
  /** Target physical schema version; defaults to {@link STORAGE_SQLITE_SCHEMA_VERSION}. */
  readonly targetVersion?: number
  /** Ordered migration registry; defaults to {@link STORAGE_SQLITE_MIGRATIONS}. */
  readonly migrations?: readonly StorageSqliteMigration[]
}

/**
 * Ordered monotonic physical-schema migrations from legacy SQLite layouts to
 * {@link STORAGE_SQLITE_SCHEMA_VERSION}. Every step preserves all existing
 * `units`, `unit_globals`, and unit record rows.
 */
export const STORAGE_SQLITE_MIGRATIONS: readonly StorageSqliteMigration[] = [
  {
    fromVersion: 1,
    toVersion: 2,
    description: 'Add schema_migrations audit log table',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version     INTEGER PRIMARY KEY,
          applied_at  TEXT NOT NULL,
          description TEXT NOT NULL
        ) STRICT
      `)
    },
  },
]

/**
 * Derive the atomic pre-migration backup file path for an on-disk database.
 * @param databasePath - Resolved filesystem path of the SQLite database file.
 * @param fromVersion - On-disk `PRAGMA user_version` prior to migration.
 * @returns Backup path of the form `<databasePath>.pre-migration-v<fromVersion>.bak`.
 */
export function preMigrationBackupPath(databasePath: string, fromVersion: number): string {
  return `${databasePath}.pre-migration-v${String(fromVersion)}.bak`
}

/* jscpd:ignore-start -- deliberately mirrors the session-query-sqlite open
   sequence. Each package owns a distinct database identity and schema, so a
   shared helper would couple otherwise independent storage providers (see the
   domain KV storage Agent Note's reuse audit). */
/**
 * Exclusively create a missing database file with owner-only permissions.
 * Existing files retain their modes, and errors other than `EEXIST` propagate.
 * `DatabaseSync` reopens by path, so this does not protect confidentiality or
 * integrity when another principal can replace the database entry in its
 * parent directory.
 */
async function createDatabaseFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** Copy `source` to `destination` atomically via a sibling temporary file. */
async function atomicCopyFile(source: string, destination: string): Promise<void> {
  const tempPath = `${destination}.tmp-${String(process.pid)}-${randomUUID()}`
  try {
    await copyFile(source, tempPath)
    if (process.platform !== 'win32') await chmod(tempPath, 0o600)
    await rename(tempPath, destination)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

/** Validate and return the exact monotonic migration chain from `fromVersion` to `targetVersion`. */
function planMigrations(
  path: string,
  fromVersion: number,
  targetVersion: number,
  migrations: readonly StorageSqliteMigration[],
): readonly StorageSqliteMigration[] {
  const byFrom = new Map<number, StorageSqliteMigration>()
  for (const step of migrations) {
    if (!Number.isSafeInteger(step.fromVersion) || !Number.isSafeInteger(step.toVersion)
      || step.toVersion !== step.fromVersion + 1 || byFrom.has(step.fromVersion)) {
      throw new StorageError(
        'migration-unsupported',
        `invalid storage migration registry entry v${String(step.fromVersion)} -> v${String(step.toVersion)}`,
      )
    }
    byFrom.set(step.fromVersion, step)
  }
  const chain: StorageSqliteMigration[] = []
  let cursor = fromVersion
  while (cursor < targetVersion) {
    const step = byFrom.get(cursor)
    if (step === undefined) {
      throw new StorageError(
        'migration-unsupported',
        `storage database at "${path}" has schema version ${String(fromVersion)} with no migration path to ${String(targetVersion)}`,
      )
    }
    chain.push(step)
    cursor = step.toVersion
  }
  return chain
}

/** Apply core pragmas to an open SQLite handle. */
function applyPragmas(db: DatabaseSync, journalMode: JournalMode): void {
  db.exec('PRAGMA foreign_keys = ON')
  // The validated union is safe to interpolate into a non-bindable PRAGMA.
  db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`)
}

/** Ensure the core metadata tables required by the target physical layout exist. */
function ensureMetadataTables(db: DatabaseSync, targetVersion: number): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS units (
      name    TEXT PRIMARY KEY,
      version INTEGER NOT NULL
    ) STRICT
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS unit_globals (
      unit  TEXT PRIMARY KEY REFERENCES units(name),
      value TEXT NOT NULL
    ) STRICT
  `)
  if (targetVersion >= 2) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     INTEGER PRIMARY KEY,
        applied_at  TEXT NOT NULL,
        description TEXT NOT NULL
      ) STRICT
    `)
  }
}

/** Record an applied migration when `schema_migrations` exists in the database. */
function recordSchemaMigration(db: DatabaseSync, version: number, description: string): void {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  ).get() as { name: string } | undefined
  if (table === undefined) return
  db.prepare(
    'INSERT OR REPLACE INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)',
  ).run(version, new Date().toISOString(), description)
}

/**
 * Migrate a populated sibling `cantilune.sqlite` into a missing `orsus.sqlite` before opening it.
 * Checkpoints any active WAL frames first so all committed data travels intact; preserves the legacy file as backup.
 */
async function migrateLegacyCantiluneDatabase(actual: string): Promise<void> {
  if (basename(actual) !== 'orsus.sqlite' || existsSync(actual)) return
  const legacyPath = join(dirname(actual), 'cantilune.sqlite')
  if (!existsSync(legacyPath)) return
  const legacyStat = await stat(legacyPath)
  if (legacyStat.size === 0) return
  let checkpointed = false
  try {
    const legacyDb = new DatabaseSync(legacyPath)
    try {
      legacyDb.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      checkpointed = true
    } finally {
      legacyDb.close()
    }
  } catch (_checkpointError) {
    // A read-only legacy database still copies intact alongside any sibling WAL file below.
  }
  await atomicCopyFile(legacyPath, actual)
  if (!checkpointed) {
    const legacyWal = `${legacyPath}-wal`
    if (existsSync(legacyWal)) {
      await atomicCopyFile(legacyWal, `${actual}-wal`)
    }
  }
}

/**
 * Open the database and apply its schema, migrations, and pragmas. Missing
 * directories and database files are created owner-only (`:memory:` skips
 * filesystem setup). A zero `user_version` is initialized and stamped with
 * `targetVersion`. Older on-disk versions are backed up atomically to
 * `<path>.pre-migration-v<old>.bak` and migrated monotonically inside a
 * `BEGIN IMMEDIATE` transaction; if migration throws, the pre-migration file
 * is restored atomically. Future unknown versions (`version > targetVersion`)
 * strictly reject without modifying the file.
 * @param path - the SQLite database file to open, or `:memory:`.
 * @param journalMode - validated journal pragma.
 * @param options - optional target schema version and migration registry overrides.
 * @returns the open handle with pragmas applied and metadata tables ensured.
 */
export async function openDatabase(
  path: string,
  journalMode: JournalMode,
  options: OpenDatabaseOptions = {},
): Promise<DatabaseSync> {
  const targetVersion = options.targetVersion ?? STORAGE_SQLITE_SCHEMA_VERSION
  const migrations = options.migrations ?? STORAGE_SQLITE_MIGRATIONS
  const actual = path === ':memory:' ? path : resolve(path)
  if (actual !== ':memory:') {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await migrateLegacyCantiluneDatabase(actual)
    await createDatabaseFile(actual)
  }
  let db = new DatabaseSync(actual)
  let backupPath: string | undefined
  let onDisk: number
  try {
    // `PRAGMA user_version` always returns exactly one row { user_version }.
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
    onDisk = versionRow.user_version
    if (onDisk < 0 || onDisk > targetVersion) {
      throw new StorageError(
        'version-mismatch',
        `storage database at "${actual}" has schema version ${String(onDisk)}, newer than supported version ${String(targetVersion)}`,
      )
    }
    if (onDisk === 0 || onDisk === targetVersion) {
      applyPragmas(db, journalMode)
      ensureMetadataTables(db, targetVersion)
      if (onDisk === 0) {
        recordSchemaMigration(db, targetVersion, 'Initial schema layout')
        // Stamp fresh databases LAST: the stamp asserts the layout is complete,
        // so a failure above must leave the medium unstamped (a re-open after
        // the obstruction is cleared retries materialization from scratch).
        db.exec(`PRAGMA user_version = ${String(targetVersion)}`)
      }
      return db
    }
    const chain = planMigrations(actual, onDisk, targetVersion, migrations)
    if (actual !== ':memory:') {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch (_error) {
        // Databases not currently in WAL mode do not require WAL checkpointing.
      }
      db.close()
      backupPath = preMigrationBackupPath(actual, onDisk)
      await atomicCopyFile(actual, backupPath)
      db = new DatabaseSync(actual)
    }
    applyPragmas(db, journalMode)
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const step of chain) {
        step.up(db)
        recordSchemaMigration(db, step.toVersion, step.description)
      }
      ensureMetadataTables(db, targetVersion)
      db.exec(`PRAGMA user_version = ${String(targetVersion)}`)
      db.exec('COMMIT')
    } catch (migrationError) {
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch (_rollbackError) {
          // File restoration below supersedes in-memory rollback when on disk.
        }
      }
      db.close()
      if (backupPath !== undefined && actual !== ':memory:') {
        try {
          await atomicCopyFile(backupPath, actual)
          await rm(`${actual}-wal`, { force: true })
          await rm(`${actual}-shm`, { force: true })
        } catch (restoreError) {
          throw new StorageError(
            'commit-uncertain',
            `storage database migration from v${String(onDisk)} to v${String(targetVersion)} failed and backup restore failed`,
            { cause: new AggregateError([migrationError, restoreError]) },
          )
        }
      }
      throw new StorageError(
        'migration-unsupported',
        `storage database migration from v${String(onDisk)} to v${String(targetVersion)} failed and was rolled back`,
        { cause: migrationError },
      )
    }
    return db
  } catch (error: unknown) {
    try {
      db.close()
    } catch (_closeError) {
      // Handle may already have been closed during migration failure cleanup.
    }
    throw error
  }
}
/* jscpd:ignore-end */

/**
 * Physical table name for one unit table. Both segments are validated against
 * `UNIT_NAME_RE` before reaching this, so the result is safe to interpolate
 * into DDL and prepared-statement text.
 * @param unit - Validated unit name.
 * @param table - Validated table name.
 * @returns the `u_<unit>_<table>` identifier.
 */
export function recordTableName(unit: string, table: string): string {
  return `u_${unit}_${table}`
}
