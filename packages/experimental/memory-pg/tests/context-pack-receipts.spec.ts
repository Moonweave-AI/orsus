/** Durable Context Pack receipts and independent exposure revisions under PostgreSQL RLS. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgMemoryEngine } from '../src/engine.ts'
import type { ApplyFeedbackInput } from '../src/repos/feedback.ts'
import type { ContextPackReader, ReadLinearizationRequest } from '../src/types.ts'
import { createMigratedTestEngine, createTestTenant, getTestPgConfig } from './helpers/pg-test-env.ts'

describe('PostgreSQL Context Pack receipts', () => {
  let engine: Awaited<ReturnType<typeof createMigratedTestEngine>>

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })

  afterAll(async () => {
    await engine.close()
  })

  it('keeps concurrent packs independent and reopens the exact reader-bound receipt', async () => {
    const primaryScope = 'project:orchard'
    const otherScope = 'project:shed'
    const tenant = createTestTenant('pack')
    const scoped = { ...tenant, scopeSet: [primaryScope, otherScope] }
    const reader: ContextPackReader = { principalId: 'rin', actorType: 'user', primaryScopeId: primaryScope }

    for (const scopeId of scoped.scopeSet) {
      await engine.scopes.ensureScope(tenant, { scopeId, namespaceKind: 'project' })
    }
    const { observation } = await engine.observations.ingest(scoped, {
      namespace: primaryScope,
      ownerId: reader.principalId,
      sessionId: 's_read',
      sourceId: 'chat',
      sourceEventId: 'event-1',
      speakerId: reader.principalId,
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Rin recorded the orchard harvest.',
      enqueueSegmentation: false,
    })
    const observationId = observation.observationId
    const versionId = `O:${observationId}:v1`
    const makeRequest = (contextPackId: string, presented: boolean): ReadLinearizationRequest => ({
      queryId: 'same-query',
      contextPack: { contextPackId, reader, retrievedIds: [versionId], rejectedIds: [] },
      scopeSet: scoped.scopeSet,
      rawQuery: 'orchard harvest',
      parsedPlan: {},
      policyVersion: 'test-policy',
      budget: {},
      candidates: [{
        objectType: 'observation',
        objectId: observationId,
        objectRevision: 1,
        scopeId: primaryScope,
        presented,
        presentedTokens: presented ? 8 : 0,
      }],
    })

    const [shown, withheld] = await Promise.all([
      engine.readGate.linearizeRead(scoped, makeRequest('shown', true)),
      engine.readGate.linearizeRead(scoped, makeRequest('withheld', false)),
    ])
    expect(shown.contextPack?.presentedIds).toEqual([versionId])
    expect(withheld.contextPack?.presentedIds).toEqual([])
    const bound = await engine.readGate.linearizeRead(scoped, {
      ...makeRequest('exact-evidence', true),
      contextPack: {
        contextPackId: 'exact-evidence', reader, retrievedIds: [versionId], rejectedIds: [],
        resolveReaderEvidence: presented => ({
          reader_presented_ids: presented,
          supporting_navigation_ids: [],
          presented_source_groups: [{ anchor_memory_version_id: versionId, member_memory_version_ids: [versionId] }],
        }),
      },
    })
    expect(bound.contextPack?.readerPresentedIds).toEqual([versionId])
    expect(bound.contextPack?.readerEvidence).toEqual({
      reader_presented_ids: [versionId],
      supporting_navigation_ids: [],
      presented_source_groups: [{ anchor_memory_version_id: versionId, member_memory_version_ids: [versionId] }],
    })
    await expect(engine.readGate.linearizeRead(scoped, makeRequest('shown', false))).rejects.toMatchObject({ code: 'CONFLICT' })

    const reopened = createPgMemoryEngine(getTestPgConfig())
    try {
      const lookup = { queryId: 'same-query', contextPackId: 'shown', reader }
      expect(await reopened.readGate.getContextPackReceipt(scoped, lookup)).toEqual(shown.contextPack)
      expect(await reopened.readGate.getContextPackReceipt(scoped, { ...lookup, contextPackId: 'withheld' }))
        .toEqual(withheld.contextPack)
      expect(await reopened.readGate.getContextPackReceipt(scoped, { ...lookup, contextPackId: 'exact-evidence' }))
        .toEqual(bound.contextPack)
      expect(await reopened.readGate.getContextPackReceipt(scoped, {
        ...lookup,
        reader: { ...reader, principalId: 'min' },
      })).toBeNull()
      expect(await reopened.readGate.getContextPackReceipt({ ...scoped, scopeSet: [primaryScope] }, lookup)).toBeNull()
      expect(await reopened.readGate.getContextPackReceipt(createTestTenant('other_pack', scoped.scopeSet), lookup)).toBeNull()

      const feedback: ApplyFeedbackInput = {
        feedbackId: 'feedback-shown',
        revision: 1,
        scopeId: primaryScope,
        taskRunId: 'read-task',
        queryId: lookup.queryId,
        contextPackId: lookup.contextPackId,
        sourceType: 'user_explicit',
        taskOutcome: 'success',
        occurredAt: '2026-12-01T10:00:00.000Z',
      }
      const concurrentFeedback = await Promise.all([
        reopened.feedback.applyFeedback(scoped, feedback),
        reopened.feedback.applyFeedback(scoped, feedback),
      ])
      expect(concurrentFeedback.filter(item => item.alreadyProcessed)).toHaveLength(1)
      await expect(reopened.feedback.applyFeedback(scoped, {
        ...feedback,
        revision: 2,
        contextPackId: 'withheld',
      })).rejects.toMatchObject({ code: 'CONFLICT' })
      await reopened.feedback.applyFeedback(scoped, {
        ...feedback,
        feedbackId: 'feedback-withheld',
        contextPackId: 'withheld',
      })

      const audit = await reopened.conn.withTenantTransaction(scoped, async client =>
        client.query<{ context_pack_id: string; revision: string }>(
          `SELECT context_pack_id, revision FROM memory.feedback_events
           WHERE tenant_id = $1 AND query_id = $2 ORDER BY context_pack_id`,
          [tenant.tenantId, lookup.queryId],
        ))
      expect(audit.rows).toEqual([
        { context_pack_id: 'shown', revision: '1' },
        { context_pack_id: 'withheld', revision: '1' },
      ])

      await reopened.readGate.recordUsageOutcomes(scoped, lookup.queryId, [{
        objectType: 'observation',
        objectId: observationId,
        objectRevision: 1,
        used: true,
        beneficial: null,
      }], lookup)
      const exposures = await reopened.conn.withTenantTransaction(scoped, async client =>
        client.query<{ context_pack_id: string; presented: boolean; used: boolean | null }>(
          `SELECT context_pack_id, presented, used FROM memory.memory_exposures
           WHERE tenant_id = $1 AND query_id = $2 ORDER BY context_pack_id`,
          [tenant.tenantId, lookup.queryId],
        ))
      expect(exposures.rows).toEqual([
        { context_pack_id: 'exact-evidence', presented: true, used: null },
        { context_pack_id: 'shown', presented: true, used: true },
        { context_pack_id: 'withheld', presented: false, used: null },
      ])
    } finally {
      await reopened.close()
    }
  })
})
