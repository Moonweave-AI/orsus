/**
 * Q03 R03 regression tests covering:
 * - Q03-R03-001: fact-only Forget revokes dedicated `orsus-bridge` backing observations
 *   (preserving shared ones), survives tombstone replay, and blocks re-ingest with `SOURCE_REVOKED`;
 * - Q03-R03-002: sequential and concurrent identical structured writes deduplicate both
 *   observation and active fact (`on_equivalent_exists` parity with PostgreSQL);
 * - Q03-R03-003: cancelled `segment` jobs are excluded from `pendingRetainSessions`, manual
 *   `flushSession`, and lifecycle `session/disposed` flush without checkpoints or model calls.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ExtractionId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import type { MemoryScope, MemoryWrite } from '@moonweaveai/orsus-experimental-memory'
import {
  createEmbeddedMemoryStorage,
  EmbeddedMemoryStorage,
  type QualifiedNamespace,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId, SessionStore } from '@moonweaveai/orsus-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MemoryPipelineServiceAdapter } from '../src/cordis-bridge.ts'
import { MemoryPipelineError } from '../src/errors.ts'
import { SessionFlushLifecycleController } from '../src/session-flush-lifecycle.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

describe('Q03 R03 memory authority regressions', () => {
  it.each([
    { label: 'space', scope: { layer: 'space', id: 'q03-space' } satisfies MemoryScope, namespace: 'team:q03-space' as QualifiedNamespace },
    { label: 'agent_private', scope: { layer: 'agent', id: 'q03-agent' } satisfies MemoryScope, namespace: 'agent_private:q03-agent' as QualifiedNamespace },
  ])('Q03-R03-001 revokes dedicated backing observation on fact-only forget, survives replay, and blocks re-ingest ($label)', async ({ scope, namespace }) => {
    const dir = makeTempDir('orsus-q03-001-')
    const dbPath = join(dir, 'memory.sqlite')
    const backupPath = join(dir, 'pre-forget.sqlite')
    const restoredPath = join(dir, 'restored.sqlite')
    const restoredFactOnlyPath = join(dir, 'restored-fact-only.sqlite')
    const tenantId = 'tenant-q03-001'
    const resident = ResidentId('q03-agent')
    const principal = makePrincipal(tenantId, [namespace], { principalId: resident })

    const storage = createEmbeddedMemoryStorage({ dbPath })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const statement = 'Cobalt turbine schedule moves to Tuesday afternoon with marker q03zx99.'
    const write: MemoryWrite = {
      resident,
      scope,
      statement,
      entities: ['Cobalt turbine'],
      entity: 'Cobalt turbine',
      predicate: 'schedule',
      validFrom: new Date('2026-12-01T10:00:00.000Z'),
      source: { session: SessionId('q03-forget-session'), seq: 1 },
      trust: 'verified',
    }

    const factId = await memory.remember(write)
    const query = {
      tenant_id: tenantId,
      namespaces: [namespace],
      source_atoms_only: true as const,
      query: 'Cobalt turbine',
      limit: 10,
      valid_time: { relation: 'at' as const, at_utc: '2026-12-02T00:00:00.000Z' },
      recorded_time_cutoff: new Date(Date.now() + 60_000).toISOString(),
    }
    expect(await storage.searchPassagesBm25(query)).not.toEqual([])

    await storage.backupToFile(backupPath)

    const receipt = await pipeline.forget(principal, {
      namespace,
      request_id: 'q03-forget-fact',
      idempotency_key: 'q03-forget-fact',
      target_fact_ids: [String(factId)],
      reason: 'Forget single structured fact',
    })
    expect(receipt.closure.fact_ids_to_purge).toContain(String(factId))
    expect(receipt.closure.observation_ids.length).toBeGreaterThanOrEqual(1)
    expect(await storage.searchPassagesBm25({ ...query, recorded_time_cutoff: new Date(Date.now() + 60_000).toISOString() })).toEqual([])

    const tombstones = await storage.exportTombstones(tenantId)
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath,
      targetPath: restoredPath,
      tombstones,
    })
    const reopened = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    onTestFinished(() => { reopened.close() })
    expect(await reopened.searchPassagesBm25({ ...query, recorded_time_cutoff: new Date(Date.now() + 60_000).toISOString() })).toEqual([])

    // Verify even a fact-only legacy tombstone ledger still revokes the dedicated backing observation on replay.
    const factOnlyTombstones = tombstones.filter(entry => entry.target_type === 'fact')
    expect(factOnlyTombstones.length).toBeGreaterThanOrEqual(1)
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath,
      targetPath: restoredFactOnlyPath,
      tombstones: factOnlyTombstones,
    })
    const reopenedFactOnly = createEmbeddedMemoryStorage({ dbPath: restoredFactOnlyPath })
    onTestFinished(() => { reopenedFactOnly.close() })
    const laterCutoff = new Date(Date.now() + 60_000).toISOString()
    expect(await reopenedFactOnly.searchPassagesBm25({ ...query, recorded_time_cutoff: laterCutoff })).toEqual([])

    await expect(memory.remember(write)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    const remainingFacts = await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })
    expect(remainingFacts).toEqual([])
  })

  it('Q03-R03-001 preserves a shared backing observation until the last surviving fact is forgotten', async () => {
    const tenantId = 'tenant-q03-shared'
    const namespace = 'team:q03-shared' as QualifiedNamespace
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-shared' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    onTestFinished(() => { storage.close() })

    const content = 'Shared quartz crystal calibration log entry.'
    const nowIso = '2026-12-01T10:00:00.000Z'
    const obs = await storage.commitObservation({
      observation: {
        schema_version: 'observation.v1',
        observation_id: 'obs-shared-bridge',
        tenant_id: tenantId,
        namespace,
        owner_id: 'q03-shared',
        session_id: 'q03-shared-session',
        sequence: 1,
        source_id: 'orsus-bridge',
        source_event_id: 'shared:1',
        idempotency_key: 'bridge:shared:1',
        dedup_key: 'bridge:shared:1',
        event_time: nowIso,
        received_at: nowIso,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        time_quality: 'client_reported',
        speaker_id: 'system',
        speaker_role: 'system',
        source_kind: 'imported_record',
        modality: 'text',
        content,
        object_uri: null,
        content_sha256: sha256Hex(content),
        original_source_id: 'obs-shared-bridge',
        evidence_family_id: 'fam-shared-bridge',
        parent_observation_id: null,
        tool_execution_id: null,
        acl_version: 1,
        retention_policy_id: 'default',
        metadata: { orsus_write_origin: 'declared_write', speaker_identity_kind: 'role' },
      },
      source_span_max_codepoints: 256,
      enqueue_segmentation_job: false,
    })

    const ref = {
      observation_id: obs.observation.observation_id,
      start: 0,
      end: Array.from(content).length,
      source_content_hash: obs.observation.content_sha256,
      original_source_id: obs.observation.original_source_id,
      evidence_family_id: obs.observation.evidence_family_id,
    }
    const baseAction = {
      kind: 'new' as const,
      target_fact_id: null,
      proposition: {
        subject_id: 'quartz crystal',
        predicate: 'note',
        value: content,
        statement: content,
        polarity: 'positive' as const,
        modality: 'fact',
        qualifiers: { trust: 'verified' },
        category: 'space',
        cardinality: 'multiple' as const,
        epistemic_kind: 'reported_fact' as const,
      },
      relation_to_prior: 'independent' as const,
      valid_from: nowIso,
      valid_to: null,
      time_precision: 'instant' as const,
      time_basis: 'event_timestamp' as const,
      source_refs: [ref],
      reason_code: 'new_evidence' as const,
      brief_justification: 'Shared observation test',
      uncertainty: 'low' as const,
    }
    const [factOne, factTwo] = await storage.commitConsolidation({
      tenant_id: tenantId,
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9',
      expected_scope_epoch: 0,
      source_observation_ids: [obs.observation.observation_id],
      actions: [
        {
          action: baseAction,
          new_fact_id: 'fact-shared-1',
          on_equivalent_exists: 'create_distinct',
          slot_key: 'slot-shared',
          proposition_key: 'prop-shared',
          independent_families: [obs.observation.evidence_family_id],
          model_run_id: null,
        },
        {
          action: baseAction,
          new_fact_id: 'fact-shared-2',
          on_equivalent_exists: 'create_distinct',
          slot_key: 'slot-shared',
          proposition_key: 'prop-shared',
          independent_families: [obs.observation.evidence_family_id],
          model_run_id: null,
        },
      ],
      now_iso: nowIso,
    })
    expect(factOne?.fact_id).toBe('fact-shared-1')
    expect(factTwo?.fact_id).toBe('fact-shared-2')

    const query = {
      tenant_id: tenantId,
      namespaces: [namespace],
      source_atoms_only: true as const,
      query: 'quartz crystal',
      limit: 10,
      valid_time: { relation: 'at' as const, at_utc: '2026-12-02T00:00:00.000Z' },
      recorded_time_cutoff: '2026-12-03T00:00:00.000Z',
    }
    const firstForget = await pipeline.forget(principal, {
      namespace,
      request_id: 'forget-shared-1',
      idempotency_key: 'forget-shared-1',
      target_fact_ids: ['fact-shared-1'],
      reason: 'Forget first fact only',
    })
    expect(firstForget.closure.observation_ids).toEqual([])
    expect(await storage.searchPassagesBm25(query)).not.toEqual([])

    const secondForget = await pipeline.forget(principal, {
      namespace,
      request_id: 'forget-shared-2',
      idempotency_key: 'forget-shared-2',
      target_fact_ids: ['fact-shared-2'],
      reason: 'Forget last surviving fact',
    })
    expect(secondForget.closure.observation_ids).toContain(obs.observation.observation_id)
    expect(await storage.searchPassagesBm25(query)).toEqual([])
  })

  it('Q03-R03-002 deduplicates sequential and concurrent structured write retries and honors reject/create_distinct', async () => {
    const tenantId = 'tenant-q03-002'
    const namespace = 'team:q03-dedup' as QualifiedNamespace
    const scope: MemoryScope = { layer: 'space', id: 'q03-dedup' }
    const resident = ResidentId('q03-dedup-agent')
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const singleWrite: MemoryWrite = {
      resident,
      scope,
      statement: 'Primary backup runs every Sunday at 03:00 UTC.',
      entities: ['Primary backup'],
      entity: 'Primary backup',
      predicate: 'window',
      validFrom: new Date('2026-12-01T03:00:00.000Z'),
      source: { session: SessionId('q03-dedup-session'), seq: 1 },
      trust: 'verified',
    }
    const first = await memory.remember(singleWrite)
    const second = await memory.remember(singleWrite)
    const concurrent = await Promise.all([
      memory.remember(singleWrite),
      memory.remember(singleWrite),
      memory.remember(singleWrite),
    ])
    expect(second).toBe(first)
    expect(concurrent).toEqual([first, first, first])

    const multipleWrite: MemoryWrite = {
      resident,
      scope,
      statement: 'Harbor crane requires daily brake inspection.',
      entities: ['Harbor crane'],
      validFrom: new Date('2026-12-01T04:00:00.000Z'),
      source: { session: SessionId('q03-dedup-session'), seq: 2 },
      trust: 'verified',
    }
    const multiSeq = [await memory.remember(multipleWrite), await memory.remember(multipleWrite)]
    const multiConc = await Promise.all([memory.remember(multipleWrite), memory.remember(multipleWrite)])
    expect(multiSeq[1]).toBe(multiSeq[0])
    expect(multiConc).toEqual([multiSeq[0], multiSeq[0]])

    const activeFacts = await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })
    expect(activeFacts).toHaveLength(2)

    const existing = activeFacts.find(f => f.fact_id === String(multiSeq[0]))
    if (existing === undefined) throw new Error('Expected multiple-cardinality fact to exist')
    await expect(storage.commitConsolidation({
      tenant_id: tenantId,
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9',
      expected_scope_epoch: 0,
      source_observation_ids: existing.source_refs.map(ref => ref.observation_id),
      actions: [{
        action: {
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: existing.subject_id,
            predicate: existing.predicate,
            value: existing.value,
            statement: existing.statement,
            polarity: existing.polarity,
            modality: existing.modality,
            qualifiers: existing.qualifiers,
            category: existing.category,
            cardinality: existing.cardinality,
            epistemic_kind: existing.epistemic_kind,
          },
          relation_to_prior: 'independent',
          valid_from: existing.valid_from,
          valid_to: existing.valid_to,
          time_precision: existing.time_precision,
          time_basis: existing.time_basis,
          source_refs: existing.source_refs,
          reason_code: 'new_evidence',
          brief_justification: 'Reject duplicate check',
          uncertainty: 'low',
        },
        on_equivalent_exists: 'reject',
        slot_key: existing.slot_key,
        proposition_key: existing.proposition_key,
        independent_families: existing.independent_evidence_families,
        model_run_id: null,
      }],
      now_iso: '2026-12-01T05:00:00.000Z',
    })).rejects.toMatchObject({ code: 'SLOT_CONFLICT' })
  })

  it('Q03-R03-003 excludes cancelled Retain jobs from pendingRetainSessions, flushSession, and session/disposed', async () => {
    const tenantId = 'tenant-q03-003'
    const namespace = 'team:q03-cancel' as QualifiedNamespace
    const sessionId = 'q03-cancel-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-cancel' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const model = vi.fn(() => { throw new Error('Cancelled observation must not reach model') })
    const { pipeline } = createTestPipeline({ storage, modelOptions: { customJsonHandler: model } })
    onTestFinished(() => { storage.close() })

    const accepted = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'turn-1',
      idempotency_key: 'turn-1',
      event_time: '2026-12-01T08:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Cancelled message text should never trigger model extraction.',
    })
    expect(accepted.segmentation_job_id).toBeTruthy()
    expect(await storage.pendingRetainSessions(tenantId, [namespace], [sessionId])).toEqual([
      { namespace, sessionId },
    ])

    await pipeline.cancelJob(principal, accepted.segmentation_job_id!)
    if (accepted.source_embedding_job_id !== undefined) {
      await pipeline.cancelJob(principal, accepted.source_embedding_job_id)
    }

    expect(await storage.pendingRetainSessions(tenantId, [namespace], [sessionId])).toEqual([])

    const manual = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(manual.memcells).toEqual([])
    expect(manual.added_facts).toEqual([])
    expect(model).not.toHaveBeenCalled()
    expect(await storage.getRetainCheckpoint(tenantId, namespace, sessionId)).toBeNull()

    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create(SessionId(sessionId))
    const controller = new SessionFlushLifecycleController({
      idleFlushMs: 0,
      flushDeadlineMs: 2_000,
      retryMs: 1_000,
      maxTrackedSessions: 10,
      executeFlush: async (res, sid, sc) => {
        const flushed = await pipeline.flushSession(makePrincipal(tenantId, [namespace], { principalId: res }), {
          namespace,
          session_id: sid,
        })
        return {
          scope: sc,
          sessionId: sid,
          memcellsCount: flushed.memcells.length,
          addedFactsCount: flushed.added_facts.length,
          updatedFactsCount: flushed.updated_facts.length,
          extendedFactsCount: flushed.extended_facts.length,
          invalidatedFactsCount: flushed.invalidated_fact_ids.length,
          unresolvedTransitionCount: flushed.unresolved_transition_count,
          sessionUnresolvedTransitionCount: flushed.session_unresolved_transition_count,
          retainProjection: { status: 'complete' },
        }
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: sid => (sid === sessionId ? [namespace] : []),
      namespaceToScope: () => ({ layer: 'space', id: 'q03-cancel' }),
      reportWarning: () => {},
    })
    controller.attach(ctx)
    controller.noteSessionTarget(sessionId, ResidentId('q03-cancel'), { layer: 'space', id: 'q03-cancel' }, true)
    ctx.emit('session/disposed', session)
    await controller.dispose()
    await ctx.fiber.dispose()

    expect(model).not.toHaveBeenCalled()
    expect(await storage.getRetainCheckpoint(tenantId, namespace, sessionId)).toBeNull()

    // Mixed case: a later non-cancelled observation remains pending while the cancelled one is skipped.
    const mixedPrompts: string[] = []
    const mixedPipeline = createTestPipeline({
      storage,
      modelOptions: {
        customJsonHandler: (input) => {
          mixedPrompts.push(JSON.stringify(input))
          return { episodes: [], facts: [], entities: [], relations: [], actions: [] }
        },
      },
    }).pipeline
    await mixedPipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'turn-2',
      idempotency_key: 'turn-2',
      event_time: '2026-12-01T08:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Active follow-up turn omega77 stays eligible for extraction.',
    })
    expect(await storage.pendingRetainSessions(tenantId, [namespace], [sessionId])).toEqual([
      { namespace, sessionId },
    ])
    const mixedFlushed = await mixedPipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(mixedFlushed.source_receipts).toMatchObject([
      { seq_start: 2, seq_end: 2, source_dispositions: [{ sequence: 2 }] },
    ])
    expect(mixedPrompts.length).toBeGreaterThanOrEqual(1)
    expect(mixedPrompts.every(prompt => !prompt.includes('Cancelled message text should never trigger model extraction'))).toBe(true)
    expect(mixedPrompts.some(prompt => prompt.includes('omega77'))).toBe(true)
  })

  it('Q03-R03-003 omits cancelled priorObs from recent coreference context after a checkpoint advances', async () => {
    const tenantId = 'tenant-q03-prior-obs'
    const namespace = 'team:q03-prior-obs' as QualifiedNamespace
    const sessionId = 'q03-prior-obs-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-prior' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const capturedPrompts: string[] = []
    const { pipeline } = createTestPipeline({
      storage,
      modelOptions: {
        customJsonHandler: (input) => {
          capturedPrompts.push(JSON.stringify(input))
          return {
            episodes: [],
            facts: [],
            entities: [],
            relations: [],
            actions: [],
          }
        },
      },
    })
    onTestFinished(() => { storage.close() })

    const first = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'prior-1',
      idempotency_key: 'prior-1',
      event_time: '2026-12-01T09:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'CANARY_CANCELLED_SEQ1 must never appear in later coreference context.',
    })
    await pipeline.cancelJob(principal, first.segmentation_job_id!)

    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'prior-2',
      idempotency_key: 'prior-2',
      event_time: '2026-12-01T09:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'ACTIVE_SEQ2 baseline turn.',
    })
    const flushOne = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(flushOne.session_id).toBe(sessionId)
    expect(capturedPrompts.some(p => p.includes('CANARY_CANCELLED_SEQ1'))).toBe(false)
    expect((await storage.getRetainCheckpoint(tenantId, namespace, sessionId))?.seq_end).toBe(2)

    capturedPrompts.length = 0
    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'prior-3',
      idempotency_key: 'prior-3',
      event_time: '2026-12-01T09:02:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'ACTIVE_SEQ3 follow-up turn.',
    })
    await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(capturedPrompts.length).toBeGreaterThanOrEqual(1)
    expect(capturedPrompts.some(p => p.includes('ACTIVE_SEQ2'))).toBe(true)
    expect(capturedPrompts.some(p => p.includes('ACTIVE_SEQ3'))).toBe(true)
    expect(capturedPrompts.every(p => !p.includes('CANARY_CANCELLED_SEQ1'))).toBe(true)
  })

  it.each([
    { label: 'space', scope: { layer: 'space', id: 'q03-old-space' } satisfies MemoryScope, namespace: 'team:q03-old-space' as QualifiedNamespace },
    {
      label: 'agent_private',
      scope: { layer: 'agent', id: 'q03-old-agent' } satisfies MemoryScope,
      namespace: 'agent_private:q03-old-agent' as QualifiedNamespace,
    },
  ])('Q03-R03-001 blocks re-ingest after replay onto an older backup lacking the observation row ($label)', async ({ scope, namespace }) => {
    const dir = makeTempDir('orsus-q03-older-backup-')
    const dbPath = join(dir, 'memory.sqlite')
    const olderBackupPath = join(dir, 'older-before-write.sqlite')
    const restoredPath = join(dir, 'restored-older.sqlite')
    const tenantId = 'tenant-q03-older'
    const resident = ResidentId('q03-old-agent')
    const principal = makePrincipal(tenantId, [namespace], { principalId: resident })

    const storage = createEmbeddedMemoryStorage({ dbPath })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    // Snapshot before the write exists in SQLite.
    await storage.backupToFile(olderBackupPath)

    const write: MemoryWrite = {
      resident,
      scope,
      statement: 'Older backup secret statement zq71.',
      entities: ['Older backup'],
      entity: 'Older backup',
      predicate: 'secret',
      validFrom: new Date('2026-12-01T10:00:00.000Z'),
      source: { session: SessionId('q03-old-session'), seq: 1 },
      trust: 'verified',
    }
    const factId = await memory.remember(write)
    await pipeline.forget(principal, {
      namespace,
      request_id: 'q03-old-forget',
      idempotency_key: 'q03-old-forget',
      target_fact_ids: [String(factId)],
      reason: 'Withdraw before replay on older backup',
    })

    const tombstones = await storage.exportTombstones(tenantId)
    await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath: olderBackupPath,
      targetPath: restoredPath,
      tombstones,
    })

    const restoredStorage = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    const restoredPipeline = createTestPipeline({ storage: restoredStorage }).pipeline
    const restoredCtx = new Context()
    const restoredMemory = new MemoryPipelineServiceAdapter(restoredCtx, { pipeline: restoredPipeline, tenantId })
    onTestFinished(async () => {
      await restoredCtx.fiber.dispose()
      restoredStorage.close()
    })

    await expect(restoredMemory.remember(write)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(await restoredStorage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })).toEqual([])
  })

  it('Q03-R03-002 deduplicates exact hypothesis and disputed structured write retries', async () => {
    const tenantId = 'tenant-q03-non-supported'
    const namespace = 'team:q03-non-supported' as QualifiedNamespace
    const scope: MemoryScope = { layer: 'space', id: 'q03-non-supported' }
    const resident = ResidentId('q03-ns-agent')
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const hypothesisWrite: MemoryWrite = {
      resident,
      scope,
      statement: 'Untrusted rumor about dock closure.',
      entities: ['dock closure'],
      entity: 'dock closure',
      predicate: 'status',
      validFrom: new Date('2026-12-01T10:00:00.000Z'),
      source: { session: SessionId('q03-ns-session'), seq: 1 },
      trust: 'untrusted',
    }
    const h1 = await memory.remember(hypothesisWrite)
    const h2 = await memory.remember(hypothesisWrite)
    const hConc = await Promise.all([memory.remember(hypothesisWrite), memory.remember(hypothesisWrite)])
    expect(h2).toBe(h1)
    expect(hConc).toEqual([h1, h1])

    const verifiedFirst: MemoryWrite = {
      resident,
      scope,
      statement: 'Primary bay is North.',
      entities: ['Primary bay'],
      entity: 'Primary bay',
      predicate: 'location',
      validFrom: new Date('2026-12-01T11:00:00.000Z'),
      source: { session: SessionId('q03-ns-session'), seq: 2 },
      trust: 'verified',
    }
    const conflictingWrite: MemoryWrite = {
      ...verifiedFirst,
      statement: 'Primary bay is South.',
    }
    await memory.remember(verifiedFirst)
    const d1 = await memory.remember(conflictingWrite)
    const d2 = await memory.remember(conflictingWrite)
    const dConc = await Promise.all([memory.remember(conflictingWrite), memory.remember(conflictingWrite)])
    expect(d2).toBe(d1)
    expect(dConc).toEqual([d1, d1])

    const facts = await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })
    expect(facts.filter(f => f.epistemic_status === 'hypothesis')).toHaveLength(1)
    expect(facts.filter(f => f.epistemic_status === 'disputed')).toHaveLength(1)
    expect(facts.filter(f => f.epistemic_status === 'supported')).toHaveLength(1)
  })

  it('Q03-R03-003 aborts mid-flush cancellation before inference and before commit', async () => {
    const tenantId = 'tenant-q03-cancel-race'
    const namespace = 'team:q03-cancel-race' as QualifiedNamespace
    const sessionId = 'q03-cancel-race-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-race' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    let calls = 0
    const { pipeline } = createTestPipeline({
      storage,
      modelOptions: {
        customJsonHandler: () => {
          calls += 1
          return { episodes: [], facts: [], entities: [], relations: [], actions: [] }
        },
      },
    })
    onTestFinished(() => { storage.close() })

    const first = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'race-1',
      idempotency_key: 'race-1',
      event_time: '2026-12-01T12:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Cancel before inference canary r1.',
    })
    const origListV9 = storage.listV9Syntheses.bind(storage)
    const beforeInferenceSpy = vi.spyOn(storage, 'listV9Syntheses').mockImplementation(async (...args) => {
      await pipeline.cancelJob(principal, first.segmentation_job_id!)
      return origListV9(...args)
    })
    await expect(pipeline.flushSession(principal, { namespace, session_id: sessionId }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    beforeInferenceSpy.mockRestore()
    expect(calls).toBe(0)
    expect(await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })).toEqual([])

    const second = await pipeline.ingest(principal, {
      namespace,
      session_id: 'q03-cancel-commit-session',
      source_id: 'chat',
      source_event_id: 'race-2',
      idempotency_key: 'race-2',
      event_time: '2026-12-01T12:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Cancel mid-inference canary r2.',
    })
    const midPipeline = createTestPipeline({
      storage,
      modelOptions: {
        customJsonHandler: async () => {
          await pipeline.cancelJob(principal, second.segmentation_job_id!)
          return {
            episodes: [],
            assertions: [{
              statement: 'Must not commit cancelled r2.',
              valid_from: '2026-12-01T12:01:00.000Z',
              valid_to: null,
              unit_indices: [0],
              relations: [],
            }],
          }
        },
      },
    }).pipeline
    await expect(midPipeline.flushSession(principal, { namespace, session_id: 'q03-cancel-commit-session' }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, 'q03-cancel-commit-session', 1)).toBe(false)
    expect(await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 20 })).toEqual([])
  })

  it('Q03-R2-R03-005 splits windows across interior cancelled seq, 006 releases stuck reservation, and 007 rejects skipped retry', async () => {
    const tenantId = 'tenant-q03-seq-edges'
    const namespace = 'team:q03-seq-edges' as QualifiedNamespace
    const sessionId = 'q03-seq-edges-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-edges', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const prompts: string[] = []
    const { pipeline } = createTestPipeline({
      storage,
      modelOptions: {
        customJsonHandler: (input) => {
          prompts.push(JSON.stringify(input))
          return { episodes: [], facts: [], entities: [], relations: [], actions: [] }
        },
      },
    })
    onTestFinished(() => { storage.close() })

    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'edge-1',
      idempotency_key: 'edge-1',
      event_time: '2026-12-01T13:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'EDGE_ACTIVE_1.',
    })
    const second = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'edge-2',
      idempotency_key: 'edge-2',
      event_time: '2026-12-01T13:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'EDGE_CANCELLED_2.',
    })
    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'edge-3',
      idempotency_key: 'edge-3',
      event_time: '2026-12-01T13:02:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'EDGE_ACTIVE_3.',
    })
    await pipeline.cancelJob(principal, second.segmentation_job_id!)

    const flushed = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(flushed.source_receipts).toMatchObject([
      { seq_start: 1, seq_end: 1, source_dispositions: [{ sequence: 1 }] },
      { seq_start: 3, seq_end: 3, source_dispositions: [{ sequence: 3 }] },
    ])
    expect(prompts.every(p => !p.includes('EDGE_CANCELLED_2'))).toBe(true)
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 1)).toBe(true)
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 2)).toBe(false)
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 3)).toBe(true)

    // Q03-R2-R03-006: stuck incomplete reservation [1,1,null] whose observation was cancelled releases cleanly for seq=2.
    const stuckSession = 'q03-stuck-session'
    const stuckFirst = await pipeline.ingest(principal, {
      namespace,
      session_id: stuckSession,
      source_id: 'chat',
      source_event_id: 'stuck-1',
      idempotency_key: 'stuck-1',
      event_time: '2026-12-01T14:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'STUCK_CANCELLED_1.',
    })
    const scopeState = await storage.getScopeState(tenantId, namespace)
    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: stuckSession,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 128,
        passage_max_tokens: 256,
        completed_memcell_ids: null,
      },
      {
        expected_scope_epoch: scopeState.deletion_epoch,
        expected_acl_version: scopeState.acl_version,
        observation_ids: [stuckFirst.observation_id],
      },
    )
    await pipeline.cancelJob(principal, stuckFirst.segmentation_job_id!)
    await pipeline.ingest(principal, {
      namespace,
      session_id: stuckSession,
      source_id: 'chat',
      source_event_id: 'stuck-2',
      idempotency_key: 'stuck-2',
      event_time: '2026-12-01T14:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'STUCK_ACTIVE_2.',
    })
    const unstuck = await pipeline.flushSession(principal, { namespace, session_id: stuckSession })
    expect(unstuck.source_receipts).toMatchObject([
      { seq_start: 2, seq_end: 2, source_dispositions: [{ sequence: 2 }] },
    ])

    // Q03-R2-R03-007: explicit retry of skipped cancelled seq=1 is rejected, and worker never marks it succeeded.
    const stuckJobId = stuckFirst.segmentation_job_id
    if (stuckJobId === null || stuckJobId === undefined) throw new Error('Expected segmentation job id')
    await expect(pipeline.retryJob(principal, stuckJobId))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    storage.runInTransaction((db) => {
      db.prepare("UPDATE jobs SET status = 'pending' WHERE tenant_id = ? AND job_id = ?")
        .run(tenantId, stuckJobId)
    })
    let claimed = false
    for (let i = 0; i < 8; i += 1) {
      const worked = await pipeline.processNextRetainJob(principal, 'q03-worker', {
        jobType: 'segment',
      })
      if (!worked) break
      claimed = true
    }
    expect(claimed).toBe(true)
    const afterWorker = await storage.getJob({
      tenant_id: tenantId,
      job_id: stuckJobId,
      namespaces: [namespace],
    })
    expect(afterWorker?.status).toBe('dead')
  })

  it('Q03-R2-R03-008 preserves separately reserved resident extraction IDs and 009 enforces SQLite create_distinct guards', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId: 'default' })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const resident = ResidentId('q03-extract-owner')
    const session = SessionId('q03-extract-session')
    const receipt = await memory.commitExtraction({
      id: ExtractionId('q03-distinct-extract'),
      episode: { resident, session, fromSeq: 5, toSeq: 7, summary: 'Two occurrences.', commitments: [] },
      evidence: {
        sources: [
          { seq: 5, at: new Date('2026-12-01T10:00:00.000Z'), speaker: 'owner', role: 'user', text: 'Shared lead line.' },
          { seq: 6, at: new Date('2026-12-01T10:01:00.000Z'), speaker: 'owner', role: 'user', text: 'First detail.' },
          { seq: 7, at: new Date('2026-12-01T10:02:00.000Z'), speaker: 'owner', role: 'user', text: 'Second detail.' },
        ],
        factSourceSeqs: [[5, 6], [5, 7]],
      },
      facts: [
        { statement: 'Recurring pump check.', entities: ['Pump'], validFrom: new Date('2026-12-01T10:00:00.000Z'), trust: 'untrusted' },
        { statement: 'Recurring pump check.', entities: ['Pump'], validFrom: new Date('2026-12-01T10:00:00.000Z'), trust: 'untrusted' },
      ],
    })
    expect(new Set(receipt.facts).size).toBe(2)

    const namespace = 'agent_private:q03-extract-owner' as QualifiedNamespace
    const stored = await storage.listFacts({ tenant_id: 'default', namespaces: [namespace], limit: 10 })
    const sample = stored[0]
    if (sample === undefined) throw new Error('Expected committed extraction fact')
    const baseInput = {
      tenant_id: 'default',
      namespace,
      episode_id: null,
      pipeline_version: 'pipeline.v9' as const,
      expected_scope_epoch: 0,
      source_observation_ids: sample.source_refs.map(ref => ref.observation_id),
      now_iso: '2026-12-01T15:00:00.000Z',
    }
    const baseAction = {
      kind: 'new' as const,
      target_fact_id: null,
      proposition: {
        subject_id: sample.subject_id,
        predicate: sample.predicate,
        value: sample.value,
        statement: sample.statement,
        polarity: sample.polarity,
        modality: sample.modality,
        qualifiers: sample.qualifiers,
        category: sample.category,
        cardinality: 'single' as const,
        epistemic_kind: sample.epistemic_kind,
      },
      relation_to_prior: 'independent' as const,
      valid_from: sample.valid_from,
      valid_to: sample.valid_to,
      time_precision: sample.time_precision,
      time_basis: sample.time_basis,
      source_refs: sample.source_refs,
      reason_code: 'new_evidence' as const,
      brief_justification: 'Guard check',
      uncertainty: 'low' as const,
    }
    await expect(storage.commitConsolidation({
      ...baseInput,
      actions: [{
        action: baseAction,
        new_fact_id: 'bad-single',
        on_equivalent_exists: 'create_distinct',
        slot_key: sample.slot_key,
        proposition_key: sample.proposition_key,
        independent_families: sample.independent_evidence_families,
        model_run_id: null,
      }],
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(storage.commitConsolidation({
      ...baseInput,
      actions: [{
        action: { ...baseAction, proposition: { ...baseAction.proposition, cardinality: 'multiple' } },
        on_equivalent_exists: 'create_distinct',
        slot_key: sample.slot_key,
        proposition_key: sample.proposition_key,
        independent_families: sample.independent_evidence_families,
        model_run_id: null,
      }],
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('Q03-R2-R03-007 rejects skipped interior cancelled seq covered by a synthesis_enabled=false checkpoint', async () => {
    const tenantId = 'tenant-q03-synth-off'
    const namespace = 'team:q03-synth-off' as QualifiedNamespace
    const sessionId = 'q03-synth-off-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-synth-off', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({
      storage,
      config: { retain: { synthesis_enabled: false } },
    })
    onTestFinished(() => { storage.close() })

    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'so-1',
      idempotency_key: 'so-1',
      event_time: '2026-12-01T16:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'SYNTH_OFF_ACTIVE_1.',
    })
    const second = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'so-2',
      idempotency_key: 'so-2',
      event_time: '2026-12-01T16:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'SYNTH_OFF_CANCELLED_2.',
    })
    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'so-3',
      idempotency_key: 'so-3',
      event_time: '2026-12-01T16:02:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'SYNTH_OFF_ACTIVE_3.',
    })
    const cancelledJobId = second.segmentation_job_id
    if (cancelledJobId === null || cancelledJobId === undefined) throw new Error('Expected segmentation job id')
    await pipeline.cancelJob(principal, cancelledJobId)

    const flushed = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(flushed.source_receipts).toMatchObject([
      { seq_start: 1, seq_end: 3, source_dispositions: [{ sequence: 1 }, { sequence: 3 }] },
    ])
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 2)).toBe(false)

    await expect(pipeline.retryJob(principal, cancelledJobId)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    storage.runInTransaction((db) => {
      db.prepare("UPDATE jobs SET status = 'pending' WHERE tenant_id = ? AND job_id = ?")
        .run(tenantId, cancelledJobId)
    })
    let workedAny = false
    for (let i = 0; i < 4; i += 1) {
      const worked = await pipeline.processNextRetainJob(principal, 'q03-synth-off-worker', {
        jobType: 'segment',
      })
      if (!worked) break
      workedAny = true
    }
    expect(workedAny).toBe(true)
    const afterWorker = await storage.getJob({ tenant_id: tenantId, job_id: cancelledJobId, namespaces: [namespace] })
    expect(afterWorker?.status).toBe('dead')
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 2)).toBe(false)
  })

  it('Q03-R03-003 strips cancelled earlier observation text from recent_context before model inference', async () => {
    const tenantId = 'tenant-q03-ctx-fence'
    const namespace = 'team:q03-ctx-fence' as QualifiedNamespace
    const sessionId = 'q03-ctx-fence-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-ctx', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const seenPrompts: string[] = []
    let firstJobId = ''
    const { pipeline } = createTestPipeline({
      storage,
      config: { retain: { window_max_spans: 1, recent_context_units: 2, max_parallel_windows: 1 } },
      modelOptions: {
        customJsonHandler: async (input) => {
          const serialized = JSON.stringify(input)
          seenPrompts.push(serialized)
          if (seenPrompts.length === 1 && firstJobId.length > 0) {
            await pipeline.cancelJob(principal, firstJobId)
          }
          return { episodes: [], assertions: [] }
        },
      },
    })
    onTestFinished(() => { storage.close() })

    const first = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'ctx-1',
      idempotency_key: 'ctx-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'SECRET_CANCELLED_CONTEXT_MARKER.',
    })
    firstJobId = first.segmentation_job_id ?? ''
    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'ctx-2',
      idempotency_key: 'ctx-2',
      event_time: '2026-12-01T10:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'LIVE_WINDOW_TWO_CONTENT.',
    })
    await expect(pipeline.flushSession(principal, { namespace, session_id: sessionId }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(seenPrompts).toHaveLength(2)
    expect(seenPrompts[1]).toContain('LIVE_WINDOW_TWO_CONTENT.')
    expect(seenPrompts[1]).not.toContain('SECRET_CANCELLED_CONTEXT_MARKER.')
  })

  it('Q03-R2-R03-005 rolls back reconciled facts if receipt check fails inside the atomic commit transaction', async () => {
    const tenantId = 'tenant-q03-atomic-receipt'
    const namespace = 'team:q03-atomic-receipt' as QualifiedNamespace
    const sessionId = 'q03-atomic-receipt-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-atomic', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    onTestFinished(() => { storage.close() })

    const obs = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'atom-1',
      idempotency_key: 'atom-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Atomic receipt rollback canary.',
    })
    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'writer-atom',
        reservation_expires_at: '2099-01-01T00:00:00.000Z',
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs.observation_id] },
    )
    // Supply a mismatched receipt (missing seq 1) -> must reject AND leave zero committed facts/episodes.
    await expect(storage.commitV9ExtractionAndReconciliation({
      tenant_id: tenantId,
      namespace,
      expected_scope_epoch: 0,
      source_observation_ids: [obs.observation_id],
      episodes: [{
        episode_id: 'ep_rollback_005',
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        narrative_text: 'Must roll back',
        support_groups: [],
      }],
      actions: [{
        kind: 'ADD',
        fact_id: 'fact_rollback_005',
        statement: 'Must roll back fact',
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        relations: [],
        source_refs: [{
          observation_id: obs.observation_id,
          start: 0,
          end: 6,
          source_content_hash: obs.content_sha256,
          original_source_id: obs.observation_id,
          evidence_family_id: obs.observation_id,
        }],
      }],
      now_iso: '2026-12-01T10:05:00.000Z',
      checkpoint_completion: {
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_token: 'writer-atom',
        source_receipt: {
          schema_version: 'retain-window-sources.v2',
          seq_start: 1,
          seq_end: 1,
          source_dispositions: [],
        },
      },
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await storage.listFacts({ tenant_id: tenantId, namespaces: [namespace], limit: 10 })).toEqual([])
    expect(await storage.hasRetainSourceReceiptForSequence(tenantId, namespace, sessionId, 1)).toBe(false)
  })

  it('Q03-R2-R03-008 rejects runtime internal trust and Q03-R3-R03-014 includes clientId, metadata, and speakerIdentityKind in digest', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId: 'default' })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const resident = ResidentId('q03-digest-owner')
    const session = SessionId('q03-digest-session')
    const base = {
      id: ExtractionId('q03-digest-extract'),
      episode: { resident, session, fromSeq: 1, toSeq: 1, summary: 'Digest check.', commitments: [] },
      evidence: {
        sources: [{
          seq: 1,
          at: new Date('2026-12-01T10:00:00.000Z'),
          speaker: 'alice',
          speakerIdentityKind: 'declared' as const,
          role: 'user' as const,
          text: 'Metadata canary.',
        }],
        factSourceSeqs: [[1]],
      },
      facts: [{
        statement: 'Check metadata digest.',
        entities: ['Digest'],
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        trust: 'untrusted' as const,
        clientId: 'client-a',
        metadata: { a: 1, flag: true, label: 'alpha' },
      }],
    }

    // Runtime trust === 'internal' must be refused even if bypassed at runtime.
    const internalBypass = {
      ...base,
      id: ExtractionId('q03-internal-rejected'),
      facts: [{ ...base.facts[0]!, trust: 'internal' as const }],
    }
    // @ts-expect-error Verify runtime boundary refuses legacy 'internal' trust values.
    await expect(memory.commitExtraction(internalBypass))
      .rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })

    const receipt = await memory.commitExtraction(base)
    expect(receipt.facts).toHaveLength(1)
    // Reordered metadata keys keep the exact same digest.
    const reordered = {
      ...base,
      facts: [{ ...base.facts[0]!, metadata: { label: 'alpha', flag: true, a: 1 } }],
    }
    await expect(memory.commitExtraction(reordered)).resolves.toEqual(receipt)
    await expect(memory.verifyCommittedExtraction(reordered)).resolves.toBe(true)

    // Mutating clientId, metadata, or speakerIdentityKind must fail both retry and verify.
    const mutClient = { ...base, facts: [{ ...base.facts[0]!, clientId: 'client-b' }] }
    await expect(memory.commitExtraction(mutClient)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.verifyCommittedExtraction(mutClient)).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })

    const mutMeta = { ...base, facts: [{ ...base.facts[0]!, metadata: { a: 2, flag: true, label: 'alpha' } }] }
    await expect(memory.commitExtraction(mutMeta)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.verifyCommittedExtraction(mutMeta)).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })

    const mutSpeaker = {
      ...base,
      evidence: {
        ...base.evidence,
        sources: [{ ...base.evidence.sources[0]!, speakerIdentityKind: 'role' as const }],
      },
    }
    await expect(memory.commitExtraction(mutSpeaker)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.verifyCommittedExtraction(mutSpeaker)).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })
  })

  it('Q03-R03-003 re-checks cancellation inside withTransientRetry for current and recent_context units', async () => {
    const tenantId = 'tenant-q03-retry-fence'
    const namespace = 'team:q03-retry-fence' as QualifiedNamespace
    const sessionId = 'q03-retry-fence-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-retry', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    let calls = 0
    let targetJobId = ''
    const { pipeline, models } = createTestPipeline({
      storage,
      config: { runtime: { transient_retry_attempts: 2, transient_retry_base_ms: 1 } },
    })
    const originalGenerate = models.generateJson.bind(models)
    vi.spyOn(models, 'generateJson').mockImplementation(async (input) => {
      calls += 1
      if (calls === 1) {
        await pipeline.cancelJob(principal, targetJobId)
        throw new MemoryPipelineError({ code: 'RATE_LIMITED', status: 429, message: 'HTTP 429 rate limited' })
      }
      return originalGenerate(input)
    })
    onTestFinished(() => { storage.close() })

    const obs = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'rf-1',
      idempotency_key: 'rf-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Cancel before transient retry.',
    })
    targetJobId = obs.segmentation_job_id ?? ''
    await expect(pipeline.flushSession(principal, { namespace, session_id: sessionId }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(calls).toBe(1)

    // Also verify cancelling an earlier recent_context observation during attempt 1 strips it on attempt 2.
    const ctxSession = 'q03-retry-ctx-session'
    const ctxPrompts: string[] = []
    let ctxCalls = 0
    let ctxFirstJobId = ''
    const { pipeline: ctxPipeline, models: ctxModels } = createTestPipeline({
      storage,
      config: {
        retain: { window_max_spans: 1, recent_context_units: 2, max_parallel_windows: 1 },
        runtime: { transient_retry_attempts: 2, transient_retry_base_ms: 1 },
      },
    })
    const origCtxGen = ctxModels.generateJson.bind(ctxModels)
    vi.spyOn(ctxModels, 'generateJson').mockImplementation(async (input) => {
      ctxPrompts.push(input.user)
      if (input.user.includes('RETRY_WINDOW_TWO.')) {
        ctxCalls += 1
        if (ctxCalls === 1) {
          await ctxPipeline.cancelJob(principal, ctxFirstJobId)
          throw new MemoryPipelineError({ code: 'RATE_LIMITED', status: 429, message: 'HTTP 429 rate limited' })
        }
      }
      return origCtxGen(input)
    })
    const c1 = await ctxPipeline.ingest(principal, {
      namespace,
      session_id: ctxSession,
      source_id: 'chat',
      source_event_id: 'rf-ctx-1',
      idempotency_key: 'rf-ctx-1',
      event_time: '2026-12-01T10:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'RETRY_SECRET_CONTEXT_1.',
    })
    ctxFirstJobId = c1.segmentation_job_id ?? ''
    await ctxPipeline.ingest(principal, {
      namespace,
      session_id: ctxSession,
      source_id: 'chat',
      source_event_id: 'rf-ctx-2',
      idempotency_key: 'rf-ctx-2',
      event_time: '2026-12-01T10:02:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'RETRY_WINDOW_TWO.',
    })
    await expect(ctxPipeline.flushSession(principal, { namespace, session_id: ctxSession }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    const windowTwoPrompts = ctxPrompts.filter(p => p.includes('RETRY_WINDOW_TWO.'))
    expect(windowTwoPrompts).toHaveLength(2)
    expect(windowTwoPrompts[0]).toContain('RETRY_SECRET_CONTEXT_1.')
    expect(windowTwoPrompts[1]).not.toContain('RETRY_SECRET_CONTEXT_1.')
  })

  it('Q03-R4-R03-022 releases reservation immediately after commit failure so retry succeeds', async () => {
    const tenantId = 'tenant-q03-release-022'
    const namespace = 'team:q03-release-022' as QualifiedNamespace
    const sessionId = 'q03-release-022-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-rel', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const originalCommit = storage.commitV9ExtractionAndReconciliation.bind(storage)
    let injected = false
    vi.spyOn(storage, 'commitV9ExtractionAndReconciliation').mockImplementation(async (input) => {
      if (!injected) {
        injected = true
        throw new Error('simulated transient commit abort')
      }
      return originalCommit(input)
    })
    const { pipeline } = createTestPipeline({
      storage,
      config: { retain: { worker_lease_ms: 600_000 } },
    })
    onTestFinished(() => { storage.close() })

    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'rel-1',
      idempotency_key: 'rel-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Retry must reclaim immediately.',
    })
    await expect(pipeline.flushSession(principal, { namespace, session_id: sessionId }))
      .rejects.toThrow('simulated transient commit abort')
    const res = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(res.source_receipts).toHaveLength(1)
  })

  it('Q03-R4-R03-023 keeps legacy v1 receipts valid and Q03-R4-R03-026 digests non-evidence updates', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const { pipeline } = createTestPipeline({ storage })
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId: 'default' })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      storage.close()
    })

    const resident = ResidentId('q03-v2-owner')
    const session = SessionId('q03-v2-session')
    const nonEvidence = {
      id: ExtractionId('q03-no-ev-updates'),
      episode: { resident, session, fromSeq: 1, toSeq: 1, summary: 'No evidence updates.', commitments: [] },
      facts: [{
        statement: 'Check non-evidence updates.',
        entities: ['Update'],
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        trust: 'untrusted' as const,
        retract: false,
      }],
    }
    const receipt = await memory.commitExtraction(nonEvidence)
    const mutRetract = {
      ...nonEvidence,
      facts: [{ ...nonEvidence.facts[0]!, retract: true }],
    }
    await expect(memory.commitExtraction(mutRetract)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.verifyCommittedExtraction(mutRetract)).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })

    // Simulate a legacy v1 receipt (no digestVersion, pre-r4 canonical digest without clientId/metadata/updates).
    const legacy = {
      id: ExtractionId('q03-legacy-v1-extract'),
      episode: { resident, session, fromSeq: 2, toSeq: 2, summary: 'Legacy v1.', commitments: [] },
      facts: [{
        statement: 'Legacy fact.',
        entities: ['Legacy'],
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        trust: 'untrusted' as const,
        clientId: 'client-legacy',
        metadata: { k: 'v' },
      }],
    }
    const legacyV1Digest = sha256Hex(JSON.stringify({
      id: String(legacy.id),
      episode: {
        resident: String(resident),
        scope: null,
        session: String(session),
        fromSeq: 2,
        toSeq: 2,
        summary: 'Legacy v1.',
        trust: 'internal',
        commitments: [],
      },
      facts: [{
        scope: null,
        kind: 'fact',
        pinned: false,
        statement: 'Legacy fact.',
        entities: ['Legacy'],
        entity: null,
        predicate: null,
        validFrom: '2026-12-01T10:00:00.000Z',
        trust: 'untrusted',
        tags: null,
      }],
    }))
    const legacyReceipt = {
      id: String(legacy.id),
      resident: String(resident),
      digest: legacyV1Digest,
      session: String(session),
      fromSeq: 2,
      toSeq: 2,
      summary: 'Legacy v1.',
      commitmentsJson: '[]',
      factIds: [...receipt.facts],
    }
    await storage.commitObservation({
      observation: {
        observation_id: 'obs_legacy_receipt_v1',
        tenant_id: 'default',
        namespace: `agent_private:${resident}`,
        owner_id: 'system',
        session_id: `__extraction_receipt__:${legacy.id}`,
        sequence: 0,
        source_id: 'orsus-extraction-receipt',
        source_event_id: String(legacy.id),
        idempotency_key: `extraction-receipt:${legacy.id}`,
        dedup_key: `default:orsus-extraction-receipt:${legacy.id}`,
        event_time: '2026-12-01T10:00:00.000Z',
        received_at: '2026-12-01T10:00:00.000Z',
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        time_quality: 'verified_clock',
        speaker_id: 'system',
        speaker_role: 'system',
        source_kind: 'agent_output',
        modality: 'text',
        content: 'Legacy v1.',
        object_uri: null,
        content_sha256: sha256Hex('Legacy v1.'),
        parent_observation_id: null,
        tool_execution_id: null,
        acl_version: 1,
        retention_policy_id: 'default',
        schema_version: 'observation.v2',
        original_source_id: 'obs_legacy_receipt_v1',
        evidence_family_id: 'obs_legacy_receipt_v1',
        metadata: { extraction_receipt: legacyReceipt },
      },
      source_span_max_codepoints: 200,
      enqueue_segmentation_job: false,
    })
    await expect(memory.commitExtraction(legacy)).resolves.toEqual({ facts: receipt.facts })
    await expect(memory.verifyCommittedExtraction(legacy)).resolves.toBe(true)
  })

  it('Q03-R4-R03-022 releases reservation on LLM_NOT_CONFIGURED resolver exit so next attempt succeeds', async () => {
    const tenantId = 'tenant-q03-resolver-022'
    const namespace = 'team:q03-resolver-022' as QualifiedNamespace
    const sessionId = 'q03-resolver-022-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-res022', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    let reconcileCalls = 0
    const { pipeline, models } = createTestPipeline({
      storage,
      config: {
        retain: { worker_lease_ms: 300_000, worker_retry_ms: 1 },
        runtime: { transient_retry_attempts: 0, transient_retry_base_ms: 1 },
      },
    })
    const origGen = models.generateJson.bind(models)
    vi.spyOn(models, 'generateJson').mockImplementation(async (input) => {
      if (input.task_type === 'extract_window') {
        const base = await origGen(input)
        return {
          ...base,
          data: {
            episodes: [{
              narrative_text: 'Alice lives in Austin and plays violin.',
              valid_from: '2026-12-01T10:00:00.000Z',
              valid_to: null,
              unit_indices: [0],
            }],
            assertions: [
              {
                statement: 'Alice lives in Austin.',
                valid_from: '2026-12-01T10:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Alice', relation: 'lives_in', target: 'Austin' }],
                unit_indices: [0],
              },
              {
                statement: 'Alice plays violin.',
                valid_from: '2026-12-01T10:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Alice', relation: 'plays', target: 'violin' }],
                unit_indices: [0],
              },
            ],
          },
        }
      }
      if (input.task_type === 'reconcile_state') {
        reconcileCalls += 1
        if (reconcileCalls === 1) {
          throw new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'resolver missing on attempt 1' })
        }
      }
      return origGen(input)
    })
    onTestFinished(() => { storage.close() })

    await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'res022-1',
      idempotency_key: 'res022-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Alice lives in Austin and plays violin.',
    })

    const first = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(first.derivation_failure?.code).toBe('LLM_NOT_CONFIGURED')
    const afterFirst = await storage.getRetainCheckpoint(tenantId, namespace, sessionId)
    expect(afterFirst?.completed_memcell_ids).toBeNull()
    expect(afterFirst?.reservation_expires_at).toBe(new Date(0).toISOString())

    // Immediate next attempt succeeds without waiting for the 300s lease to expire.
    const second = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(second.derivation_failure).toBeUndefined()
    expect(second.source_receipts).toHaveLength(1)
    expect(reconcileCalls).toBe(2)
  })

  it('MEM-FP-10 rejects active leases and reclaims expired owned checkpoints when synthesis is disabled', async () => {
    const tenantId = 'tenant-mem-fp-10'
    const namespace = 'team:mem-fp-10' as QualifiedNamespace
    const sessionId = 'mem-fp-10-session'
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'fp10', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const baseMs = Date.parse('2026-12-01T10:00:00.000Z')
    vi.useFakeTimers({ now: baseMs })
    onTestFinished(() => {
      vi.useRealTimers()
      storage.close()
    })

    const { pipeline } = createTestPipeline({
      storage,
      now: () => new Date(),
      config: { retain: { synthesis_enabled: false, worker_lease_ms: 300_000 } },
    })
    const obs = await pipeline.ingest(principal, {
      namespace,
      session_id: sessionId,
      source_id: 'chat',
      source_event_id: 'fp10-1',
      idempotency_key: 'fp10-1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Synthesis disabled reclaim test.',
    })
    await storage.saveRetainCheckpoint(
      {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        seq_start: 1,
        seq_end: 1,
        passage_target_tokens: 100,
        passage_max_tokens: 200,
        reservation_owner: 'crashed-owner',
        reservation_expires_at: new Date(baseMs + 300_000).toISOString(),
        completed_memcell_ids: null,
      },
      { expected_scope_epoch: 0, observation_ids: [obs.observation_id] },
    )

    vi.setSystemTime(baseMs + 299_000)
    await expect(pipeline.flushSession(principal, { namespace, session_id: sessionId }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    vi.setSystemTime(baseMs + 301_000)
    const completed = await pipeline.flushSession(principal, { namespace, session_id: sessionId })
    expect(completed.source_receipts).toHaveLength(1)
    expect(completed.source_receipts?.[0]?.source_dispositions).toEqual([
      { sequence: 1, disposition: 'source_only' },
    ])
  })

  it('Q03-R5-R03-028 suppresses resolver invocation and retry after segment cancellation', async () => {
    const tenantId = 'tenant-q03-cancel-028'
    const namespace = 'team:q03-cancel-028' as QualifiedNamespace
    const principal = makePrincipal(tenantId, [namespace], { principalId: 'q03-c028', actorType: 'service' })
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })

    const twoAssertionData = {
      episodes: [{
        narrative_text: 'Alice lives in Austin and plays violin.',
        valid_from: '2026-12-01T10:00:00.000Z',
        valid_to: null,
        unit_indices: [0],
      }],
      assertions: [
        {
          statement: 'Alice lives in Austin.',
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          relations: [{ source: 'Alice', relation: 'lives_in', target: 'Austin' }],
          unit_indices: [0],
        },
        {
          statement: 'Alice plays violin.',
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          relations: [{ source: 'Alice', relation: 'plays', target: 'violin' }],
          unit_indices: [0],
        },
      ],
    }

    // Case A: cancel during writer extract_window -> zero reconcile_state calls.
    let jobA = ''
    let reconcileCallsA = 0
    const { pipeline: pipeA, models: modelsA } = createTestPipeline({
      storage,
      config: { runtime: { transient_retry_attempts: 2, transient_retry_base_ms: 1 } },
    })
    const origA = modelsA.generateJson.bind(modelsA)
    vi.spyOn(modelsA, 'generateJson').mockImplementation(async (input) => {
      if (input.task_type === 'extract_window') {
        await pipeA.cancelJob(principal, jobA)
        const base = await origA(input)
        return { ...base, data: twoAssertionData }
      }
      if (input.task_type === 'reconcile_state') {
        reconcileCallsA += 1
      }
      return origA(input)
    })
    const obsA = await pipeA.ingest(principal, {
      namespace,
      session_id: 'cancel-028-a',
      source_id: 'chat',
      source_event_id: 'c028-a',
      idempotency_key: 'c028-a',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'CANCEL_MARKER_A Alice lives in Austin and plays violin.',
    })
    jobA = obsA.segmentation_job_id ?? ''
    await expect(pipeA.flushSession(principal, { namespace, session_id: 'cancel-028-a' }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(reconcileCallsA).toBe(0)
    const cpA = await storage.getRetainCheckpoint(tenantId, namespace, 'cancel-028-a')
    expect(cpA?.completed_memcell_ids ?? null).toBeNull()

    // Case B: cancel during first reconcile_state returning 429 -> zero retry calls.
    let jobB = ''
    let reconcileCallsB = 0
    const { pipeline: pipeB, models: modelsB } = createTestPipeline({
      storage,
      config: { runtime: { transient_retry_attempts: 2, transient_retry_base_ms: 1 } },
    })
    const origB = modelsB.generateJson.bind(modelsB)
    vi.spyOn(modelsB, 'generateJson').mockImplementation(async (input) => {
      if (input.task_type === 'extract_window') {
        const base = await origB(input)
        return { ...base, data: twoAssertionData }
      }
      if (input.task_type === 'reconcile_state') {
        reconcileCallsB += 1
        await pipeB.cancelJob(principal, jobB)
        throw new MemoryPipelineError({ code: 'RATE_LIMITED', status: 429, message: 'HTTP 429 rate limited' })
      }
      return origB(input)
    })
    const obsB = await pipeB.ingest(principal, {
      namespace,
      session_id: 'cancel-028-b',
      source_id: 'chat',
      source_event_id: 'c028-b',
      idempotency_key: 'c028-b',
      event_time: '2026-12-01T10:01:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'CANCEL_MARKER_B Alice lives in Austin and plays violin.',
    })
    jobB = obsB.segmentation_job_id ?? ''
    await expect(pipeB.flushSession(principal, { namespace, session_id: 'cancel-028-b' }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(reconcileCallsB).toBe(1)
    const cpB = await storage.getRetainCheckpoint(tenantId, namespace, 'cancel-028-b')
    expect(cpB?.completed_memcell_ids ?? null).toBeNull()
    expect(cpB?.reservation_expires_at).toBe(new Date(0).toISOString())
  })
})
