/** Migrations and the open sequence: monotonic versions, refusal of newer or foreign files, atomic upgrades. */
import { chmod, mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import {
  MEMORY_SQLITE_SCHEMA_VERSION, MIGRATIONS, ensureVectorTable, migrate, openMemoryDatabase, runInTransaction, type Migration,
} from '../src/schema.ts'
import { MemorySqliteError } from '../src/errors.ts'
import { tempHome } from './support.ts'

const tables = (db: DatabaseSync): string[] =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => String(row['name']))
const version = (db: DatabaseSync): number => Number(db.prepare('SELECT schema_version FROM meta').get()?.['schema_version'])

function codeOf(run: () => unknown): unknown {
  try {
    run()
  } catch (error: unknown) {
    if (error instanceof MemorySqliteError) return error.code
    throw error
  }
  return 'resolved'
}

describe('schema version', () => {
  it('equals the number of migrations', () => {
    expect(MEMORY_SQLITE_SCHEMA_VERSION).toBe(8)
    expect(MIGRATIONS.map(migration => migration.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('creates the version 8 tables on an empty database and stamps the version', () => {
    const db = openMemoryDatabase(':memory:', 'wal', false)
    expect(version(db)).toBe(8)
    expect(db.prepare('SELECT version FROM schema_migrations').all().map(row => row['version'])).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String(row['name']))
    for (const name of [
      'meta', 'schema_migrations', 'facts', 'fact_entities', 'entities', 'episodes', 'extraction_receipts',
      'facts_fts', 'episodes_fts', 'notes_snapshots', 'procedures', 'maintenance_cursor',
      'memory_edges', 'consolidation_runs', 'memory_lifecycle_events', 'memory_governance_proposals',
      'memory_ingestion_watermarks', 'entity_summaries', 'entity_aliases', 'memory_communities', 'memory_client_acl',
    ]) {
      expect(names).toContain(name)
    }
    const factCols = db.prepare('PRAGMA table_info(facts)').all().map(row => String(row['name']))
    expect(factCols).toContain('paused_at')
    expect(factCols).toContain('supersedes_fact_id')
    expect(factCols).toContain('tags_json')
    expect(factCols).toContain('metadata_json')
    const edgeCols = db.prepare('PRAGMA table_info(memory_edges)').all().map(row => String(row['name']))
    expect(edgeCols).toContain('invalidation_recorded_at')
    expect(edgeCols).toContain('multi_valued')
    expect(names).not.toContain('fact_vectors')
    db.close()
  })

  it('creates the vector table only when asked', () => {
    const db = openMemoryDatabase(':memory:', 'wal', true)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'fact_vectors'").get()).toBeDefined()
    ensureVectorTable(db)
    db.close()
  })

  it('keeps rows when a file is reopened at the same version', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const first = openMemoryDatabase(path, 'wal', false)
    first.prepare("INSERT INTO entities (resident, name) VALUES ('alice', 'x')").run()
    first.close()
    const second = openMemoryDatabase(path, 'wal', false)
    expect(second.prepare('SELECT name FROM entities').all()).toHaveLength(1)
    expect(second.prepare('SELECT version FROM schema_migrations').all()).toHaveLength(8)
    second.close()
  })
})

describe('upgrades', () => {
  const nextStep: Migration = { version: 9, up: (db) => { db.exec('CREATE TABLE added_in_next (id INTEGER PRIMARY KEY) STRICT') } }

  it('applies only the missing steps to an older file and keeps existing rows', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const old = openMemoryDatabase(path, 'wal', false, MIGRATIONS.slice(0, 1))
    old.prepare("INSERT INTO entities (resident, name) VALUES ('alice', 'x')").run()
    old.close()
    const upgraded = openMemoryDatabase(path, 'wal', false)
    expect(version(upgraded)).toBe(8)
    expect(upgraded.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row => row['version'])).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(tables(upgraded)).toContain('extraction_receipts')
    expect(tables(upgraded)).toContain('memory_edges')
    expect(tables(upgraded)).toContain('consolidation_runs')
    expect(tables(upgraded)).toContain('memory_lifecycle_events')
    expect(tables(upgraded)).toContain('memory_governance_proposals')
    expect(tables(upgraded)).toContain('memory_ingestion_watermarks')
    expect(tables(upgraded)).toContain('entity_summaries')
    expect(tables(upgraded)).toContain('entity_aliases')
    expect(tables(upgraded)).toContain('memory_communities')
    expect(tables(upgraded)).toContain('memory_client_acl')
    expect(upgraded.prepare('SELECT name FROM entities').all()).toHaveLength(1)
    upgraded.close()
  })

  it('keeps facts, episodes, and entities written at version 3 and backfills scopes at version 5', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const old = openMemoryDatabase(path, 'wal', false, MIGRATIONS.slice(0, 3))
    old.prepare(`INSERT INTO facts (id, resident, statement, valid_from, source_session, source_seq, trust, created_at, entity, predicate)
      VALUES ('f1', 'alice', 'Tea', 1, 's', 1, 'verified', 2, ' Ada ', 'Drink'), ('f2', 'alice', 'No metadata', 1, 's', 2, 'internal', 2, NULL, NULL)`).run()
    old.prepare("INSERT INTO fact_entities (fact_id, position, entity, entity_key) VALUES ('f1', 0, 'Ada', 'ada')").run()
    old.prepare("INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at) VALUES ('e1', 'alice', 's', 1, 2, 'Met Ada', 3)").run()
    old.close()
    const upgraded = openMemoryDatabase(path, 'wal', false)
    expect(version(upgraded)).toBe(8)
    expect(upgraded.prepare('SELECT id, statement, trust, conflict_key, scope_layer, scope_id, kind FROM facts ORDER BY id').all().map(row => ({ ...row })))
      .toEqual([
        { id: 'f1', statement: 'Tea', trust: 'verified', conflict_key: '["ada","drink"]', scope_layer: 'agent', scope_id: 'alice', kind: 'fact' },
        { id: 'f2', statement: 'No metadata', trust: 'internal', conflict_key: null, scope_layer: 'agent', scope_id: 'alice', kind: 'fact' },
      ])
    expect(upgraded.prepare('SELECT entity_key FROM fact_entities').all().map(row => row['entity_key'])).toEqual(['ada'])
    expect(upgraded.prepare('SELECT summary, trust, scope_layer, scope_id FROM episodes').all().map(row => ({ ...row }))).toEqual([
      { summary: 'Met Ada', trust: 'untrusted', scope_layer: 'agent', scope_id: 'alice' },
    ])
    upgraded.close()
  })

  it('refuses a file written by a newer build and leaves it unchanged', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const newer = openMemoryDatabase(path, 'wal', false, [...MIGRATIONS, nextStep])
    newer.close()
    expect(codeOf(() => openMemoryDatabase(path, 'wal', false))).toBe('MEMORY_SQLITE_SCHEMA_NEWER')
    const check = new DatabaseSync(path)
    expect(version(check)).toBe(9)
    expect(tables(check)).toContain('added_in_next')
    check.close()
  })

  it('rolls back every step of a failed upgrade', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    openMemoryDatabase(path, 'wal', false).close()
    const failing: Migration = { version: 9, up: (db) => { db.exec('CREATE TABLE half_done (id INTEGER) STRICT'); throw new Error('step failed') } }
    expect(() => openMemoryDatabase(path, 'wal', false, [...MIGRATIONS, failing])).toThrow('step failed')
    const check = new DatabaseSync(path)
    expect(version(check)).toBe(8)
    expect(tables(check)).not.toContain('half_done')
    check.close()
  })

  it('rejects migration lists that skip or reorder versions', () => {
    const db = new DatabaseSync(':memory:')
    expect(codeOf(() =>{  migrate(db, 'x', [MIGRATIONS[0]!, { version: 3, up: () => undefined }]) })).toBe('MEMORY_SQLITE_MIGRATIONS_INVALID')
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toHaveLength(0)
    db.close()
  })
})

describe('foreign files', () => {
  it('refuses a database that holds unrelated tables', async () => {
    const path = join(await tempHome(), 'foreign.sqlite')
    const foreign = new DatabaseSync(path)
    foreign.exec('CREATE TABLE notes (id INTEGER)')
    foreign.close()
    expect(codeOf(() => openMemoryDatabase(path, 'wal', false))).toBe('MEMORY_SQLITE_SCHEMA_UNRECOGNIZED')
    const check = new DatabaseSync(path)
    expect(tables(check)).toEqual(['notes'])
    check.close()
  })

  it('refuses a memory file whose version row was removed', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const db = openMemoryDatabase(path, 'wal', false)
    db.exec('DELETE FROM meta')
    db.close()
    expect(codeOf(() => openMemoryDatabase(path, 'wal', false))).toBe('MEMORY_SQLITE_SCHEMA_UNRECOGNIZED')
  })
})

describe('file creation', () => {
  it.skipIf(process.platform === 'win32')('creates missing directories owner-only and keeps the mode of an existing file', async () => {
    const home = await tempHome()
    const path = join(home, 'a', 'b', 'm.sqlite')
    openMemoryDatabase(path, 'wal', false).close()
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await stat(join(home, 'a'))).mode & 0o777).toBe(0o700)
    await chmod(path, 0o640)
    openMemoryDatabase(path, 'wal', false).close()
    expect((await stat(path)).mode & 0o777).toBe(0o640)
  })

  it('does not truncate an existing file', async () => {
    const home = await tempHome()
    await mkdir(join(home, 'd'))
    const path = join(home, 'd', 'm.sqlite')
    openMemoryDatabase(path, 'delete', false).close()
    const before = (await stat(path)).size
    openMemoryDatabase(path, 'delete', false).close()
    expect((await stat(path)).size).toBe(before)
  })
})

describe('runInTransaction', () => {
  it('rolls back a failed nested write without discarding earlier outer writes', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE t (id INTEGER)')
      runInTransaction(db, () => {
        db.exec('INSERT INTO t VALUES (1)')
        expect(() => runInTransaction(db, () => {
          db.exec('INSERT INTO t VALUES (2)')
          throw new Error('nested body')
        })).toThrow('nested body')
        db.exec('INSERT INTO t VALUES (3)')
      })
      expect(db.prepare('SELECT id FROM t ORDER BY id').all().map(row => row['id'])).toEqual([1, 3])
    } finally { db.close() }
  })

  it('rolls back released nested writes when the outer transaction fails', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE t (id INTEGER)')
      expect(() => runInTransaction(db, () => {
        runInTransaction(db, () => { db.exec('INSERT INTO t VALUES (1)') })
        throw new Error('outer body')
      })).toThrow('outer body')
      expect(db.prepare('SELECT * FROM t').all()).toEqual([])
    } finally { db.close() }
  })

  it('rolls back all prepared rows when COMMIT rejects a deferred constraint', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`PRAGMA foreign_keys = ON;
        CREATE TABLE parent (id INTEGER PRIMARY KEY);
        CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);`)
      expect(() => { runInTransaction(db, () => {
        runInTransaction(db, () => { db.exec('INSERT INTO child VALUES (999)') })
      }) }).toThrow('FOREIGN KEY constraint failed')
      expect(db.isTransaction).toBe(false)
      expect(db.prepare('SELECT * FROM child').all()).toEqual([])
    } finally { db.close() }
  })

  it('rolls back a failed savepoint release while preserving its outer transaction', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE t (id INTEGER)')
      let rejectRelease = true
      const connection = {
        get isTransaction() { return db.isTransaction },
        exec(sql: string) {
          if (sql.startsWith('RELEASE') && rejectRelease) {
            rejectRelease = false
            throw new Error('release failed')
          }
          db.exec(sql)
        },
      }
      runInTransaction(db, () => {
        db.exec('INSERT INTO t VALUES (1)')
        expect(() => { runInTransaction(connection, () => { db.exec('INSERT INTO t VALUES (2)') }) }).toThrow('release failed')
      })
      expect(db.prepare('SELECT id FROM t').all().map(row => row['id'])).toEqual([1])
    } finally { db.close() }
  })

  it('rolls back and rethrows when the body throws', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE t (id INTEGER)')
    expect(() => runInTransaction(db, () => { db.exec('INSERT INTO t VALUES (1)'); throw new Error('body') })).toThrow('body')
    expect(db.prepare('SELECT id FROM t').all()).toHaveLength(0)
    db.close()
  })

  it('returns the body result after committing', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE t (id INTEGER)')
    expect(runInTransaction(db, () => { db.exec('INSERT INTO t VALUES (1)'); return 'done' })).toBe('done')
    expect(db.prepare('SELECT id FROM t').all()).toHaveLength(1)
    db.close()
  })

  it('does not roll back when SQLite already ended the transaction', () => {
    const exec = vi.fn()
    expect(() => runInTransaction({ exec, isTransaction: false }, () => { throw new Error('auto-rolled-back') })).toThrow('auto-rolled-back')
    expect(exec).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledWith('BEGIN IMMEDIATE')
  })

  it('reports both causes when the rollback fails', () => {
    let transaction = false
    const exec = vi.fn((sql: string) => {
      if (sql === 'BEGIN IMMEDIATE') transaction = true
      if (sql === 'ROLLBACK') throw new Error('rollback')
    })
    const error = (() => {
      try { runInTransaction({ exec, get isTransaction() { return transaction } }, () => { throw new Error('body') }) } catch (e: unknown) { return e }
      return undefined
    })()
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors.map((cause: Error) => cause.message)).toEqual(['body', 'rollback'])
  })
})
