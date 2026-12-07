/**
 * Response cache over a {@link ScholarCacheStore}: freshness, eviction, and the in-memory store.
 * @module @moonweaveai/cantilune-experimental-scholar/cache
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { ScholarCacheKey } from './ids.ts'
import type { ScholarCacheEntry, ScholarCachePayload, ScholarCacheStore } from './types.ts'
import type { ScholarOperation, ScholarSource } from './ids.ts'

/**
 * In-memory store for processes that have no storage domain, such as the MCP server inside an environment.
 * @returns an empty store.
 */
export function createMemoryCacheStore(): ScholarCacheStore {
  const rows = new Map<ScholarCacheKey, ScholarCacheEntry>()
  return {
    get: key => rows.get(key),
    put: (key, entry) => {
      rows.set(key, entry)
      return Promise.resolve()
    },
    delete: (key) => {
      rows.delete(key)
      return Promise.resolve()
    },
    stored: () => [...rows].map(([key, entry]) => ({ key, storedAt: entry.storedAt })),
  }
}

/** Cache limits the owner resolved from configuration. */
export interface CacheLimits {
  /** Freshness in milliseconds; `0` disables the cache. */
  readonly ttlMs: number
  /** Most rows kept. */
  readonly maxEntries: number
}

/** A fresh cache row: its payload and the time it was stored. */
export interface CacheHit {
  /** Cached normalized result. */
  readonly payload: ScholarCachePayload
  /** Epoch milliseconds the row was stored. */
  readonly storedAt: number
}

/** Freshness and eviction policy over a store. */
export class ResponseCache {
  /**
   * @param store - row storage.
   * @param clock - time source for freshness.
   * @param limits - freshness and size limits.
   */
  constructor(
    private readonly store: ScholarCacheStore,
    private readonly clock: Clock,
    private readonly limits: CacheLimits,
  ) {}

  /**
   * Read a fresh payload; a stale row is deleted.
   * @param key - row key.
   * @returns the payload with its storage time, or `undefined` when absent or stale.
   */
  async read(key: ScholarCacheKey): Promise<CacheHit | undefined> {
    const entry = this.store.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt > this.clock.now().getTime()) return { payload: entry.payload, storedAt: entry.storedAt }
    await this.store.delete(key)
    return undefined
  }

  /**
   * Store a payload and evict the oldest rows beyond `maxEntries`.
   * @param key - row key.
   * @param source - source the payload came from.
   * @param operation - operation that produced it.
   * @param payload - normalized result.
   * @returns resolution once the row is stored and eviction finished.
   */
  async write(key: ScholarCacheKey, source: ScholarSource, operation: ScholarOperation, payload: ScholarCachePayload): Promise<void> {
    if (this.limits.ttlMs === 0) return
    const now = this.clock.now().getTime()
    await this.store.put(key, { source, operation, storedAt: now, expiresAt: now + this.limits.ttlMs, payload })
    const rows = this.store.stored()
    const excess = rows.length - this.limits.maxEntries
    if (excess <= 0) return
    const oldest = [...rows].sort((a, b) => a.storedAt - b.storedAt || a.key.localeCompare(b.key)).slice(0, excess)
    for (const row of oldest) await this.store.delete(row.key)
  }
}
