/**
 * SQLite storage backend for the storage hub: one database file hosts every
 * routed unit, document-per-row (`key TEXT` / `value TEXT` JSON). Registers
 * as backend `sqlite`; the disposer unregisters first, then closes the medium.
 * @module @moonweaveai/orsus-storage-sqlite
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { StorageError, UNIT_NAME_RE, storageBackendServiceKey } from '@moonweaveai/orsus-storage'
import type { KvFacet, KvMigration, KvUnit, KvUnitDescriptor, StorageBackend } from '@moonweaveai/orsus-storage'
import { claimDatabase, type DatabaseOwnership } from './ownership.ts'
import { DatabaseStartupError, isBusyError, isDamageError } from './problems.ts'
import {
  assertNotEmptied,
  createBackup,
  damagedDatabaseError,
  databaseCondition,
  listBackups,
  restoreIfRequested,
} from './recovery.ts'
import { DEFAULT_BUSY_TIMEOUT_MS, openDatabase, recordTableName, type JournalMode, type OpenDatabaseOptions } from './schema.ts'
import { SqliteKvUnit } from './unit.ts'

export {
  STORAGE_SQLITE_MIGRATIONS,
  STORAGE_SQLITE_SCHEMA_VERSION,
  importLegacyJsonStorages,
  preMigrationBackupPath,
  type JournalMode,
  type OpenDatabaseOptions,
  type StorageSqliteMigration,
} from './schema.ts'
export {
  DatabaseStartupError,
  type DatabaseBackup,
  type DatabaseOwner,
  type DatabaseStartupProblem,
} from './problems.ts'
export { backupDirectory, listBackups, restoreRequestPath } from './recovery.ts'

/** Cordis plugin name. */
export const name = 'storage-sqlite'
/** The backend registers on the storage hub. */
export const inject = ['storage']

/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
  /**
   * How long each connection waits, in milliseconds, for a lock that another process holds, for example a virus
   * scanner or a database viewer. The wait blocks the process. @default 5000
   */
  busyTimeoutMs?: number
  /**
   * How long a start waits, in milliseconds, for another Orsus program to release the database, so that one that is
   * still ending does not refuse its successor. @default 8000
   */
  ownerWaitMs?: number
  /** Age in milliseconds at which the newest saved copy is replaced by a new one; 0 saves no copies. @default 21600000 */
  backupIntervalMs?: number
  /** Delay in milliseconds after a start before the first saved copy is considered. @default 60000 */
  backupStartDelayMs?: number
  /** Number of saved copies to keep. @default 3 */
  backupKeep?: number
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  path: z.string().required(),
  journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
  busyTimeoutMs: z.natural().default(DEFAULT_BUSY_TIMEOUT_MS),
  ownerWaitMs: z.natural().default(8_000),
  // Node runs a timer with a larger delay at once.
  backupIntervalMs: z.natural().max(2_147_483_647).default(6 * 60 * 60 * 1_000),
  backupStartDelayMs: z.natural().max(2_147_483_647).default(60_000),
  backupKeep: z.natural().min(1).default(3),
})

/**
 * The SQLite {@link StorageBackend}. Owns one `DatabaseSync` connection and
 * the open-unit table; `kv.open` validates names, enforces the per-unit
 * version stamp in `units`, and ensures the unit's record tables.
 */
export class SqliteStorageBackend implements StorageBackend {
  /** The key-value facet; the only shape this backend serves. */
  readonly kv: KvFacet = {
    open: descriptor => this.openUnit(descriptor), migrate: (descriptor, migration) => this.openUnit(descriptor, migration),
  }

  private readonly ready: Promise<DatabaseSync>
  /** Resolved database path, or `:memory:`. */
  private readonly path: string
  private backingUp: Promise<void> = Promise.resolve()
  /** Connection change count at the newest copy this process made. */
  private savedChanges: number | undefined
  /** Open (or still-opening) units by name; presence is the double-open guard. */
  private readonly units = new Map<string, Promise<SqliteKvUnit>>()
  private closing: Promise<void> | undefined
  private failure: StorageError | undefined

  /**
   * @param config - Validated plugin configuration.
   * @param openOptions - Optional physical schema target and migration overrides.
   */
  constructor(private readonly config: Config, openOptions?: OpenDatabaseOptions) {
    const settings = config as Required<Config>
    this.path = settings.path === ':memory:' ? settings.path : resolve(settings.path)
    this.ready = openDatabase(this.path, settings.journalMode, { busyTimeoutMs: settings.busyTimeoutMs, ...openOptions })
      .catch((error: unknown) => { throw this.explain(error) })
    // Mark the rejection handled: every primitive re-awaits `ready`, so an
    // open failure still surfaces to each caller; this guard only prevents an
    // unhandled-rejection crash when the failure precedes the first use.
    this.ready.catch(() => {})
  }

  /** Name a driver failure that a person can act on; other errors come back unchanged. */
  private explain(error: unknown): Error {
    const failure = error instanceof Error ? error : new Error(String(error))
    if (this.path === ':memory:') return failure
    // A migration wraps the driver failure that stopped it.
    const driver = failure instanceof StorageError && failure.cause !== undefined ? failure.cause : failure
    if (isBusyError(driver)) {
      const waitedMs = (this.config as Required<Config>).busyTimeoutMs
      return new DatabaseStartupError(
        'busy',
        `storage database "${this.path}" stayed locked by another program for ${String(waitedMs)} ms`,
        { kind: 'database-busy', databasePath: this.path, waitedMs },
        { cause: failure },
      )
    }
    // The same codes can come from a sibling database that is merged in, so this one is checked before it is named.
    if (isDamageError(driver) && databaseCondition(this.path) === 'damaged') return damagedDatabaseError(this.path, failure)
    return failure
  }

  /**
   * Wait for the database to be open.
   * @returns resolution once every unit can be opened.
   * @throws the open failure, as a {@link DatabaseStartupError} when a person can act on it.
   */
  async opened(): Promise<void> {
    await this.ready
  }

  /**
   * Save a copy when the newest one is older than the configured interval and this process changed data since its own
   * last copy. Calls run one after another; {@link close} waits for them.
   * @returns resolution after the copy, or at once when none is due.
   * @throws when the copy cannot be made; older copies stay.
   */
  backupIfDue(): Promise<void> {
    const next = this.backingUp.then(async () => {
      const settings = this.config as Required<Config>
      if (this.path === ':memory:' || this.closing !== undefined) return
      const db = await this.ready
      const newest = listBackups(this.path)[0]
      if (newest !== undefined && Date.now() - Date.parse(newest.createdAt) < settings.backupIntervalMs) return
      const changes = Number(db.prepare('SELECT total_changes() AS n').get()?.['n'])
      if (newest !== undefined && changes === this.savedChanges) return
      await createBackup(db, this.path, settings.backupKeep)
      this.savedChanges = changes
    })
    // The caller receives the failure; the chain only orders later copies and close.
    this.backingUp = next.catch(() => {})
    return next
  }

  private openUnit(descriptor: KvUnitDescriptor, migration?: KvMigration): Promise<KvUnit> {
    if (this.closing !== undefined) {
      return Promise.reject(new StorageError('closed', 'sqlite storage backend is closed'))
    }
    if (this.failure !== undefined) return Promise.reject(this.failure)
    if (!UNIT_NAME_RE.test(descriptor.name)) {
      return Promise.reject(new Error(`kv unit name '${descriptor.name}' violates ${UNIT_NAME_RE}`))
    }
    for (const table of descriptor.tables) {
      if (!UNIT_NAME_RE.test(table)) {
        return Promise.reject(new Error(`kv table name '${table}' in unit '${descriptor.name}' violates ${UNIT_NAME_RE}`))
      }
    }
    if (this.units.has(descriptor.name)) {
      return Promise.reject(new Error(`kv unit '${descriptor.name}' is already open (double-open is a caller bug)`))
    }
    // Reserve the name synchronously so a concurrent second open of the same
    // name rejects instead of racing past the guard during the awaits below.
    const pending = this.materializeUnit(descriptor, migration)
    this.units.set(descriptor.name, pending)
    pending.catch(() => this.units.delete(descriptor.name))
    return pending
  }

  private async materializeUnit(descriptor: KvUnitDescriptor, migration?: KvMigration): Promise<SqliteKvUnit> {
    const db = await this.ready
    this.assertHealthy()
    if (migration !== undefined && descriptor.version <= migration.fromVersion) throw new Error('A unit migration must increase its version')
    if (migration !== undefined) db.exec('BEGIN IMMEDIATE')
    try {
      const row = db.prepare('SELECT version FROM units WHERE name = ?').get(descriptor.name) as
      | { version: number }
      | undefined
      if (migration !== undefined && row?.version !== migration.fromVersion) {
        throw new StorageError('version-mismatch', `kv unit '${descriptor.name}' does not match its exact migration predecessor`)
      }
      if (row === undefined) {
        db.prepare('INSERT INTO units (name, version) VALUES (?, ?)').run(descriptor.name, descriptor.version)
      } else if (migration === undefined && row.version !== descriptor.version) {
        throw new StorageError(
          'version-mismatch',
          `kv unit '${descriptor.name}' is stamped version ${row.version} on the medium, incompatible with descriptor version ${descriptor.version}`,
        )
      }
      for (const table of descriptor.tables) {
      // Both segments passed UNIT_NAME_RE, so the identifier is safe in DDL.
        db.exec(`
        CREATE TABLE IF NOT EXISTS "${recordTableName(descriptor.name, table)}" (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT
      `)
      }
      const createUnit = (version: number) => new SqliteKvUnit(db, { ...descriptor, version }, () => {
        this.units.delete(descriptor.name)
      }, () => { this.assertHealthy() }, (error) => { this.failure = error }, error => this.explain(error))
      const unit = createUnit(migration?.fromVersion ?? descriptor.version)
      if (migration !== undefined) {
        unit.applyMutations(migration.prepare(structuredClone(unit.readSnapshot())))
        db.prepare('UPDATE units SET version = ? WHERE name = ? AND version = ?')
          .run(descriptor.version, descriptor.name, migration.fromVersion)
        db.exec('COMMIT')
        return createUnit(descriptor.version)
      }
      return unit
    } catch (error) {
      if (migration !== undefined && db.isTransaction) {
        try { db.exec('ROLLBACK') } catch (rollbackError) {
          this.failure = new StorageError('commit-uncertain', 'SQLite migration rollback failed; close and reopen the backend', {
            cause: new AggregateError([error, rollbackError]),
          })
          throw this.failure
        }
      }
      throw error
    }
  }

  private assertHealthy(): void {
    if (this.failure !== undefined) throw this.failure
  }

  /**
   * Close every open unit and release the database. Idempotent; concurrent
   * and repeated calls resolve once teardown finishes.
   * @returns resolution after the medium is released.
   */
  close(): Promise<void> {
    this.closing ??= this.doClose()
    return this.closing
  }

  private async doClose(): Promise<void> {
    let db: DatabaseSync
    try {
      db = await this.ready
    } catch {
      // The medium never opened; that failure already rejected the opener and
      // every unit call, so there is nothing left to release here.
      return
    }
    for (const pending of [...this.units.values()]) {
      const unit = await pending.catch(() => undefined)
      await unit?.close()
    }
    // A running copy reads this connection.
    await this.backingUp
    db.close()
  }
}

/** The launcher's profile name, which a refused second program prints; `orsus` when the composition has none. */
function programName(ctx: Context): string {
  const profile: unknown = ctx.get('profileContext')
  return typeof profile === 'object' && profile !== null && 'name' in profile && typeof profile.name === 'string'
    ? profile.name
    : 'orsus'
}

/** Whether the service can say which local address it serves. */
function hasOrigin(server: unknown): server is { getOrigin(): unknown } {
  return typeof server === 'object' && server !== null && 'getOrigin' in server && typeof server.getOrigin === 'function'
}

/** Record the local Web address once this program serves one, so that a refused program can point at it. */
function recordWebAddress(ctx: Context, ownership: DatabaseOwnership): void {
  ctx.inject(['webServer'], (child) => {
    const server: unknown = child.get('webServer')
    if (!hasOrigin(server)) return
    let address: unknown
    try {
      address = server.getOrigin()
    } catch (error) {
      // A bind address without a URL form leaves the record without an address.
      ctx.logger.debug(error)
      return
    }
    if (typeof address !== 'string') return
    void ownership.setAddress(address).catch((error: unknown) => { ctx.logger.warn(error) })
  })
}

/** Save copies on the configured schedule until the returned disposer runs. */
function scheduleBackups(ctx: Context, backend: SqliteStorageBackend, config: Required<Config>): () => void {
  if (config.backupIntervalMs === 0) return () => {}
  let timer: ReturnType<typeof setTimeout>
  const run = (delayMs: number): void => {
    timer = setTimeout(() => {
      void backend.backupIfDue()
        .catch((error: unknown) => { ctx.logger.warn('storage-sqlite: could not save a copy of the database: %o', error) })
      run(config.backupIntervalMs)
    }, delayMs)
    // A one-shot run must not stay alive for a later copy.
    timer.unref()
  }
  run(config.backupStartDelayMs)
  return () => { clearTimeout(timer) }
}

/**
 * Take the database for this program, carry out a restore the person asked for, open it, and register the SQLite
 * backend as `sqlite` on the storage hub. The disposer unregisters the name first, then closes the backend and
 * releases the database.
 * @param ctx - Plugin context (must inject `storage`).
 * @param config - Validated plugin configuration.
 * @throws {@link DatabaseStartupError} when another program holds the database, it stays locked, or it is damaged.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const settings = config as Required<Config>
  let opened: SqliteStorageBackend | undefined
  await ctx.effect(async () => {
    let ownership: DatabaseOwnership | undefined
    if (settings.path !== ':memory:') {
      const path = resolve(settings.path)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      ownership = await claimDatabase(path, programName(ctx), settings.ownerWaitMs)
    }
    let backend: SqliteStorageBackend
    try {
      if (settings.path !== ':memory:') {
        const path = resolve(settings.path)
        const restore = await restoreIfRequested(path)
        if (restore.kind === 'restored') {
          ctx.logger.warn('storage-sqlite: restored "%s" from "%s"; the damaged files are kept as "%s"',
            path, restore.backup.path, restore.keptAt ?? '(there was no database file)')
        } else if (restore.kind === 'ignored') {
          ctx.logger.warn('storage-sqlite: "%s" is not damaged (%s), so the restore request was removed and nothing was restored',
            path, restore.condition)
        }
        assertNotEmptied(path)
      }
      backend = new SqliteStorageBackend(config)
      await backend.opened()
    } catch (error) {
      await ownership?.release()
      throw error
    }
    const unregister = ctx.storage.backend.register('sqlite', backend)
    const stopBackups = scheduleBackups(ctx, backend, settings)
    if (ownership !== undefined) recordWebAddress(ctx, ownership)
    opened = backend
    return async () => {
      unregister()
      stopBackups()
      await backend.close()
      await ownership?.release()
    }
  }, 'storage-sqlite.registerBackend')
  ctx.provide(storageBackendServiceKey('sqlite'), opened as SqliteStorageBackend)
}
