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
import { chmod, copyFile, mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'
import { StorageError, UNIT_NAME_RE } from '@moonweaveai/orsus-storage'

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
  /** How long every connection waits for another connection's lock; defaults to {@link DEFAULT_BUSY_TIMEOUT_MS}. */
  readonly busyTimeoutMs?: number
}

/** Lock waiting time of a connection whose caller states none. */
export const DEFAULT_BUSY_TIMEOUT_MS = 5_000

/** Open one connection that waits for another connection's lock instead of failing at once. */
function connect(path: string, busyTimeoutMs: number): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA busy_timeout = ${String(Math.trunc(busyTimeoutMs))}`)
  } catch (error) {
    db.close()
    throw error
  }
  return db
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
    await renameWithRetry(tempPath, destination)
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

/** Sibling legacy SQLite filenames inspected in priority order when converging `orsus.sqlite`. */
const LEGACY_SQLITE_SIBLINGS = ['cantilune.sqlite', 'dsh.sqlite'] as const

/** Legacy file-storage JSON dumps imported idempotently into `orsus.sqlite` when missing. */
const LEGACY_JSON_STORAGE_FILES = [
  'space.json',
  'workspace.json',
  'chat_channel.json',
  'circle.json',
  'role.json',
  'role_template.json',
  'planner_blocks.json',
  'data_files.json',
  'org_pages_space_binding.json',
  'member_preferences.json',
] as const

/**
 * Dumps imported once per database, whatever happens to the file later, so reminders and records deleted since never
 * return. The database may already hold records of the same unit: `orsus web` kept these units in files while Desktop
 * kept its own in the database of the same home.
 */
const ONE_TIME_JSON_STORAGE_FILES = [
  'schedule.json',
  'schedule_dispatch.json',
  'data_tree.json',
  'feed_subscriptions.json',
  'project_graph.json',
  'space_session_scope.json',
  'project_dispatch_decisions.json',
  'project_execution_sessions.json',
  'task_planning_sessions.json',
  'native_reviews.json',
  'native_project_runs.json',
  'native_producer_continuations.json',
  'workspace_change_review.json',
] as const

const SAFE_UNIT_TABLE_RE = /^u_[a-z][a-z0-9_]*$/

interface TableInfoRow {
  readonly name: string
  readonly pk: number
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasSchemaMigrationsTable(db: DatabaseSync): boolean {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  ).get() as { name: string } | undefined
  return table !== undefined
}

/** Record an applied migration when `schema_migrations` exists in the database. */
function recordSchemaMigration(db: DatabaseSync, version: number, description: string): void {
  if (!hasSchemaMigrationsTable(db)) return
  db.prepare(
    'INSERT OR REPLACE INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)',
  ).run(version, new Date().toISOString(), description)
}

/** Check whether an idempotent convergence watermark is already stamped in `schema_migrations`. */
function hasMigrationMarker(db: DatabaseSync, marker: string): boolean {
  if (!hasSchemaMigrationsTable(db)) return false
  const row = db.prepare(
    'SELECT version FROM schema_migrations WHERE description = ? LIMIT 1',
  ).get(marker) as { version: number } | undefined
  return row !== undefined
}

/**
 * Derive a deterministic negative integer slot in `schema_migrations` so
 * convergence watermarks never collide with positive schema versions.
 */
function markerVersionId(marker: string): number {
  let hash = 2_166_136_261
  for (let index = 0; index < marker.length; index++) {
    hash ^= marker.charCodeAt(index)
    hash = Math.imul(hash, 16_777_619)
  }
  const unsigned = (hash >>> 0) || 1
  return -unsigned
}

/** Stamp an idempotent convergence watermark in `schema_migrations` without touching `PRAGMA user_version`. */
function stampMigrationMarker(db: DatabaseSync, marker: string): void {
  if (!hasSchemaMigrationsTable(db) || hasMigrationMarker(db, marker)) return
  let slot = markerVersionId(marker)
  const check = db.prepare('SELECT description FROM schema_migrations WHERE version = ?')
  while (true) {
    const existing = check.get(slot) as { description: string } | undefined
    if (existing === undefined || existing.description === marker) break
    slot -= 1
  }
  db.prepare(
    'INSERT OR REPLACE INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)',
  ).run(slot, new Date().toISOString(), marker)
}

/** Best-effort WAL checkpoint so sibling database reads observe all committed WAL frames. */
function tryCheckpointDatabase(databasePath: string, busyTimeoutMs: number): boolean {
  try {
    const handle = connect(databasePath, busyTimeoutMs)
    try {
      handle.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      return true
    } finally {
      handle.close()
    }
  } catch (_checkpointError) {
    // A read-only or non-WAL database can still be copied or read safely.
    return false
  }
}

/**
 * Migrate a populated sibling `cantilune.sqlite` or `dsh.sqlite` into a missing `orsus.sqlite` before opening it.
 * Checkpoints any active WAL frames first so all committed data travels intact; preserves the legacy file as backup.
 */
async function migrateLegacyCantiluneDatabase(actual: string, busyTimeoutMs: number): Promise<void> {
  if (basename(actual) !== 'orsus.sqlite' || existsSync(actual)) return
  const storageDir = dirname(actual)
  for (const siblingName of LEGACY_SQLITE_SIBLINGS) {
    const legacyPath = join(storageDir, siblingName)
    if (!existsSync(legacyPath)) continue
    const legacyStat = await stat(legacyPath)
    if (legacyStat.size === 0) continue
    const checkpointed = tryCheckpointDatabase(legacyPath, busyTimeoutMs)
    await atomicCopyFile(legacyPath, actual)
    if (!checkpointed) {
      const legacyWal = `${legacyPath}-wal`
      if (existsSync(legacyWal)) {
        await atomicCopyFile(legacyWal, `${actual}-wal`)
      }
    }
    return
  }
}

function readTableInfo(db: DatabaseSync, schema: 'main' | 'legacy_merge', tableName: string): readonly TableInfoRow[] {
  const rows = db.prepare(`PRAGMA ${schema}.table_info("${tableName}")`).all()
  const info: TableInfoRow[] = []
  for (const row of rows) {
    if (typeof row['name'] === 'string' && typeof row['pk'] === 'number') {
      info.push({ name: row['name'], pk: row['pk'] })
    }
  }
  return info
}

function listMergeableTables(db: DatabaseSync, schema: 'main' | 'legacy_merge'): ReadonlyMap<string, string> {
  const rows = db.prepare(
    `SELECT name, sql FROM ${schema}.sqlite_master WHERE type = 'table' AND name LIKE 'u\\_%' ESCAPE '\\'`,
  ).all() as Array<{ name: string; sql: string | null }>
  const tables = new Map<string, string>()
  for (const row of rows) {
    if (SAFE_UNIT_TABLE_RE.test(row.name) && typeof row.sql === 'string' && row.sql.length > 0) {
      tables.set(row.name, row.sql)
    }
  }
  return tables
}

function tableHasRows(db: DatabaseSync, schema: 'main' | 'legacy_merge', tableName: string): boolean {
  const row = db.prepare(`SELECT 1 AS present FROM ${schema}."${tableName}" LIMIT 1`).get() as { present: number } | undefined
  return row !== undefined
}

function primaryKeyColumn(columns: readonly TableInfoRow[]): string | undefined {
  const pkCols = columns.filter(col => col.pk > 0).sort((left, right) => left.pk - right.pk)
  if (pkCols.length === 1 && pkCols[0] !== undefined) return pkCols[0].name
  if (columns.some(col => col.name === 'key')) return 'key'
  return undefined
}

function rewriteCreateTableIfNotExists(sql: string): string {
  return sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i, 'CREATE TABLE IF NOT EXISTS ')
}

function siblingHasMissingRows(
  db: DatabaseSync,
  mainTables: ReadonlyMap<string, string>,
  legacyTables: ReadonlyMap<string, string>,
): boolean {
  const legacyHasUnits = db.prepare(
    "SELECT name FROM legacy_merge.sqlite_master WHERE type = 'table' AND name = 'units'",
  ).get() !== undefined
  if (legacyHasUnits) {
    const missingUnit = db.prepare(
      'SELECT 1 AS present FROM legacy_merge.units s WHERE NOT EXISTS (SELECT 1 FROM main.units m WHERE m.name = s.name) LIMIT 1',
    ).get()
    if (missingUnit !== undefined) return true
  }
  const legacyHasGlobals = db.prepare(
    "SELECT name FROM legacy_merge.sqlite_master WHERE type = 'table' AND name = 'unit_globals'",
  ).get() !== undefined
  if (legacyHasGlobals) {
    const missingGlobal = db.prepare(
      'SELECT 1 AS present FROM legacy_merge.unit_globals s WHERE NOT EXISTS (SELECT 1 FROM main.unit_globals m WHERE m.unit = s.unit) LIMIT 1',
    ).get()
    if (missingGlobal !== undefined) return true
  }
  for (const [tableName] of legacyTables) {
    if (!mainTables.has(tableName)) {
      if (tableHasRows(db, 'legacy_merge', tableName)) return true
      continue
    }
    const legacyCols = readTableInfo(db, 'legacy_merge', tableName)
    const mainCols = readTableInfo(db, 'main', tableName)
    const pkCol = primaryKeyColumn(legacyCols)
    if (pkCol === undefined || !mainCols.some(col => col.name === pkCol)) continue
    const missingRow = db.prepare(
      `SELECT 1 AS present FROM legacy_merge."${tableName}" s WHERE NOT EXISTS (SELECT 1 FROM main."${tableName}" m WHERE m."${pkCol}" = s."${pkCol}") LIMIT 1`,
    ).get()
    if (missingRow !== undefined) return true
  }
  return false
}

/**
 * Merge any missing unit rows from sibling `cantilune.sqlite` / `dsh.sqlite` databases into an existing `orsus.sqlite`.
 * Runs at most once per sibling `(size, mtimeMs)` watermark recorded in `schema_migrations`, creates
 * `<actual>.pre-merge.bak` before writing when missing rows exist, and never overwrites existing primary keys.
 */
async function mergeLegacySiblingDatabases(actual: string, db: DatabaseSync, busyTimeoutMs: number): Promise<void> {
  if (basename(actual) !== 'orsus.sqlite') return
  const storageDir = dirname(actual)
  for (const siblingName of LEGACY_SQLITE_SIBLINGS) {
    const legacyPath = join(storageDir, siblingName)
    if (!existsSync(legacyPath)) continue
    const legacyStat = await stat(legacyPath)
    if (!legacyStat.isFile() || legacyStat.size === 0) continue
    const marker = `legacy-sqlite-merge:${siblingName}:${String(legacyStat.size)}:${String(Math.trunc(legacyStat.mtimeMs))}`
    if (hasMigrationMarker(db, marker)) continue

    tryCheckpointDatabase(legacyPath, busyTimeoutMs)
    let attached = false
    try {
      db.prepare('ATTACH DATABASE ? AS legacy_merge').run(legacyPath)
      attached = true
      const mainTables = listMergeableTables(db, 'main')
      const legacyTables = listMergeableTables(db, 'legacy_merge')
      if (!siblingHasMissingRows(db, mainTables, legacyTables)) {
        stampMigrationMarker(db, marker)
        continue
      }

      const preMergeBackup = `${actual}.pre-merge.bak`
      if (!existsSync(preMergeBackup)) {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
        } catch (_checkpointError) {
          // Rollback journal modes do not need WAL checkpointing before backup copy.
        }
        await atomicCopyFile(actual, preMergeBackup)
      }

      db.exec('BEGIN IMMEDIATE')
      try {
        const legacyHasUnits = db.prepare(
          "SELECT name FROM legacy_merge.sqlite_master WHERE type = 'table' AND name = 'units'",
        ).get() !== undefined
        if (legacyHasUnits) {
          db.exec('INSERT OR IGNORE INTO main.units (name, version) SELECT name, version FROM legacy_merge.units')
        }
        const legacyHasGlobals = db.prepare(
          "SELECT name FROM legacy_merge.sqlite_master WHERE type = 'table' AND name = 'unit_globals'",
        ).get() !== undefined
        if (legacyHasGlobals) {
          db.exec(
            'INSERT OR IGNORE INTO main.unit_globals (unit, value) SELECT unit, value FROM legacy_merge.unit_globals WHERE unit IN (SELECT name FROM main.units)',
          )
          const legacyWsGlobal = db.prepare(
            "SELECT value FROM legacy_merge.unit_globals WHERE unit = 'workspace'",
          ).get() as { value: string } | undefined
          if (legacyWsGlobal !== undefined) {
            try {
              mergeWorkspaceGlobalLists(db, JSON.parse(legacyWsGlobal.value))
            } catch (_parseError) {
              // Ignore malformed legacy workspace global JSON.
            }
          }
        }
        for (const [tableName, legacySql] of legacyTables) {
          const legacyCols = readTableInfo(db, 'legacy_merge', tableName)
          if (!mainTables.has(tableName)) {
            if (!tableHasRows(db, 'legacy_merge', tableName)) continue
            db.exec(rewriteCreateTableIfNotExists(legacySql))
          }
          const mainCols = readTableInfo(db, 'main', tableName)
          const mainColNames = new Set(mainCols.map(col => col.name))
          const commonCols = legacyCols.map(col => col.name).filter(col => mainColNames.has(col))
          if (commonCols.length === 0) continue
          const colList = commonCols.map(col => `"${col}"`).join(', ')
          db.exec(`INSERT OR IGNORE INTO main."${tableName}" (${colList}) SELECT ${colList} FROM legacy_merge."${tableName}"`)
        }
        stampMigrationMarker(db, marker)
        db.exec('COMMIT')
      } catch (mergeError) {
        if (db.isTransaction) {
          try {
            db.exec('ROLLBACK')
          } catch (_rollbackError) {
            // Propagate original merge error after best-effort rollback.
          }
        }
        throw mergeError
      }
    } finally {
      if (attached) {
        try {
          db.exec('DETACH DATABASE legacy_merge')
        } catch (_detachError) {
          // Connection teardown handles any lingering attachment if detach fails.
        }
      }
    }
  }
}

/**
 * Import missing key-value entries from sibling legacy file-storage JSON dumps (`storages/*.json`) into `db`.
 * Uses `INSERT OR IGNORE` so existing SQLite rows are never overwritten and records a per-file `(size, mtimeMs)`
 * watermark in `schema_migrations` so each dump is imported at most once.
 * Reminders, data trees, subscriptions, and work records are taken over once per database, even when their file changes later.
 * A dump whose unit version differs from the stored one is left alone, because its records may have another form.
 * @param storageDir - directory containing the SQLite database and sibling legacy `*.json` unit dumps.
 * @param db - open SQLite database handle with metadata tables initialized.
 * @returns number of record or global entries newly inserted from legacy JSON dumps.
 */
export async function importLegacyJsonStorages(storageDir: string, db: DatabaseSync): Promise<number> {
  let importedCount = 0
  const storedVersion = db.prepare('SELECT version FROM units WHERE name = ?')
  const oneTime: ReadonlySet<string> = new Set(ONE_TIME_JSON_STORAGE_FILES)
  for (const filename of [...LEGACY_JSON_STORAGE_FILES, ...ONE_TIME_JSON_STORAGE_FILES]) {
    const filePath = join(storageDir, filename)
    if (!existsSync(filePath)) continue
    let fileStat
    try {
      fileStat = await stat(filePath)
    } catch (_statError) {
      // Skip files that disappeared concurrently during startup scan.
      continue
    }
    if (!fileStat.isFile() || fileStat.size === 0) continue
    const marker = oneTime.has(filename)
      ? `legacy-json-import:${filename}:once`
      : `legacy-json-import:${filename}:${String(fileStat.size)}:${String(Math.trunc(fileStat.mtimeMs))}`
    if (hasMigrationMarker(db, marker)) continue

    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(filePath, 'utf8'))
    } catch (_parseError) {
      // Malformed legacy dump must not block database startup.
      continue
    }
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed['unit'])) continue
    const unitName = parsed['unit']['name']
    const unitVersion = parsed['unit']['version']
    if (typeof unitName !== 'string' || !UNIT_NAME_RE.test(unitName)
      || typeof unitVersion !== 'number' || !Number.isSafeInteger(unitVersion) || unitVersion < 1) {
      continue
    }
    const stored = storedVersion.get(unitName) as { readonly version: number } | undefined
    if (stored !== undefined && stored.version !== unitVersion) continue
    const tablesRaw = parsed['tables']
    const tables = isPlainRecord(tablesRaw) ? tablesRaw : {}
    const globalValue = parsed['global']

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT OR IGNORE INTO units (name, version) VALUES (?, ?)').run(unitName, unitVersion)
      if (globalValue !== null && globalValue !== undefined) {
        const res = db.prepare(
          'INSERT OR IGNORE INTO unit_globals (unit, value) VALUES (?, ?)',
        ).run(unitName, JSON.stringify(globalValue))
        if (Number(res.changes) > 0) importedCount += 1
        else if (unitName === 'workspace') mergeWorkspaceGlobalLists(db, globalValue)
      }
      for (const [tableName, tableRecords] of Object.entries(tables)) {
        if (!UNIT_NAME_RE.test(tableName) || !isPlainRecord(tableRecords)) continue
        const physical = recordTableName(unitName, tableName)
        db.exec(`
          CREATE TABLE IF NOT EXISTS "${physical}" (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT
        `)
        const insertRow = db.prepare(`INSERT OR IGNORE INTO "${physical}" (key, value) VALUES (?, ?)`)
        for (const [key, value] of Object.entries(tableRecords)) {
          const res = insertRow.run(key, JSON.stringify(value))
          if (Number(res.changes) > 0) importedCount += 1
        }
      }
      stampMigrationMarker(db, marker)
      db.exec('COMMIT')
    } catch (importError) {
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch (_rollbackError) {
          // Propagate original import error after best-effort rollback.
        }
      }
      throw importError
    }
  }
  return importedCount
}

/** Merge deduplicated `archivedSessionIds` and `pinnedSessionIds` from an incoming legacy workspace global into `main.unit_globals`. */
function mergeWorkspaceGlobalLists(db: DatabaseSync, incoming: unknown): void {
  if (!isPlainRecord(incoming)) return
  const existingRow = db.prepare(
    "SELECT value FROM main.unit_globals WHERE unit = 'workspace'",
  ).get() as { value: string } | undefined
  if (existingRow === undefined) return
  let existing: unknown
  try {
    existing = JSON.parse(existingRow.value)
  } catch (_parseError) {
    return
  }
  if (!isPlainRecord(existing)) return
  let changed = false
  const next: Record<string, unknown> = { ...existing }
  for (const field of ['archivedSessionIds', 'pinnedSessionIds'] as const) {
    const incomingRaw = incoming[field]
    if (!Array.isArray(incomingRaw)) continue
    const incomingList: readonly unknown[] = incomingRaw
    const baseRaw = existing[field]
    const baseList: readonly unknown[] = Array.isArray(baseRaw) ? baseRaw : []
    const merged: string[] = []
    const seen = new Set<string>()
    for (const source of [baseList, incomingList]) {
      for (const item of source) {
        if (typeof item !== 'string' || seen.has(item)) continue
        seen.add(item)
        merged.push(item)
      }
    }
    if (
      !Array.isArray(existing[field])
      || merged.length !== baseList.length
      || merged.some((item, index) => baseList[index] !== item)
    ) {
      next[field] = merged
      changed = true
    }
  }
  if (changed) {
    db.prepare("UPDATE main.unit_globals SET value = ? WHERE unit = 'workspace'").run(JSON.stringify(next))
  }
}

function stringListEqual(left: readonly unknown[], right: readonly string[]): boolean {
  return left.length === right.length && right.every((item, index) => left[index] === item)
}

/**
 * Identify a stored workspace by its device and path, as `workspaceLocationKey` of `orsus-workspace` does.
 * @param record - parsed workspace record; a record without a location lies on the Host.
 * @param path - the record's directory path.
 * @returns the identity two records of the same folder share.
 */
function workspaceFolderKey(record: Record<string, unknown>, path: string): string {
  const location = record['location']
  if (!isPlainRecord(location) || location['kind'] === 'host') return `host:${path}`
  return `${String(location['kind'])}:${String(location['profileId'] ?? location['environmentId'])}:${path}`
}

/**
 * Reconcile workspace domain invariants across `unit_globals` (`unit = 'workspace'`) and
 * `u_workspace_workspaces` after legacy SQLite or JSON convergence:
 * - `workspaceIds` is a deduplicated bijection with `u_workspace_workspaces` keys,
 * - duplicate entries of one `path` on one device are consolidated into the highest-priority workspace while
 *   preserving all unclaimed historical `sessionIds`; the same path on two devices names two folders,
 * - every `sessionId` appears in at most one workspace record.
 * @param db - Open SQLite database handle.
 */
export function reconcileWorkspaceUnitInvariants(db: DatabaseSync): void {
  const hasWorkspacesTable = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'u_workspace_workspaces'",
  ).get() !== undefined
  if (!hasWorkspacesTable) return
  const globalRow = db.prepare(
    "SELECT value FROM unit_globals WHERE unit = 'workspace'",
  ).get() as { value: string } | undefined
  if (globalRow === undefined) return

  let globalParsed: unknown
  try {
    globalParsed = JSON.parse(globalRow.value)
  } catch (_parseError) {
    return
  }
  if (!isPlainRecord(globalParsed) || !Array.isArray(globalParsed['workspaceIds'])) return

  const rawRows = db.prepare(
    'SELECT key, value FROM u_workspace_workspaces',
  ).all() as Array<{ key: string; value: string }>
  const records = new Map<string, { raw: string; record: Record<string, unknown>; folder: string }>()
  for (const row of rawRows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.value)
    } catch (_parseError) {
      return
    }
    if (!isPlainRecord(parsed) || typeof parsed['path'] !== 'string') return
    records.set(row.key, { raw: row.value, record: parsed, folder: workspaceFolderKey(parsed, parsed['path']) })
  }

  const existingOrder = globalParsed['workspaceIds'] as unknown[]
  const priorityIds: string[] = []
  const queued = new Set<string>()
  for (const candidate of existingOrder) {
    if (typeof candidate !== 'string' || queued.has(candidate) || !records.has(candidate)) continue
    queued.add(candidate)
    priorityIds.push(candidate)
  }
  const orphanIds = [...records.keys()].filter(id => !queued.has(id)).sort()
  for (const orphan of orphanIds) {
    queued.add(orphan)
    priorityIds.push(orphan)
  }

  interface CanonicalWorkspace {
    readonly id: string
    readonly record: Record<string, unknown>
    readonly originalSessionIds: readonly unknown[] | undefined
    readonly sessionIds: string[] | undefined
  }
  const byFolder = new Map<string, CanonicalWorkspace>()
  const canonicalIds: string[] = []
  const claimedSessions = new Set<string>()
  const deleteIds: string[] = []

  for (const id of priorityIds) {
    const entry = records.get(id)
    if (entry === undefined) continue
    const rawSessions = Array.isArray(entry.record['sessionIds']) ? entry.record['sessionIds'] : undefined
    const unclaimed: string[] = []
    if (rawSessions !== undefined) {
      for (const sid of rawSessions) {
        if (typeof sid !== 'string' || claimedSessions.has(sid)) continue
        claimedSessions.add(sid)
        unclaimed.push(sid)
      }
    }
    const existing = byFolder.get(entry.folder)
    if (existing !== undefined) {
      if (unclaimed.length > 0 && existing.sessionIds !== undefined) {
        existing.sessionIds.push(...unclaimed)
      }
      deleteIds.push(id)
      continue
    }
    const canonical: CanonicalWorkspace = {
      id,
      record: entry.record,
      originalSessionIds: rawSessions,
      sessionIds: rawSessions === undefined ? undefined : unclaimed,
    }
    byFolder.set(entry.folder, canonical)
    canonicalIds.push(id)
  }

  const nextGlobal: Record<string, unknown> = { ...globalParsed, workspaceIds: canonicalIds }
  let globalChanged = !stringListEqual(existingOrder, canonicalIds)
  for (const field of ['archivedSessionIds', 'pinnedSessionIds'] as const) {
    const rawList = globalParsed[field]
    if (!Array.isArray(rawList)) continue
    const deduped: string[] = []
    const seen = new Set<string>()
    for (const item of rawList) {
      if (typeof item !== 'string' || seen.has(item)) continue
      seen.add(item)
      deduped.push(item)
    }
    if (!stringListEqual(rawList, deduped)) {
      nextGlobal[field] = deduped
      globalChanged = true
    }
  }

  const updatedRows: Array<{ id: string; serialized: string }> = []
  for (const canonical of byFolder.values()) {
    if (
      canonical.sessionIds !== undefined
      && canonical.originalSessionIds !== undefined
      && !stringListEqual(canonical.originalSessionIds, canonical.sessionIds)
    ) {
      updatedRows.push({
        id: canonical.id,
        serialized: JSON.stringify({ ...canonical.record, sessionIds: canonical.sessionIds }),
      })
    }
  }

  if (!globalChanged && deleteIds.length === 0 && updatedRows.length === 0) return

  db.exec('BEGIN IMMEDIATE')
  try {
    if (deleteIds.length > 0) {
      const del = db.prepare('DELETE FROM u_workspace_workspaces WHERE key = ?')
      for (const id of deleteIds) del.run(id)
    }
    if (updatedRows.length > 0) {
      const upd = db.prepare('UPDATE u_workspace_workspaces SET value = ? WHERE key = ?')
      for (const row of updatedRows) upd.run(row.serialized, row.id)
    }
    if (globalChanged) {
      db.prepare("UPDATE unit_globals SET value = ? WHERE unit = 'workspace'").run(JSON.stringify(nextGlobal))
    }
    db.exec('COMMIT')
  } catch (reconcileError) {
    if (db.isTransaction) {
      try {
        db.exec('ROLLBACK')
      } catch (_rollbackError) {
        // Propagate original reconcile error after best-effort rollback.
      }
    }
    throw reconcileError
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
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS
  const actual = path === ':memory:' ? path : resolve(path)
  if (actual !== ':memory:') {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await migrateLegacyCantiluneDatabase(actual, busyTimeoutMs)
    await createDatabaseFile(actual)
  }
  let db = connect(actual, busyTimeoutMs)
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
      if (actual !== ':memory:' && basename(actual) === 'orsus.sqlite' && targetVersion >= 2) {
        await mergeLegacySiblingDatabases(actual, db, busyTimeoutMs)
        await importLegacyJsonStorages(dirname(actual), db)
        reconcileWorkspaceUnitInvariants(db)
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
      db = connect(actual, busyTimeoutMs)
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
    if (actual !== ':memory:' && basename(actual) === 'orsus.sqlite' && targetVersion >= 2) {
      await mergeLegacySiblingDatabases(actual, db, busyTimeoutMs)
      await importLegacyJsonStorages(dirname(actual), db)
      reconcileWorkspaceUnitInvariants(db)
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
