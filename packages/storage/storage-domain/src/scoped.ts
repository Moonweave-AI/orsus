/**
 * Tenant-partitioned KV table wrappers (`ScopedTable`, `ScopedTransactionTable`) enforcing a mandatory
 * non-empty `scopeId` prefix (`${scopeId}\0${id}`) on every physical key read and write.
 * @module @moonweaveai/cantilune-storage-domain/scoped
 */

import type { DomainTransactionTable, KvTable } from './domain.ts'

function assertScopeId(scopeId: string): void {
  if (scopeId.trim() === '' || scopeId.includes('\0')) {
    throw new Error(`storage-domain: invalid scopeId "${scopeId}" (must be non-empty and contain no NUL byte)`)
  }
}

/**
 * Encode one logical record identifier inside a tenant scope using a NUL separator (`${scopeId}\0${id}`).
 * @param scopeId - non-empty tenant scope identifier (such as a Space ID or principal ID).
 * @param id - logical entity identifier within that scope.
 * @returns composite physical key stored in the underlying `KvTable`.
 */
export function scopedKey(scopeId: string, id: string): string {
  assertScopeId(scopeId)
  return `${scopeId}\0${id}`
}

/**
 * Extract the logical identifier from a physical key if and only if it belongs to `scopeId`.
 * @param scopeId - expected tenant scope identifier.
 * @param physicalKey - raw physical key read from the underlying `KvTable`.
 * @returns logical identifier when the key belongs to `scopeId`, or `undefined` otherwise.
 */
export function unscopeKey(scopeId: string, physicalKey: string): string | undefined {
  assertScopeId(scopeId)
  const prefix = `${scopeId}\0`
  return physicalKey.startsWith(prefix) ? physicalKey.slice(prefix.length) : undefined
}

/**
 * Partitioned view of one `KvTable` restricted to a single non-empty tenant `scopeId`.
 * Callers pass and receive logical keys only; physical keys are encoded as `${scopeId}\0${id}`.
 */
export interface ScopedTable<K extends string = string, V = unknown> {
  /** Scope identifier partitioning this view. */
  readonly scopeId: string
  /**
   * Synchronously read one record within this scope.
   * @param id - logical key inside this scope.
   * @returns stored value, or `undefined` when absent.
   */
  get(id: K): V | undefined
  /**
   * Persist one record under this scope.
   * @param id - logical key inside this scope.
   * @param value - record value validated by the underlying table schema.
   */
  put(id: K, value: V): Promise<void>
  /**
   * Delete one record under this scope.
   * @param id - logical key inside this scope.
   * @returns `true` when an entry existed and was deleted.
   */
  delete(id: K): Promise<boolean>
  /**
   * Iterate `[logicalId, value]` entries belonging strictly to this scope.
   * @returns iterator over entries in this scope.
   */
  entries(): IterableIterator<readonly [K, V]>
  /**
   * Iterate logical keys belonging strictly to this scope.
   * @returns iterator over logical keys in this scope.
   */
  keys(): IterableIterator<K>
  /**
   * Iterate record values belonging strictly to this scope.
   * @returns iterator over values in this scope.
   */
  values(): IterableIterator<V>
}

/**
 * Partitioned view of one `DomainTransactionTable` restricted to a single non-empty tenant `scopeId`.
 */
export interface ScopedTransactionTable<K extends string = string, V = unknown> {
  /** Scope identifier partitioning this transaction view. */
  readonly scopeId: string
  /**
   * Read one record within this scope inside the transaction.
   * @param id - logical key inside this scope.
   * @returns stored value, or `undefined` when absent.
   */
  get(id: K): V | undefined
  /**
   * Stage a put under this scope inside the transaction.
   * @param id - logical key inside this scope.
   * @param value - record value validated before commit.
   */
  put(id: K, value: V): void
  /**
   * Stage a delete under this scope inside the transaction.
   * @param id - logical key inside this scope.
   * @returns `true` when an entry existed in the transaction snapshot.
   */
  delete(id: K): boolean
  /**
   * Iterate `[logicalId, value]` entries belonging strictly to this scope.
   * @returns iterator over entries in this scope.
   */
  entries(): IterableIterator<readonly [K, V]>
  /**
   * Iterate logical keys belonging strictly to this scope.
   * @returns iterator over logical keys in this scope.
   */
  keys(): IterableIterator<K>
  /**
   * Iterate record values belonging strictly to this scope.
   * @returns iterator over values in this scope.
   */
  values(): IterableIterator<V>
}

/**
 * Wrap a raw `KvTable` in a mandatory tenant-scoped accessor partitioned by `scopeId`.
 * @param table - underlying domain KV table.
 * @param scopeId - non-empty tenant scope identifier (e.g. `actor.spaceId`).
 * @returns partitioned {@link ScopedTable} view.
 */
export function scopedTable<K extends string = string, V = unknown>(
  table: KvTable<string, V>,
  scopeId: string,
): ScopedTable<K, V> {
  assertScopeId(scopeId)
  const prefix = `${scopeId}\0`
  return {
    scopeId,
    get(id: K): V | undefined {
      return table.get(`${prefix}${id}`)
    },
    put(id: K, value: V): Promise<void> {
      return table.put(`${prefix}${id}`, value)
    },
    delete(id: K): Promise<boolean> {
      return table.delete(`${prefix}${id}`)
    },
    *entries(): IterableIterator<readonly [K, V]> {
      for (const [rawKey, value] of table.entries()) {
        if (rawKey.startsWith(prefix)) {
          yield [rawKey.slice(prefix.length) as K, value] as const
        }
      }
    },
    *keys(): IterableIterator<K> {
      for (const rawKey of table.keys()) {
        if (rawKey.startsWith(prefix)) {
          yield rawKey.slice(prefix.length) as K
        }
      }
    },
    *values(): IterableIterator<V> {
      for (const [rawKey, value] of table.entries()) {
        if (rawKey.startsWith(prefix)) {
          yield value
        }
      }
    },
  }
}

/**
 * Wrap a raw `DomainTransactionTable` in a mandatory tenant-scoped accessor partitioned by `scopeId`.
 * @param table - underlying domain transaction table.
 * @param scopeId - non-empty tenant scope identifier (e.g. `actor.spaceId`).
 * @returns partitioned {@link ScopedTransactionTable} view.
 */
export function scopedTxTable<K extends string = string, V = unknown>(
  table: DomainTransactionTable<string, V>,
  scopeId: string,
): ScopedTransactionTable<K, V> {
  assertScopeId(scopeId)
  const prefix = `${scopeId}\0`
  return {
    scopeId,
    get(id: K): V | undefined {
      return table.get(`${prefix}${id}`)
    },
    put(id: K, value: V): void {
      table.put(`${prefix}${id}`, value)
    },
    delete(id: K): boolean {
      return table.delete(`${prefix}${id}`)
    },
    *entries(): IterableIterator<readonly [K, V]> {
      for (const [rawKey, value] of table.entries()) {
        if (rawKey.startsWith(prefix)) {
          yield [rawKey.slice(prefix.length) as K, value] as const
        }
      }
    },
    *keys(): IterableIterator<K> {
      for (const rawKey of table.keys()) {
        if (rawKey.startsWith(prefix)) {
          yield rawKey.slice(prefix.length) as K
        }
      }
    },
    *values(): IterableIterator<V> {
      for (const [rawKey, value] of table.entries()) {
        if (rawKey.startsWith(prefix)) {
          yield value
        }
      }
    },
  }
}
