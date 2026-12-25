/**
 * The same expectations for Node's `node:sqlite` and the worker's implementation of it, over what the product uses:
 * open, `exec`, prepared statements, transactions, SQL functions, pragmas, FTS5 and refusals. File persistence and
 * the refusal without a SQLite build follow for the worker alone.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as real from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MemoryVfs } from '../../src/storage/memory.ts'
import { setActiveVfs } from '../../src/storage/active.ts'
import * as worker from '../../src/node/builtin_modules/implemented/sqlite.ts'
import type { SqliteEngine } from '../../src/sqlite/engine.ts'
import { loadWasmSqlite } from '../../src/sqlite/wasm-engine.ts'

type Module = Pick<typeof real, 'DatabaseSync'>

const vfs = new MemoryVfs()
vfs.seedDirectory('/data')
const temporary = mkdtempSync(join(tmpdir(), 'orsus-sqlite-spec-'))
let wasm: SqliteEngine
let uninstall: () => void

beforeAll(async () => {
  setActiveVfs(vfs)
  wasm = await loadWasmSqlite()
})
afterAll(() => {
  rmSync(temporary, { recursive: true, force: true })
})

const failure = (work: () => unknown): Record<string, unknown> => {
  try {
    work()
  } catch (error) {
    const { name, message, code, errcode } = error as Error & { code?: string; errcode?: number }
    return { name, message, code, errcode }
  }
  throw new Error('expected a failure')
}

/** Rows have null prototypes; compare them as plain objects. */
const plain = (value: unknown): unknown => Array.isArray(value)
  ? value.map(plain)
  : typeof value === 'object' && value !== null && !(value instanceof Uint8Array) ? { ...value } : value

describe.each([
  ['node:sqlite', real as Module, temporary, undefined],
  ['worker node:sqlite', worker as object as Module, '/data', () => wasm],
])('%s', (_name, sqlite, root, engine) => {
  beforeAll(() => {
    if (engine !== undefined) uninstall = worker.installSqlite(engine())
    // Every engine starts over the same empty directory.
    vfs.rmSync('/data', { recursive: true, force: true })
    vfs.seedDirectory('/data')
  })
  afterAll(() => { if (engine !== undefined) uninstall() })

  const memory = (): real.DatabaseSync => {
    const db = new sqlite.DatabaseSync(':memory:')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a, b TEXT UNIQUE)')
    return db
  }

  it('binds anonymous and named parameters and keeps value types', () => {
    const db = memory()
    const insert = db.prepare('INSERT INTO t (a, b) VALUES (?, ?)')
    expect(insert.run(1, 'one')).toEqual({ changes: 1, lastInsertRowid: 1 })
    insert.run(2n, 'two')
    insert.run(new Uint8Array([1, 2]), null)
    expect(plain(db.prepare('SELECT typeof(a) AS kind, a FROM t ORDER BY id').all())).toEqual([
      { kind: 'real', a: 1 }, { kind: 'integer', a: 2 }, { kind: 'blob', a: new Uint8Array([1, 2]) },
    ])
    const named = db.prepare('SELECT :x AS x, $y AS y, ? AS z')
    expect(plain(named.get({ x: 'a', $y: 'b' }, 'c'))).toEqual({ x: 'a', y: 'b', z: 'c' })
    expect(plain(named.get())).toEqual({ x: null, y: null, z: null })
    expect(failure(() => named.get({ q: 1 }))).toMatchObject({ code: 'ERR_INVALID_STATE', message: "Unknown named parameter 'q'" })
    expect(failure(() => insert.run(1, 'x', 'y'))).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 25 })
    db.close()
  })

  it('returns null-prototype rows, undefined for none, and iterates lazily', () => {
    const db = memory()
    db.exec("INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')")
    const select = db.prepare('SELECT b FROM t ORDER BY id')
    expect(Object.getPrototypeOf(select.get())).toBeNull()
    expect(db.prepare('SELECT b FROM t WHERE id = 9').get()).toBeUndefined()
    expect([...select.iterate()].map(row => row['b'])).toEqual(['x', 'y'])
    const open = select.iterate()
    open.next()
    select.all()
    expect(failure(() => open.next())).toMatchObject({ code: 'ERR_INVALID_STATE' })
    db.close()
  })

  it('refuses integers a number cannot hold unless reading bigints', () => {
    const db = memory()
    const big = db.prepare('SELECT 9007199254740993 AS v')
    expect(failure(() => big.get())).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' })
    big.setReadBigInts(true)
    expect(big.get()?.['v']).toBe(9007199254740993n)
    db.close()
  })

  it('reports transactions and constraint failures', () => {
    const db = memory()
    db.exec('BEGIN IMMEDIATE')
    expect(db.isTransaction).toBe(true)
    db.exec("INSERT INTO t (b) VALUES ('once')")
    expect(failure(() => db.prepare("INSERT INTO t (b) VALUES ('once')").run()))
      .toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 2067 })
    db.exec('ROLLBACK')
    expect(db.isTransaction).toBe(false)
    expect(db.prepare('SELECT count(*) AS n FROM t').get()?.['n']).toBe(0)
    expect(failure(() => db.prepare('SELEC'))).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 1 })
    db.close()
  })

  it('calls SQL functions by arity and rethrows what they throw', () => {
    const db = memory()
    db.function('twice', { deterministic: true }, value => Number(value) * 2)
    db.function('empty', () => undefined as never)
    db.function('whole', () => 1)
    db.function('kind', value => typeof value)
    expect(plain(db.prepare('SELECT typeof(whole()) AS w, kind(1) AS i, kind(x\'00\') AS b').get()))
      .toEqual({ w: 'real', i: 'number', b: 'object' })
    expect(plain(db.prepare('SELECT twice(21) AS a, empty() AS b').get())).toEqual({ a: 42, b: null })
    expect(failure(() => db.prepare('SELECT twice(1, 2)').get())).toMatchObject({ code: 'ERR_SQLITE_ERROR' })
    db.function('boom', () => { throw new Error('function failed') })
    expect(() => db.prepare('SELECT boom()').get()).toThrow('function failed')
    db.close()
  })

  it('has pragmas, JSON, FTS5 ranking and foreign keys on by default', () => {
    const db = memory()
    db.exec('PRAGMA user_version = 7')
    expect(db.prepare('PRAGMA user_version').get()?.['user_version']).toBe(7)
    expect(db.prepare('PRAGMA foreign_keys').get()?.['foreign_keys']).toBe(1)
    expect(db.prepare("SELECT json_extract('{\"a\":[1]}', '$.a[0]') AS v").get()?.['v']).toBe(1)
    db.exec("CREATE VIRTUAL TABLE docs USING fts5(text, tokenize = 'unicode61'); INSERT INTO docs VALUES ('alpha beta'), ('gamma')")
    expect(plain(db.prepare('SELECT text FROM docs WHERE docs MATCH ? ORDER BY bm25(docs)').all('beta'))).toEqual([{ text: 'alpha beta' }])
    db.close()
  })

  it('refuses extensions and use after close', () => {
    const db = memory()
    const count = db.prepare('SELECT 1')
    expect(failure(() => { db.loadExtension('/x') })).toMatchObject({ code: 'ERR_INVALID_STATE' })
    expect(failure(() => { db.enableLoadExtension(true) })).toMatchObject({ code: 'ERR_INVALID_STATE' })
    db.close()
    expect(failure(() => db.prepare('SELECT 1'))).toMatchObject({ code: 'ERR_INVALID_STATE', message: 'database is not open' })
    expect(failure(() => { db.close() })).toMatchObject({ code: 'ERR_INVALID_STATE' })
    expect(failure(() => count.get())).toMatchObject({ code: 'ERR_INVALID_STATE' })
  })

  it('keeps a file database across handles and refuses a missing one read-only', () => {
    const path = `${root}/kept.sqlite`
    const first = new sqlite.DatabaseSync(path)
    first.exec("CREATE TABLE k (v TEXT); INSERT INTO k VALUES ('kept')")
    first.close()
    const readOnly = new sqlite.DatabaseSync(path, { readOnly: true })
    expect(readOnly.prepare('SELECT v FROM k').get()?.['v']).toBe('kept')
    expect(failure(() => { readOnly.exec("INSERT INTO k VALUES ('no')") })).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 8 })
    readOnly.close()
    expect(failure(() => new sqlite.DatabaseSync(`${root}/absent.sqlite`, { readOnly: true })))
      .toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 14 })
    expect(failure(() => new sqlite.DatabaseSync(`${root}/no/such.sqlite`))).toMatchObject({ errcode: 14 })
  })
})

describe('worker database files', () => {
  beforeAll(() => { uninstall = worker.installSqlite(wasm) })

  it('refuses BigInt function arguments, which it cannot tell from numbers', () => {
    const db = new worker.DatabaseSync(':memory:')
    expect(() => { db.function('big', { useBigIntArguments: true } as object, () => 1) }).toThrow(/useBigIntArguments/)
    db.close()
  })

  it.each([
    ['exec', '/data/written.sqlite', (db: worker.DatabaseSync, sql: string): void => { db.exec(sql) }],
    ['a prepared statement', '/data/written-prepared.sqlite', (db: worker.DatabaseSync, sql: string): void => { db.prepare(sql).run() }],
  ])('writes changes committed by %s into the mounted filesystem, but not an open transaction', async (_name, path, apply) => {
    const db = new worker.DatabaseSync(path)
    db.exec('CREATE TABLE k (v)')
    await Promise.resolve()
    const written = (): number => vfs.readFileSync(path).length
    expect(written()).toBeGreaterThan(0)
    const revision = (): string => Buffer.from(vfs.readFileSync(path) as Uint8Array).toString('base64')
    const committed = revision()
    apply(db, 'BEGIN')
    db.prepare('INSERT INTO k VALUES (1)').run()
    await Promise.resolve()
    expect(revision()).toBe(committed)
    apply(db, 'COMMIT')
    await Promise.resolve()
    expect(revision()).not.toBe(committed)
    db.close()
  })

  it('shares one connection per path and rolls back on the last close', () => {
    const first = new worker.DatabaseSync('/data/shared.sqlite')
    const second = new worker.DatabaseSync('/data/shared.sqlite')
    first.exec('CREATE TABLE k (v)')
    second.exec('BEGIN; INSERT INTO k VALUES (1)')
    second.close()
    expect(first.isTransaction).toBe(true)
    first.close()
    const again = new worker.DatabaseSync('/data/shared.sqlite')
    expect(again.prepare('SELECT count(*) AS n FROM k').get()?.['n']).toBe(0)
    again.close()
  })

  it('does not recreate a removed database', () => {
    const db = new worker.DatabaseSync('/data/removed.sqlite')
    db.exec('CREATE TABLE k (v)')
    vfs.rmSync('/data/removed.sqlite')
    db.close()
    expect(vfs.existsSync('/data/removed.sqlite')).toBe(false)
  })

  it('refuses as unavailable without a SQLite build', () => {
    uninstall()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => new worker.DatabaseSync(':memory:')).toThrow(expect.objectContaining({ code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' }))
    vi.restoreAllMocks()
  })
})
