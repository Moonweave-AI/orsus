/**
 * `node:sqlite` over a browser SQLite build ({@link installSqlite}). A file database is loaded from the mounted
 * filesystem and written back to it after each change, so `node:fs` copies, renames and existence checks see it.
 * Handles on one path share one connection, so they also share its transaction, functions and temporary tables.
 * Without an installed build every constructor refuses as an unavailable platform feature. Extensions cannot be
 * loaded and `backup()` is unavailable.
 * @module @moonweaveai/orsus-experimental-webworker-runtime/src/node/builtin_modules/implemented/sqlite
 */
import { SqliteEngineError, type SqliteConnection, type SqliteCursor, type SqliteEngine, type SqliteValue } from '../../../sqlite/engine.ts'
import { notAvailableError } from '../../notImplementedFail.ts'
import { dirname, resolve } from '../../../module-system/posix-path.ts'
import { requireActiveVfs } from '../../../storage/active.ts'

const MODULE = 'node:sqlite'

/** `SQLITE_CANTOPEN` and `SQLITE_RANGE`. */
const CANTOPEN = 14
const RANGE = 25

const INT64_MIN = -(2n ** 63n)
const INT64_MAX = 2n ** 63n - 1n

let installed: SqliteEngine | undefined

/** A connection and the handles that use it. */
interface Shared {
  readonly connection: SqliteConnection
  /** Absolute virtual path written back to; undefined for memory and read-only databases. */
  readonly path: string | undefined
  handles: number
  dirty: boolean
  /** Whether a flush is queued. */
  scheduled: boolean
  /** What an SQL function threw during the current call into the engine. */
  thrown: { error: unknown } | undefined
}

const files = new Map<string, Shared>()

/**
 * Supply the SQLite build every later `DatabaseSync` opens with.
 * @param engine - Loaded build.
 * @returns Disposer that forgets the build and every shared connection.
 */
export function installSqlite(engine: SqliteEngine): () => void {
  installed = engine
  return () => {
    installed = undefined
    files.clear()
  }
}

function invalidState(message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_INVALID_STATE' })
}

function invalidArgument(message: string, code = 'ERR_INVALID_ARG_TYPE'): TypeError {
  return Object.assign(new TypeError(message), { code })
}

function sqliteError(errcode: number, errstr: string, message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode, errstr })
}

/** Run one engine call, reporting failures as Node does. */
function call<T>(shared: Shared, work: () => T): T {
  try {
    return work()
  } catch (error) {
    const thrown = shared.thrown
    shared.thrown = undefined
    if (thrown !== undefined) throw thrown.error
    if (error instanceof SqliteEngineError) throw sqliteError(error.errcode, error.errstr, error.message)
    throw error
  }
}

/** Write a changed file database back; a transaction defers it to its COMMIT. */
function flush(shared: Shared): void {
  const { path, connection } = shared
  if (path === undefined || !shared.dirty || shared.handles === 0 || connection.inTransaction()) return
  shared.dirty = false
  const bytes = connection.serialize()
  const vfs = requireActiveVfs()
  // Like a write to an unlinked file, changes to a removed database are dropped.
  if (!vfs.existsSync(path)) return
  vfs.writeFileSync(path, bytes)
}

function changed(shared: Shared): void {
  if (shared.path === undefined) return
  shared.dirty = true
  if (shared.scheduled) return
  shared.scheduled = true
  queueMicrotask(() => {
    shared.scheduled = false
    try {
      flush(shared)
    } catch (error) {
      console.error(`web-preview: writing database ${shared.path ?? ''} failed`, error)
    }
  })
}

/** A statement ended. SQLite calls COMMIT read-only, so one that ends a transaction still writes the waiting change. */
function settled(shared: Shared, cursor: SqliteCursor): void {
  if (!cursor.readonly || shared.dirty) changed(shared)
}

function boundValue(value: unknown, position: number): SqliteValue {
  if (value === null || typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'bigint') {
    if (value < INT64_MIN || value > INT64_MAX) throw invalidArgument('BigInt value is too large to bind', 'ERR_INVALID_ARG_VALUE')
    return value
  }
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
  throw invalidArgument(`Provided value cannot be bound to SQLite parameter ${String(position)}.`)
}

function readValue(value: SqliteValue, bigInts: boolean): SqliteValue {
  if (typeof value !== 'bigint' || bigInts) return value
  if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw Object.assign(new RangeError(`Value is too large to be represented as a JavaScript number: ${String(value)}`), {
      code: 'ERR_OUT_OF_RANGE',
    })
  }
  return Number(value)
}

function isNamedParameters(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

/** Position of a named parameter given with or without its `$`, `:` or `@` prefix. */
function positionOf(names: readonly (string | undefined)[], key: string): number {
  const exact = names.indexOf(key)
  if (exact >= 0) return exact
  const bare = names.flatMap((name, index) => name !== undefined && !name.startsWith('?') && name.slice(1) === key ? [index] : [])
  const [first, second] = bare
  if (first === undefined) throw invalidState(`Unknown named parameter '${key}'`)
  if (second !== undefined) {
    throw invalidState(`Cannot create bare named parameter '${key}' because of conflicting names '${names[first] ?? ''}' and '${names[second] ?? ''}'.`)
  }
  return first
}

function bind(names: readonly (string | undefined)[], args: readonly unknown[]): SqliteValue[] {
  const values = new Array<SqliteValue>(names.length).fill(null)
  const [head] = args
  let anonymous = args
  if (isNamedParameters(head)) {
    anonymous = args.slice(1)
    for (const [key, value] of Object.entries(head)) {
      const position = positionOf(names, key)
      values[position] = boundValue(value, position + 1)
    }
  }
  let position = 0
  for (const value of anonymous) {
    while (names[position] !== undefined && names[position]?.startsWith('?') === false) position += 1
    if (position >= names.length) throw sqliteError(RANGE, 'column index out of range', 'column index out of range')
    values[position] = boundValue(value, position + 1)
    position += 1
  }
  return values
}

const PREPARE = Symbol('prepare')

/** Prepared statement, made by {@link DatabaseSync.prepare}. */
export class StatementSync {
  readonly #database: () => Shared
  readonly #sql: string
  readonly #parameters: readonly (string | undefined)[]
  #bigInts = false
  #execution = 0

  /**
   * @param token - Private to this module; other callers are refused.
   * @param database - Returns the open connection, or throws once it is closed.
   * @param sql - Statement text.
   * @throws As Node does for an illegal constructor, or for SQL that does not compile.
   */
  constructor(token?: symbol, database?: () => Shared, sql?: string) {
    if (installed === undefined) throw notAvailableError(MODULE, 'StatementSync')
    if (token !== PREPARE || database === undefined || sql === undefined) {
      throw Object.assign(new TypeError('Illegal constructor'), { code: 'ERR_ILLEGAL_CONSTRUCTOR' })
    }
    this.#database = database
    this.#sql = sql
    const shared = database()
    this.#parameters = call(shared, () => shared.connection.parameters(sql))
  }

  /**
   * Choose how INTEGER columns are read.
   * @param enabled - Whether they read as `bigint`.
   */
  setReadBigInts(enabled: boolean): void {
    this.#bigInts = enabled
  }

  #start(args: readonly unknown[]): { shared: Shared; cursor: SqliteCursor } {
    const shared = this.#database()
    const values = bind(this.#parameters, args)
    this.#execution += 1
    return { shared, cursor: call(shared, () => shared.connection.query(this.#sql, values)) }
  }

  #row(cursor: SqliteCursor, values: readonly SqliteValue[]): Record<string, SqliteValue> {
    const row = Object.create(null) as Record<string, SqliteValue>
    cursor.columns.forEach((column, index) => { row[column] = readValue(values[index] ?? null, this.#bigInts) })
    return row
  }

  /** Step once; the statement is finalized before returning. */
  #first(args: readonly unknown[]): { shared: Shared; row: Record<string, SqliteValue> | undefined } {
    const { shared, cursor } = this.#start(args)
    try {
      const step = call(shared, () => cursor.rows.next())
      return { shared, row: step.done === true ? undefined : this.#row(cursor, step.value) }
    } finally {
      cursor.rows.return()
      settled(shared, cursor)
    }
  }

  /**
   * Run the statement once and report what it changed.
   * @param args - Optional named-parameter object, then anonymous values.
   * @returns Changed row count and last inserted row id.
   */
  run(...args: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    const { shared } = this.#first(args)
    const read = (value: bigint): number | bigint => this.#bigInts ? value : Number(value)
    return { changes: read(shared.connection.changes()), lastInsertRowid: read(shared.connection.lastInsertRowid()) }
  }

  /**
   * Read the first row.
   * @param args - As {@link run}.
   * @returns The first row, or undefined.
   */
  get(...args: unknown[]): Record<string, SqliteValue> | undefined {
    return this.#first(args).row
  }

  /**
   * Read every row at once.
   * @param args - As {@link run}.
   * @returns Every row.
   */
  all(...args: unknown[]): Record<string, SqliteValue>[] {
    return [...this.iterate(...args)]
  }

  /**
   * Read rows one at a time.
   * @param args - As {@link run}; bound at this call.
   * @returns Rows stepped on demand. Running the statement again invalidates the iterator.
   */
  iterate(...args: unknown[]): Generator<Record<string, SqliteValue>, void> {
    const { shared, cursor } = this.#start(args)
    const execution = this.#execution
    const current = (): void => {
      this.#database()
      if (execution !== this.#execution) throw invalidState('iterator was invalidated')
    }
    const row = (values: readonly SqliteValue[]): Record<string, SqliteValue> => this.#row(cursor, values)
    return (function* rows() {
      try {
        for (;;) {
          current()
          const step = call(shared, () => cursor.rows.next())
          if (step.done === true) return
          yield row(step.value)
        }
      } finally {
        cursor.rows.return()
        settled(shared, cursor)
      }
    })()
  }
}

/** Options of {@link DatabaseSync} the worker honors. */
export interface DatabaseSyncOptions {
  readonly readOnly?: boolean
  /** Defaults to true, as in Node. */
  readonly enableForeignKeyConstraints?: boolean
}

/** Options of {@link DatabaseSync.function}. */
export interface SqlFunctionOptions {
  readonly deterministic?: boolean
  readonly varargs?: boolean
}

function openShared(location: string, options: DatabaseSyncOptions, engine: SqliteEngine): Shared {
  const memory = location === ':memory:' || location === ''
  const path = memory ? undefined : resolve(process.cwd(), location)
  const readOnly = options.readOnly === true
  const existing = path === undefined ? undefined : files.get(path)
  if (existing !== undefined) {
    if (!readOnly) {
      existing.handles += 1
      return existing
    }
    flush(existing)
  }
  let image: Uint8Array | undefined
  if (path !== undefined) {
    const vfs = requireActiveVfs()
    if (!vfs.existsSync(path)) {
      if (readOnly || !vfs.existsSync(dirname(path))) throw sqliteError(CANTOPEN, 'unable to open database file', 'unable to open database file')
      vfs.writeFileSync(path, new Uint8Array())
    }
    const bytes = vfs.readFileSync(path)
    if (typeof bytes !== 'string' && bytes.byteLength > 0) image = bytes
  }
  const shared: Shared = {
    connection: engine.open(image),
    path: readOnly ? undefined : path,
    handles: 1,
    dirty: false,
    scheduled: false,
    thrown: undefined,
  }
  call(shared, () => {
    shared.connection.exec(`PRAGMA foreign_keys = ${options.enableForeignKeyConstraints === false ? 'OFF' : 'ON'}`)
    if (readOnly) shared.connection.exec('PRAGMA query_only = ON')
  })
  if (shared.path !== undefined) files.set(shared.path, shared)
  return shared
}

/** Synchronous database handle. */
export class DatabaseSync {
  #shared: Shared | undefined

  /**
   * @param location - File path in the mounted filesystem, `file:` URL, or `:memory:`.
   * @param options - Open options.
   * @throws When no SQLite build is installed or the file cannot be opened.
   */
  constructor(location: string | URL | Uint8Array, options: DatabaseSyncOptions = {}) {
    if (installed === undefined) throw notAvailableError(MODULE, 'DatabaseSync')
    const path = typeof location === 'string'
      ? location
      : location instanceof URL ? decodeURIComponent(location.pathname) : new TextDecoder().decode(location)
    this.#shared = openShared(path, options, installed)
  }

  readonly #open = (): Shared => {
    if (this.#shared === undefined) throw invalidState('database is not open')
    return this.#shared
  }

  /** Whether {@link close} has not been called. */
  get isOpen(): boolean {
    return this.#shared !== undefined
  }

  /** Whether a transaction is open. */
  get isTransaction(): boolean {
    return this.#open().connection.inTransaction()
  }

  /**
   * Run statements without returning rows.
   * @param sql - One or more statements.
   */
  exec(sql: string): void {
    const shared = this.#open()
    try {
      call(shared, () => { shared.connection.exec(sql) })
    } finally {
      // Statements before a failing one stay applied.
      changed(shared)
    }
    // A checkpoint is how callers ask for the file to hold every committed change.
    if (/\bwal_checkpoint\b/i.test(sql)) flush(shared)
  }

  /**
   * Compile a statement for repeated use.
   * @param sql - Statement text; only the first statement is used.
   * @returns The prepared statement.
   */
  prepare(sql: string): StatementSync {
    this.#open()
    return new StatementSync(PREPARE, this.#open, sql)
  }

  /**
   * Register a scalar SQL function.
   * @param name - SQL name.
   * @param options - Options, or the implementation.
   * @param implementation - Implementation when options are given; its `length` is the arity.
   */
  function(
    name: string,
    options: SqlFunctionOptions | ((...args: never[]) => unknown),
    implementation?: (...args: never[]) => unknown,
  ): void {
    const shared = this.#open()
    const settings = typeof options === 'function' ? {} : options
    const body = typeof options === 'function' ? options : implementation
    if (body === undefined) throw invalidArgument('The "function" argument must be a function.')
    // The build passes small integers and reals alike as numbers, so BigInt arguments cannot be told apart.
    if ('useBigIntArguments' in settings) throw notAvailableError(MODULE, 'DatabaseSync.function useBigIntArguments')
    const invoke = body as (...args: SqliteValue[]) => unknown
    call(shared, () => {
      shared.connection.createFunction(name, settings.varargs === true ? -1 : body.length, settings.deterministic === true, (...values) => {
        try {
          const result = invoke(...values.map(value => readValue(value, false)))
          return result === undefined ? null : boundValue(result, 0)
        } catch (error) {
          shared.thrown = { error }
          throw error
        }
      })
    })
  }

  /**
   * Extensions are native code, which a browser cannot load.
   * @returns Never.
   * @throws Always, as Node does for a handle that does not allow extensions.
   */
  loadExtension(): never {
    this.#open()
    throw invalidState('extension loading is not allowed')
  }

  /**
   * Extension loading stays off; asking for that is accepted.
   * @param allow - Requested state.
   * @throws When enabling, as Node does for a handle that does not allow extensions.
   */
  enableLoadExtension(allow: boolean): void {
    this.#open()
    if (allow) throw invalidState('Cannot enable extension loading because it was disabled at database creation.')
  }

  /** Close this handle; the last handle on a file rolls back, writes it and releases the connection. */
  close(): void {
    const shared = this.#open()
    this.#shared = undefined
    if (shared.handles > 1) {
      shared.handles -= 1
      return
    }
    if (shared.connection.inTransaction()) call(shared, () => { shared.connection.exec('ROLLBACK') })
    flush(shared)
    shared.handles = 0
    if (shared.path !== undefined) files.delete(shared.path)
    shared.connection.close()
  }
}

/**
 * Online backup (unavailable).
 * @returns Never — it throws naming the unavailable member.
 */
export function backup(): never {
  throw notAvailableError(MODULE, 'backup')
}

/** CommonJS interop marker: the worker loader hands `default` to default imports (see ../builtins.ts). */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { DatabaseSync, StatementSync, backup }
