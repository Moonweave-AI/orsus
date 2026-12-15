/** Exercise exact PostgreSQL assertion support before and after scoped erasure. */

import { expect, it, onTestFinished } from 'vitest'
import { sha256Hex, type FactEvidenceLink, type SourceOffsetRef } from '../src/index.ts'
import { createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

const scope = 'project:grouped-support'
const acceptedAt = '2026-06-01T12:00:00.000Z'
const firstRecorded = '2026-06-02T12:00:00.000Z'
const reinforcedAt = '2026-06-03T12:00:00.000Z'
const after = '2026-06-04T12:00:00.000Z'

it.each(['live', 'replay'] as const)('retains an independently supported successor after withdrawing an alias via %s', async (mode) => {
  const db = await createMigratedTestEngine()
  onTestFinished(() => db.close())
  const ctx = createTestTenant('assertion_groups', [scope])
  await db.scopes.ensureScope(ctx, { scopeId: scope, namespaceKind: 'project' })

  const seed = async (id: string, originalId: string): Promise<SourceOffsetRef> => {
    const text = 'source ' + id
    const { observation } = await db.observations.ingest(ctx, {
      namespace: scope, observationId: id, sourceId: 'fixture', sourceEventId: id, ownerId: 'author', sessionId: 'support',
      speakerId: 'author', speakerRole: 'user', sourceKind: 'direct_statement', content: text, receivedAt: acceptedAt,
      metadata: { original_source_id: originalId }, enqueueSegmentation: false,
    })
    return {
      observationId: id, originalSourceId: originalId, start: 0, end: Array.from(text).length,
      sourceContentHash: observation.contentSha256,
    }
  }
  const a = await seed('hayes', 'original-hayes')
  const b = await seed('parker', 'original-parker')
  const c = mode === 'live' ? await seed('morgan', 'original-morgan') : b
  const both = { id: sha256Hex('hayes+parker'), memberCount: 2 }
  const independent = { id: sha256Hex(c.observationId), memberCount: 1 }
  const firstRefs = [a, b].map(ref => ({ ...ref, derivationGroups: [both] }))
  const laterRef = { ...c, derivationGroups: [independent] }
  const link = (ref: SourceOffsetRef): FactEvidenceLink => ({
    parentType: 'observation', parentId: ref.observationId, parentRevision: 1, relation: 'supports',
    originalSourceId: ref.originalSourceId ?? ref.observationId, evidenceFamilyId: ref.observationId, sourceOffsets: ref,
  })
  const action = { expectedScopeEpochs: { [scope]: 0 }, actorId: 'fixture' }
  await db.facts.commitConsolidation(ctx, {
    ...action, actions: [{
      kind: 'new', factId: 'lamp', namespace: scope, subjectId: 'lamp', predicate: 'finish',
      cardinality: 'single', value: 'copper', statement: 'The lamp has a copper finish.', epistemicKind: 'reported_fact',
      validFrom: acceptedAt, recordedAt: firstRecorded, sourceRefs: firstRefs, evidenceLinks: firstRefs.map(link),
    }],
  })
  await db.facts.commitConsolidation(ctx, {
    ...action, actions: [{
      kind: 'reinforce', targetFactId: 'lamp', expectedRevision: 1, namespace: scope,
      recordedAt: reinforcedAt, evidenceLinks: [link(laterRef)],
    }],
  })
  const reinforcedRefs = mode === 'live' ? [...firstRefs, laterRef] : firstRefs.map(ref =>
    ref.observationId === b.observationId ? { ...ref, derivationGroups: [both, independent] } : ref)
  const history = await db.facts.getFactHistory(ctx, 'lamp')
  expect(history[0]).toMatchObject({ revision: 1, sourceRefs: firstRefs })
  expect(history[1]).toMatchObject({ revision: 2 })
  expect(history[1]?.sourceRefs).toHaveLength(reinforcedRefs.length)
  for (const ref of reinforcedRefs) {
    const actual = history[1]?.sourceRefs.find(entry => entry.observationId === ref.observationId)
    expect(actual?.derivationGroups?.map(group => group.id).sort()).toEqual(ref.derivationGroups.map(group => group.id).sort())
  }
  await db.search.upsertSearchDocument(ctx, {
    scopeId: scope, objectType: 'fact', objectId: 'lamp', objectRevision: 2, searchText: 'copper finish',
    validFrom: acceptedAt, recordedFrom: reinforcedAt,
  })
  const target = { scopeId: scope, targetType: 'observation', targetId: 'original-hayes' } as const
  if (mode === 'live') {
    const receipt = await db.deletion.executeDeletion(ctx, {
      authorizedRequestId: 'withdraw', targets: [target], stopAfterTombstonePhase: true,
    })
    expect(await db.facts.getFactsByIds(ctx, { namespaces: [scope], factIds: ['lamp'] }))
      .toMatchObject([{ revision: 2, sourceRefs: [laterRef] }])
    expect(await db.facts.queryAsOf(ctx, { namespace: scope, validAt: acceptedAt, recordedAt: firstRecorded })).toEqual([])
    expect(await db.search.searchBm25(ctx, {
      query: 'copper', scopeIds: [scope], topK: 1, factCandidates: 'current_revision',
      validAt: acceptedAt, recordedAt: after,
    })).toMatchObject([{ objectId: 'lamp', objectRevision: 2 }])
    await db.deletion.finalizeDeletionClosure(ctx, receipt.receiptId)
  } else {
    await db.deletion.replayExternalTombstones(ctx, [{
      ...target, tenantId: ctx.tenantId, tombstoneId: 'withdraw-ledger', targetRevision: null,
      deletionEpoch: 1, authorizedRequestId: 'withdraw', reason: 'remove assertion member', deletedAt: new Date(after).toISOString(),
    }])
  }
  expect(await db.facts.getFactHistory(ctx, 'lamp')).toMatchObject([
    { revision: 1, retentionStatus: 'purged', sourceRefs: [], value: null },
    { revision: 2, retentionStatus: 'active', sourceRefs: [laterRef], value: 'copper' },
  ])
  expect(await db.facts.queryAsOf(ctx, { namespace: scope, validAt: acceptedAt, recordedAt: firstRecorded })).toEqual([])
})
