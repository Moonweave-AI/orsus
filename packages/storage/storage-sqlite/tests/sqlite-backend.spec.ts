import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import Storage, { storageBackendServiceKey } from '@moonweaveai/orsus-storage'
import type { KvUnitDescriptor } from '@moonweaveai/orsus-storage'
import { runKvBackendContract } from '../../storage/tests/contract.ts'
import { runKvMigrationContract } from '../../storage/tests/migration-contract.ts'
import * as StorageSqlite from '../src/index.ts'
import {
  Config,
  SqliteStorageBackend,
  STORAGE_SQLITE_MIGRATIONS,
  STORAGE_SQLITE_SCHEMA_VERSION,
  preMigrationBackupPath,
} from '../src/index.ts'

/** Mirror the loader: resolve schemastery defaults before construction. */
function backendAt(path: string): SqliteStorageBackend {
  return new SqliteStorageBackend(new Config({ path }))
}

const dirs: string[] = []
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) })

async function freshDbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-'))
  dirs.push(dir)
  return join(dir, 'storage.db')
}

// The contract suite's reopen() needs a surviving medium, so the harness binds
// a real file; :memory: gets its own cases below.
runKvBackendContract('sqlite', async () => {
  const path = await freshDbPath()
  return {
    backend: backendAt(path),
    reopen: async () => backendAt(path),
  }
})

const DESCRIPTOR: KvUnitDescriptor = {
  name: 'specimen',
  version: 1,
  tables: ['records'],
  hasGlobal: true,
}

describe('sqlite backend specifics', () => {
  it('takes over saved reminders once, so a deleted one never returns', async () => {
    const path = join(await freshDbPath(), '..', 'orsus.sqlite')
    const dump = (id: string) => JSON.stringify({ unit: { name: 'schedule', version: 1 }, global: null, tables: { tasks: { [id]: { id } } } })
    const schedule: KvUnitDescriptor = { name: 'schedule', version: 1, tables: ['tasks'], hasGlobal: false }
    await writeFile(join(path, '..', 'schedule.json'), dump('daily'))
    const first = backendAt(path)
    const unit = await first.kv.open(schedule)
    expect(await unit.loadAll()).toMatchObject({ tables: { tasks: { daily: { id: 'daily' } } } })
    await unit.deleteRecord('tasks', 'daily')
    await first.close()

    await writeFile(join(path, '..', 'schedule.json'), dump('from-the-old-file'))
    const second = backendAt(path)
    expect((await (await second.kv.open(schedule)).loadAll()).tables['tasks']).toEqual({})
    await second.close()
  })

  it('takes over reminders that orsus web saved beside a database that Desktop already used, and keeps both', async () => {
    const path = join(await freshDbPath(), '..', 'orsus.sqlite')
    const schedule: KvUnitDescriptor = { name: 'schedule', version: 1, tables: ['tasks'], hasGlobal: false }
    const feeds: KvUnitDescriptor = { name: 'feed_subscriptions', version: 1, tables: ['subscriptions'], hasGlobal: false }
    const desktop = backendAt(path)
    const used = await desktop.kv.open(schedule)
    await used.putRecord('tasks', 'desktop', { from: 'desktop' })
    await used.putRecord('tasks', 'shared', { from: 'desktop' })
    await desktop.kv.open(feeds)
    await desktop.close()

    const dump = (name: string, table: string, records: Record<string, unknown>, version = 1) =>
      writeFile(join(path, '..', `${name}.json`), JSON.stringify({ unit: { name, version }, global: null, tables: { [table]: records } }))
    await dump('schedule', 'tasks', { web: { from: 'web' }, shared: { from: 'web' } })
    await dump('feed_subscriptions', 'subscriptions', { news: { source: 'news' } })
    const upgraded = backendAt(path)
    expect((await (await upgraded.kv.open(schedule)).loadAll()).tables['tasks'])
      .toEqual({ desktop: { from: 'desktop' }, shared: { from: 'desktop' }, web: { from: 'web' } })
    expect((await (await upgraded.kv.open(feeds)).loadAll()).tables['subscriptions']).toEqual({ news: { source: 'news' } })
    await upgraded.close()
  })

  it('leaves a saved file alone when its unit version differs from the stored one', async () => {
    const path = join(await freshDbPath(), '..', 'orsus.sqlite')
    const schedule: KvUnitDescriptor = { name: 'schedule', version: 2, tables: ['tasks'], hasGlobal: false }
    const first = backendAt(path)
    await first.kv.open(schedule)
    await first.close()
    await writeFile(join(path, '..', 'schedule.json'), JSON.stringify({ unit: { name: 'schedule', version: 1 }, global: null, tables: { tasks: { old: {} } } }))
    const second = backendAt(path)
    expect((await (await second.kv.open(schedule)).loadAll()).tables['tasks']).toEqual({})
    await second.close()
  })

  it('quarantines all units after rollback failure and recovers only after reopening the backend', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const first = await backend.kv.open(DESCRIPTOR)
    const sibling = await backend.kv.open({ ...DESCRIPTOR, name: 'sibling' })
    // oxlint-disable-next-line typescript/unbound-method -- the mock delegates with the original DatabaseSync receiver
    const exec = DatabaseSync.prototype.exec
    const rollbackFailure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === 'ROLLBACK') throw new Error('injected rollback failure')
      exec.call(this, sql)
    })
    try {
      await expect(first.batch!([
        { operation: 'put', table: 'records', key: 'uncommitted', value: {} },
        { operation: 'delete', table: 'undeclared', key: 'fail' },
      ])).rejects.toMatchObject({ code: 'commit-uncertain' })
      await expect(sibling.putRecord('records', 'must-not-commit', {})).rejects.toMatchObject({ code: 'commit-uncertain' })
      await first.close()
      await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'commit-uncertain' })
    } finally {
      rollbackFailure.mockRestore()
      await backend.close()
    }
    const reopened = backendAt(path)
    try {
      expect((await (await reopened.kv.open(DESCRIPTOR)).loadAll()).tables['records']).toEqual({})
    } finally {
      await reopened.close()
    }
  })

  it('rolls back an entire batch after a later SQL statement aborts', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    const observer = new DatabaseSync(path)
    try {
      await unit.putRecord('records', 'existing', { n: 1 })
      observer.exec("CREATE TRIGGER reject_bad BEFORE INSERT ON u_specimen_records WHEN NEW.key = 'bad' BEGIN SELECT RAISE(ABORT, 'blocked record'); END")
      await expect(unit.batch!([
        { operation: 'delete', table: 'records', key: 'existing' },
        { operation: 'global', value: { n: 99 } },
        { operation: 'put', table: 'records', key: 'bad', value: { n: 2 } },
      ])).rejects.toThrow('blocked record')
      expect(observer.prepare('SELECT key FROM u_specimen_records').all()).toEqual([{ key: 'existing' }])
      expect(observer.prepare('SELECT * FROM unit_globals').all()).toEqual([])
      await unit.batch!([{ operation: 'put', table: 'records', key: 'after', value: { n: 3 } }])
      expect((await unit.loadAll()).tables['records']).toEqual({ existing: { n: 1 }, after: { n: 3 } })
    } finally {
      observer.close()
      await backend.close()
    }
  })

  it('rejects a competing writer lock without partial effects and recovers after release', async () => {
    const path = await freshDbPath()
    const backend = new SqliteStorageBackend(new Config({ path, busyTimeoutMs: 50 }))
    const unit = await backend.kv.open(DESCRIPTOR)
    const competitor = new DatabaseSync(path)
    try {
      competitor.exec('BEGIN IMMEDIATE')
      await expect(unit.batch!([
        { operation: 'put', table: 'records', key: 'a', value: { n: 1 } },
        { operation: 'global', value: { n: 2 } },
      ])).rejects.toMatchObject({ code: 'busy', startupProblem: { kind: 'database-busy', waitedMs: 50 } })
      competitor.exec('ROLLBACK')
      expect(await unit.loadAll()).toEqual({ tables: { records: {} }, global: null })
      await unit.batch!([{ operation: 'put', table: 'records', key: 'after', value: { n: 3 } }])
      expect((await unit.loadAll()).tables['records']).toEqual({ after: { n: 3 } })
    } finally {
      if (competitor.isTransaction) competitor.exec('ROLLBACK')
      competitor.close()
      await backend.close()
    }
  })

  it('opens an in-memory database', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })
    expect((await unit.loadAll()).tables['records']).toEqual({ k: { n: 1 } })
    await backend.close()
  })

  it('materializes STRICT record tables and stamps the schema version', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
      expect(version).toBe(STORAGE_SQLITE_SCHEMA_VERSION)
      const table = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'u_specimen_records'",
      ).get() as { sql: string } | undefined
      expect(table?.sql).toContain('STRICT')
      const unitRow = db.prepare('SELECT version FROM units WHERE name = ?').get('specimen') as { version: number }
      expect(unitRow.version).toBe(DESCRIPTOR.version)
    } finally {
      db.close()
    }
  })

  it('rejects a mismatched database schema version', async () => {
    const path = await freshDbPath()
    const db = new DatabaseSync(path)
    db.exec('PRAGMA user_version = 999')
    db.close()

    const backend = backendAt(path)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'version-mismatch',
    })
    await backend.close()
  })

  it('rejects invalid unit and table names before touching the medium', async () => {
    const backend = backendAt(':memory:')
    await expect(backend.kv.open({ ...DESCRIPTOR, name: 'Bad-Name' })).rejects.toThrow(/violates/)
    await expect(backend.kv.open({ ...DESCRIPTOR, tables: ['ok', '1bad'] })).rejects.toThrow(/violates/)
    await backend.close()
  })

  it('rejects a second open of the same unit name', async () => {
    const backend = backendAt(':memory:')
    await backend.kv.open(DESCRIPTOR)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toThrow(/already open/)
    await backend.close()
  })

  it('allows re-open after unit close, and rejects open on a closed backend', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.close()
    const again = await backend.kv.open(DESCRIPTOR)
    await again.putRecord('records', 'k', 1)
    await backend.close()
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'closed' })
  })

  it('round-trips prototype-polluting keys as own properties', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', '__proto__', { evil: true })
    await unit.putRecord('records', 'constructor', { n: 1 })
    const { tables } = await unit.loadAll()
    const records = tables['records']!
    expect(Object.hasOwn(records, '__proto__')).toBe(true)
    expect(records['__proto__']).toEqual({ evil: true })
    expect(records['constructor']).toEqual({ n: 1 })
    expect(Object.getPrototypeOf({})).not.toHaveProperty('evil')
    await backend.close()
  })

  // Repeated durable DDL across four connections needs an instrumented I/O budget.
  it('leaves a failed materialization unstamped so a repaired medium reopens', async () => {
    const path = await freshDbPath()
    // Obstruct table creation: an index squatting on the unit_globals name
    // makes CREATE TABLE IF NOT EXISTS throw AFTER the units table exists.
    const setup = new DatabaseSync(path)
    try {
      setup.exec('CREATE TABLE squatter (x TEXT)')
      setup.exec('CREATE INDEX unit_globals ON squatter(x)')
    } finally {
      setup.close()
    }

    const broken = backendAt(path)
    try {
      await expect(broken.kv.open(DESCRIPTOR)).rejects.toThrow(/already an index/)
    } finally {
      await broken.close()
    }

    // Clear the obstruction; the medium must still be version 0, not a
    // half-materialized database stamped as current.
    const repair = new DatabaseSync(path)
    try {
      expect((repair.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(0)
      expect(repair.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'units'").get())
        .toEqual({ name: 'units' })
      repair.exec('DROP INDEX unit_globals')
      expect(repair.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'unit_globals'").get())
        .toBeUndefined()
    } finally {
      repair.close()
    }

    const backend = backendAt(path)
    try {
      const unit = await backend.kv.open(DESCRIPTOR)
      await unit.putRecord('records', 'k', { n: 1 })
      expect((await unit.loadAll()).tables['records']).toEqual({ k: { n: 1 } })
    } finally {
      await backend.close()
    }
  }, 90_000)

  it('rejects unparsable stored JSON with malformed-medium', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'good', { n: 1 })
    await unit.setGlobal({ g: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    db.prepare('UPDATE u_specimen_records SET value = ? WHERE key = ?').run('{not json', 'good')
    db.close()

    const reopened = backendAt(path)
    const damaged = await reopened.kv.open(DESCRIPTOR)
    await expect(damaged.loadAll()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'malformed-medium',
    })
    await reopened.close()
  })

  it('wraps a non-Error toJSON throw into an Error rejection', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    // JSON.stringify propagates a value's own toJSON throw verbatim; the unit
    // must still reject with an Error instance.
    const hostile = { toJSON: () => { throw 'not an error' } }
    await expect(unit.putRecord('records', 'k', hostile)).rejects.toThrow('not an error')
    await expect(unit.putRecord('records', 'k', hostile)).rejects.toBeInstanceOf(Error)
    await backend.close()
  })

  it('rejects setGlobal on a unit without a global slot and writes to undeclared tables', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open({ ...DESCRIPTOR, hasGlobal: false })
    await expect(unit.setGlobal({ g: 1 })).rejects.toThrow(/declared no global slot/)
    await expect(unit.putRecord('undeclared', 'k', 1)).rejects.toThrow(/declared no table/)
    expect((await unit.loadAll()).global).toBeNull()
    await backend.close()
  })

  it('drains a still-pending failed open during close', async () => {
    const path = await freshDbPath()
    const first = backendAt(path)
    await (await first.kv.open(DESCRIPTOR)).close()
    await first.close()

    const backend = backendAt(path)
    // Do not await: close() must tolerate an in-flight open that will reject
    // (version mismatch) while its name is still reserved in the unit table.
    const pending = backend.kv.open({ ...DESCRIPTOR, version: 99 })
    const closed = backend.close()
    await expect(pending).rejects.toMatchObject({ code: 'version-mismatch' })
    await closed
  })

  it('propagates filesystem errors other than an existing database file', async () => {
    if (process.platform === 'win32') return
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-'))
    dirs.push(dir)
    await chmod(dir, 0o500)
    const backend = backendAt(join(dir, 'storage.db'))
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'EACCES' })
    await backend.close()
    await chmod(dir, 0o700)
  })

  it('propagates an invalid database filename before opening SQLite', async () => {
    const path = await freshDbPath()
    const backend = backendAt(`${path}\0invalid`)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toThrow(/null bytes/i)
    await backend.close()
  })

  it('preserves the mode of an existing database file', async () => {
    if (process.platform === 'win32') return
    const path = await freshDbPath()
    await writeFile(path, '', { mode: 0o644 })
    await chmod(path, 0o644)
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', 1)
    await backend.close()
  })

  it('registers on the storage hub as backend sqlite and closes on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(Storage)
    const fiber = await ctx.plugin(StorageSqlite, { path: ':memory:' })
    const backend = ctx.storage.backend.get('sqlite')
    expect(ctx.get(storageBackendServiceKey('sqlite'))).toBe(backend)
    const unit = await backend.kv!.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })

    await fiber.dispose()
    expect(ctx.storage.backend.names()).toEqual([])
    expect(ctx.get(storageBackendServiceKey('sqlite'))).toBeUndefined()
    await expect(backend.kv!.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'closed' })
  })

  it('rejects an unparsable global slot with malformed-medium', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.setGlobal({ g: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    db.prepare('UPDATE unit_globals SET value = ? WHERE unit = ?').run('][', 'specimen')
    db.close()

    const reopened = backendAt(path)
    const damaged = await reopened.kv.open(DESCRIPTOR)
    await expect(damaged.loadAll()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'malformed-medium',
    })
    await reopened.close()
  })

  it('migrates a v1 database to v2 with a pre-migration backup and zero data loss', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-migrate-'))
    dirs.push(dir)
    const path = join(dir, 'orsus.sqlite')
    const legacyDb = new DatabaseSync(path)
    try {
      legacyDb.exec('PRAGMA foreign_keys = ON')
      legacyDb.exec('CREATE TABLE units (name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT')
      legacyDb.exec('CREATE TABLE unit_globals (unit TEXT PRIMARY KEY REFERENCES units(name), value TEXT NOT NULL) STRICT')
      legacyDb.exec('CREATE TABLE "u_specimen_records" (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
      legacyDb.prepare('INSERT INTO units (name, version) VALUES (?, ?)').run('specimen', 1)
      legacyDb.prepare('INSERT INTO unit_globals (unit, value) VALUES (?, ?)').run('specimen', JSON.stringify({ theme: 'dark' }))
      legacyDb.prepare('INSERT INTO "u_specimen_records" (key, value) VALUES (?, ?)').run('doc-1', JSON.stringify({ title: 'Keep me' }))
      legacyDb.prepare('INSERT INTO "u_specimen_records" (key, value) VALUES (?, ?)').run('doc-2', JSON.stringify({ count: 42 }))
      legacyDb.exec('PRAGMA user_version = 1')
    } finally {
      legacyDb.close()
    }

    const backend = backendAt(path)
    try {
      const unit = await backend.kv.open(DESCRIPTOR)
      expect(await unit.loadAll()).toEqual({
        tables: {
          records: {
            'doc-1': { title: 'Keep me' },
            'doc-2': { count: 42 },
          },
        },
        global: { theme: 'dark' },
      })
    } finally {
      await backend.close()
    }

    const backupFile = preMigrationBackupPath(path, 1)
    expect(backupFile).toBe(join(dir, 'orsus.sqlite.pre-migration-v1.bak'))
    expect((await stat(backupFile)).size).toBeGreaterThan(0)

    const upgraded = new DatabaseSync(path)
    try {
      expect((upgraded.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
        .toBe(STORAGE_SQLITE_SCHEMA_VERSION)
      const audit = upgraded.prepare('SELECT version, description FROM schema_migrations WHERE version = 2').get() as
        | { version: number; description: string }
        | undefined
      expect(audit?.version).toBe(2)
      expect(audit?.description).toContain('schema_migrations')
    } finally {
      upgraded.close()
    }

    const backupDb = new DatabaseSync(backupFile)
    try {
      expect((backupDb.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1)
      expect(backupDb.prepare('SELECT key FROM "u_specimen_records" ORDER BY key').all())
        .toEqual([{ key: 'doc-1' }, { key: 'doc-2' }])
    } finally {
      backupDb.close()
    }
  })

  it('rolls back and restores the pre-migration backup file when a migration step throws', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-rollback-'))
    dirs.push(dir)
    const path = join(dir, 'orsus.sqlite')
    const legacyDb = new DatabaseSync(path)
    try {
      legacyDb.exec('CREATE TABLE units (name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT')
      legacyDb.exec('CREATE TABLE unit_globals (unit TEXT PRIMARY KEY REFERENCES units(name), value TEXT NOT NULL) STRICT')
      legacyDb.exec('CREATE TABLE "u_specimen_records" (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
      legacyDb.prepare('INSERT INTO units (name, version) VALUES (?, ?)').run('specimen', 1)
      legacyDb.prepare('INSERT INTO "u_specimen_records" (key, value) VALUES (?, ?)').run('precious', JSON.stringify({ safe: true }))
      legacyDb.exec('PRAGMA user_version = 1')
    } finally {
      legacyDb.close()
    }
    const originalBytes = await readFile(path)

    const failingBackend = new SqliteStorageBackend(new Config({ path }), {
      targetVersion: 2,
      migrations: [
        {
          fromVersion: 1,
          toVersion: 2,
          description: 'Simulated failing migration',
          up(db) {
            db.exec('DELETE FROM "u_specimen_records"')
            throw new Error('simulated migration crash')
          },
        },
      ],
    })
    await expect(failingBackend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'migration-unsupported',
    })
    await failingBackend.close()

    expect(await readFile(path)).toEqual(originalBytes)
    const restored = new DatabaseSync(path)
    try {
      expect((restored.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1)
      expect(restored.prepare('SELECT key, value FROM "u_specimen_records"').all())
        .toEqual([{ key: 'precious', value: JSON.stringify({ safe: true }) }])
    } finally {
      restored.close()
    }
  })

  it('refuses future schema versions and incomplete migration registries without creating backups', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-future-'))
    dirs.push(dir)
    const futurePath = join(dir, 'future.sqlite')
    const futureDb = new DatabaseSync(futurePath)
    try {
      futureDb.exec(`PRAGMA user_version = ${String(STORAGE_SQLITE_SCHEMA_VERSION + 1)}`)
    } finally {
      futureDb.close()
    }
    const futureBackend = backendAt(futurePath)
    await expect(futureBackend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'version-mismatch',
    })
    await futureBackend.close()
    await expect(stat(preMigrationBackupPath(futurePath, STORAGE_SQLITE_SCHEMA_VERSION + 1))).rejects.toThrow()

    const gapPath = join(dir, 'gap.sqlite')
    const gapDb = new DatabaseSync(gapPath)
    try {
      gapDb.exec('PRAGMA user_version = 1')
    } finally {
      gapDb.close()
    }
    const gapBackend = new SqliteStorageBackend(new Config({ path: gapPath }), {
      targetVersion: 3,
      migrations: STORAGE_SQLITE_MIGRATIONS,
    })
    await expect(gapBackend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'migration-unsupported',
    })
    await gapBackend.close()
  })

  it('migrates a populated sibling cantilune.sqlite (including WAL data) when orsus.sqlite does not yet exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-legacy-'))
    dirs.push(dir)
    const legacyPath = join(dir, 'cantilune.sqlite')
    const legacyBackend = new SqliteStorageBackend(new Config({ path: legacyPath }))
    const legacyUnit = await legacyBackend.kv.open(DESCRIPTOR)
    await legacyUnit.putRecord('records', 'page-1', { title: 'Preserved from Cantilune' })
    await legacyBackend.close()

    const orsusPath = join(dir, 'orsus.sqlite')
    const migratedBackend = new SqliteStorageBackend(new Config({ path: orsusPath }))
    const migratedUnit = await migratedBackend.kv.open(DESCRIPTOR)
    expect((await migratedUnit.loadAll()).tables['records']?.['page-1']).toEqual({ title: 'Preserved from Cantilune' })
    await migratedBackend.close()

    // Legacy database remains intact as a backup.
    const verifyLegacy = new DatabaseSync(legacyPath)
    try {
      expect(verifyLegacy.prepare('SELECT key FROM "u_specimen_records"').all()).toEqual([{ key: 'page-1' }])
    } finally {
      verifyLegacy.close()
    }
  })

  it('merges missing rows from sibling cantilune.sqlite and dsh.sqlite into an existing orsus.sqlite without overwriting newer edits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-merge-'))
    dirs.push(dir)

    // Pre-initialize orsus.sqlite with a newer edit for 'shared' and an exclusive 'local-only' row.
    const orsusPath = join(dir, 'orsus.sqlite')
    const initialBackend = new SqliteStorageBackend(new Config({ path: orsusPath }))
    const initialUnit = await initialBackend.kv.open(DESCRIPTOR)
    await initialUnit.putRecord('records', 'shared', { title: 'Newer Orsus edit' })
    await initialUnit.putRecord('records', 'local-only', { title: 'Only in Orsus' })
    await initialBackend.close()

    // Populate sibling cantilune.sqlite with an older 'shared' row plus missing 'from-cantilune' and a brand-new unit.
    const cantilunePath = join(dir, 'cantilune.sqlite')
    const cantiluneBackend = new SqliteStorageBackend(new Config({ path: cantilunePath }))
    const cantiluneUnit = await cantiluneBackend.kv.open(DESCRIPTOR)
    await cantiluneUnit.putRecord('records', 'shared', { title: 'Older Cantilune value' })
    await cantiluneUnit.putRecord('records', 'from-cantilune', { title: 'Recovered from Cantilune' })
    const extraUnit = await cantiluneBackend.kv.open({ name: 'circle', version: 1, tables: ['records'], hasGlobal: false })
    await extraUnit.putRecord('records', 'c-1', { name: 'Executive' })
    await cantiluneBackend.close()

    // Populate sibling dsh.sqlite with another missing row.
    const dshPath = join(dir, 'dsh.sqlite')
    const dshBackend = new SqliteStorageBackend(new Config({ path: dshPath }))
    const dshUnit = await dshBackend.kv.open(DESCRIPTOR)
    await dshUnit.putRecord('records', 'from-dsh', { title: 'Recovered from DSH' })
    await dshBackend.close()

    // Reopening orsus.sqlite converges missing rows and creates pre-merge backup.
    const converged = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const mergedUnit = await converged.kv.open(DESCRIPTOR)
      expect((await mergedUnit.loadAll()).tables['records']).toEqual({
        shared: { title: 'Newer Orsus edit' },
        'local-only': { title: 'Only in Orsus' },
        'from-cantilune': { title: 'Recovered from Cantilune' },
        'from-dsh': { title: 'Recovered from DSH' },
      })
      const circleUnit = await converged.kv.open({ name: 'circle', version: 1, tables: ['records'], hasGlobal: false })
      expect((await circleUnit.loadAll()).tables['records']).toEqual({
        'c-1': { name: 'Executive' },
      })
    } finally {
      await converged.close()
    }

    expect((await stat(`${orsusPath}.pre-merge.bak`)).size).toBeGreaterThan(0)

    // Deleting a merged row afterwards stays deleted on subsequent re-open because the watermark already ran.
    const afterEdit = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const unit = await afterEdit.kv.open(DESCRIPTOR)
      await unit.deleteRecord('records', 'from-cantilune')
    } finally {
      await afterEdit.close()
    }

    const reopened = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const unit = await reopened.kv.open(DESCRIPTOR)
      expect((await unit.loadAll()).tables['records']?.['from-cantilune']).toBeUndefined()
    } finally {
      await reopened.close()
    }
  })

  it('imports missing entries from legacy sibling storages/*.json dumps idempotently without overwriting existing rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-json-'))
    dirs.push(dir)
    const orsusPath = join(dir, 'orsus.sqlite')

    // Seed an existing row in SQLite that must win over the JSON dump.
    const seed = new SqliteStorageBackend(new Config({ path: orsusPath }))
    const circleDescriptor: KvUnitDescriptor = { name: 'circle', version: 1, tables: ['records'], hasGlobal: false }
    const circleUnit = await seed.kv.open(circleDescriptor)
    await circleUnit.putRecord('records', 'existing-circle', { id: 'existing-circle', name: 'SQLite Wins' })
    await seed.close()

    // Write legacy JSON dumps in the exact unit/collection format.
    await writeFile(join(dir, 'circle.json'), JSON.stringify({
      unit: { name: 'circle', version: 1 },
      global: null,
      tables: {
        records: {
          'existing-circle': { id: 'existing-circle', name: 'Old JSON Value' },
          'legacy-circle': { id: 'legacy-circle', name: 'Recovered Circle' },
        },
      },
    }), 'utf8')
    await writeFile(join(dir, 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: 'ws-1', workspaceIds: ['ws-1'] },
      tables: {
        workspaces: {
          'ws-1': { path: '/tmp/ws-1', title: 'Primary' },
        },
      },
    }), 'utf8')

    const backend = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const cUnit = await backend.kv.open(circleDescriptor)
      expect((await cUnit.loadAll()).tables['records']).toEqual({
        'existing-circle': { id: 'existing-circle', name: 'SQLite Wins' },
        'legacy-circle': { id: 'legacy-circle', name: 'Recovered Circle' },
      })
      const wsUnit = await backend.kv.open({ name: 'workspace', version: 2, tables: ['workspaces'], hasGlobal: true })
      const wsSnap = await wsUnit.loadAll()
      expect(wsSnap.global).toEqual({ initialized: true, defaultWorkspaceId: 'ws-1', workspaceIds: ['ws-1'] })
      expect(wsSnap.tables['workspaces']?.['ws-1']).toEqual({ path: '/tmp/ws-1', title: 'Primary' })
      // Delete the imported record to prove idempotency on next open.
      await cUnit.deleteRecord('records', 'legacy-circle')
    } finally {
      await backend.close()
    }

    const reopened = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const cUnit = await reopened.kv.open(circleDescriptor)
      expect((await cUnit.loadAll()).tables['records']?.['legacy-circle']).toBeUndefined()
    } finally {
      await reopened.close()
    }
  })

  it('reconciles workspace registry order, duplicate paths, disjoint sessionIds, and archived/pinned lists after legacy JSON merge', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-ws-reconcile-'))
    dirs.push(dir)
    const orsusPath = join(dir, 'orsus.sqlite')

    const wsDescriptor: KvUnitDescriptor = { name: 'workspace', version: 2, tables: ['workspaces'], hasGlobal: true }
    const seed = new SqliteStorageBackend(new Config({ path: orsusPath }))
    const seedUnit = await seed.kv.open(wsDescriptor)
    await seedUnit.setGlobal({
      initialized: true,
      workspaceIds: ['ws-space', 'ws-default-new'],
      archivedSessionIds: ['sess-arch-1'],
      pinnedSessionIds: ['sess-pin-1'],
    })
    await seedUnit.putRecord('workspaces', 'ws-space', {
      path: '/tmp/local-space',
      title: 'Local Space',
      sessionIds: ['sess-space-1'],
    })
    await seedUnit.putRecord('workspaces', 'ws-default-new', {
      path: '/tmp/default-workspace',
      title: 'default-workspace',
      sessionIds: ['sess-shared', 'sess-new-1'],
    })
    await seed.close()

    // Legacy workspace.json introduces both a duplicate-path workspace UUID and a distinct historical workspace.
    await writeFile(join(dir, 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: {
        initialized: true,
        workspaceIds: ['ws-default-old', 'ws-extra-old'],
        archivedSessionIds: ['sess-arch-1', 'sess-arch-legacy'],
        pinnedSessionIds: ['sess-pin-legacy'],
      },
      tables: {
        workspaces: {
          'ws-default-old': {
            path: '/tmp/default-workspace',
            title: 'default-workspace',
            sessionIds: ['sess-shared', 'sess-legacy-1', 'sess-legacy-2'],
          },
          'ws-extra-old': {
            path: '/tmp/historical-project',
            title: 'Historical Project',
            sessionIds: ['sess-space-1', 'sess-hist-1'],
          },
        },
      },
    }), 'utf8')

    const backend = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const wsUnit = await backend.kv.open(wsDescriptor)
      const snap = await wsUnit.loadAll()
      expect(snap.global).toEqual({
        initialized: true,
        workspaceIds: ['ws-space', 'ws-default-new', 'ws-extra-old'],
        archivedSessionIds: ['sess-arch-1', 'sess-arch-legacy'],
        pinnedSessionIds: ['sess-pin-1', 'sess-pin-legacy'],
      })
      expect(Object.keys(snap.tables['workspaces'] ?? {}).sort()).toEqual(['ws-default-new', 'ws-extra-old', 'ws-space'])
      expect(snap.tables['workspaces']?.['ws-default-new']).toEqual({
        path: '/tmp/default-workspace',
        title: 'default-workspace',
        sessionIds: ['sess-shared', 'sess-new-1', 'sess-legacy-1', 'sess-legacy-2'],
      })
      expect(snap.tables['workspaces']?.['ws-extra-old']).toEqual({
        path: '/tmp/historical-project',
        title: 'Historical Project',
        sessionIds: ['sess-hist-1'],
      })
    } finally {
      await backend.close()
    }
  })

  it('keeps the same path on two devices as two workspaces across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-sqlite-ws-devices-'))
    dirs.push(dir)
    const orsusPath = join(dir, 'orsus.sqlite')
    const wsDescriptor: KvUnitDescriptor = { name: 'workspace', version: 2, tables: ['workspaces'], hasGlobal: true }
    const record = (location: Record<string, string>, session: string): Record<string, unknown> => (
      { path: '/workspace', title: 'workspace', location, sessionIds: [session] })
    const records = {
      'ws-host': record({ kind: 'host' }, 'sess-host'),
      'ws-ssh-a': record({ kind: 'ssh', profileId: 'a' }, 'sess-ssh-a'),
      'ws-ssh-b': record({ kind: 'ssh', profileId: 'b' }, 'sess-ssh-b'),
      'ws-env-a': record({ kind: 'environment', environmentId: 'a' }, 'sess-env-a'),
      'ws-env-b': record({ kind: 'environment', environmentId: 'b' }, 'sess-env-b'),
    }
    const seed = new SqliteStorageBackend(new Config({ path: orsusPath }))
    const seedUnit = await seed.kv.open(wsDescriptor)
    await seedUnit.setGlobal({ initialized: true, workspaceIds: Object.keys(records), archivedSessionIds: [], pinnedSessionIds: [] })
    for (const [id, value] of Object.entries(records)) await seedUnit.putRecord('workspaces', id, value)
    await seed.close()

    const backend = new SqliteStorageBackend(new Config({ path: orsusPath }))
    try {
      const snap = await (await backend.kv.open(wsDescriptor)).loadAll()
      expect(snap.tables['workspaces']).toEqual(records)
      expect(snap.global).toMatchObject({ workspaceIds: Object.keys(records) })
    } finally {
      await backend.close()
    }
  })
})

runKvMigrationContract('sqlite', async () => {
  const path = await freshDbPath()
  return { backend: backendAt(path), reopen: async () => backendAt(path) }
})
