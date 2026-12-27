/**
 * Built-in columns of a database, shared by the Host and the browser. Safe to bundle: it imports nothing.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/db-columns
 */

/** One built-in column. */
export interface DbDefaultColumn {
  readonly id: string
  readonly name: string
  readonly type: 'text' | 'select' | 'person' | 'date' | 'multi'
  readonly show: boolean
  readonly locked?: boolean
}

/** Schema columns of a database that stores none of its own. A new database starts with `Name` only and nothing locked. */
export const DEFAULT_DB_SCHEMA: readonly DbDefaultColumn[] = [
  { id: 'name', name: 'Name', type: 'text', show: true },
]
