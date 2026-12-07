import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import DataTree, { type Config } from '../src/index.ts'
import type {
  DataAccess, DataAdapter, DataCapabilities, DataChangeRequest, DataObject, DataObservation, DataOperationReceipt,
  DataReference, DataResult, DataTarget, DataVersion,
} from '../src/types.ts'

const capabilities: DataCapabilities = { read: true, write: true, atomicReplace: true, conditionalWrite: true,
  rename: true, watch: true, historicalRead: true, contentSnapshot: true, stableIdentity: true, streaming: true }
const target = (objectId: string): DataTarget => ({ sourceKind: 'test', scopeId: 'scope', objectId })
const reference = (objectId: string, versionId?: string): DataReference => ({ target: target(objectId), selection: versionId === undefined ? { mode: 'current' } : { mode: 'pinned', versionId } })
const access: DataAccess = { actorId: 'actor', scopes: [{ sourceKind: 'test', scopeId: 'scope' }] }
const resolved = <T>(value: T): DataResult<T> => ({ status: 'resolved', value })

function source() {
  let allowed = true
  let versionCounter = 1
  let directoryRevision = 1
  let listener: ((observation: DataObservation) => void) | undefined
  const versions = new Map<string, { version: DataVersion; bytes: string }>()
  const heads = new Map<string, string>()
  const names = new Map<string, string>()
  const put = (id: string, bytes: string): DataObject => {
    const versionId = `v${versionCounter++}`
    versions.set(versionId, { version: { target: target(id), versionId, createdAt: versionCounter, availability: 'readable', retention: 'source', byteLength: Buffer.byteLength(bytes) }, bytes })
    heads.set(id, versionId)
    names.set(id, names.get(id) ?? id)
    directoryRevision++
    return object(id, versionId)
  }
  const object = (id: string, versionId: string): DataObject => {
    if (id === 'root') return { target: target(id), name: 'root', kind: 'container', version: { target: target(id), versionId: `dir-${directoryRevision}`, createdAt: 0, availability: 'readable', retention: 'source' } }
    const stored = versions.get(versionId)!
    return { target: target(id), name: names.get(id)!, parent: target('root'), kind: 'file', version: stored.version }
  }
  const adapter: DataAdapter = {
    sourceKind: 'test', capabilities,
    authorize: async () => allowed,
    stat: async (_access, ref) => {
      if (!allowed) return { status: 'forbidden', message: 'revoked' }
      if (ref.target.objectId === 'root') return resolved(object('root', ''))
      const versionId = ref.selection.mode === 'current' ? heads.get(ref.target.objectId) : ref.selection.versionId
      if (!versionId || !versions.has(versionId)) return { status: 'version_unavailable', message: 'missing bytes' }
      return resolved(object(ref.target.objectId, versionId))
    },
    list: async (_access, _target, options) => {
      const offset = Number(options.cursor ?? 0)
      const objects = [...heads].map(([id, versionId]) => object(id, versionId))
      return resolved({ items: objects.slice(offset, offset + options.limit), ...(offset + options.limit < objects.length ? { nextCursor: String(offset + options.limit) } : {}), revision: `dir-${directoryRevision}`, completeness: 'complete' })
    },
    read: async (_access, ref, options) => {
      const metadata = await adapter.stat(access, ref)
      if (metadata.status !== 'resolved') return metadata
      const bytes = Buffer.from(versions.get(metadata.value.version.versionId)!.bytes)
      const end = Math.min(bytes.length, options.offset + options.maxBytes)
      return resolved({ object: metadata.value, content: bytes.subarray(options.offset, end).toString('base64'), encoding: 'base64', offset: options.offset, totalBytes: bytes.length, truncated: end < bytes.length })
    },
    history: async (_access, requested, options) => resolved({ items: [...versions.values()].filter(item => item.version.target.objectId === requested.objectId).map(item => item.version).slice(0, options.limit), completeness: 'complete' }),
    apply: vi.fn<NonNullable<DataAdapter['apply']>>(async (_access, operation) => {
      const previous = heads.get(operation.target.objectId)
      if (operation.expectedVersion !== undefined && previous !== operation.expectedVersion) return { operationId: operation.operationId, status: 'failed', failure: { status: 'conflict', message: 'changed head' } }
      if (operation.type === 'rename') { names.set(operation.target.objectId, operation.name!); directoryRevision++; return { operationId: operation.operationId, status: 'complete', object: object(operation.target.objectId, previous!) } }
      const result = put(operation.target.objectId, operation.type === 'restore' ? versions.get(operation.restoreVersionId!)!.bytes : operation.content!)
      return { operationId: operation.operationId, status: 'complete', object: result }
    }),
    observe: (callback) => { listener = callback; return () => { listener = undefined } },
  }
  put('one', 'first bytes')
  return { adapter, put, revoke: () => { allowed = false }, notify: () => listener?.({ target: target('one'), kind: 'rescan-required' }), observing: () => listener !== undefined }
}

function mockCalls(adapter: DataAdapter, method: keyof DataAdapter): number {
  const implementation: unknown = Reflect.get(adapter, method)
  if (!vi.isMockFunction(implementation)) throw new Error('Expected a mock source method')
  return implementation.mock.calls.length
}

async function harness(pool = new MemoryMediaPool(), config: Config = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const fiber = await ctx.plugin(DataTree, config)
  return { ctx, tree: ctx.dataTree, pool, fiber }
}
const edit = (requestId: string, content: string, expectedVersion = 'v1'): DataChangeRequest => ({ requestId, operations: [{ operationId: 'edit', type: 'edit', target: target('one'), content, expectedVersion }] })

it('retains only the exact authorized source version through the bounded adapter capability', async () => {
  const { tree } = await harness(undefined, { maxSnapshotBytes: 32 })
  const external = source(), retain = vi.fn<NonNullable<DataAdapter['retain']>>(async (current, selected) => {
    const result = await external.adapter.stat(current, selected)
    return result.status !== 'resolved' ? result : resolved({ ...result.value,
      version: { ...result.value.version, retention: 'retained' as const } })
  })
  external.adapter.retain = retain
  tree.register(external.adapter)
  expect(await tree.retain(access, reference('one', 'v1'))).toMatchObject({ status: 'resolved', value: {
    version: { versionId: 'v1', availability: 'readable', retention: 'retained' },
  } })
  expect(retain).toHaveBeenCalledWith(access, reference('one', 'v1'), { maxBytes: 32 })
  expect(await tree.retain(access, reference('one'))).toMatchObject({ status: 'invalid_request' })
  external.revoke()
  expect(await tree.retain(access, reference('one', 'v1'))).toMatchObject({ status: 'forbidden' })
  expect(retain).toHaveBeenCalledOnce()
})

it('preserves unsupported and exceeded retention budgets without accepting a different captured version', async () => {
  const { tree } = await harness()
  const external = source()
  tree.register(external.adapter)
  expect(await tree.retain(access, reference('one', 'v1'))).toMatchObject({ status: 'unsupported' })
  const retain = vi.fn<NonNullable<DataAdapter['retain']>>()
  external.adapter.retain = retain
  retain.mockResolvedValueOnce({ status: 'invalid_request', message: 'Exact bytes exceed the configured capture budget' })
  expect(await tree.retain(access, reference('one', 'v1'))).toEqual({ status: 'invalid_request',
    message: 'Exact bytes exceed the configured capture budget' })
  const changed = external.put('one', 'A later version')
  retain.mockResolvedValueOnce(resolved({ ...changed, version: { ...changed.version, retention: 'retained' } }))
  expect(await tree.retain(access, reference('one', 'v1'))).toMatchObject({ status: 'version_unavailable' })
})

it('bounds source reads, pages, and complete serialized responses', async () => {
  const { tree } = await harness(undefined, { maxReadBytes: 4, maxResultBytes: 1100 })
  const { adapter } = source()
  tree.register(adapter)
  expect(await tree.read(access, reference('one'), { offset: 0, maxBytes: 5 })).toMatchObject({ status: 'invalid_request' })
  expect(await tree.query(access, target('root'), { limit: 101 })).toMatchObject({ status: 'invalid_request' })
  expect(await tree.read(access, reference('one'), { offset: 0, maxBytes: 4 })).toMatchObject({ status: 'resolved', value: { content: 'Zmlycw==', truncated: true } })
  expect(await tree.query(access, target('root'), { limit: 0 })).toMatchObject({ status: 'invalid_request' })
})

it('applies trusted exact-version selection to source reads without replacing an explicit different version', async () => {
  const { tree } = await harness(), external = source()
  tree.register(external.adapter)
  external.put('one', 'A later working version')
  const delegated = { ...access, selectVersion: () => 'v1' }
  expect(await tree.read(delegated, reference('one'), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'resolved', value: {
    object: { version: { versionId: 'v1' } }, content: Buffer.from('first bytes').toString('base64'),
  } })
  expect(await tree.resolve(delegated, reference('one'))).toMatchObject({ status: 'resolved', value: { version: { versionId: 'v1' } } })
  expect(await tree.read(delegated, reference('one', 'v2'), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'forbidden' })
  expect(await tree.resolve(delegated, reference('one', 'v2'))).toMatchObject({ status: 'forbidden' })
})

it('preserves stable object references across rename and exact pinned evidence across edit and restore', async () => {
  const { tree } = await harness()
  const { adapter } = source()
  tree.register(adapter)
  expect(await tree.apply(access, { requestId: 'rename', operations: [{ operationId: 'rename', type: 'rename', target: target('one'), name: 'renamed', expectedVersion: 'v1' }] })).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(await tree.resolve(access, reference('one'))).toMatchObject({ status: 'resolved', value: { name: 'renamed', target: target('one') } })
  expect(await tree.apply(access, edit('edit', 'second bytes'))).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(await tree.read(access, reference('one', 'v1'), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'resolved', value: { content: Buffer.from('first bytes').toString('base64') } })
  expect(await tree.apply(access, { requestId: 'restore', operations: [{ operationId: 'restore', type: 'restore', target: target('one'), expectedVersion: 'v2', restoreVersionId: 'v1' }] })).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(await tree.resolve(access, reference('one'))).toMatchObject({ status: 'resolved', value: { version: { versionId: 'v3' } } })
})

it('persists idempotent receipts across restart and refuses request identity collisions and stale heads', async () => {
  const first = await harness()
  const { adapter } = source()
  first.tree.register(adapter)
  const request = edit('request', 'changed')
  const receipt = await first.tree.apply(access, request)
  expect(receipt).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  await first.fiber.dispose()
  const second = await harness(first.pool)
  second.tree.register(adapter)
  expect(await second.tree.apply(access, request)).toEqual(receipt)
  expect(mockCalls(adapter, 'apply')).toBe(1)
  expect(await second.tree.apply(access, edit('request', 'other'))).toMatchObject({ status: 'conflict' })
  expect(await second.tree.apply(access, edit('stale', 'other'))).toMatchObject({ status: 'resolved', value: { status: 'failed', operations: [{ failure: { status: 'conflict' } }] } })
})

it('reconciles ambiguous writes after restart without executing them twice', async () => {
  const first = await harness()
  const external = source()
  const write = external.adapter.apply!.bind(external.adapter)
  let completed: DataOperationReceipt | undefined
  external.adapter.apply = vi.fn<NonNullable<DataAdapter['apply']>>(async (...args) => { completed = await write(...args); throw new Error('lost response after write') })
  external.adapter.reconcile = vi.fn(async () => completed!)
  first.tree.register(external.adapter)
  expect(await first.tree.apply(access, edit('ambiguous', 'changed'))).toMatchObject({ status: 'resolved', value: { status: 'unknown_outcome' } })
  await first.fiber.dispose()
  const second = await harness(first.pool)
  second.tree.register(external.adapter)
  expect(await second.tree.apply(access, edit('ambiguous', 'changed'))).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(mockCalls(external.adapter, 'apply')).toBe(1)
  expect(mockCalls(external.adapter, 'reconcile')).toBe(1)
})

it('stops at an ambiguous operation when no source reconciler exists', async () => {
  const { tree } = await harness()
  const { adapter } = source()
  adapter.apply = vi.fn(async () => { throw new Error('uncertain') })
  tree.register(adapter)
  const request = edit('uncertain', 'bytes')
  expect(await tree.apply(access, request)).toMatchObject({ status: 'resolved', value: { status: 'unknown_outcome' } })
  expect(await tree.apply(access, request)).toMatchObject({ status: 'resolved', value: { status: 'unknown_outcome' } })
  expect(mockCalls(adapter, 'apply')).toBe(1)
})

it('captures stable paginated trees, marks bounded captures partial, and retains original bytes', async () => {
  const { tree } = await harness(undefined, { maxPageSize: 1, maxReadBytes: 3 })
  const external = source()
  external.put('two', 'second')
  tree.register(external.adapter)
  const capture = await tree.snapshot(access, { roots: [target('root')], maxEntries: 10, maxBytes: 100000, retainContent: true, requireVerified: true })
  expect(capture).toMatchObject({ status: 'resolved', value: { coverage: 'complete', consistency: 'verified', recoverability: 'complete' } })
  if (capture.status !== 'resolved') return
  external.put('one', 'new bytes')
  const retained = await tree.getSnapshot(access, capture.value.snapshotId)
  expect(retained.status).toBe('resolved')
  if (retained.status === 'resolved') expect(retained.value.entries.find(entry => entry.reference.target.objectId === 'one')?.content?.content).toBe(Buffer.from('first bytes').toString('base64'))
  expect(await tree.snapshot(access, { roots: [target('root')], maxEntries: 1, maxBytes: 100000, retainContent: false, requireVerified: false })).toMatchObject({ status: 'resolved', value: { coverage: 'partial', recoverability: 'metadata-only' } })
})

it('reports changing directories and missing historical bytes without claiming a complete snapshot', async () => {
  const { tree } = await harness()
  const external = source()
  const list = external.adapter.list.bind(external.adapter)
  external.adapter.list = async (...args) => { const result = await list(...args); external.put('one', 'concurrent'); return result }
  tree.register(external.adapter)
  expect(await tree.snapshot(access, { roots: [target('root')], maxEntries: 10, maxBytes: 100000, retainContent: true, requireVerified: true })).toMatchObject({ status: 'conflict' })
  expect(await tree.snapshot(access, { roots: [target('root')], maxEntries: 10, maxBytes: 100000, retainContent: true, requireVerified: false })).toMatchObject({ status: 'resolved', value: { coverage: 'partial', consistency: 'observed' } })
  expect(await tree.read(access, reference('one', 'absent'), { offset: 0, maxBytes: 100 })).toMatchObject({ status: 'version_unavailable' })
})

it('reauthorizes retained snapshots, cached receipts, backlinks, history, refs and retention queries', async () => {
  const { tree } = await harness()
  const external = source()
  tree.register(external.adapter)
  const capture = await tree.snapshot(access, { roots: [target('one')], maxEntries: 10, maxBytes: 100000, retainContent: true, requireVerified: true })
  expect(capture.status).toBe('resolved')
  if (capture.status !== 'resolved') return
  const ref = { refId: 'bookmark', name: 'bookmark', kind: 'bookmark' as const, reference: reference('one', 'v1') }
  expect(await tree.updateRef(access, ref, 0)).toMatchObject({ status: 'resolved', value: { revision: 1 } })
  expect(await tree.updateRef(access, ref, 0)).toMatchObject({ status: 'conflict' })
  await tree.putBacklink(access, { linkId: 'link', source: reference('one'), target: reference('one', 'v1'), purpose: 'evidence' })
  await tree.apply(access, edit('saved', 'changed'))
  external.revoke()
  expect(await tree.getSnapshot(access, capture.value.snapshotId)).toMatchObject({ status: 'forbidden' })
  expect(await tree.apply(access, edit('saved', 'changed'))).toMatchObject({ status: 'forbidden' })
  expect(await tree.history(access, target('one'), { limit: 10 })).toMatchObject({ status: 'forbidden' })
  expect(await tree.getRef(access, 'bookmark')).toMatchObject({ status: 'forbidden' })
  expect(await tree.backlinks(access, target('one'), { limit: 10 })).toMatchObject({ status: 'forbidden' })
  expect(await tree.retentionPlan(access, { before: 100000, limit: 10 })).toEqual({ status: 'resolved', value: { candidates: [], protectedCount: 0 } })
})

it('intersects live Host permissions with source scope and per-object working sets', async () => {
  const { tree } = await harness()
  tree.register(source().adapter)
  const authorize = vi.fn(async () => false)
  expect(await tree.resolve({ ...access, authorize }, reference('one'))).toMatchObject({ status: 'forbidden' })
  expect(authorize).toHaveBeenCalledWith(target('one'), 'read')
  expect(await tree.resolve({ ...access, scopes: [] }, reference('one'))).toMatchObject({ status: 'forbidden' })
  expect(await tree.resolve({ ...access, workingSet: [target('root')] }, reference('one'))).toMatchObject({ status: 'forbidden' })
})

it('persists watch rescan events and unregisters all observation effects', async () => {
  const { tree, fiber, pool } = await harness()
  const external = source()
  const dispose = tree.register(external.adapter)
  external.notify()
  await dispose()
  expect(external.observing()).toBe(false)
  expect(await tree.resolve(access, reference('one'))).toMatchObject({ status: 'source_unavailable' })
  tree.register(external.adapter)
  expect(await tree.observe(access, target('root'), { after: 0, limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [{ sequence: 1, kind: 'rescan-required' }] } })
  await fiber.dispose()
  expect(external.observing()).toBe(false)
  const reopened = await harness(pool)
  reopened.tree.register(external.adapter)
  const observed = await reopened.tree.observe(access, target('root'), { after: 0, limit: 10 })
  expect(observed).toMatchObject({ status: 'resolved', value: { rescanRequired: true } })
  if (observed.status === 'resolved') expect(observed.value.items.some(event => event.sequence === 1)).toBe(true)
})

it('protects external task evidence roots and never proposes source-retained content for cleanup', async () => {
  const { tree } = await harness()
  const external = source()
  const stat = external.adapter.stat.bind(external.adapter)
  external.adapter.stat = async (...args) => {
    const result = await stat(...args)
    if (result.status !== 'resolved') return result
    return resolved({ ...result.value, version: { ...result.value.version, retention: 'observed' } })
  }
  tree.register(external.adapter)
  await tree.resolve(access, reference('one'))
  external.put('one', 'next')
  await tree.resolve(access, reference('one'))
  expect(await tree.retentionPlan(access, { before: 100000, limit: 10 })).toMatchObject({ status: 'resolved', value: { candidates: [{ versionId: 'v1' }] } })
  const dispose = tree.registerRetentionRoots(async () => [reference('one', 'v1')])
  expect(await tree.retentionPlan(access, { before: 100000, limit: 10 })).toMatchObject({ status: 'resolved', value: { candidates: [], protectedCount: 2 } })
  await dispose()
  expect(await tree.retentionPlan(access, { before: 100000, limit: 10 })).toMatchObject({ status: 'resolved', value: { candidates: [{ versionId: 'v1' }] } })
})

it('removes retained member content if Host permission is revoked during capture', async () => {
  const { tree } = await harness()
  const external = source()
  let denied = false
  const read = external.adapter.read.bind(external.adapter)
  external.adapter.read = async (...args) => { const result = await read(...args); denied = true; return result }
  tree.register(external.adapter)
  const permission: DataAccess = { ...access, authorize: async value => value.objectId !== 'one' || !denied }
  const snapshot = await tree.snapshot(permission, { roots: [target('root')], maxEntries: 10, maxBytes: 100000, retainContent: true, requireVerified: false })
  expect(snapshot).toMatchObject({ status: 'resolved', value: { coverage: 'partial', consistency: 'observed', entries: [{ reference: { target: target('root') } }] } })
  expect(JSON.stringify(snapshot)).not.toContain(Buffer.from('first bytes').toString('base64'))
})

it('drains an admitted read before source registration disposal completes', async () => {
  const { tree } = await harness()
  const external = source()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const read = external.adapter.read.bind(external.adapter)
  external.adapter.read = async (...args) => { entered.resolve(undefined); await release.promise; return read(...args) }
  const dispose = tree.register(external.adapter)
  const result = tree.read(access, reference('one'), { offset: 0, maxBytes: 100 })
  await entered.promise
  let disposed = false
  const disposal = dispose().then(() => { disposed = true })
  expect(disposed).toBe(false)
  expect(external.observing()).toBe(false)
  release.resolve(undefined)
  expect(await result).toMatchObject({ status: 'resolved' })
  await disposal
  expect(disposed).toBe(true)
})

it('bounds sparse source pagination even when every page contains no visible objects', async () => {
  const { tree } = await harness()
  const external = source()
  let pages = 0
  external.adapter.list = async () => {
    pages++
    return resolved({ items: [], nextCursor: String(pages), revision: 'stable', completeness: 'partial' })
  }
  tree.register(external.adapter)
  expect(await tree.snapshot(access, { roots: [target('root')], maxEntries: 4, maxBytes: 100000, retainContent: false, requireVerified: false })).toMatchObject({ status: 'resolved', value: { coverage: 'partial' } })
  expect(pages).toBeLessThanOrEqual(5)
})

it('projects source backlinks and rechecks every source endpoint before exposing them', async () => {
  const { tree } = await harness()
  const external = source()
  external.put('two', 'other')
  tree.register(external.adapter)
  const dispose = tree.registerBacklinks(async () => [{ linkId: 'existing', source: reference('two'), target: reference('one', 'v1'), purpose: 'source citation' }])
  expect(await tree.backlinks(access, target('one'), { limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [{ linkId: 'existing' }], indexState: 'observed' } })
  expect(await tree.backlinks({ ...access, authorize: async value => value.objectId !== 'two' }, target('one'), { limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [] } })
  await dispose()
  expect(await tree.backlinks(access, target('one'), { limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [] } })
})

it('returns completed exact output references when source metadata exceeds the receipt response budget', async () => {
  const { tree } = await harness(undefined, { maxResultBytes: 2000 })
  const external = source()
  const apply = external.adapter.apply!.bind(external.adapter)
  external.adapter.apply = async (...args) => {
    const receipt = await apply(...args)
    return receipt.object === undefined ? receipt : { ...receipt, object: { ...receipt.object, name: 'large source metadata'.repeat(200) } }
  }
  tree.register(external.adapter)
  const result = await tree.apply(access, edit('compact', 'changed'))
  expect(result).toMatchObject({ status: 'resolved', value: { status: 'complete', operations: [{ status: 'complete', resultReference: { target: target('one'), selection: { mode: 'pinned', versionId: 'v2' } } }] } })
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2000)
  if (result.status === 'resolved') expect(result.value.operations[0]?.object).toBeUndefined()
})

it('recovers an interrupted catalog commit after the source write without repeating that write', async () => {
  const first = await harness()
  const external = source()
  const apply = external.adapter.apply!.bind(external.adapter)
  let settled: DataOperationReceipt | undefined
  external.adapter.apply = vi.fn<NonNullable<DataAdapter['apply']>>(async (...args) => {
    settled = await apply(...args)
    first.pool.failNextWrites = 1
    return settled
  })
  external.adapter.reconcile = vi.fn(async () => settled!)
  first.tree.register(external.adapter)
  expect(await first.tree.apply(access, edit('interrupted', 'changed'))).toMatchObject({ status: 'resolved', value: { status: 'unknown_outcome' } })
  await first.fiber.dispose()
  const second = await harness(first.pool)
  second.tree.register(external.adapter)
  expect(await second.tree.apply(access, edit('interrupted', 'changed'))).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(mockCalls(external.adapter, 'apply')).toBe(1)
  expect(mockCalls(external.adapter, 'reconcile')).toBe(1)
})

it('refuses content retention before source side effects when the snapshot byte budget is too small', async () => {
  const { tree } = await harness()
  const external = source()
  external.put('one', 'x'.repeat(2000))
  external.adapter.retain = vi.fn<NonNullable<DataAdapter['retain']>>(async (caller, ref) => external.adapter.stat(caller, ref))
  tree.register(external.adapter)
  expect(await tree.snapshot(access, { roots: [target('one')], maxEntries: 1, maxBytes: 1400, retainContent: true, requireVerified: false })).toMatchObject({ status: 'resolved', value: { coverage: 'partial', recoverability: 'metadata-only' } })
  expect(mockCalls(external.adapter, 'retain')).toBe(0)
})

it('exposes source guarantees and requires rescanning when external changes cannot be observed', async () => {
  const { tree } = await harness()
  const external = source()
  const adapter: DataAdapter = { ...external.adapter,
    capabilities: { ...external.adapter.capabilities, watch: false, conditionalWrite: false } }
  tree.register(adapter)
  expect(await tree.resolve(access, reference('one'))).toMatchObject({ status: 'resolved', value: { sourceCapabilities: { watch: false, conditionalWrite: false } } })
  expect(await tree.query(access, target('root'), { limit: 10 })).toMatchObject({ status: 'resolved', value: { sourceCapabilities: { watch: false } } })
  expect(await tree.observe(access, target('root'), { after: 0, limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [], completeness: 'partial', rescanRequired: true, sourceCapabilities: { watch: false } } })
})

it('invalidates known source scopes after restart even when the source watcher saw no event', async () => {
  const first = await harness()
  const external = source()
  first.tree.register(external.adapter)
  await first.tree.resolve(access, reference('one'))
  expect(await first.tree.observe(access, target('root'), { after: 0, limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [], rescanRequired: false } })
  await first.fiber.dispose()
  external.put('one', 'changed while the source was offline')
  const second = await harness(first.pool)
  second.tree.register(external.adapter)
  expect(await second.tree.observe(access, target('root'), { after: 0, limit: 10 })).toMatchObject({ status: 'resolved', value: { items: [{ kind: 'rescan-required' }], completeness: 'partial', rescanRequired: true } })
})

it('locates a path only through a path-resolving source and within the caller permissions', async () => {
  const { tree } = await harness()
  const external = source()
  tree.register(external.adapter)
  expect(await tree.locate(access, target('root'), 'one')).toMatchObject({ status: 'unsupported' })
  const locate = vi.fn<NonNullable<DataAdapter['locate']>>(async () => external.adapter.stat(access, reference('one')))
  external.adapter.locate = locate
  expect(await tree.locate(access, target('root'), 'one')).toMatchObject({ status: 'resolved', value: { target: target('one') } })
  expect(await tree.locate({ ...access, workingSet: [target('root')] }, target('root'), 'one')).toMatchObject({ status: 'forbidden' })
  locate.mockResolvedValueOnce({ status: 'not_found', message: 'absent' })
  expect(await tree.locate(access, target('root'), 'gone')).toEqual({ status: 'not_found', message: 'absent' })
  external.revoke()
  expect(await tree.locate(access, target('root'), 'one')).toMatchObject({ status: 'forbidden' })
})

it('admits a larger change only under a Host-stated request budget', async () => {
  const { tree } = await harness(undefined, { maxResultBytes: 4096 })
  const external = source()
  tree.register(external.adapter)
  const request = edit('large', 'x'.repeat(5000))
  expect(await tree.apply(access, request)).toMatchObject({ status: 'invalid_request' })
  const result = await tree.apply(access, request, { maxRequestBytes: 16_384 })
  expect(result).toMatchObject({ status: 'resolved', value: { status: 'complete' } })
  expect(result).not.toHaveProperty(['value', 'request', 'operations', 0, 'content'])
})
