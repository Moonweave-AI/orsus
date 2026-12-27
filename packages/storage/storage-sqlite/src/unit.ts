/**
 * One opened SQLite KV unit: prepared per-table statements over the
 * `u_<unit>_<table>` record tables plus this unit's row in the shared
 * `unit_globals` table. Each primitive is a single statement; batches use one
 * immediate transaction. There is no write queue
 * (write ordering is the caller's responsibility per the KV contract).
 * @module @moonweaveai/orsus-storage-sqlite/unit
 */

import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { StorageError } from '@moonweaveai/orsus-storage'
import type { KvMutation, KvSnapshot, KvUnit, KvUnitDescriptor } from '@moonweaveai/orsus-storage'
import { recordTableName } from './schema.ts'

/** Prepared statements for one declared table. */
interface TableStatements {
  upsert: StatementSync
  remove: StatementSync
  selectAll: StatementSync
}

/**
 * The SQLite {@link KvUnit}. Constructed by the backend AFTER the unit's
 * record tables exist; statements are prepared once here and reused for every
 * primitive. Values are stored as JSON text in the `value` column.
 */
export class SqliteKvUnit implements KvUnit {
  private readonly tables = new Map<string, TableStatements>()
  private readonly globalUpsert: StatementSync | undefined
  private readonly globalSelect: StatementSync | undefined
  private closed = false

  /**
   * @param db - Open database handle owned by the backend (never closed here).
   * @param descriptor - Validated descriptor whose record tables already exist.
   * @param onClose - Backend callback releasing this unit's open-name slot.
   * @param assertBackendHealthy - Reject every operation after shared-connection failure.
   * @param onUncertain - Quarantine the backend after rollback failure.
   * @param explain - Name a driver failure that a person can act on; other errors come back unchanged.
   */
  constructor(
    private readonly db: DatabaseSync,
    private readonly descriptor: KvUnitDescriptor,
    private readonly onClose: () => void,
    private readonly assertBackendHealthy: () => void,
    private readonly onUncertain: (error: StorageError) => void,
    private readonly explain: (error: Error) => Error = error => error,
  ) {
    for (const table of descriptor.tables) {
      // Both name segments are validated against UNIT_NAME_RE by the backend,
      // so the physical identifier is safe to interpolate into statement text.
      const physical = recordTableName(descriptor.name, table)
      this.tables.set(table, {
        upsert: db.prepare(
          `INSERT INTO "${physical}" (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        ),
        remove: db.prepare(`DELETE FROM "${physical}" WHERE key = ?`),
        selectAll: db.prepare(`SELECT key, value FROM "${physical}"`),
      })
    }
    this.globalUpsert = descriptor.hasGlobal
      ? db.prepare(
        'INSERT INTO unit_globals (unit, value) VALUES (?, ?) ON CONFLICT(unit) DO UPDATE SET value = excluded.value',
      )
      : undefined
    this.globalSelect = descriptor.hasGlobal
      ? db.prepare('SELECT value FROM unit_globals WHERE unit = ?')
      : undefined
  }

  loadAll(): Promise<KvSnapshot> {
    return this.settle(() => this.readSnapshot())
  }

  /**
   * Read synchronous records inside a provider-owned migration transaction.
   * @returns current opaque records; no writes or transaction changes occur.
   */
  readSnapshot(): KvSnapshot {
    this.ensureOpen()
    const tables: Record<string, Record<string, unknown>> = {}
    for (const [name, statements] of this.tables) {
      // Null prototype: record keys are arbitrary strings, so '__proto__'
      // must land as an own property instead of mutating the prototype.
      const records: Record<string, unknown> = Object.create(null) as Record<string, unknown>
      for (const row of statements.selectAll.all() as Array<{ key: string; value: string }>) {
        records[row.key] = this.parseValue(row.value, `table '${name}' key '${row.key}'`)
      }
      tables[name] = records
    }
    let global: unknown = null
    if (this.globalSelect !== undefined) {
      const row = this.globalSelect.get(this.descriptor.name) as { value: string } | undefined
      if (row !== undefined) global = this.parseValue(row.value, 'global slot')
    }
    return { tables, global }
  }

  /** Parse one stored value column, mapping bad JSON to `malformed-medium`. */
  private parseValue(text: string, slot: string): unknown {
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new StorageError(
        'malformed-medium',
        `kv unit '${this.descriptor.name}' holds unparsable JSON at ${slot}`,
        { cause: error },
      )
    }
  }

  putRecord(table: string, key: string, value: unknown): Promise<void> {
    return this.batch([{ operation: 'put', table, key, value }])
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.batch([{ operation: 'delete', table, key }])
  }

  setGlobal(value: unknown): Promise<void> {
    return this.batch([{ operation: 'global', value }])
  }

  batch(mutations: readonly KvMutation[]): Promise<void> {
    return this.settle(() => {
      if (mutations.length === 0) return
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.ensureOpen()
        this.applyMutations(mutations)
        this.db.exec('COMMIT')
      } catch (error) {
        try {
          if (this.db.isTransaction) this.db.exec('ROLLBACK')
        } catch (rollbackError) {
          const uncertain = new StorageError('commit-uncertain', `kv unit '${this.descriptor.name}' could not roll back its batch; close and reopen the backend before further use`, {
            cause: new AggregateError([error, rollbackError]),
          })
          this.onUncertain(uncertain)
          throw uncertain
        }
        throw error
      }
    })
  }

  /**
   * Apply finite row mutations inside an already-open provider transaction.
   * @param mutations - Ordered mutations confined to this unit's declared tables.
   */
  applyMutations(mutations: readonly KvMutation[]): void {
    this.ensureOpen()
    if (!this.db.isTransaction) throw new Error('SQLite row staging requires an active transaction')
    for (const mutation of mutations) {
      if (mutation.operation === 'global') {
        if (this.globalUpsert === undefined) {
          throw new Error(`kv unit '${this.descriptor.name}' declared no global slot`)
        }
        this.globalUpsert.run(this.descriptor.name, JSON.stringify(mutation.value))
      } else {
        const statements = this.statementsFor(mutation.table)
        if (mutation.operation === 'put') statements.upsert.run(mutation.key, JSON.stringify(mutation.value))
        else statements.remove.run(mutation.key)
      }
    }
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      this.onClose()
    }
    return Promise.resolve()
  }

  /**
   * Run one synchronous primitive behind the closed guard, mapping a throw to
   * a rejection so the Promise-returning contract never throws synchronously.
   */
  private settle<T>(operation: () => T): Promise<T> {
    try {
      this.ensureOpen()
      return Promise.resolve(operation())
    } catch (error) {
      // Non-Error throws can only enter through JSON.stringify propagating a
      // value's own toJSON throw; wrap those, preserve every real Error.
      return Promise.reject(error instanceof Error ? this.explain(error) : new Error(String(error)))
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `kv unit '${this.descriptor.name}' is closed`)
    }
    this.assertBackendHealthy()
    const row = this.db.prepare('SELECT version FROM units WHERE name = ?').get(this.descriptor.name) as { version: number } | undefined
    if (row?.version !== this.descriptor.version) throw new StorageError('version-mismatch',
      `kv unit '${this.descriptor.name}' changed format; close and reopen before further use`)
  }

  private statementsFor(table: string): TableStatements {
    const statements = this.tables.get(table)
    if (statements === undefined) {
      throw new Error(`kv unit '${this.descriptor.name}' declared no table '${table}'`)
    }
    return statements
  }
}
