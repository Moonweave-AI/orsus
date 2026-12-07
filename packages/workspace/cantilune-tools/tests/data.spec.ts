/** Trusted Data Tree forwarding retains exact references and current execution authority. */
import { expect, it, vi } from 'vitest'
import type DataTree from '@moonweaveai/cantilune-data-tree'
import type { DataAccess } from '@moonweaveai/cantilune-data-tree'
import { createNativeDataExecution } from '../src/data.ts'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { CantiluneCallContext } from '../src/types.ts'
import type { NativeReadObserver } from '../src/read-evidence.ts'

function fixture() {
  const dataTree = {
    query: vi.fn<DataTree['query']>(), read: vi.fn<DataTree['read']>(), resolve: vi.fn<DataTree['resolve']>(),
    apply: vi.fn<DataTree['apply']>(), history: vi.fn<DataTree['history']>(),
    snapshot: vi.fn<DataTree['snapshot']>(), observe: vi.fn<DataTree['observe']>(),
  }
  for (const operation of Object.values(dataTree)) operation.mockResolvedValue({ status: 'forbidden', message: 'Current work set denies this object' })
  let access: DataAccess = { actorId: 'actor-1', scopes: [{ sourceKind: 'space', scopeId: 'space-1' }],
    workingSet: [{ sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }], sessionId: 'session-1', runId: 'run-1' }
  const current = vi.fn(() => access)
  return { dataTree, current, execution: createNativeDataExecution({ dataTree, access: current }),
    replaceAccess: (next: DataAccess) => { access = next } }
}
const target = { sourceKind: 'space', scopeId: 'space-1', objectId: 'page-1' }
const reference = { target, selection: { mode: 'pinned' as const, versionId: 'revision-1' }, anchor: { kind: 'block', value: 'block-1' } }
const signal = new AbortController().signal

it('forwards seven operations with Host-owned authority and exact pinned versions', async () => {
  const test = fixture()
  const unavailable = { status: 'version_unavailable' as const, message: 'The historical file has metadata only; exact bytes were never retained' }
  test.dataTree.read.mockResolvedValueOnce(unavailable)
  await test.execution.dataTreeQuery({ target, cursor: 'page-2', limit: 5 }, signal)
  expect(test.dataTree.query).toHaveBeenCalledWith(test.current(), target, { cursor: 'page-2', limit: 5 })
  expect(await test.execution.dataObjectRead({ reference, offset: 10, maxBytes: 100 }, signal)).toEqual(unavailable)
  expect(test.dataTree.read).toHaveBeenCalledWith(test.current(), reference, { offset: 10, maxBytes: 100 })
  await test.execution.dataReferenceResolve({ reference }, signal)
  expect(test.dataTree.resolve).toHaveBeenCalledWith(test.current(), reference)
  const change = { requestId: 'restore', operations: [{ operationId: 'restore-1', type: 'restore' as const, target,
    expectedVersion: 'revision-2', restoreVersionId: 'revision-1' }] }
  await test.execution.dataChangeApply(change, signal)
  expect(test.dataTree.apply).toHaveBeenCalledWith(test.current(), change)
  await test.execution.dataHistoryQuery({ target, cursor: 'history-2', limit: 4 }, signal)
  expect(test.dataTree.history).toHaveBeenCalledWith(test.current(), target, { cursor: 'history-2', limit: 4 })
  const snapshot = { roots: [target], maxEntries: 10, maxBytes: 10000, retainContent: true, requireVerified: true }
  await test.execution.dataSnapshotCreate(snapshot, signal)
  expect(test.dataTree.snapshot).toHaveBeenCalledWith(test.current(), snapshot)
  await test.execution.dataChangeObserve({ target, after: 42, limit: 3 }, signal)
  expect(test.dataTree.observe).toHaveBeenCalledWith(test.current(), target, { after: 42, limit: 3 })
})

it('resolves omitted read budgets before invoking the source service and refreshes authorization on every call', async () => {
  const test = fixture()
  await test.execution.dataTreeQuery({ target }, signal)
  expect(test.dataTree.query).toHaveBeenCalledWith(test.current(), target, { limit: 50 })
  await test.execution.dataObjectRead({ reference }, signal)
  expect(test.dataTree.read).toHaveBeenCalledWith(test.current(), reference, { offset: 0, maxBytes: 65536 })
  const revoked = { actorId: 'actor-1', scopes: [], workingSet: [], sessionId: 'session-1', runId: 'run-1' }
  test.replaceAccess(revoked)
  expect(await test.execution.dataReferenceResolve({ reference }, signal)).toEqual({ status: 'forbidden', message: 'Current work set denies this object' })
  expect(test.dataTree.resolve).toHaveBeenCalledWith(revoked, reference)
})

it('stops an already canceled tool call before recovering access or reading content', async () => {
  const test = fixture()
  const canceled = new AbortController()
  canceled.abort()
  await expect(test.execution.dataObjectRead({ reference }, canceled.signal)).rejects.toThrow()
  expect(test.current).not.toHaveBeenCalled()
  expect(test.dataTree.read).not.toHaveBeenCalled()
})

it('records only successfully returned exact versions and byte ranges under the actual tool identity', async () => {
  const test = fixture(), onRead = vi.fn<NativeReadObserver>().mockResolvedValue(undefined)
  const execution = createNativeDataExecution({ dataTree: test.dataTree, access: test.current, onRead })
  const call = { callId: brandString<CantiluneCallContext['callId']>('actual-read-call'), name: 'data_object_read' }
  test.dataTree.read.mockResolvedValueOnce({ status: 'resolved', value: {
    object: { target, name: 'Input', kind: 'file', version: { target, versionId: 'actual-version', createdAt: 1,
      digest: 'source-digest', availability: 'readable', retention: 'observed' } },
    content: 'é', encoding: 'utf8', offset: 3, totalBytes: 20, truncated: true,
  } })
  await execution.dataObjectRead({ reference: { target, selection: { mode: 'current' } }, offset: 3, maxBytes: 2 }, signal, call)
  expect(onRead).toHaveBeenCalledExactlyOnceWith({ reference: { target, selection: { mode: 'pinned', versionId: 'actual-version' } },
    digest: 'source-digest', range: { unit: 'bytes', start: 3, end: 5 }, truncated: true,
    availability: 'readable', retention: 'observed' }, call, 0)
  await execution.dataObjectRead({ reference }, signal, call)
  expect(onRead).toHaveBeenCalledOnce()
})
