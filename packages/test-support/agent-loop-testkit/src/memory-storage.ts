/**
 * In-memory medium for the storage hub's domain form. Unit tests of
 * storage-backed packages mount the production `Storage` hub and
 * `storage-domain` plugin over this backend, so `ctx.storageDomain.open(spec)`
 * validates records and emits changes exactly as it does over SQLite, without
 * touching disk. Records are held as JSON text, so values that would not
 * survive a durable medium (dates, `undefined`) fail the same way here.
 * @module @moonweaveai/dsh-agent-loop-testkit/src/memory-storage
 */

import type { Context } from '@moonweaveai/cordis'
import Storage, { StorageError, storageBackendServiceKey } from '@moonweaveai/dsh-storage'
import type { KvMutation, KvUnit, KvUnitDescriptor, StorageBackend } from '@moonweaveai/dsh-storage'
import * as StorageDomain from '@moonweaveai/dsh-storage-domain'
import type { DomainFacility } from '@moonweaveai/dsh-storage-domain'

interface UnitMedium {
  readonly version: number
  readonly tables: Map<string, Map<string, string>>
  global: string | null
}

/**
 * The bytes of a simulated disk. Hand one instance to successive mounts to
 * simulate a Host restart: a new backend over the same media sees every record
 * the previous one wrote.
 */
export class MemoryStorageMedia {
  /** Unit name to its stamped version and records. */
  readonly units = new Map<string, UnitMedium>()
  /**
   * Write operations that reject with an injected failure before touching the
   * medium; each rejection decrements the count. Use it to prove callers keep
   * their state intact after a durability failure.
   */
  failNextWrites = 0

  /**
   * Read the stored records of one table for assertions on durable state.
   * @param unit - unit (domain) name.
   * @param table - table name.
   * @returns parsed records by key; empty when the unit or table was never written.
   */
  records(unit: string, table: string): Record<string, unknown> {
    const rows = this.units.get(unit)?.tables.get(table)
    return Object.fromEntries([...rows ?? []].map(([key, json]) => [key, decode(json)]))
  }

  /**
   * Consume one injected write failure.
   * @throws when {@link failNextWrites} is positive.
   */
  consumeInjectedFailure(): void {
    if (this.failNextWrites <= 0) return
    this.failNextWrites -= 1
    throw new Error('injected write failure')
  }
}

function decode(json: string): unknown {
  const value: unknown = JSON.parse(json)
  return value
}

function encode(value: unknown): string {
  const json = JSON.stringify(value) as string | undefined
  if (json === undefined) throw new TypeError('memory storage records must be JSON-serializable')
  return json
}

/** Run a synchronous storage step so its failure rejects, as an asynchronous backend's would. */
function settle<T>(step: () => T): Promise<T> {
  return new Promise((resolve) => { resolve(step()) })
}

class MemoryUnit implements KvUnit {
  private closed = false

  constructor(
    private readonly media: MemoryStorageMedia,
    private readonly medium: UnitMedium,
    private readonly descriptor: KvUnitDescriptor,
    private readonly release: () => void,
  ) {}

  private checkOpen(): void {
    if (this.closed) throw new StorageError('closed', `memory unit '${this.descriptor.name}' is closed`)
  }

  private checkTable(table: string): void {
    if (!this.descriptor.tables.includes(table)) {
      throw new Error(`memory unit '${this.descriptor.name}' does not declare table '${table}'`)
    }
  }

  loadAll() {
    return settle(() => {
      this.checkOpen()
      const tables: Record<string, Record<string, unknown>> = {}
      for (const table of this.descriptor.tables) {
        tables[table] = Object.fromEntries([...this.medium.tables.get(table) ?? []]
          .map(([key, json]) => [key, decode(json)]))
      }
      return { tables, global: this.medium.global === null ? null : decode(this.medium.global) }
    })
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
    return settle(() => { this.commit(mutations) })
  }

  private commit(mutations: readonly KvMutation[]): void {
    this.checkOpen()
    this.media.consumeInjectedFailure()
    const staged = new Map([...this.medium.tables].map(([table, rows]) => [table, new Map(rows)]))
    let global = this.medium.global
    for (const mutation of mutations) {
      if (mutation.operation === 'global') {
        global = encode(mutation.value)
        continue
      }
      this.checkTable(mutation.table)
      let rows = staged.get(mutation.table)
      if (rows === undefined) {
        rows = new Map()
        staged.set(mutation.table, rows)
      }
      if (mutation.operation === 'put') rows.set(mutation.key, encode(mutation.value))
      else rows.delete(mutation.key)
    }
    this.medium.tables.clear()
    for (const [table, rows] of staged) this.medium.tables.set(table, rows)
    this.medium.global = global
  }

  close(): Promise<void> {
    return settle(() => {
      if (this.closed) return
      this.closed = true
      this.release()
    })
  }
}

/** Storage backend over {@link MemoryStorageMedia}; offers the `kv` facet without `migrate`. */
export interface MemoryStorageBackend extends StorageBackend {
  /** The simulated disk this backend reads and writes. */
  readonly media: MemoryStorageMedia
}

/**
 * Create a key-value backend over in-memory media. It enforces the backend
 * contract tests rely on: version stamping with `version-mismatch` on a
 * changed descriptor version, a rejected double open, `closed` after close,
 * idempotent deletes, and atomic batches. It omits `migrate`, so a domain
 * whose version changed rejects with `migration-unsupported`.
 * @param media - simulated disk; pass an existing one to reopen its records after a restart.
 * @returns the backend; `close()` closes its open units and rejects later opens.
 */
export function createMemoryStorageBackend(media: MemoryStorageMedia = new MemoryStorageMedia()): MemoryStorageBackend {
  const open = new Map<string, MemoryUnit>()
  let closed = false
  return {
    media,
    kv: {
      open: descriptor => settle(() => {
        if (closed) throw new StorageError('closed', 'memory backend is closed')
        if (open.has(descriptor.name)) throw new Error(`memory unit '${descriptor.name}' is already open`)
        let medium = media.units.get(descriptor.name)
        if (medium === undefined) {
          medium = { version: descriptor.version, tables: new Map(), global: null }
          media.units.set(descriptor.name, medium)
        } else if (medium.version !== descriptor.version) {
          throw new StorageError(
            'version-mismatch',
            `memory unit '${descriptor.name}' is stamped v${medium.version}, descriptor wants v${descriptor.version}`,
          )
        }
        const unit = new MemoryUnit(media, medium, descriptor, () => { open.delete(descriptor.name) })
        open.set(descriptor.name, unit)
        return unit
      }),
    },
    async close() {
      closed = true
      await Promise.all([...open.values()].map(unit => unit.close()))
    },
  }
}

/** Options of {@link mountMemoryStorageDomain}. */
export interface MemoryStorageDomainOptions {
  /** Simulated disk; omit for a fresh, empty one. Reuse across contexts to simulate restarts. */
  readonly media?: MemoryStorageMedia
  /** Per-domain backend overrides forwarded to `storage-domain`; every route target must be `memory`. */
  readonly routes?: Record<string, string>
}

/** Mounted in-memory domain form. */
export interface MemoryStorageDomain {
  /** The simulated disk. */
  readonly media: MemoryStorageMedia
  /** The backend registered as `memory`. */
  readonly backend: MemoryStorageBackend
  /** The production domain facility, also reachable as `ctx.storageDomain`. */
  readonly facility: DomainFacility
}

/**
 * Mount the production storage hub and domain form over an in-memory backend
 * registered as `memory`, so consumers call `ctx.storageDomain.open(spec)`.
 * The context owns the hub, backend, and facility: disposing it closes open
 * domains and then the backend. Mount before the storage-backed plugin under test.
 * @param ctx - test context that owns the mounted services.
 * @param options - optional shared media and routes.
 * @returns handles for assertions on durable state.
 */
export async function mountMemoryStorageDomain(
  ctx: Context,
  options: MemoryStorageDomainOptions = {},
): Promise<MemoryStorageDomain> {
  const backend = createMemoryStorageBackend(options.media)
  await ctx.plugin(Storage)
  await ctx.plugin({
    name: 'memory-storage-backend',
    inject: ['storage'],
    apply(backendCtx: Context) {
      backendCtx.effect(() => {
        const unregister = backendCtx.storage.backend.register('memory', backend)
        return async () => {
          unregister()
          await backend.close()
        }
      })
      backendCtx.provide(storageBackendServiceKey('memory'), backend)
    },
  })
  await ctx.plugin(StorageDomain, { backend: 'memory', routes: options.routes ?? {} })
  return { media: backend.media, backend, facility: ctx.storageDomain }
}
