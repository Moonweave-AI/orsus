/** Actual observed bytes retain their source truth and a separate exact capture receipt. */
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import DataTree, { type DataAdapter, type DataObject } from '@moonweaveai/cantilune-data-tree'
import { createNativeDataExecution, type CantiluneCallContext } from '@moonweaveai/cantilune-cantilune-tools'
import { brandString } from '@moonweaveai/cantilune-brand'
import { nativeReadObserver } from '../src/native-read-observation.ts'

it.each(['captured', 'unsupported', 'mismatched-digest'] as const)('records actual source retention and exact capture (%s)', async (capture) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry); await ctx.plugin(SessionStore); await ctx.plugin(DataTree)
  const registry = ctx.spaceRegistry, space = await registry.createSpace('Observed evidence')
  const worker = await registry.upsertAgent({ spaceId: space.id, name: 'Producer', duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, kind: 'task', title: 'Inspect source', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })
  await registry.updatePage(task.page.id, { assigneeAgentId: worker.id })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: worker.id, actorId: 'owner',
    readablePageIds: [task.page.id], toolPreset: 'workspace-write', hold: true })
  const session = ctx.sessions.create(SessionId('actual-observed-producer'))
  await registry.attachRunSession(started.run.id, String(session.id)); await registry.activateRun(started.run.id)
  const target = { sourceKind: 'fixture-source', scopeId: 'scope', objectId: 'original' }
  const object: DataObject = { target, name: 'Original', kind: 'file', version: { target, versionId: 'source-v1', createdAt: 1,
    availability: 'readable', retention: 'observed', digest: 'actual-read-digest' } }
  const adapter: DataAdapter = { sourceKind: target.sourceKind,
    capabilities: { read: true, write: false, atomicReplace: false, conditionalWrite: false, rename: false, watch: false,
      historicalRead: true, contentSnapshot: capture !== 'unsupported', stableIdentity: true, streaming: false },
    authorize: async () => true, stat: async () => ({ status: 'resolved', value: object }),
    list: async () => ({ status: 'unsupported', message: 'This source has no listing' }),
    history: async () => ({ status: 'unsupported', message: 'This source has no history' }),
    read: async () => ({ status: 'resolved', value: { object, content: 'actual bytes', encoding: 'utf8', offset: 0,
      totalBytes: 12, truncated: false } }),
    ...(capture === 'unsupported' ? {} : { retain: async () => ({ status: 'resolved' as const, value: { ...object,
      version: { ...object.version, retention: 'retained' as const,
        digest: capture === 'mismatched-digest' ? 'different-captured-digest' : object.version.digest } } }) }),
  }
  ctx.effect(() => ctx.dataTree.register(adapter))
  const access = () => ({ actorId: 'owner', scopes: [{ sourceKind: target.sourceKind, scopeId: target.scopeId }],
    runId: started.run.id, sessionId: String(session.id) })
  const execution = createNativeDataExecution({ dataTree: ctx.dataTree, access, onRead: nativeReadObserver(ctx, session, access) })
  const call = { callId: brandString<CantiluneCallContext['callId']>('actual-source-read'), name: 'data_object_read' }
  const read = execution.dataObjectRead({ reference: { target, selection: { mode: 'current' } } }, new AbortController().signal, call)
  if (capture === 'captured') await expect(read).resolves.toMatchObject({ status: 'resolved' })
  else await expect(read).rejects.toThrow(capture === 'mismatched-digest'
    ? 'Source reused an immutable version id' : 'exact evidence could not be retained')
  const records = registry.getTaskEvidenceReads(started.run.id, 'owner')
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ retention: 'observed', availability: 'readable', digest: 'actual-read-digest',
    reference: { target, selection: { mode: 'pinned', versionId: 'source-v1' } } })
  expect(records[0]).not.toHaveProperty('content')
  if (capture === 'captured') expect(records[0]?.capture).toEqual({ versionId: 'source-v1', availability: 'readable', retention: 'retained' })
  else expect(records[0]?.capture).toBeUndefined()
})
