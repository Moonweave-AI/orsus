/** Retain records source dispositions at checkpoint completion and preserves authored windows across later writes. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createEmbeddedMemoryStorage,
  type RetainCheckpoint,
  type RetainWindowSourceReceipt,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:retain-source-status'
const sessionId = 'source-window'
const backends = ['memory', 'SQLite', 'PostgreSQL'] as const

it.each(backends)('keeps scoped authored receipts and checkpoint coverage across completion, retry and withdrawal on %s', async (backend) => {
  const tenant = 'v74-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const db = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  if (db !== undefined) onTestFinished(() => db.close())
  const sqliteDirectory = backend === 'SQLite' ? await mkdtemp(join(tmpdir(), 'retain-window-receipts-')) : undefined
  const dbPath = sqliteDirectory === undefined ? undefined : join(sqliteDirectory, 'memory.sqlite')
  const sqlite = dbPath === undefined ? undefined : createEmbeddedMemoryStorage({ dbPath })
  const cleanup: { reopenedSQLite?: ReturnType<typeof createEmbeddedMemoryStorage> } = {}
  if (sqlite !== undefined && sqliteDirectory !== undefined) onTestFinished(async () => {
    cleanup.reopenedSQLite?.close()
    sqlite.close()
    await rm(sqliteDirectory, { recursive: true, force: true })
  })
  const adapter = db === undefined ? sqlite : new PgStorageAdapter(db)
  const { pipeline, storage } = createTestPipeline(adapter === undefined ? {} : { storage: adapter })
  const ingest = async (event: string, session = sessionId) => pipeline.ingest(principal, {
    namespace, session_id: session, source_id: 'source', source_event_id: event, idempotency_key: event,
    speaker_id: 'operator', speaker_role: 'user', content: event,
  })
  const legacy = await ingest('legacy window')
  const second = await ingest('grounded window')
  const third = await ingest('unsupported source')
  const fourth = await ingest('nonassertion source')
  const scope = await storage.getScopeState(tenant, namespace)
  const checkpoint = (seqStart: number, seqEnd = seqStart): RetainCheckpoint => ({
    tenant_id: tenant, namespace, session_id: sessionId, seq_start: seqStart, seq_end: seqEnd,
    passage_target_tokens: 64, passage_max_tokens: 128, completed_memcell_ids: null,
  })
  const fence = (ids: readonly string[]) => ({ expected_scope_epoch: scope.deletion_epoch, observation_ids: ids })
  const pendingLegacy = checkpoint(1)
  await storage.saveRetainCheckpoint(pendingLegacy, fence([legacy.observation_id]))
  expect((await storage.saveRetainCheckpoint({ ...pendingLegacy, completed_memcell_ids: [] }, fence([legacy.observation_id])))
    .completed_source_summary).toBeUndefined()
  const pendingFirst = checkpoint(2)
  await storage.saveRetainCheckpoint(pendingFirst, fence([second.observation_id]))
  const receipt2 = {
    schema_version: 'retain-window-sources.v1', seq_start: 2, seq_end: 2,
    source_dispositions: [{ sequence: 2, disposition: 'grounded' }],
  } as const satisfies RetainWindowSourceReceipt
  const completeFirst: RetainCheckpoint = { ...pendingFirst, completed_memcell_ids: [], completed_source_receipt: receipt2 }
  await expect(storage.saveRetainCheckpoint(completeFirst, fence([legacy.observation_id])))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  const repeated = await Promise.all([
    storage.saveRetainCheckpoint(completeFirst, fence([second.observation_id])),
    storage.saveRetainCheckpoint(completeFirst, fence([second.observation_id])),
  ])
  for (const replay of repeated) {
    expect(replay).toMatchObject({ completed_source_receipt: receipt2, completed_source_summary: {
      unknown_prefix: true, completed_through_sequence: 2, expected_source_count: 1, grounded_source_count: 1,
    } })
  }

  const pendingLater = checkpoint(3, 4)
  const laterFence = fence([third.observation_id, fourth.observation_id])
  expect((await storage.saveRetainCheckpoint(pendingLater, laterFence)).completed_source_summary).toMatchObject({
    unknown_prefix: true, completed_through_sequence: 2, expected_source_count: 1,
  })
  const receipt4 = {
    schema_version: 'retain-window-sources.v1', seq_start: 3, seq_end: 4,
    source_dispositions: [{ sequence: 3, disposition: 'unsupported' }, { sequence: 4, disposition: 'nonassertion' }],
  } as const satisfies RetainWindowSourceReceipt
  const completed = await storage.saveRetainCheckpoint({
    ...pendingLater, completed_memcell_ids: [], completed_source_receipt: receipt4,
  }, laterFence)
  expect(completed.completed_source_summary).toMatchObject({
    unknown_prefix: true, completed_through_sequence: 4, expected_source_count: 3,
    grounded_source_count: 1, unsupported_source_count: 1, nonassertion_source_count: 1, unresolved_source_count: 0,
  })
  if (dbPath !== undefined) cleanup.reopenedSQLite = createEmbeddedMemoryStorage({ dbPath })
  const reopened = db === undefined ? cleanup.reopenedSQLite ?? storage : new PgStorageAdapter(db)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 1)).toBeNull()
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 2, 2)).toEqual(receipt2)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 4)).toEqual(receipt4)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, 'project:other', sessionId, 4)).toBeNull()
  expect(await reopened.getRetainWindowSourceReceipt('other-tenant', namespace, sessionId, 4)).toBeNull()

  const fifth = await ingest('raw context without an authored claim')
  const pendingV2 = checkpoint(5)
  const v2Fence = fence([fifth.observation_id])
  await reopened.saveRetainCheckpoint(pendingV2, v2Fence)
  const sourceOnly = [{ sequence: 5, disposition: 'source_only' }] as const
  await expect(reopened.saveRetainCheckpoint({
    ...pendingV2, completed_memcell_ids: [],
    completed_source_receipt: {
      schema_version: 'retain-window-sources.v1', seq_start: 5, seq_end: 5, source_dispositions: sourceOnly,
    },
  }, v2Fence)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 5)).toBeNull()
  const receiptV2 = {
    schema_version: 'retain-window-sources.v2', seq_start: 5, seq_end: 5, source_dispositions: sourceOnly,
  } as const satisfies RetainWindowSourceReceipt
  const completedV2 = { ...pendingV2, completed_memcell_ids: [], completed_source_receipt: receiptV2 }
  const outcomeV2 = await reopened.saveRetainCheckpoint(completedV2, v2Fence)
  expect(outcomeV2.completed_source_summary).toEqual({
    schema_version: 'retain-session-sources.v2', unknown_prefix: true, completed_through_sequence: 5,
    expected_source_count: 4, grounded_source_count: 1, unsupported_source_count: 1,
    nonassertion_source_count: 1, unresolved_source_count: 0, source_only_source_count: 1,
  })
  expect((await reopened.saveRetainCheckpoint(completedV2, v2Fence)).completed_source_summary).toEqual(outcomeV2.completed_source_summary)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 5)).toEqual(receiptV2)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 2)).toEqual(receipt2)

  const freshSession = 'fully-accounted'
  const pristine = await ingest('fresh accounted source', freshSession)
  const fresh = { ...checkpoint(1), session_id: freshSession }
  const freshFence = fence([pristine.observation_id])
  await storage.saveRetainCheckpoint(fresh, freshFence)
  const whollyAccounted = await storage.saveRetainCheckpoint({
    ...fresh,
    completed_memcell_ids: [],
    completed_source_receipt: {
      schema_version: 'retain-window-sources.v1', seq_start: 1, seq_end: 1,
      source_dispositions: [{ sequence: 1, disposition: 'nonassertion' }],
    },
  }, freshFence)
  expect(whollyAccounted.completed_source_summary).toMatchObject({
    unknown_prefix: false, completed_through_sequence: 1, expected_source_count: 1, nonassertion_source_count: 1,
  })

  const rejected = await ingest('source with rejected model result', freshSession)
  const rejectedCheckpoint = { ...checkpoint(2), session_id: freshSession }
  const rejectedFence = fence([rejected.observation_id])
  await storage.saveRetainCheckpoint(rejectedCheckpoint, rejectedFence)
  const rejectedReceipt = {
    schema_version: 'retain-window-sources.v1', seq_start: 2, seq_end: 2,
    source_dispositions: [{ sequence: 2, disposition: 'unresolved', cause: 'invalid_model_result' }],
  } as const satisfies RetainWindowSourceReceipt
  await storage.saveRetainCheckpoint({
    ...rejectedCheckpoint, completed_memcell_ids: [], completed_source_receipt: rejectedReceipt,
  }, rejectedFence)
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, freshSession, 2)).toEqual(rejectedReceipt)

  await pipeline.forget(principal, {
    namespace, request_id: 'withdraw', idempotency_key: 'withdraw', target_observation_ids: [second.observation_id],
    reason: 'Fixture source withdrawal',
  })
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 2, 2)).toBeNull()
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 4)).toBeNull()
  expect(await reopened.getRetainWindowSourceReceipt(tenant, namespace, sessionId, 5)).toBeNull()
  expect((await reopened.getRetainCheckpoint(tenant, namespace, sessionId))?.completed_source_summary).toBeUndefined()
})
