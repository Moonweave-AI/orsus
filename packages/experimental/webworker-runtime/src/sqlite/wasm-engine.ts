/**
 * {@link SqliteEngine} over the official SQLite WebAssembly build. Every database is a private in-memory copy.
 * `sqlite3.wasm` is read from beside this module, or from the package under Node.
 * @module @moonweaveai/orsus-experimental-webworker-runtime/src/sqlite/wasm-engine
 */
import sqlite3InitModule, { type PreparedStatement, type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { SqliteEngineError, type SqliteConnection, type SqliteEngine, type SqliteValue } from './engine.ts'

function connect(sqlite3: Sqlite3Static, image: Uint8Array | undefined): SqliteConnection {
  const { capi, wasm, oo1 } = sqlite3
  const db = new oo1.DB(':memory:', 'c')
  const handle = (): number => db.pointer as number
  /** Run one library call, reporting what SQLite refused as a {@link SqliteEngineError}. */
  const guard = <T>(work: () => T): T => {
    try {
      return work()
    } catch (error) {
      const code = capi.sqlite3_extended_errcode(handle())
      if (code === 0) throw error
      throw new SqliteEngineError(code, capi.sqlite3_errstr(code), capi.sqlite3_errmsg(handle()))
    }
  }
  if (image !== undefined) {
    // SQLite owns the copy and frees it on close.
    db.checkRc(capi.sqlite3_deserialize(handle(), 'main', wasm.allocFromTypedArray(image), image.length, image.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE))
  }
  const pointerOf = (statement: PreparedStatement): number => statement.pointer as number
  const bind = (statement: PreparedStatement, position: number, value: SqliteValue): void => {
    const pointer = pointerOf(statement)
    if (value === null) db.checkRc(capi.sqlite3_bind_null(pointer, position))
    else if (typeof value === 'number') db.checkRc(capi.sqlite3_bind_double(pointer, position, value))
    else if (typeof value === 'bigint') db.checkRc(capi.sqlite3_bind_int64(pointer, position, value))
    else if (typeof value === 'string') db.checkRc(capi.sqlite3_bind_text(pointer, position, value, -1, capi.SQLITE_TRANSIENT))
    else statement.bindAsBlob(position, value)
  }
  const column = (statement: PreparedStatement, index: number): SqliteValue => {
    const pointer = pointerOf(statement)
    switch (capi.sqlite3_column_type(pointer, index)) {
      case capi.SQLITE_INTEGER: return capi.sqlite3_column_int64(pointer, index)
      case capi.SQLITE_FLOAT: return capi.sqlite3_column_double(pointer, index)
      case capi.SQLITE_TEXT: return capi.sqlite3_column_text(pointer, index)
      case capi.SQLITE_BLOB: return statement.get(index, capi.SQLITE_BLOB) as Uint8Array
      default: return null
    }
  }
  const result = (context: number, value: SqliteValue): void => {
    if (value === null) capi.sqlite3_result_null(context)
    else if (typeof value === 'number') capi.sqlite3_result_double(context, value)
    else if (typeof value === 'bigint') capi.sqlite3_result_int64(context, value)
    else if (typeof value === 'string') capi.sqlite3_result_text(context, value, -1, capi.SQLITE_TRANSIENT)
    else capi.sqlite3_result_js(context, value)
  }
  return {
    parameters: sql => guard(() => {
      const statement = db.prepare(sql)
      try {
        return Array.from({ length: statement.parameterCount },
          (_, index) => capi.sqlite3_bind_parameter_name(pointerOf(statement), index + 1) ?? undefined)
      } finally {
        statement.finalize()
      }
    }),
    query: (sql, values) => guard(() => {
      const statement = db.prepare(sql)
      try {
        values.forEach((value, index) => { bind(statement, index + 1, value) })
      } catch (error) {
        statement.finalize()
        throw error
      }
      const columns = Array.from({ length: statement.columnCount },
        (_, index) => capi.sqlite3_column_name(pointerOf(statement), index))
      return {
        columns,
        readonly: capi.sqlite3_stmt_readonly(pointerOf(statement)) !== 0,
        rows: (function* rows() {
          try {
            while (guard(() => statement.step())) yield columns.map((_, index) => column(statement, index))
          } finally {
            statement.finalize()
          }
        })(),
      }
    }),
    exec: (sql) => { guard(() => { db.exec(sql) }) },
    changes: () => capi.sqlite3_changes64(handle()),
    lastInsertRowid: () => capi.sqlite3_last_insert_rowid(handle()),
    inTransaction: () => capi.sqlite3_get_autocommit(handle()) === 0,
    createFunction: (name, arity, deterministic, call) => {
      // The C interface, not `db.createFunction`: that returns whole numbers as INTEGER where Node returns REAL.
      // The result is set here and nothing returned: a returned whole number would be INTEGER, where Node gives REAL.
      db.createFunction(name, (context, ...values) => { result(context, call(...values as SqliteValue[])) }, { arity, deterministic })
    },
    serialize: () => capi.sqlite3_js_db_export(handle()),
    close: () => { db.close() },
  }
}

/**
 * Load the SQLite build.
 * @returns The engine `node:sqlite` opens databases with.
 */
export async function loadWasmSqlite(): Promise<SqliteEngine> {
  // Only in-memory databases are opened, so none of the build's browser storage layers is installed.
  Reflect.set(globalThis, 'sqlite3ApiConfig', { disable: { vfs: { kvvfs: true, opfs: true, 'opfs-wl': true, 'opfs-sahpool': true } } })
  const sqlite3 = await sqlite3InitModule()
  return { open: image => connect(sqlite3, image) }
}
