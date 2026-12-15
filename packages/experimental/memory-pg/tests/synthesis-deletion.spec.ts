/** Required fragment deletion and external tombstone replay against PostgreSQL. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PgMemoryEngine } from '../src/index.ts'
import { createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

const NS = 'project:fragment_synthesis'
const AT = '2026-05-10T08:00:00.000Z'

describe('PostgreSQL required fragments', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })
  afterAll(async () => {
    await engine.close()
  })

  it.each(['deletion', 'replay'])('purges a synthesized fact while keeping an independently grounded fact through %s', async (mode) => {
    const tenant = createTestTenant('fragment_synthesis')
    await engine.scopes.ensureScope(tenant, { scopeId: NS, namespaceKind: 'project' })
    const parts = await Promise.all(['Selected cobalt blue.', 'It was a mug. Also selected a tray.'].map(async (content, i) => {
      const result = await engine.observations.ingest(tenant, {
        namespace: NS, ownerId: 'user', sessionId: 'session', sourceId: 'chat', sourceEventId: `part-${String(i)}`,
        speakerId: 'user', speakerRole: 'user', sourceKind: 'direct_statement', content, eventTime: AT, enqueueSegmentation: false,
      })
      return result.observation.observationId
    }))
    const first = parts[0]
    const second = parts[1]
    if (first === undefined || second === undefined) throw new Error('Two source turns are required')
    const scope = await engine.scopes.getScope(tenant, NS)
    if (scope === null) throw new Error('Scope must exist before writing')
    const committed = await engine.facts.commitConsolidation(tenant, {
      actorId: 'user', expectedScopeEpochs: { [NS]: scope.deletionEpoch },
      requiredSources: parts.map(id => ({ objectType: 'observation', objectId: id })),
      actions: ['cobalt blue mug', 'tray'].map((value, i) => {
        const refs = (i === 0 ? parts : [second]).map(id => ({
          observationId: id,
          ...(i === 0 ? { requiredForDerivation: true as const } : {}),
        }))
        return {
          kind: 'new', namespace: NS, cardinality: 'multiple', subjectId: 'account owner', predicate: 'chose',
          value, statement: `Account owner chose a ${value}.`, polarity: 'positive', modality: 'reported',
          category: 'fact', epistemicKind: 'reported_fact', validFrom: AT, timePrecision: 'instant', timeBasis: 'event_timestamp',
          sourceRefs: refs,
          evidenceLinks: refs.map(ref => ({
            parentType: 'observation', parentId: ref.observationId, parentRevision: 1, relation: 'supports',
            originalSourceId: ref.observationId, evidenceFamilyId: ref.observationId, sourceOffsets: ref,
          })),
        }
      }),
    })
    const synthesized = committed.results[0]?.factId
    const standalone = committed.results[1]?.factId
    if (synthesized === undefined || standalone === undefined) throw new Error('Both facts must be committed')
    expect((await engine.facts.getFactHistory(tenant, synthesized))[0]?.sourceRefs.every(ref => ref.requiredForDerivation)).toBe(true)
    if (mode === 'deletion') {
      const receipt = await engine.deletion.executeDeletion(tenant, {
        authorizedRequestId: 'delete-first-fragment', targets: [{ scopeId: NS, targetType: 'observation', targetId: first }],
      })
      expect(receipt.purgedCounts['facts']).toBe(1)
      expect(receipt.revalidatedFactIds).toEqual([])
    } else {
      const replay = await engine.deletion.replayExternalTombstones(tenant, [{
        tenantId: tenant.tenantId, tombstoneId: 'external-fragment-tombstone', scopeId: NS, targetType: 'observation',
        targetId: first, targetRevision: null, deletionEpoch: scope.deletionEpoch + 1,
        authorizedRequestId: 'restore-deleted-first-fragment', reason: 'Replay the source tombstone from a later backup', deletedAt: AT,
      }])
      expect(replay.purgedCounts['facts']).toBe(1)
      expect(replay.revalidatedFactIds).toEqual([])
    }
    const after = await engine.facts.listActiveFactsBySubject(tenant, { namespaces: [NS], subjectIds: ['account owner'] })
    expect(after.map(row => row.factId)).toEqual([standalone])
  })
})
