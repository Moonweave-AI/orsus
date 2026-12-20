/**
 * Real PostgreSQL 17 Migration `005` (`v4_temporal_memscenes_and_shield`) integration tests:
 * verifies forward-only migration `005` indexes & constraints on live ParadeDB PG17,
 * `searchMemCellsByTimeRange` + `searchFactsByTimeRange`, `getAdjacentMemCells`,
 * `listActiveFactsBySubject` (>100 facts), `markMemCellsSupersededByFact`,
 * all 5 `PgMentalModelKind`s (`profile|entity|topic|timeline|environment`) with centroid/cluster_count
 * roundtrip, `'neutral'` polarity & `'tool_output'` source_kind roundtrip, PG RLS isolation,
 * and `D_closure` purging all 5 kinds.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  sha256Hex,
  type PgMemoryEngine,
  type PgMentalModelKind,
} from '../src/index.ts'
import { createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

describe('Real PostgreSQL 17 Migration 005: v4 Temporal Index, Adjacent MemCells, Subject Lookup & Shield', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  }, 60_000)

  afterAll(async () => {
    await engine.close()
  }, 30_000)

  it('applies migration 005 with temporal/subject indexes, expanded CHECK constraints, and NOBYPASSRLS intact', async () => {
    const health = await engine.healthReady()
    expect(health.ready).toBe(true)
    expect(health.schemaMigrations).toEqual([
      '001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017', '018', '019', '020',
      '021', '022', '023', '024', '025', '026', '027', '028', '029', '030', '031', '032', '033', '034', '035', '036', '037', '038',
    ])

    const idxRes = await engine.conn.withMigratorClient(async (client) => {
      return client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = 'memory'
           AND indexname IN ('fact_versions_temporal_idx', 'fact_versions_subject_lower_idx', 'memcells_temporal_idx')`,
      )
    })
    expect(idxRes.rows.map(r => r.indexname).sort()).toEqual([
      'fact_versions_subject_lower_idx',
      'fact_versions_temporal_idx',
      'memcells_temporal_idx',
    ])
  })

  it('enforces searchByTimeRange & getAdjacentMemCells overlap, PG RLS isolation, and tombstone exclusion', async () => {
    const tenant = createTestTenant('v4_temp')
    const otherTenant = createTestTenant('v4_temp_other')
    const ns = 'project:v4_temp'
    const otherNs = 'project:v4_temp_secret'

    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: otherNs, namespaceKind: 'project' })
    await engine.scopes.ensureScope(otherTenant, { scopeId: ns, namespaceKind: 'project' })

    const entries = [
      { id: `mc0_${tenant.tenantId}`, seq: 1, start: '2026-05-10T08:00:00.000Z', end: '2026-05-10T08:10:00.000Z', text: 'Baked sourdough May 10' },
      { id: `mc1_${tenant.tenantId}`, seq: 2, start: '2026-05-15T09:00:00.000Z', end: '2026-05-15T09:10:00.000Z', text: 'Got $5 coupon May 15' },
      { id: `mc2_${tenant.tenantId}`, seq: 3, start: '2026-05-15T09:15:00.000Z', end: '2026-05-15T09:20:00.000Z', text: 'Redeemed at Target May 15' },
      { id: `mc3_${tenant.tenantId}`, seq: 4, start: '2026-05-17T22:30:00.000Z', end: '2026-05-17T22:45:00.000Z', text: 'Slept at 10:30 PM May 17' },
      { id: `mc4_${tenant.tenantId}`, seq: 5, start: '2026-05-18T11:00:00.000Z', end: '2026-05-18T11:30:00.000Z', text: 'Doctor visit May 18' },
    ]

    const obsIds: string[] = []
    for (const item of entries) {
      const obs = await engine.observations.ingest(tenant, {
        namespace: ns,
        ownerId: 'u_v4',
        sessionId: 'sess_v4_main',
        sourceId: 'cli',
        sourceEventId: `ev_${item.id}`,
        speakerId: 'u_v4',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: item.text,
        eventTime: item.start,
        receivedAt: item.end,
        enqueueSegmentation: false,
      })
      obsIds.push(obs.observation.observationId)
      await engine.v3.commitMemCell(tenant, {
        memcellId: item.id,
        namespace: ns,
        sessionId: 'sess_v4_main',
        seqStart: item.seq,
        seqEnd: item.seq,
        observationIds: [obs.observation.observationId],
        sourceEventIds: [`ev_${item.id}`],
        timeStart: item.start,
        timeEnd: item.end,
        text: item.text,
        contentHash: sha256Hex(item.id),
        retentionStatus: 'active',
        embeddingSpaceId: `space_${tenant.tenantId}`,
        createdAt: item.end,
      })
    }

    // Decoys: different namespace, different tenant, and different session in the same time/sequence window.
    await engine.v3.commitMemCell(tenant, {
      memcellId: `mc_decoy_ns_${tenant.tenantId}`,
      namespace: otherNs,
      sessionId: 'sess_v4_main',
      seqStart: 3,
      seqEnd: 3,
      observationIds: [],
      sourceEventIds: [],
      timeStart: '2026-05-17T22:35:00.000Z',
      timeEnd: '2026-05-17T22:40:00.000Z',
      text: 'Secret other namespace',
      contentHash: sha256Hex(`ns_${tenant.tenantId}`),
      retentionStatus: 'active',
      embeddingSpaceId: `space_${tenant.tenantId}`,
      createdAt: '2026-05-17T22:40:00.000Z',
    })
    await engine.v3.commitMemCell(otherTenant, {
      memcellId: `mc_decoy_t_${otherTenant.tenantId}`,
      namespace: ns,
      sessionId: 'sess_v4_main',
      seqStart: 3,
      seqEnd: 3,
      observationIds: [],
      sourceEventIds: [],
      timeStart: '2026-05-17T22:35:00.000Z',
      timeEnd: '2026-05-17T22:40:00.000Z',
      text: 'Secret other tenant',
      contentHash: sha256Hex(`t_${otherTenant.tenantId}`),
      retentionStatus: 'active',
      embeddingSpaceId: `space_${otherTenant.tenantId}`,
      createdAt: '2026-05-17T22:40:00.000Z',
    })
    await engine.v3.commitMemCell(tenant, {
      memcellId: `mc_decoy_sess_${tenant.tenantId}`,
      namespace: ns,
      sessionId: 'sess_v4_other',
      seqStart: 3,
      seqEnd: 3,
      observationIds: [],
      sourceEventIds: [],
      timeStart: '2026-05-15T09:16:00.000Z',
      timeEnd: '2026-05-15T09:18:00.000Z',
      text: 'Other session decoy',
      contentHash: sha256Hex(`sess_${tenant.tenantId}`),
      retentionStatus: 'active',
      embeddingSpaceId: `space_${tenant.tenantId}`,
      createdAt: '2026-05-15T09:18:00.000Z',
    })

    const scopeState = await engine.scopes.getScope(tenant, ns)
    if (!scopeState) throw new Error('Expected scopeState')
    const may17Obs = obsIds[3]
    if (!may17Obs) throw new Error('Expected obsIds[3]')
    await engine.facts.commitConsolidation(tenant, {
      actorId: 'u_v4',
      expectedScopeEpochs: { [ns]: scopeState.deletionEpoch },
      requiredSources: [{ objectType: 'observation', objectId: may17Obs }],
      actions: [
        {
          kind: 'new',
          namespace: ns,
          cardinality: 'single',
          subjectId: 'user',
          predicate: 'bedtime',
          value: '22:30',
          polarity: 'neutral',
          epistemicKind: 'reported_fact',
          statement: 'User went to sleep at 10:30 PM on May 17.',
          validFrom: '2026-05-17T22:30:00.000Z',
          validTo: null,
          recordedAt: '2026-05-17T22:45:00.000Z',
          sourceRefs: [{ observationId: may17Obs, start: 0, end: 10 }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: may17Obs,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: may17Obs,
              evidenceFamilyId: 'pg_may17',
            },
          ],
          sourceMemcellId: entries[3]?.id ?? null,
          memoryKind: 'fact',
        },
      ],
    })

    // 1. Temporal range search for May 17 returns ONLY mc3 + bedtime fact (strict RLS & scope isolation).
    const mcMay17 = await engine.v3.searchMemCellsByTimeRange(tenant, {
      scopeIds: [ns],
      startUtc: '2026-05-17T00:00:00.000Z',
      endUtc: '2026-05-17T23:59:59.000Z',
      limit: 20,
    })
    expect(mcMay17.map(m => m.memcellId)).toEqual([entries[3]?.id])

    const factsMay17 = await engine.facts.searchFactsByTimeRange(tenant, {
      namespaces: [ns],
      startUtc: '2026-05-17T00:00:00.000Z',
      endUtc: '2026-05-17T23:59:59.000Z',
      activeOnly: true,
      limit: 20,
    })
    expect(factsMay17).toHaveLength(1)
    expect(factsMay17[0]?.polarity).toBe('neutral')
    expect(factsMay17[0]?.sourceMemcellId).toBe(entries[3]?.id)

    // 2. Adjacent MemCells around mc1 (seq 2..2, radius 1) returns [mc0, mc2] ONLY (never decoy_sess/ns/tenant).
    const adj = await engine.v3.getAdjacentMemCells(tenant, {
      namespace: ns,
      sessionId: 'sess_v4_main',
      anchorSeqStart: 2,
      anchorSeqEnd: 2,
      radius: 1,
    })
    expect(adj.map(m => m.memcellId)).toEqual([entries[0]?.id, entries[2]?.id])

    // 3. Delete obs2 and obs3 via D_closure -> MUST vanish from BOTH searchByTimeRange AND getAdjacentMemCells!
    const selectedCell = entries[3]
    const survivingCell = entries[0]
    if (selectedCell === undefined || survivingCell === undefined) throw new Error('Expected evidence cells')
    const readRequest = {
      scopeSet: [ns, otherNs],
      rawQuery: 'fixture',
      parsedPlan: {},
      policyVersion: 'test',
      budget: {},
      candidates: [],
      derivedObjects: [
        { key: 'selected', objectType: 'memcell' as const, objectId: selectedCell.id, scopeId: ns },
        { key: 'unhinted', objectType: 'memcell' as const, objectId: survivingCell.id },
        { key: 'wrong_scope', objectType: 'memcell' as const, objectId: selectedCell.id, scopeId: otherNs },
        { key: 'other_tenant', objectType: 'memcell' as const, objectId: `mc_decoy_t_${otherTenant.tenantId}` },
      ],
    }
    const before = await engine.readGate.linearizeRead(tenant, { ...readRequest, queryId: 'before_barrier' })
    expect(before.derivedObjects).toEqual({ liveKeys: ['selected', 'unhinted'], rejectedKeys: ['wrong_scope', 'other_tenant'] })

    const obs2 = obsIds[2]
    if (!obs2) throw new Error('Expected obsIds[2]')
    const deletion = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: `req_v4_temp_del_${tenant.tenantId}`,
      stopAfterTombstonePhase: true,
      targets: [
        { scopeId: ns, targetType: 'observation', targetId: obs2 },
        { scopeId: ns, targetType: 'observation', targetId: may17Obs },
      ],
    })
    const during = await engine.readGate.linearizeRead(tenant, { ...readRequest, queryId: 'active_barrier' })
    expect(during.derivedObjects?.liveKeys).toEqual([])
    await engine.deletion.finalizeDeletionClosure(tenant, deletion.receiptId)
    const after = await engine.readGate.linearizeRead(tenant, { ...readRequest, queryId: 'after_barrier' })
    expect(after.derivedObjects).toEqual({ liveKeys: ['unhinted'], rejectedKeys: ['selected', 'wrong_scope', 'other_tenant'] })

    expect(
      await engine.v3.searchMemCellsByTimeRange(tenant, {
        scopeIds: [ns],
        startUtc: '2026-05-17T00:00:00.000Z',
        endUtc: '2026-05-17T23:59:59.000Z',
      }),
    ).toHaveLength(0)
    expect(
      await engine.facts.searchFactsByTimeRange(tenant, {
        namespaces: [ns],
        startUtc: '2026-05-17T00:00:00.000Z',
        endUtc: '2026-05-17T23:59:59.000Z',
        activeOnly: true,
      }),
    ).toHaveLength(0)

    const postDelAdj = await engine.v3.getAdjacentMemCells(tenant, {
      namespace: ns,
      sessionId: 'sess_v4_main',
      anchorSeqStart: 2,
      anchorSeqEnd: 2,
      radius: 1,
    })
    expect(postDelAdj.map(m => m.memcellId)).toEqual([entries[0]?.id, entries[4]?.id])
  }, 30_000)

  it('lists >100 active facts by normalized subject, marks superseded MemCells idempotently, and supports all 5 MentalModelKinds + centroid + D_closure', async () => {
    const tenant = createTestTenant('v4_subj')
    const otherTenant = createTestTenant('v4_subj_other')
    const ns = 'project:v4_subj'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    await engine.scopes.ensureScope(otherTenant, { scopeId: ns, namespaceKind: 'project' })

    const toolObs = await engine.observations.ingest(tenant, {
      namespace: ns,
      ownerId: 'u_subj',
      sessionId: 'sess_subj',
      sourceId: 'browser',
      sourceEventId: 'tool_ev_1',
      speakerId: 'tool_browser',
      speakerRole: 'tool',
      sourceKind: 'tool_output',
      content: 'Admin Portal button "Login as Customer" verified.',
      enqueueSegmentation: false,
    })
    expect(toolObs.observation.sourceKind).toBe('tool_output')

    const mcId = `mc_shield_${tenant.tenantId}`
    await engine.v3.commitMemCell(tenant, {
      memcellId: mcId,
      namespace: ns,
      sessionId: 'sess_subj',
      seqStart: 1,
      seqEnd: 1,
      observationIds: [toolObs.observation.observationId],
      sourceEventIds: ['tool_ev_1'],
      timeStart: '2026-05-10T00:00:00.000Z',
      timeEnd: '2026-05-10T00:05:00.000Z',
      text: 'Alice prefers dark roast coffee.',
      contentHash: sha256Hex(mcId),
      retentionStatus: 'active',
      embeddingSpaceId: `space_${tenant.tenantId}`,
      createdAt: '2026-05-10T00:05:00.000Z',
    })

    const scopeState = await engine.scopes.getScope(tenant, ns)
    if (!scopeState) throw new Error('Expected scopeState')
    const actions = Array.from({ length: 110 }, (_, i) => ({
      kind: 'new' as const,
      namespace: ns,
      cardinality: 'single' as const,
      subjectId: i % 2 === 0 ? 'Alice' : '  alice ',
      predicate: `slot_${String(i + 1).padStart(3, '0')}`,
      value: `val_${String(i + 1)}`,
      polarity: i % 3 === 0 ? ('negative' as const) : i % 3 === 1 ? ('neutral' as const) : ('positive' as const),
      epistemicKind: 'reported_fact' as const,
      statement: `PG Alice fact #${String(i + 1)}.`,
      validFrom: i === 108 ? '2026-02-02T00:00:00.000Z' : `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
      validTo: null,
      recordedAt: '2026-02-01T00:00:00.000Z',
      sourceRefs: [{ observationId: toolObs.observation.observationId, start: 0, end: 10 }],
      evidenceLinks: [
        {
          parentType: 'observation' as const,
          parentId: toolObs.observation.observationId,
          parentRevision: 1,
          relation: 'supports' as const,
          originalSourceId: toolObs.observation.observationId,
          evidenceFamilyId: `pg_s_fam_${String(i + 1)}`,
        },
      ],
      sourceMemcellId: mcId,
      memoryKind: 'preference' as const,
    }))
    const commitRes = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u_subj',
      expectedScopeEpochs: { [ns]: scopeState.deletionEpoch },
      requiredSources: [{ objectType: 'observation', objectId: toolObs.observation.observationId }],
      actions,
    })
    expect(commitRes.results).toHaveLength(110)

    // Query >100 active facts by normalized subject (zero 60-fact cap + RLS isolation).
    const aliceFacts = await engine.facts.listActiveFactsBySubject(tenant, {
      namespaces: [ns],
      subjectIds: ['  ALICE '],
    })
    expect(aliceFacts).toHaveLength(110)
    const exactCurrentQuery = {
      namespaces: [ns],
      subjectIds: ['Alice'],
      matchExact: true,
      readAt: '2026-02-01T00:00:00.000Z',
    }
    const currentAliceFacts = await engine.facts.listActiveFactsBySubject(tenant, exactCurrentQuery)
    expect(currentAliceFacts).toHaveLength(54)
    expect(currentAliceFacts.every(fact => fact.subjectId === 'Alice')).toBe(true)
    expect(await engine.facts.listActiveFactsBySubject(tenant, { ...exactCurrentQuery, subjectIds: ['ALICE'] })).toHaveLength(0)
    expect(await engine.facts.listActiveFactsBySubject(tenant, { ...exactCurrentQuery, readAt: '2026-01-31T23:59:59.000Z' }))
      .toHaveLength(0)
    expect(
      await engine.facts.listActiveFactsBySubject(otherTenant, {
        namespaces: [ns],
        subjectIds: ['alice'],
      }),
    ).toHaveLength(0)

    const firstFactId = commitRes.results[0]?.factId
    if (!firstFactId) throw new Error('Expected firstFactId')

    // Mark MemCell superseded idempotently and verify roundtrip via getMemCellsByIds.
    expect(
      await engine.v3.markMemCellsSupersededByFact(tenant, {
        namespace: ns,
        memcellIds: [mcId],
        supersededFactId: firstFactId,
      }),
    ).toBe(1)
    expect(
      await engine.v3.markMemCellsSupersededByFact(tenant, {
        namespace: ns,
        memcellIds: [mcId],
        supersededFactId: firstFactId,
      }),
    ).toBe(0)

    const loadedMc = await engine.v3.getMemCellsByIds(tenant, [ns], [mcId])
    expect(loadedMc[0]?.supersededFactIds).toEqual([firstFactId])

    // Upsert all 5 MentalModelKinds + centroidVector + clusterCount.
    const kinds: readonly { kind: PgMentalModelKind; key: string; centroid?: readonly number[]; clusterCount?: number }[] = [
      { kind: 'profile', key: 'scope_profile' },
      { kind: 'entity', key: 'entity:alice' },
      { kind: 'topic', key: 'topic:coffee', centroid: [0.6, 0.8, 0, 0], clusterCount: 3 },
      { kind: 'timeline', key: 'scope_timeline' },
      { kind: 'timeline', key: 'obslog:2026-05-10:sess_subj:1' },
      { kind: 'environment', key: 'env:admin-portal' },
    ]
    for (const [index, spec] of kinds.entries()) {
      const saved = await engine.v3.upsertMentalModel(tenant, {
        modelId: `mm_${index}_${tenant.tenantId}`,
        namespace: ns,
        modelKey: spec.key,
        modelKind: spec.kind,
        title: `PG ${spec.kind}`,
        content: `PG grounded ${spec.kind} page`,
        sourceFactIds: spec.key.startsWith('obslog:') ? [] : [firstFactId],
        sourceMemcellIds: spec.key.startsWith('obslog:') ? [] : [mcId],
        sourceObservationIds: [toolObs.observation.observationId],
        version: 1,
        dirty: false,
        contentHash: sha256Hex(`pg:${spec.key}:${tenant.tenantId}`),
        embeddingSpaceId: `space_${tenant.tenantId}`,
        embeddingVector: [0.6, 0.8, 0, 0],
        ...(spec.centroid === undefined ? {} : { centroidVector: spec.centroid }),
        ...(spec.clusterCount === undefined ? {} : { clusterCount: spec.clusterCount }),
        updatedAt: '2026-05-15T00:00:00.000Z',
      })
      expect(saved.modelKind).toBe(spec.kind)
    }

    const topicModels = await engine.v3.listMentalModels(tenant, { scopeIds: [ns], modelKind: 'topic' })
    expect(topicModels).toHaveLength(1)
    expect(topicModels[0]?.centroidVector).toEqual([0.6, 0.8, 0, 0])
    expect(topicModels[0]?.clusterCount).toBe(3)

    const timelineModels = await engine.v3.listMentalModels(tenant, { scopeIds: [ns], modelKind: 'timeline' })
    expect(timelineModels.map(m => m.modelKey).sort()).toEqual(['obslog:2026-05-10:sess_subj:1', 'scope_timeline'])

    const envModels = await engine.v3.listMentalModels(tenant, { scopeIds: [ns], modelKind: 'environment' })
    expect(envModels.map(m => m.modelKey)).toEqual(['env:admin-portal'])

    // D_closure on toolObs MUST purge ALL 5 MentalModelKinds!
    const receipt = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: `req_v4_5kinds_del_${tenant.tenantId}`,
      targets: [{ scopeId: ns, targetType: 'observation', targetId: toolObs.observation.observationId }],
    })
    expect(receipt.purgedCounts.mentalModels).toBe(kinds.length)
    expect(receipt.purgedCounts.mentalModelEmbeddings).toBe(kinds.length)
    expect(await engine.v3.listMentalModels(tenant, { scopeIds: [ns] })).toHaveLength(0)
    await engine.conn.withTenantTransaction(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT title, content, search_text, search_text_code, centroid_vector, cluster_count
         FROM memory.mental_models WHERE tenant_id = $1 AND namespace = $2`,
        [tenant.tenantId, ns],
      )
      expect(rows).toHaveLength(kinds.length)
      for (const row of rows) {
        expect(row).toEqual({
          title: '[PURGED]', content: '', search_text: '', search_text_code: '', centroid_vector: null, cluster_count: 1,
        })
      }
    })
  }, 30_000)

  it('hydrates embeddingVector from memcell_embeddings on getMemCellsByIds, searchMemCellsByTimeRange, and getAdjacentMemCells', async () => {
    const tenant = createTestTenant('v4_hyd')
    const ns = 'project:v4_hyd'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })

    const vec0 = [0.6, 0.8, 0, 0]
    const vec1 = [0, 0, 0.6, 0.8]
    const mc0 = `mc_hyd0_${tenant.tenantId}`
    const mc1 = `mc_hyd1_${tenant.tenantId}`
    const spaceId = `space_hyd_${tenant.tenantId}`

    await engine.v3.commitMemCell(tenant, {
      memcellId: mc0,
      namespace: ns,
      sessionId: 'sess_hyd',
      seqStart: 1,
      seqEnd: 1,
      observationIds: [],
      sourceEventIds: [],
      timeStart: '2026-05-12T10:00:00.000Z',
      timeEnd: '2026-05-12T10:05:00.000Z',
      text: 'Hydrated inline embedding MemCell',
      contentHash: sha256Hex(mc0),
      retentionStatus: 'active',
      embeddingSpaceId: spaceId,
      embeddingVector: vec0,
      createdAt: '2026-05-12T10:05:00.000Z',
    })
    await engine.v3.commitMemCell(tenant, {
      memcellId: mc1,
      namespace: ns,
      sessionId: 'sess_hyd',
      seqStart: 2,
      seqEnd: 2,
      observationIds: [],
      sourceEventIds: [],
      timeStart: '2026-05-12T11:00:00.000Z',
      timeEnd: '2026-05-12T11:05:00.000Z',
      text: 'Hydrated post-commit embedding MemCell',
      contentHash: sha256Hex(mc1),
      retentionStatus: 'active',
      embeddingSpaceId: '',
      createdAt: '2026-05-12T11:05:00.000Z',
    })
    await engine.v3.upsertMemCellEmbeddings(tenant, {
      namespace: ns,
      embeddingSpaceId: spaceId,
      modelFingerprint: 'fp_pg_hyd',
      embeddings: [{ memcellId: mc1, vector: vec1 }],
    })

    const byIds = await engine.v3.getMemCellsByIds(tenant, [ns], [mc0, mc1])
    expect(byIds).toHaveLength(2)
    expect(byIds[0]?.embeddingVector?.length).toBe(4)
    expect(byIds[0]?.embeddingVector?.[0]).toBeCloseTo(0.6, 5)
    expect(byIds[1]?.embeddingVector?.length).toBe(4)
    expect(byIds[1]?.embeddingVector?.[3]).toBeCloseTo(0.8, 5)

    const byRange = await engine.v3.searchMemCellsByTimeRange(tenant, {
      scopeIds: [ns],
      startUtc: '2026-05-12T00:00:00.000Z',
      endUtc: '2026-05-12T23:59:59.000Z',
    })
    expect(byRange.map(m => m.memcellId)).toEqual([mc0, mc1])
    expect(byRange[0]?.embeddingVector?.[1]).toBeCloseTo(0.8, 5)
    expect(byRange[1]?.embeddingVector?.[2]).toBeCloseTo(0.6, 5)

    const adj = await engine.v3.getAdjacentMemCells(tenant, {
      namespace: ns,
      sessionId: 'sess_hyd',
      anchorSeqStart: 1,
      anchorSeqEnd: 1,
      radius: 1,
    })
    expect(adj.map(m => m.memcellId)).toEqual([mc1])
    expect(adj[0]?.embeddingVector?.[3]).toBeCloseTo(0.8, 5)
  }, 30_000)
})
