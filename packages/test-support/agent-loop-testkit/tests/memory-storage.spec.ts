import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { StorageError } from '@moonweaveai/cantilune-storage'
import type { KvUnitDescriptor } from '@moonweaveai/cantilune-storage'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import type { DomainChanged } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { createMemoryStorageBackend, MemoryStorageMedia, mountMemoryStorageDomain } from '../src/index.ts'

const itemSchema = z.object({ label: z.string(), count: z.number().int() })
type Item = z.infer<typeof itemSchema>

const spec = defineDomain({
  name: 'demo',
  version: 1,
  global: { schema: z.object({ theme: z.string() }), initial: { theme: 'plain' } },
  tables: { items: domainTable<string, Item>(itemSchema) },
})

const descriptor: KvUnitDescriptor = { name: 'raw', version: 1, tables: ['rows'], hasGlobal: true }

describe('mountMemoryStorageDomain', () => {
  it('serves ctx.storageDomain.open over memory and emits domain changes', async () => {
    const ctx = new Context()
    const changes: DomainChanged[] = []
    ctx.on('domain/changed', (change) => { changes.push(change) })
    const mounted = await mountMemoryStorageDomain(ctx)

    const domain = await ctx.storageDomain.open(spec)
    await domain.table('items').put('a', { label: 'first', count: 1 })
    await domain.global.set({ theme: 'dark' })

    expect(mounted.facility).toBe(ctx.storageDomain)
    expect(mounted.media.records('demo', 'items')).toEqual({ a: { label: 'first', count: 1 } })
    expect(changes).toHaveLength(2)
    const registry = ctx.storage.backend
    expect(registry.names()).toEqual(['memory'])
    await ctx.fiber.dispose()
    expect(registry.names()).toEqual([])
  })

  it('keeps records across a simulated Host restart that reuses the media', async () => {
    const media = new MemoryStorageMedia()
    const first = new Context()
    await mountMemoryStorageDomain(first, { media })
    const before = await first.storageDomain.open(spec)
    await before.table('items').put('a', { label: 'kept', count: 2 })
    await before.global.set({ theme: 'dark' })
    await first.fiber.dispose()

    const second = new Context()
    await mountMemoryStorageDomain(second, { media })
    const after = await second.storageDomain.open(spec)

    expect(after.table('items').get('a')).toEqual({ label: 'kept', count: 2 })
    expect(after.global.get()).toEqual({ theme: 'dark' })
    await second.fiber.dispose()
  })

  it('starts empty with fresh media and closes the backend with the context', async () => {
    const ctx = new Context()
    const mounted = await mountMemoryStorageDomain(ctx, { routes: { demo: 'memory' } })

    const domain = await ctx.storageDomain.open(spec)
    expect(domain.table('items').size).toBe(0)
    expect(domain.global.get()).toEqual({ theme: 'plain' })
    await ctx.fiber.dispose()

    await expect(mounted.backend.kv!.open(descriptor)).rejects.toMatchObject({ code: 'closed' })
  })

  it('surfaces an injected write failure and leaves durable and in-memory state untouched', async () => {
    const ctx = new Context()
    const mounted = await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(spec)
    const changes: DomainChanged[] = []
    ctx.on('domain/changed', (change) => { changes.push(change) })
    mounted.media.failNextWrites(1)

    await expect(domain.table('items').put('a', { label: 'lost', count: 1 })).rejects.toThrow('injected write failure')

    expect(mounted.media.records('demo', 'items')).toEqual({})
    expect(domain.table('items').size).toBe(0)
    expect(domain.table('items').get('a')).toBeUndefined()
    expect(changes).toEqual([])
    await domain.table('items').put('a', { label: 'ok', count: 1 })
    expect(mounted.media.records('demo', 'items')).toEqual({ a: { label: 'ok', count: 1 } })
    await ctx.fiber.dispose()
  })

  it('injects the error the test chooses, for as many writes as requested', async () => {
    const ctx = new Context()
    const mounted = await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(spec)
    const uncertain = new StorageError('commit-uncertain', 'disk went away')
    mounted.media.failNextWrites(2, uncertain)

    await expect(domain.table('items').put('a', { label: 'x', count: 1 })).rejects.toMatchObject({ code: 'commit-uncertain' })
    await expect(domain.table('items').put('b', { label: 'y', count: 2 })).rejects.toMatchObject({ code: 'commit-uncertain' })
    await ctx.fiber.dispose()
  })

  it('simulates a crash: abandoned units reject while a new mount reopens the stored records', async () => {
    const media = new MemoryStorageMedia()
    const crashed = new Context()
    await mountMemoryStorageDomain(crashed, { media })
    const before = await crashed.storageDomain.open(spec)
    await before.table('items').put('a', { label: 'durable', count: 1 })

    const other = new Context()
    await mountMemoryStorageDomain(other, { media })
    await expect(other.storageDomain.open(spec)).rejects.toThrow('already open')
    media.releaseAll()
    const after = await other.storageDomain.open(spec)

    await expect(before.table('items').put('b', { label: 'late', count: 2 })).rejects.toMatchObject({ code: 'closed' })
    expect(after.table('items').get('a')).toEqual({ label: 'durable', count: 1 })
    expect(media.records('demo', 'items')).toEqual({ a: { label: 'durable', count: 1 } })
    await crashed.fiber.dispose()
    await after.table('items').put('c', { label: 'after', count: 3 })
    await other.fiber.dispose()
  })

  it('rejects a domain whose version changed, with no migration offered', async () => {
    const media = new MemoryStorageMedia()
    const first = new Context()
    await mountMemoryStorageDomain(first, { media })
    await first.storageDomain.open(spec)
    await first.fiber.dispose()

    const second = new Context()
    await mountMemoryStorageDomain(second, { media })

    await expect(second.storageDomain.open({ ...spec, version: 2 })).rejects.toMatchObject({ code: 'version-mismatch' })
    await expect(second.storageDomain.open({ ...spec, version: 2 }, { fromVersion: 1, prepare: () => [] }))
      .rejects.toMatchObject({ code: 'migration-unsupported' })
    await second.fiber.dispose()
  })
})

describe('memory storage backend contract', () => {
  it('rejects a double open, a changed version, and reopening after unit close', async () => {
    const backend = createMemoryStorageBackend()
    const unit = await backend.kv!.open(descriptor)

    await expect(backend.kv!.open(descriptor)).rejects.toThrow('already open')
    await unit.close()
    await unit.close()
    await expect(unit.loadAll()).rejects.toMatchObject({ code: 'closed' })
    await expect(backend.kv!.open({ ...descriptor, version: 2 })).rejects.toMatchObject({ code: 'version-mismatch' })
    await expect((await backend.kv!.open(descriptor)).close()).resolves.toBeUndefined()
  })

  it('stores JSON copies, deletes idempotently, and keeps undeclared tables out', async () => {
    const backend = createMemoryStorageBackend()
    const unit = await backend.kv!.open(descriptor)
    const row = { n: 1, nested: { list: [1, 2] } }

    await unit.putRecord('rows', 'a', row)
    row.nested.list.push(3)
    await unit.deleteRecord('rows', 'missing')
    await unit.setGlobal({ g: true })

    expect(await unit.loadAll()).toEqual({ tables: { rows: { a: { n: 1, nested: { list: [1, 2] } } } }, global: { g: true } })
    await unit.deleteRecord('rows', 'a')
    expect((await unit.loadAll()).tables).toEqual({ rows: {} })
    await expect(unit.putRecord('other', 'a', 1)).rejects.toThrow("does not declare table 'other'")
  })

  it('rejects values a durable medium could not store', async () => {
    const backend = createMemoryStorageBackend()
    const unit = await backend.kv!.open(descriptor)

    await expect(unit.putRecord('rows', 'a', undefined)).rejects.toThrow('JSON-serializable')
    expect(await unit.loadAll()).toEqual({ tables: { rows: {} }, global: null })
  })

  it('applies a batch atomically and rejects it whole on a bad mutation', async () => {
    const backend = createMemoryStorageBackend()
    const unit = await backend.kv!.open(descriptor)
    await unit.putRecord('rows', 'keep', 1)

    await unit.batch!([
      { operation: 'put', table: 'rows', key: 'b', value: 2 },
      { operation: 'delete', table: 'rows', key: 'keep' },
      { operation: 'global', value: 'g' },
    ])
    expect(await unit.loadAll()).toEqual({ tables: { rows: { b: 2 } }, global: 'g' })

    await expect(unit.batch!([
      { operation: 'put', table: 'rows', key: 'c', value: 3 },
      { operation: 'put', table: 'nope', key: 'd', value: 4 },
    ])).rejects.toThrow('does not declare')
    expect((await unit.loadAll()).tables).toEqual({ rows: { b: 2 } })
  })

  it('closes every open unit and refuses later opens, idempotently', async () => {
    const backend = createMemoryStorageBackend()
    const unit = await backend.kv!.open(descriptor)

    await backend.close()
    await backend.close()

    await expect(unit.loadAll()).rejects.toBeInstanceOf(StorageError)
    await expect(backend.kv!.open(descriptor)).rejects.toMatchObject({ code: 'closed' })
  })

  it('reads stored records for assertions and answers empty for unknown units', async () => {
    const media = new MemoryStorageMedia()
    const unit = await createMemoryStorageBackend(media).kv!.open(descriptor)
    await unit.putRecord('rows', 'a', { v: 1 })

    expect(media.records('raw', 'rows')).toEqual({ a: { v: 1 } })
    expect(media.records('raw', 'other')).toEqual({})
    expect(media.records('absent', 'rows')).toEqual({})
  })
})
