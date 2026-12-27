/**
 * The failures of one database that a person can act on. A start error report reads {@link DatabaseStartupError.startupProblem}
 * from the failure chain and words it in the person's language.
 * @module @moonweaveai/orsus-storage-sqlite/problems
 */

import { StorageError, type StorageErrorCode } from '@moonweaveai/orsus-storage'

/** The program that holds a database, as it recorded itself. */
export interface DatabaseOwner {
  /** Profile name of the program, for example `web` or `desktop`; `orsus` when the composition states none. */
  readonly program: string
  /** Process id of the program. */
  readonly pid: number
  /** ISO time at which the program took the database. */
  readonly since: string
  /** Local Web address of the program, without any access token; absent when it serves none. */
  readonly address?: string
}

/** One saved copy of a database. */
export interface DatabaseBackup {
  /** Absolute path of the copy. */
  readonly path: string
  /** ISO time at which the copy was made. */
  readonly createdAt: string
}

/** A database failure with the facts a person needs to act on it. */
export type DatabaseStartupProblem =
  | { readonly kind: 'data-folder-in-use'; readonly databasePath: string; readonly owner?: DatabaseOwner }
  | { readonly kind: 'database-busy'; readonly databasePath: string; readonly waitedMs: number }
  | { readonly kind: 'database-damaged'; readonly databasePath: string; readonly backup?: DatabaseBackup }

/** A {@link StorageError} that names one {@link DatabaseStartupProblem}. */
export class DatabaseStartupError extends StorageError {
  /**
   * @param code - stable failure class.
   * @param message - diagnostic detail for logs.
   * @param startupProblem - facts for the person-facing report.
   * @param options - standard error options (`cause`).
   */
  constructor(code: StorageErrorCode, message: string, readonly startupProblem: DatabaseStartupProblem, options?: ErrorOptions) {
    super(code, message, options)
  }
}

/** SQLite primary result codes, carried in the low byte of `errcode`. */
const SQLITE_BUSY = 5
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

/** The primary SQLite result code of a `node:sqlite` failure, or `undefined` for any other error. */
function primaryCode(error: unknown): number | undefined {
  if (!(error instanceof Error) || !('errcode' in error) || typeof error.errcode !== 'number') return undefined
  return error.errcode & 0xff
}

/**
 * Whether SQLite refused because another connection holds a lock.
 * @param error - failure from `node:sqlite`.
 * @returns true for `SQLITE_BUSY` and its extended codes.
 */
export function isBusyError(error: unknown): boolean {
  return primaryCode(error) === SQLITE_BUSY
}

/**
 * Whether SQLite reports content that is not a readable database.
 * @param error - failure from `node:sqlite`.
 * @returns true for `SQLITE_CORRUPT`, `SQLITE_NOTADB`, and their extended codes.
 */
export function isDamageError(error: unknown): boolean {
  const code = primaryCode(error)
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}
