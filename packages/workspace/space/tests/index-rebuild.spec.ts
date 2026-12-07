/** Derived indexes publish atomic snapshots and coalesce queued authoritative changes. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { keyIndexRecord, searchIndexRecord } from '../src/spec.ts'

const contexts: Context[] = []
const releases: (() => void)[] = []
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

function barrier() {
  let release = () => {}
  const promise = new Promise<void>((resolve) => { release = resolve })
  releases.push(release)
  return { promise, release }
}

async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
  const opening = vi.spyOn(facility, 'open')
  await ctx.plugin(SpaceRegistry)
  const result = opening.mock.results[0]
  if (result?.type !== 'return') throw new Error('The Space domain was opened')
  const domain = await result.value
  opening.mockRestore()
  const registry = ctx.spaceRegistry, space = await registry.createSpace('Derived indexes')
  const source = await registry.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Original body' })
  const target = await registry.createPage({ spaceId: space.id, title: 'Target', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Target body' })
  await registry.updatePage(source.page.id, { orderKey: 'a-source' })
  await registry.updatePage(target.page.id, { orderKey: 'b-target' })
  await registry.rebuildIndex(space.id)
  await registry.rebuildIndex(space.id)
  const retain = () => registry.writeReferences({ fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner',
    kind: 'input', mode: 'retain', references: [{ toPageId: target.page.id, toSpaceId: space.id, pin: target.revision.id, anchor: null }] })
  return { ctx, pool, registry, space, source, target, domain, retain }
}

it('publishes a full search and lookup sweep in one batch and writes nothing for an equal sweep', async () => {
  const { pool, registry, space, domain, retain } = await fixture()
  await retain()
  await registry.rebuildIndex(space.id)
  await domain.transaction((tx) => {
    for (const [id] of tx.table('search_index').entries()) tx.table('search_index').delete(id)
    for (const [id] of tx.table('key_index').entries()) tx.table('key_index').delete(id)
  })
  const entered = barrier(), gate = barrier(), batches: number[] = []
  pool.beforeBatch = async (mutations) => {
    batches.push(mutations.length)
    expect(mutations.every(row => row.operation !== 'global' && ['search_index', 'key_index'].includes(row.table))).toBe(true)
    entered.release(); await gate.promise
  }
  const rebuilding = registry.rebuildIndex(space.id)
  try {
    await entered.promise
    expect([...domain.table('search_index').entries()]).toEqual([])
    expect([...domain.table('key_index').entries()]).toEqual([])
    expect(pool.media.get('space')?.tables.get('search_index')?.size).toBe(0)
  } finally { gate.release() }
  await rebuilding
  const pageCount = [...domain.table('pages').entries()].length, referenceCount = registry.listReferences(space.id, 'owner').length
  expect(batches).toEqual([pageCount * 3 + referenceCount * 2])
  expect([...domain.table('search_index').entries()]).toHaveLength(pageCount)
  await registry.rebuildIndex(space.id)
  expect(batches).toHaveLength(1)
})

it('retains the prior index on failure, reports the error once, and permits an explicit fresh retry', async () => {
  const { ctx, pool, registry, space, source, domain } = await fixture()
  const oldSearch = [...domain.table('search_index').entries()], oldKeys = [...domain.table('key_index').entries()]
  const failed = barrier(), failures: unknown[][] = []
  ctx.logger.exporter({ export(message) {
    if (message.type === 'error' && String(message.args[0]).includes('search index could not be rebuilt')) {
      failures.push(message.args); failed.release()
    }
  } })
  let attempts = 0
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(row => row.operation !== 'global' && row.table === 'search_index')) return
    attempts += 1
    throw new Error('index durability failed')
  }
  await registry.appendRevision(source.page.id, source.revision.id, { text: 'Saved authoritative body' })
  await failed.promise
  expect([...domain.table('search_index').entries()]).toEqual(oldSearch)
  expect([...domain.table('key_index').entries()]).toEqual(oldKeys)
  expect([...pool.media.get('space')?.tables.get('search_index') ?? []]).toEqual(oldSearch)
  expect([...pool.media.get('space')?.tables.get('key_index') ?? []]).toEqual(oldKeys)
  expect(registry.getPage(source.page.id)?.headRevisionId).not.toBe(source.revision.id)
  expect([attempts, failures.length]).toEqual([1, 1])
  expect(failures[0]?.[1]).toBeInstanceOf(Error)
  delete pool.beforeBatch
  await registry.rebuildIndex(space.id)
  expect(searchIndexRecord.parse(domain.table('search_index').get(source.page.id)).body).toBe('Saved authoritative body')
})

it('coalesces changes arriving during a queued rebuild and drains the latest index before domain closure', async () => {
  const { ctx, pool, registry, space, source, retain } = await fixture()
  const entered = barrier(), gate = barrier(), original = registry.rebuildIndex.bind(registry)
  const rebuild = vi.spyOn(registry, 'rebuildIndex').mockImplementationOnce(async (spaceId) => {
    entered.release(); await gate.promise; await original(spaceId)
  })
  await retain()
  await entered.promise
  const first = await registry.appendRevision(source.page.id, source.revision.id, { text: 'Intermediate body' })
  const last = await registry.appendRevision(source.page.id, first.id, { text: 'Latest body after queued writes' })
  expect(rebuild).toHaveBeenCalledTimes(1)
  let closed = false
  const closing = ctx.fiber.dispose().then(() => { closed = true })
  try {
    await Promise.resolve()
    expect(closed).toBe(false)
  } finally { gate.release() }
  await closing
  expect(rebuild).toHaveBeenCalledTimes(2)
  const tables = pool.media.get('space')?.tables
  expect(searchIndexRecord.parse(tables?.get('search_index')?.get(source.page.id)).body).toBe('Latest body after queued writes')
  expect(keyIndexRecord.parse(tables?.get('key_index')?.get(`page/${source.page.id}`)).revisionId).toBe(last.id)
  expect(registry.search.bind(registry, space.id, 'Latest')).toThrow()
})

it('removes stale reference lookup rows without deleting another space’s index', async () => {
  const { registry, space, source, target, domain, retain } = await fixture()
  const [reference] = await retain()
  if (reference === undefined) throw new Error('The retained reference is present')
  await registry.rebuildIndex(space.id)
  expect(registry.backlinks(target.page.id)).toContain(source.page.id)
  const other = await registry.createSpace('Other indexed space')
  const page = await registry.createPage({ spaceId: other.id, title: 'Other', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.rebuildIndex(other.id)
  const otherSearch = domain.table('search_index').get(page.page.id), otherKey = domain.table('key_index').get(`page/${page.page.id}`)
  await registry.uncite(reference.id, 'owner')
  await registry.rebuildIndex(space.id)
  expect(registry.backlinks(target.page.id)).toEqual([])
  expect(domain.table('key_index').get(`ix/ref-to/${target.page.id}/${reference.id}`)).toBeUndefined()
  expect(domain.table('key_index').get(`ix/ref-from/${source.page.id}/${reference.id}`)).toBeUndefined()
  expect(domain.table('search_index').get(page.page.id)).toEqual(otherSearch)
  expect(domain.table('key_index').get(`page/${page.page.id}`)).toEqual(otherKey)
})
