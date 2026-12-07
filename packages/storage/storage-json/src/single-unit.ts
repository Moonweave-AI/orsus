/**
 * One opened JSON unit in `single` layout: the whole unit is one document at
 * `<root>/<name>.json`. The in-memory state is authoritative; every write
 * primitive stages a replacement and publishes the whole file atomically. Writes are
 * NOT queued here — per the backend contract, write ordering belongs to the
 * caller (the domain layer's write chain); this unit only guarantees that
 * each single call publishes a complete, durable file. The `per-record`
 * layout is a separate unit class in `per-record-unit.ts`.
 * @module @moonweaveai/cantilune-storage-json/src/single-unit
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageKvMutations, StorageError } from '@moonweaveai/cantilune-storage'
import type { KvMigration, KvMutation, KvUnit, KvUnitDescriptor } from '@moonweaveai/cantilune-storage'
import { writeAtomic } from './atomic.ts'
import { parse, serialize } from './format.ts'
import type { UnitState } from './format.ts'

/**
 * Open (load or lazily create) one `single`-layout unit under `root`: the
 * unit file is `<root>/<name>.json`.
 * @param descriptor - Static identity and shape of the unit.
 * @param root - Absolute backend root directory.
 * @param onClose - Backend callback releasing the unit's open-slot.
 * @param migration - Optional exact predecessor transformation for an atomic successor-format open.
 * @returns the opened unit.
 */
export async function openSingleUnit(
  descriptor: KvUnitDescriptor,
  root: string,
  onClose: () => void,
  migration?: KvMigration,
): Promise<KvUnit> {
  const path = join(root, `${descriptor.name}.json`)
  let text: string | undefined
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Missing file = empty unit; materialization defers to the first write.
  }
  let state: UnitState
  if (migration !== undefined) {
    if (descriptor.version <= migration.fromVersion) throw new Error('A unit migration must increase its version')
    if (text === undefined) throw new StorageError('version-mismatch', 'The predecessor unit does not exist')
    const predecessor = parse(text, { ...descriptor, version: migration.fromVersion })
    const snapshot = { tables: Object.fromEntries([...predecessor.tables].map(([table, records]) => [table, Object.fromEntries(records)])),
      global: predecessor.global }
    const mutations = migration.prepare(structuredClone(snapshot)), next = stageKvMutations(snapshot, descriptor, mutations)
    state = { version: descriptor.version, global: next.global,
      tables: new Map(Object.entries(next.tables).map(([table, records]) => [table, new Map(Object.entries(records))])) }
    await writeAtomic(path, serialize(descriptor.name, state), async () => {
      if (await readFile(path, 'utf8') !== text) throw new StorageError('version-mismatch', 'The migration predecessor changed before publication')
    })
  } else state =
    text === undefined
      ? {
        version: descriptor.version,
        global: null,
        tables: new Map(descriptor.tables.map(table => [table, new Map<string, unknown>()])),
      }
      : parse(text, descriptor)
  return new SingleJsonUnit(descriptor, path, state, onClose, text !== undefined || migration !== undefined)
}

class SingleJsonUnit implements KvUnit {
  private closed = false
  private uncertain?: StorageError
  /** In-flight publishes; close() drains them before releasing the unit. */
  private readonly inFlight = new Set<Promise<void>>()

  constructor(
    private readonly descriptor: KvUnitDescriptor,
    private readonly path: string,
    private state: UnitState,
    private readonly onClose: () => void,
    private materialized: boolean,
  ) {}

  async loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }> {
    this.assertOpen()
    await this.checkVersion()
    const tables: Record<string, Record<string, unknown>> = {}
    for (const [table, records] of this.state.tables) {
      tables[table] = Object.fromEntries(records)
    }
    return { tables, global: this.state.global }
  }

  async putRecord(table: string, key: string, value: unknown): Promise<void> {
    await this.batch([{ operation: 'put', table, key, value }])
  }

  async deleteRecord(table: string, key: string): Promise<void> {
    await this.batch([{ operation: 'delete', table, key }])
  }

  async setGlobal(value: unknown): Promise<void> {
    await this.batch([{ operation: 'global', value }])
  }

  async batch(mutations: readonly KvMutation[]): Promise<void> {
    this.assertOpen()
    const pending = this.commitBatch(mutations)
    this.inFlight.add(pending)
    try { await pending } finally { this.inFlight.delete(pending) }
  }

  private async commitBatch(mutations: readonly KvMutation[]): Promise<void> {
    if (mutations.length === 0) return
    const next: UnitState = {
      version: this.state.version,
      global: this.state.global,
      tables: new Map([...this.state.tables].map(([table, records]) => [table, new Map(records)])),
    }
    for (const mutation of mutations) {
      if (mutation.operation === 'global') {
        if (!this.descriptor.hasGlobal) {
          throw new Error(`unit '${this.descriptor.name}' does not declare a global slot`)
        }
        next.global = mutation.value
      } else {
        const records = next.tables.get(mutation.table)
        if (records === undefined) {
          throw new Error(`unit '${this.descriptor.name}' does not declare table '${mutation.table}'`)
        }
        if (mutation.operation === 'put') records.set(mutation.key, mutation.value)
        else records.delete(mutation.key)
      }
    }
    try {
      await this.publish(next)
    } catch (error) {
      if (error instanceof StorageError && (error.code === 'commit-uncertain' || error.code === 'version-mismatch')) this.uncertain = error
      throw error
    }
    this.state = next
    this.materialized = true
  }

  /* jscpd:ignore-start -- the two unit classes are standalone; the drain/guard lifecycle mirrors the shared KvUnit contract */
  async close(): Promise<void> {
    if (this.closed) {
      await Promise.allSettled(this.inFlight)
      return
    }
    this.closed = true
    await Promise.allSettled(this.inFlight)
    this.onClose()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `unit '${this.descriptor.name}' is closed`)
    }
    if (this.uncertain !== undefined) throw this.uncertain
  }
  /* jscpd:ignore-end */

  private publish(state: UnitState): Promise<void> {
    return writeAtomic(this.path, serialize(this.descriptor.name, state), () => this.checkVersion())
  }

  private async checkVersion(): Promise<void> {
    let current: string
    try { current = await readFile(this.path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.materialized) return
      throw error
    }
    try { parse(current, this.descriptor) } catch (error) {
      if (error instanceof StorageError && error.code === 'version-mismatch') this.uncertain = error
      throw error
    }
  }
}
