/** Atomic actor-scoped reference retention publishes one complete source-page change. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { pageMutationRevision } from '../src/mutation.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
async function fixture(count = 3) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  const pool = new MemoryMediaPool()
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry, space = await registry.createSpace('Atomic reference groups')
  const source = await registry.createPage({ spaceId: space.id, title: 'Source task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  const targets = []
  for (let index = 0; index < count; index += 1) targets.push(await registry.createPage({ spaceId: space.id,
    title: `Input ${index}`, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: `Exact input ${index}` }))
  const references = targets.map(target => ({ toPageId: target.page.id, toSpaceId: space.id, pin: target.revision.id, anchor: null }))
  const request = { fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'input' as const,
    mode: 'retain' as const, references }
  const rows = () => registry.snapshot(space.id).references.filter(row => row.fromPageId === source.page.id && row.kind === 'input')
  return { ctx, pool, registry, space, source, request, rows }
}

it('publishes fifteen exact references with one durable batch, one source touch and one complete change notification', async () => {
  const { ctx, pool, registry, source, request, rows } = await fixture(15)
  const batches: number[] = [], seen: number[] = []
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation === 'put' && item.table === 'reference_claims')) return
    batches.push(mutations.length)
    expect(mutations.filter(item => item.operation === 'put' && item.table === 'pages')).toHaveLength(1)
    expect(rows()).toEqual([])
  }
  ctx.on('space/changed', ({ reason }) => { if (reason === 'reference-added') seen.push(rows().length) })
  const result = await registry.writeReferences(request, { expectedStateRevision: pageMutationRevision(source.page) })
  expect(result).toHaveLength(15)
  expect(batches).toEqual([32])
  expect(seen).toEqual([15])
  expect(registry.getPage(source.page.id)?.updatedAt).not.toBe(source.page.updatedAt)
  const first = result[0]
  if (first === undefined) throw new Error('The first requested reference is retained')
  first.pin = 'head'
  expect(rows().find(row => row.id === first.id)?.pin).not.toBe('head')
})

it('keeps matching identities and treats duplicate or reversed unchanged groups as authorized no-ops', async () => {
  const { ctx, pool, registry, source, request, rows } = await fixture()
  const original = await registry.writeReferences(request), before = registry.getPage(source.page.id)
  if (before === undefined) throw new Error('The reference owner is available')
  let events = 0, batches = 0, authorizations = 0
  ctx.on('space/changed', ({ reason }) => { if (reason.startsWith('reference-')) events += 1 })
  pool.beforeBatch = async () => { batches += 1 }
  const result = await registry.writeReferences({ ...request, mode: 'replace', references: [...request.references].reverse() }, {
    expectedStateRevision: pageMutationRevision(before), authorize: () => { authorizations += 1 },
  })
  await registry.writeReferences({ ...request, references: [...request.references, ...request.references] })
  expect(result.map(row => row.id)).toEqual(original.map(row => row.id).reverse())
  expect(rows().map(row => row.id).sort()).toEqual(original.map(row => row.id).sort())
  expect(registry.getPage(source.page.id)).toEqual(before)
  expect([events, batches, authorizations]).toEqual([0, 0, 1])
})

it('rolls back replacement rows and the source revision together and permits a retry', async () => {
  const { pool, registry, source, request, rows } = await fixture()
  const original = await registry.writeReferences({ ...request, references: request.references.slice(0, 2) })
  const before = registry.getPage(source.page.id)
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation !== 'global' && item.table === 'reference_claims')) return
    delete pool.beforeBatch
    throw new Error('bulk reference durability failed')
  }
  await expect(registry.writeReferences({ ...request, mode: 'replace', references: request.references.slice(1) }))
    .rejects.toThrow('bulk reference durability failed')
  expect(rows().sort((a, b) => a.id.localeCompare(b.id))).toEqual([...original].sort((a, b) => a.id.localeCompare(b.id)))
  expect(registry.getPage(source.page.id)).toEqual(before)
  const updated = await registry.writeReferences({ ...request, mode: 'replace', references: request.references.slice(1) })
  expect(updated).toHaveLength(2)
  expect(updated[0]?.id).toBe(original[1]?.id)
  expect(rows().map(row => row.id).sort()).toEqual(updated.map(row => row.id).sort())
})

it('rejects all requested rows before publication when a later target or queued delegation is denied', async () => {
  const { pool, registry, source, request, rows } = await fixture()
  const first = request.references[0]
  if (first === undefined) throw new Error('The first target is available')
  await expect(registry.writeReferences({ ...request, references: [{ ...first, toSpaceId: 'different-space' }, first] }))
    .rejects.toMatchObject({ code: 'page/forbidden' })
  expect(rows()).toEqual([])
  const other = await registry.createPage({ spaceId: request.fromSpaceId, title: 'Other owner', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  let release = () => {}, entered = () => {}, allowed = true
  const gate = new Promise<void>((resolve) => { release = resolve }), started = new Promise<void>((resolve) => { entered = resolve })
  pool.beforeBatch = async (mutations) => {
    if (!mutations.some(item => item.operation === 'put' && item.table === 'reference_claims')) return
    delete pool.beforeBatch; entered(); await gate
  }
  const holding = registry.writeReferences({ ...request, fromPageId: other.page.id })
  await started
  const rejected = expect(registry.writeReferences(request, { expectedStateRevision: pageMutationRevision(source.page), authorize: () => {
    if (!allowed) throw new Error('delegated source access revoked')
  } })).rejects.toThrow('delegated source access revoked')
  allowed = false; release()
  await Promise.all([holding, rejected])
  expect(rows()).toEqual([])
  expect(registry.getPage(source.page.id)).toEqual(source.page)
})

it('replaces only actor-readable old targets and does not disclose inaccessible retained references', async () => {
  const { registry, space, request } = await fixture()
  const writer = await registry.inviteMember(space.id, null, 'Reference editor', 'member', 'test-password')
  const source = await registry.createPage({ spaceId: space.id, actorId: writer.principalId, title: 'Member source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const hidden = await registry.createPage({ spaceId: space.id, title: 'Private target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.setAudience(hidden.page.id, 'private', 'owner')
  const hiddenReference = await registry.addReference({ fromPageId: source.page.id, fromSpaceId: space.id,
    toPageId: hidden.page.id, toSpaceId: space.id, pin: hidden.revision.id, anchor: null, kind: 'input', createdBy: 'owner' })
  const visible = request.references[0]
  if (visible === undefined) throw new Error('The public target is available')
  const updated = await registry.writeReferences({ ...request, fromPageId: source.page.id, actorId: writer.principalId,
    mode: 'replace', references: [visible] })
  expect(updated).toHaveLength(1)
  expect(updated[0]?.toPageId).toBe(visible.toPageId)
  expect(registry.snapshot(space.id).references.some(row => row.id === hiddenReference.id)).toBe(true)
  expect(registry.snapshot(space.id, writer.principalId).references.some(row => row.id === hiddenReference.id)).toBe(false)
})
