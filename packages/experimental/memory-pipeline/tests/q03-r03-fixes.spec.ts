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
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import type { MemoryScope, MemoryWrite } from '@moonweaveai/orsus-experimental-memory'
import {
  createEmbeddedMemoryStorage,
  EmbeddedMemoryStorage,
  type QualifiedNamespace,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId, SessionStore } from '@moonweaveai/orsus-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MemoryPipelineServiceAdapter } from '../src/cordis-bridge.ts'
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
        raw_event_time: nowIso,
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
        retention_status: 'active',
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
          return { episodes: [], assertions: [], relations: [] }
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
    await mixedPipeline.flushSession(principal, { namespace, session_id: sessionId }).catch(() => {
      // Schema rejection from minimal mock is expected after inspecting captured prompt text.
    })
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
    expect(capturedPrompts.some(p => p.includes('ACTIVE_SEQ3'))).toBe(true)
    expect(capturedPrompts.every(p => !p.includes('CANARY_CANCELLED_SEQ1'))).toBe(true)
  })
})
