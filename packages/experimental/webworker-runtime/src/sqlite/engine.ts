/**
 * What the worker's `node:sqlite` needs from a SQLite build compiled for the browser. Each member maps to the
 * SQLite C interface; `node:sqlite` behavior (parameter names, row objects, errors, file persistence) is in
 * `../node/builtin_modules/implemented/sqlite.ts`.
 * @module @moonweaveai/orsus-experimental-webworker-runtime/src/sqlite/engine
 */

/** A bound or read value. A `number` is a REAL and a `bigint` an INTEGER, in both directions. */
export type SqliteValue = null | number | bigint | string | Uint8Array

/** A failure SQLite itself reported. */
export class SqliteEngineError extends Error {
  /**
   * @param errcode - Extended result code.
   * @param errstr - `sqlite3_errstr` text of the code.
   * @param message - `sqlite3_errmsg` text of the failure.
   */
  constructor(readonly errcode: number, readonly errstr: string, message: string) {
    super(message)
  }
}

/** One execution of one statement. Returning or exhausting `rows` finalizes it. */
export interface SqliteCursor {
  readonly columns: readonly string[]
  /** `sqlite3_stmt_readonly`: whether the statement can change the database file. */
  readonly readonly: boolean
  /** Steps the statement, yielding one value per column of each row. */
  readonly rows: Generator<readonly SqliteValue[], void>
}

/** One open database. Failures throw {@link SqliteEngineError}. */
export interface SqliteConnection {
  /**
   * Compile the first statement of `sql` without running it.
   * @returns Its parameters by position: the name with its prefix, or undefined for a bare `?`.
   */
  parameters(sql: string): readonly (string | undefined)[]
  /**
   * Run the first statement of `sql` with `values` bound by position.
   * @returns The cursor over its rows; nothing has stepped yet.
   */
  query(sql: string, values: readonly SqliteValue[]): SqliteCursor
  /** Run every statement of `sql`. */
  exec(sql: string): void
  /** @returns `sqlite3_changes64`. */
  changes(): bigint
  /** @returns `sqlite3_last_insert_rowid`. */
  lastInsertRowid(): bigint
  /** @returns Whether a transaction is open (autocommit off). */
  inTransaction(): boolean
  /** Register a scalar SQL function; `arity` is -1 for any number of arguments. */
  createFunction(name: string, arity: number, deterministic: boolean, call: (...values: SqliteValue[]) => SqliteValue): void
  /** @returns The main database as the bytes of a database file. */
  serialize(): Uint8Array
  close(): void
}

/** A loaded SQLite build. */
export interface SqliteEngine {
  /**
   * @param image - Bytes of a database file to load, or undefined for an empty database.
   * @returns A connection to a private in-memory copy.
   */
  open(image: Uint8Array | undefined): SqliteConnection
}
