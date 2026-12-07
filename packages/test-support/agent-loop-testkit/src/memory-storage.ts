/**
 * In-memory medium for the storage hub's domain form. Unit tests of
 * storage-backed packages mount the production `Storage` hub and
 * `storage-domain` plugin over this backend, so `ctx.storageDomain.open(spec)`
 * validates records and emits changes exactly as it does over SQLite, without
 * touching disk. Records are held as JSON text, so values that would not
 * survive a durable medium (dates, `undefined`) fail the same way here.
 * @module @moonweaveai/cantilune-agent-loop-testkit/src/memory-storage
 */

import type { Context } from '@moonweaveai/cordis'
import Storage, { StorageError, storageBackendServiceKey } from '@moonweaveai/cantilune-storage'
import type { KvMutation, KvUnit, KvUnitDescriptor, StorageBackend } from '@moonweaveai/cantilune-storage'
import * as StorageDomain from '@moonweaveai/cantilune-storage-domain'
import type { DomainFacility } from '@moonweaveai/cantilune-storage-domain'

interface UnitMedium {
  readonly version: number
  readonly tables: Map<string, Map<string, string>>
  global: string | null
}

/** Internal state of one {@link MemoryStorageMedia}; reachable only from this module. */
interface MediaState {
  readonly units: Map<string, UnitMedium>
  readonly open: Map<string, MemoryUnit>
  readonly failures: Error[]
}

const mediaStates = new WeakMap<MemoryStorageMedia, MediaState>()

function stateOf(media: MemoryStorageMedia): MediaState {
  return mediaStates.get(media) as MediaState
}

/**
 * The bytes of a simulated disk. Hand one instance to successive mounts to
 * simulate a Host restart: a new backend over the same media sees every record
 * the previous one wrote. The media also owns the open-unit registry, so two
 * backends over one media cannot open the same unit at once, as two processes
 * cannot over one database file.
 */
export class MemoryStorageMedia {
  constructor() {
    mediaStates.set(this, { units: new Map(), open: new Map(), failures: [] })
  }

  /**
   * Read the stored records of one table for assertions on durable state.
   * @param unit - unit (domain) name.
   * @param table - table name.
   * @returns parsed records by key; empty when the unit or table was never written.
   */
  records(unit: string, table: string): Record<string, unknown> {
    const rows = stateOf(this).units.get(unit)?.tables.get(table)
    return Object.fromEntries([...rows ?? []].map(([key, json]) => [key, decode(json)]))
  }

  /**
   * Make the next write operations reject before they touch the medium, so a
   * durability failure leaves stored records unchanged. Failures queue: calling
   * again appends. The caller picks the error; pass a `StorageError` such as
   * `commit-uncertain` to exercise the domain's handling of that class.
   * @param count - number of consecutive writes to reject; at least 1.
   * @param error - rejection reason; default a plain `Error('injected write failure')`.
   */
  failNextWrites(count: number, error: Error = new Error('injected write failure')): void {
    stateOf(this).failures.push(...Array.from({ length: count }, () => error))
  }

  /**
   * Simulate a process crash: every open unit stops accepting operations
   * (they reject with `closed`) and its registration is released without a
   * clean close, so a new backend over this media can open the same units.
   * Stored records stay as the last committed write left them.
   */
  releaseAll(): void {
    const state = stateOf(this)
    for (const unit of state.open.values()) unit.abandon()
    state.open.clear()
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
    private readonly state: MediaState,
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

  /* jscpd:ignore-start -- the unit classes are standalone; these single-mutation methods mirror the shared KvUnit contract */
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
  /* jscpd:ignore-end */

  private commit(mutations: readonly KvMutation[]): void {
    this.checkOpen()
    const failure = this.state.failures.shift()
    if (failure !== undefined) throw failure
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

  /** Stop serving operations without releasing the registration; the media clears it. */
  abandon(): void {
    this.closed = true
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
 * idempotent deletes, and atomic batches. Units that {@link MemoryStorageMedia.releaseAll}
 * abandoned reject with `closed`. It omits `migrate`, so a domain
 * whose version changed rejects with `migration-unsupported`.
 * @param media - simulated disk; pass an existing one to reopen its records after a restart.
 * @returns the backend; `close()` closes its open units and rejects later opens.
 */
export function createMemoryStorageBackend(media: MemoryStorageMedia = new MemoryStorageMedia()): MemoryStorageBackend {
  const state = stateOf(media)
  const owned = new Set<MemoryUnit>()
  let closed = false
  return {
    media,
    kv: {
      open: descriptor => settle(() => {
        if (closed) throw new StorageError('closed', 'memory backend is closed')
        if (state.open.has(descriptor.name)) throw new Error(`memory unit '${descriptor.name}' is already open`)
        let medium = state.units.get(descriptor.name)
        if (medium === undefined) {
          medium = { version: descriptor.version, tables: new Map(), global: null }
          state.units.set(descriptor.name, medium)
        } else if (medium.version !== descriptor.version) {
          throw new StorageError(
            'version-mismatch',
            `memory unit '${descriptor.name}' is stamped v${medium.version}, descriptor wants v${descriptor.version}`,
          )
        }
        const unit: MemoryUnit = new MemoryUnit(state, medium, descriptor, () => {
          state.open.delete(descriptor.name)
          owned.delete(unit)
        })
        state.open.set(descriptor.name, unit)
        owned.add(unit)
        return unit
      }),
    },
    async close() {
      closed = true
      await Promise.all([...owned].map(unit => unit.close()))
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
