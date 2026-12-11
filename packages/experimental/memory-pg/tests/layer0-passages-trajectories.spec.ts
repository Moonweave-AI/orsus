/**
 * Real PostgreSQL 17 + pgvector + ParadeDB BM25 integration tests for migration `003`
 * (Layer 0 raw passages, strictly scoped neighbor windows, space-isolated passage embeddings,
 * structured trajectories, fail-closed RLS, `D_closure`, and `backup.sh` + `restore_with_tombstones.sh`).
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ConflictError,
  createPgMemoryEngine,
  resolvePassageRepositoryConfig,
  sha256Hex,
  type PgMemoryEngine,
  type TenantContext,
} from '../src/index.ts'
import {
  createMigratedTestEngine,
  createTestTenant,
  getTestPgConfig,
  makeUnitBasisVector,
} from './helpers/pg-test-env.ts'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const INFRA_DIR = resolve(HERE, '../../../../memory-system/infra')
const FUTURE_CUTOFF = '2026-12-31T23:59:59.000Z'

describe('Real PostgreSQL 17 Migration 003: Layer 0 Passages & Trajectories', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })

  afterAll(async () => {
    await engine.close()
  })

  it('validates resolvePassageRepositoryConfig bounds and confirms migration 003 tables + RLS', async () => {
    const spec = resolvePassageRepositoryConfig({ bm25OverfetchFloor: 32, defaultHnswEfSearch: 48 })
    expect(spec.bm25OverfetchFloor).toBe(32)
    expect(spec.defaultHnswEfSearch).toBe(48)
    expect(() => resolvePassageRepositoryConfig({ minVectorL2Norm: 0 })).toThrow()
    expect(() => resolvePassageRepositoryConfig({ bm25OverfetchMultiplier: 0 })).toThrow()

    const tables = await engine.conn.queryUnbound<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity
         FROM pg_tables
        WHERE schemaname = 'memory'
          AND tablename IN ('raw_passages', 'passage_embeddings', 'trajectories', 'layer0_tombstones')
        ORDER BY tablename`,
    )
    expect(tables.rows).toEqual([
      { tablename: 'layer0_tombstones', rowsecurity: true },
      { tablename: 'passage_embeddings', rowsecurity: true },
      { tablename: 'raw_passages', rowsecurity: true },
      { tablename: 'trajectories', rowsecurity: true },
    ])
  })

  it('commits multilingual (zh/en/ja/code) passages idempotently, rejects 409 conflicts, and enforces ParadeDB BM25 + pgvector space isolation', async () => {
    const tenant = createTestTenant('l0_ml')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:polyglot', namespaceKind: 'project' })

    // Register two SAME-dimension (1024) spaces to verify strict space isolation.
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'l0-space-alpha-1024',
      modelId: 'qwen3-embed-alpha',
      modelRevision: 'pinned_alpha_rev',
      tokenizerRevision: 'pinned_alpha_tok',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'memory-query-v2',
      documentTemplateVersion: 'memory-doc-v2',
      maxInputTokens: 2048,
    })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'l0-space-beta-1024',
      modelId: 'bge-embed-beta',
      modelRevision: 'pinned_beta_rev',
      tokenizerRevision: 'pinned_beta_tok',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'cls',
      queryTemplateVersion: 'bge-query-v2',
      documentTemplateVersion: 'bge-doc-v2',
      maxInputTokens: 8192,
    })

    const uniqueSuffix = tenant.tenantId.slice(-8)
    const samples = [
      {
        id: 'zh',
        text: `我们在杭州西湖区部署了分布式记忆引擎 ${uniqueSuffix}_zh`,
        query: '分布式记忆引擎',
      },
      {
        id: 'en',
        text: `Telemetry rotates cryptographic certificates every quarter ${uniqueSuffix}_en`,
        query: 'cryptographic certificates',
      },
      {
        id: 'ja',
        text: `大阪リージョンの障害復旧手順書を改訂しました ${uniqueSuffix}_ja`,
        query: '障害復旧手順書',
      },
      {
        id: 'code',
        text: `Handle ERR_PASSAGE_CONFLICT_${uniqueSuffix} inside fetchPassageNeighborWindow`,
        query: `ERR_PASSAGE_CONFLICT_${uniqueSuffix}`,
      },
    ]

    const committed: { observationId: string; passageId: string; text: string }[] = []
    for (const [idx, sample] of samples.entries()) {
      const obs = await engine.observations.ingest(tenant, {
        namespace: 'project:polyglot',
        ownerId: 'u_ml',
        sessionId: 'sess_ml',
        sourceId: 'cli',
        sourceEventId: `ml_${sample.id}`,
        speakerId: 'u_ml',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: sample.text,
        enqueueSegmentation: false,
      })
      const passageId = `psg_${tenant.tenantId}_${sample.id}`
      const res = await engine.passages.commitRawPassages(tenant, {
        namespace: 'project:polyglot',
        observationId: obs.observation.observationId,
        passages: [
          {
            passageId,
            sessionId: 'sess_ml',
            sequence: obs.observation.seq,
            passageOrdinal: 0,
            startCodePoint: 0,
            endCodePoint: Array.from(sample.text).length,
            charStart: 0,
            charEnd: sample.text.length,
            speakerId: 'u_ml',
            speakerRole: 'user',
            sourceKind: 'direct_statement',
            epistemicRole: 'user_stated',
            eventTime: '2026-08-01T10:00:00.000Z',
            recordedAt: `2026-08-01T10:0${String(idx)}:00.000Z`,
            resolvedTimeAnchors: [{ raw_phrase: 'today', resolved_iso: '2026-08-01', precision: 'day' }],
            text: sample.text,
            indexedText: sample.text,
            contentHash: sha256Hex(sample.text),
            retentionStatus: 'active',
            embeddingSpaceId: 'l0-space-alpha-1024',
            embeddingModelFingerprint: 'alpha-fp',
            createdAt: `2026-08-01T10:0${String(idx)}:00.000Z`,
          },
        ],
      })
      expect(res.insertedCount).toBe(1)
      expect(res.dedupCount).toBe(0)
      committed.push({ observationId: obs.observation.observationId, passageId, text: sample.text })
    }

    // Idempotent duplicate commit -> dedupCount = 1.
    const first = committed[0]
    const second = committed[1]
    if (!first || !second) {
      throw new Error('Expected committed passages')
    }
    const replay = await engine.passages.commitRawPassages(tenant, {
      namespace: 'project:polyglot',
      observationId: first.observationId,
      passages: [
        {
          passageId: 'psg_duplicate_ignored',
          sessionId: 'sess_ml',
          sequence: 0,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: Array.from(first.text).length,
          charStart: 0,
          charEnd: first.text.length,
          speakerId: 'u_ml',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: '2026-08-01T10:00:00.000Z',
          recordedAt: '2026-08-01T10:00:00.000Z',
          resolvedTimeAnchors: [],
          text: first.text,
          indexedText: first.text,
          contentHash: sha256Hex(first.text),
          retentionStatus: 'active',
          embeddingSpaceId: 'l0-space-alpha-1024',
          createdAt: '2026-08-01T10:00:00.000Z',
        },
      ],
    })
    expect(replay.insertedCount).toBe(0)
    expect(replay.dedupCount).toBe(1)

    // Conflicting contentHash on same (observationId, passageOrdinal) -> ConflictError (409).
    await expect(
      engine.passages.commitRawPassages(tenant, {
        namespace: 'project:polyglot',
        observationId: first.observationId,
        passages: [
          {
            passageId: 'psg_conflict',
            sessionId: 'sess_ml',
            sequence: 0,
            passageOrdinal: 0,
            startCodePoint: 0,
            endCodePoint: 10,
            charStart: 0,
            charEnd: 10,
            speakerId: 'u_ml',
            speakerRole: 'user',
            sourceKind: 'direct_statement',
            epistemicRole: 'user_stated',
            eventTime: null,
            recordedAt: '2026-08-01T10:00:00.000Z',
            resolvedTimeAnchors: [],
            text: 'Mutated conflicting passage',
            indexedText: 'Mutated conflicting passage',
            contentHash: sha256Hex('Mutated conflicting passage'),
            retentionStatus: 'active',
            embeddingSpaceId: 'l0-space-alpha-1024',
            createdAt: '2026-08-01T10:00:00.000Z',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictError)

    // Verify ParadeDB BM25 returns top hit for zh, en, ja, and code identifier queries.
    for (const [idx, sample] of samples.entries()) {
      const hits = await engine.passages.searchPassagesBm25(tenant, {
        scopeIds: ['project:polyglot'],
        query: sample.query,
        topK: 5,
      })
      expect(hits.length).toBeGreaterThanOrEqual(1)
      expect(hits[0]?.passage.passageId).toBe(committed[idx]?.passageId)
      expect(hits[0]?.score).toBeGreaterThan(0)
    }

    // Unbound call to memory.search_passages_bm25 MUST fail closed (0 rows).
    const unbound = await engine.conn.queryUnbound(
      "SELECT * FROM memory.search_passages_bm25('cryptographic', '', ARRAY['project:polyglot'], NULL, NULL, 5)",
    )
    expect(unbound.rows).toHaveLength(0)

    // Verify strict pgvector passage embedding space isolation across same-dim spaces.
    const basisVec = makeUnitBasisVector(1024, 17)
    await engine.passages.upsertPassageEmbeddings(tenant, {
      namespace: 'project:polyglot',
      embeddingSpaceId: 'l0-space-alpha-1024',
      modelFingerprint: 'alpha-fp',
      embeddings: [{ passageId: first.passageId, vector: basisVec }],
    })
    await engine.passages.upsertPassageEmbeddings(tenant, {
      namespace: 'project:polyglot',
      embeddingSpaceId: 'l0-space-beta-1024',
      modelFingerprint: 'beta-fp',
      embeddings: [{ passageId: second.passageId, vector: basisVec }],
    })

    const alphaDense = await engine.passages.searchPassagesDense(tenant, {
      scopeIds: ['project:polyglot'],
      embeddingSpaceId: 'l0-space-alpha-1024',
      queryVector: basisVec,
      topK: 5,
    })
    expect(alphaDense.map(h => h.passage.passageId)).toEqual([first.passageId])

    const betaDense = await engine.passages.searchPassagesDense(tenant, {
      scopeIds: ['project:polyglot'],
      embeddingSpaceId: 'l0-space-beta-1024',
      queryVector: basisVec,
      topK: 5,
    })
    expect(betaDense.map(h => h.passage.passageId)).toEqual([second.passageId])
  })

  it('enforces strict tenant RLS + namespace isolation + tombstone exclusion on neighbor windows', async () => {
    const tenantA = createTestTenant('l0_win_a')
    const tenantB = createTestTenant('l0_win_b')
    await engine.scopes.ensureScope(tenantA, { scopeId: 'project:open', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenantA, { scopeId: 'project:secret', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenantB, { scopeId: 'project:open', namespaceKind: 'project' })

    const openObsIds: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const obs = await engine.observations.ingest(tenantA, {
        namespace: 'project:open',
        ownerId: 'u1',
        sessionId: 'sess_win',
        sourceId: 'cli',
        sourceEventId: `open_${String(i)}`,
        speakerId: 'u1',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: `Open message ${String(i)}`,
        enqueueSegmentation: false,
      })
      openObsIds.push(obs.observation.observationId)
      await engine.passages.commitRawPassages(tenantA, {
        namespace: 'project:open',
        observationId: obs.observation.observationId,
        passages: [
          {
            passageId: `psg_open_${tenantA.tenantId}_${String(i)}_0`,
            sessionId: 'sess_win',
            sequence: obs.observation.seq,
            passageOrdinal: 0,
            startCodePoint: 0,
            endCodePoint: 15,
            charStart: 0,
            charEnd: 15,
            speakerId: 'u1',
            speakerRole: 'user',
            sourceKind: 'direct_statement',
            epistemicRole: 'user_stated',
            eventTime: null,
            recordedAt: `2026-08-01T14:0${String(i)}:00.000Z`,
            resolvedTimeAnchors: [],
            text: `Open message ${String(i)}`,
            indexedText: `Open message ${String(i)}`,
            contentHash: sha256Hex(`Open message ${String(i)}`),
            retentionStatus: 'active',
            embeddingSpaceId: 'space-default',
            createdAt: `2026-08-01T14:0${String(i)}:00.000Z`,
          },
        ],
      })
    }

    // Same session_id & sequence in project:secret (different namespace, same tenant)
    const secretObs = await engine.observations.ingest(tenantA, {
      namespace: 'project:secret',
      ownerId: 'u1',
      sessionId: 'sess_win',
      sourceId: 'cli',
      sourceEventId: 'secret_0',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'SECRET NAMESPACE LEAK BAIT',
      enqueueSegmentation: false,
    })
    await engine.passages.commitRawPassages(tenantA, {
      namespace: 'project:secret',
      observationId: secretObs.observation.observationId,
      passages: [
        {
          passageId: `psg_secret_${tenantA.tenantId}`,
          sessionId: 'sess_win',
          sequence: 2,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: 26,
          charStart: 0,
          charEnd: 26,
          speakerId: 'u1',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: null,
          recordedAt: '2026-08-01T14:01:00.000Z',
          resolvedTimeAnchors: [],
          text: 'SECRET NAMESPACE LEAK BAIT',
          indexedText: 'SECRET NAMESPACE LEAK BAIT',
          contentHash: sha256Hex('SECRET NAMESPACE LEAK BAIT'),
          retentionStatus: 'active',
          embeddingSpaceId: 'space-default',
          createdAt: '2026-08-01T14:01:00.000Z',
        },
      ],
    })

    // Same namespace & session_id & sequence in tenantB (different tenant)
    const tenantBObs = await engine.observations.ingest(tenantB, {
      namespace: 'project:open',
      ownerId: 'u2',
      sessionId: 'sess_win',
      sourceId: 'cli',
      sourceEventId: 'tb_0',
      speakerId: 'u2',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'TENANT B LEAK BAIT',
      enqueueSegmentation: false,
    })
    await engine.passages.commitRawPassages(tenantB, {
      namespace: 'project:open',
      observationId: tenantBObs.observation.observationId,
      passages: [
        {
          passageId: `psg_tb_${tenantB.tenantId}`,
          sessionId: 'sess_win',
          sequence: 2,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: 18,
          charStart: 0,
          charEnd: 18,
          speakerId: 'u2',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: null,
          recordedAt: '2026-08-01T14:01:00.000Z',
          resolvedTimeAnchors: [],
          text: 'TENANT B LEAK BAIT',
          indexedText: 'TENANT B LEAK BAIT',
          contentHash: sha256Hex('TENANT B LEAK BAIT'),
          retentionStatus: 'active',
          embeddingSpaceId: 'space-default',
          createdAt: '2026-08-01T14:01:00.000Z',
        },
      ],
    })

    // PG observations.seq starts at 1 -> ingested 4 observations have seq [1, 2, 3, 4].
    // Narrowed tenantA (only project:open) queries center=2, radius=1 -> sequences [1, 2, 3], zero leaks!
    const narrowedTenantA: TenantContext = {
      tenantId: tenantA.tenantId,
      scopeSet: ['project:open'],
    }
    const window = await engine.passages.fetchPassageNeighborWindow(narrowedTenantA, {
      namespace: 'project:open',
      sessionId: 'sess_win',
      centerSequence: 2,
      windowRadius: 1,
      recordedAt: FUTURE_CUTOFF,
      maxPassages: 10,
    })
    expect(window.map(p => p.sequence)).toEqual([1, 2, 3])
    for (const p of window) {
      expect(p.tenantId).toBe(tenantA.tenantId)
      expect(p.namespace).toBe('project:open')
    }

    // Attempt to query project:secret with narrowedTenantA -> 0 rows via RLS!
    const blockedWindow = await engine.passages.fetchPassageNeighborWindow(narrowedTenantA, {
      namespace: 'project:secret',
      sessionId: 'sess_win',
      centerSequence: 2,
      windowRadius: 1,
      recordedAt: FUTURE_CUTOFF,
      maxPassages: 10,
    })
    expect(blockedWindow).toHaveLength(0)

    // Delete observation at seq 2 (index 1) -> neighbor window MUST exclude seq 2 passage!
    const obsSeq2Id = openObsIds[1]
    if (!obsSeq2Id) {
      throw new Error('Expected open obs at index 1')
    }
    await engine.deletion.executeDeletion(tenantA, {
      authorizedRequestId: 'req_win_del_1',
      targets: [{ scopeId: 'project:open', targetType: 'observation', targetId: obsSeq2Id }],
    })
    const postDeleteWindow = await engine.passages.fetchPassageNeighborWindow(narrowedTenantA, {
      namespace: 'project:open',
      sessionId: 'sess_win',
      centerSequence: 2,
      windowRadius: 1,
      recordedAt: FUTURE_CUTOFF,
      maxPassages: 10,
    })
    expect(postDeleteWindow.map(p => p.sequence)).toEqual([1, 3])
  })

  it('honors historical simulated receivedAt on observations and returns Layer 0 BM25/dense/window hits under historical recorded_time_cutoff', async () => {
    const tenant = createTestTenant('l0_simclock')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:simclock', namespaceKind: 'project' })
    const embSpaceId = `l0-simclock-${tenant.tenantId}`
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: embSpaceId,
      modelId: 'qwen3-embed',
      modelRevision: 'pinned_sim_rev',
      tokenizerRevision: 'pinned_sim_tok',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'memory-query-v2',
      documentTemplateVersion: 'memory-doc-v2',
      maxInputTokens: 2048,
    })

    const historicalReceivedAt = '2023-05-08T10:00:00.000Z'
    const text = 'Simulated clock milestone archivalnoteqwxz recorded in May 2023.'
    const obs = await engine.observations.ingest(tenant, {
      namespace: 'project:simclock',
      ownerId: 'u_sim',
      sessionId: 'sess_sim',
      sourceId: 'eval',
      sourceEventId: 'sim_1',
      eventTime: historicalReceivedAt,
      receivedAt: historicalReceivedAt,
      speakerId: 'u_sim',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: text,
      enqueueSegmentation: false,
    })
    expect(obs.observation.receivedAt.toISOString()).toBe(historicalReceivedAt)

    const passageId = `psg_sim_${tenant.tenantId}`
    await engine.passages.commitRawPassages(tenant, {
      namespace: 'project:simclock',
      observationId: obs.observation.observationId,
      passages: [
        {
          passageId,
          sessionId: 'sess_sim',
          sequence: obs.observation.seq,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: Array.from(text).length,
          charStart: 0,
          charEnd: text.length,
          speakerId: 'u_sim',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: obs.observation.eventTime,
          recordedAt: obs.observation.receivedAt,
          resolvedTimeAnchors: [],
          text,
          indexedText: text,
          contentHash: sha256Hex(text),
          retentionStatus: 'active',
          embeddingSpaceId: embSpaceId,
          createdAt: obs.observation.receivedAt,
        },
      ],
    })
    const simVec = makeUnitBasisVector(1024, 5)
    await engine.passages.upsertPassageEmbeddings(tenant, {
      namespace: 'project:simclock',
      embeddingSpaceId: embSpaceId,
      modelFingerprint: 'sim-fp',
      embeddings: [{ passageId, vector: simVec }],
    })

    // Historical cutoff AFTER simulated receivedAt MUST return the passage on BM25, dense, and window!
    const bm25Hits = await engine.passages.searchPassagesBm25(tenant, {
      scopeIds: ['project:simclock'],
      query: 'archivalnoteqwxz',
      recordedAt: '2023-05-08T12:00:00.000Z',
      topK: 5,
    })
    expect(bm25Hits.map(h => h.passage.passageId)).toEqual([passageId])

    const denseHits = await engine.passages.searchPassagesDense(tenant, {
      scopeIds: ['project:simclock'],
      embeddingSpaceId: embSpaceId,
      queryVector: simVec,
      recordedAt: '2023-05-08T12:00:00.000Z',
      topK: 5,
    })
    expect(denseHits.map(h => h.passage.passageId)).toEqual([passageId])

    const windowHits = await engine.passages.fetchPassageNeighborWindow(tenant, {
      namespace: 'project:simclock',
      sessionId: 'sess_sim',
      centerSequence: obs.observation.seq,
      windowRadius: 1,
      recordedAt: '2023-05-08T12:00:00.000Z',
      maxPassages: 5,
    })
    expect(windowHits.map(p => p.passageId)).toEqual([passageId])

    // Cutoff BEFORE simulated receivedAt MUST exclude the passage (bitemporal as-of integrity).
    expect(
      await engine.passages.searchPassagesBm25(tenant, {
        scopeIds: ['project:simclock'],
        query: 'archivalnoteqwxz',
        recordedAt: '2023-05-08T09:00:00.000Z',
        topK: 5,
      }),
    ).toHaveLength(0)
  })

  it('purges Layer 0 passages, embeddings & trajectories via D_closure and blocks resurrection in real backup.sh + restore_with_tombstones.sh', async () => {
    const tenant = createTestTenant('l0_bak')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:l0bak', namespaceKind: 'project' })
    const embSpaceId = `l0-bak-space-${tenant.tenantId}`
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: embSpaceId,
      modelId: 'qwen3-embed',
      modelRevision: 'pinned_bak_rev',
      tokenizerRevision: 'pinned_bak_tok',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'memory-query-v2',
      documentTemplateVersion: 'memory-doc-v2',
      maxInputTokens: 2048,
    })

    // Use purely alphabetic unique tokens so pdb.source_code does not split shared single-letter hex tokens.
    const alphaHash = (input: string): string =>
      Array.from(sha256Hex(input).slice(0, 12))
        .map(ch => String.fromCharCode(97 + (Number.parseInt(ch, 16) % 26)))
        .join('')
    const secretToken = `zxqsecret${alphaHash(tenant.tenantId)}`
    const survivorToken = `mvkanchor${alphaHash(`${tenant.tenantId}:keep`)}`

    const obsSecret = await engine.observations.ingest(tenant, {
      namespace: 'project:l0bak',
      ownerId: 'u_bak',
      sessionId: 'sess_bak',
      sourceId: 'cli',
      sourceEventId: 'bak_secret',
      speakerId: 'u_bak',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: `Confidential Layer 0 payload ${secretToken}`,
      enqueueSegmentation: false,
    })
    const obsSurvivor = await engine.observations.ingest(tenant, {
      namespace: 'project:l0bak',
      ownerId: 'u_bak',
      sessionId: 'sess_bak',
      sourceId: 'cli',
      sourceEventId: 'bak_survivor',
      speakerId: 'u_bak',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: `Permanent Layer 0 record ${survivorToken}`,
      enqueueSegmentation: false,
    })

    const psgSecretId = `psg_secret_${tenant.tenantId}`
    const psgSurvivorId = `psg_survivor_${tenant.tenantId}`

    await engine.passages.commitRawPassages(tenant, {
      namespace: 'project:l0bak',
      observationId: obsSecret.observation.observationId,
      passages: [
        {
          passageId: psgSecretId,
          sessionId: 'sess_bak',
          sequence: obsSecret.observation.seq,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: 40,
          charStart: 0,
          charEnd: 40,
          speakerId: 'u_bak',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: null,
          recordedAt: '2026-08-01T15:00:00.000Z',
          resolvedTimeAnchors: [],
          text: `Confidential Layer 0 payload ${secretToken}`,
          indexedText: `Confidential Layer 0 payload ${secretToken}`,
          contentHash: sha256Hex(secretToken),
          retentionStatus: 'active',
          embeddingSpaceId: embSpaceId,
          createdAt: '2026-08-01T15:00:00.000Z',
        },
      ],
    })
    await engine.passages.commitRawPassages(tenant, {
      namespace: 'project:l0bak',
      observationId: obsSurvivor.observation.observationId,
      passages: [
        {
          passageId: psgSurvivorId,
          sessionId: 'sess_bak',
          sequence: obsSurvivor.observation.seq,
          passageOrdinal: 0,
          startCodePoint: 0,
          endCodePoint: 40,
          charStart: 0,
          charEnd: 40,
          speakerId: 'u_bak',
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          epistemicRole: 'user_stated',
          eventTime: null,
          recordedAt: '2026-08-01T15:01:00.000Z',
          resolvedTimeAnchors: [],
          text: `Permanent Layer 0 record ${survivorToken}`,
          indexedText: `Permanent Layer 0 record ${survivorToken}`,
          contentHash: sha256Hex(survivorToken),
          retentionStatus: 'active',
          embeddingSpaceId: embSpaceId,
          createdAt: '2026-08-01T15:01:00.000Z',
        },
      ],
    })

    const secretVec = makeUnitBasisVector(1024, 31)
    await engine.passages.upsertPassageEmbeddings(tenant, {
      namespace: 'project:l0bak',
      embeddingSpaceId: embSpaceId,
      modelFingerprint: 'bak-fp',
      embeddings: [{ passageId: psgSecretId, vector: secretVec }],
    })

    const trajId = `traj_secret_${tenant.tenantId}`
    await engine.passages.saveTrajectory(tenant, {
      trajectoryId: trajId,
      namespace: 'project:l0bak',
      observationId: obsSecret.observation.observationId,
      episodeId: null,
      sessionId: 'sess_bak',
      sequence: obsSecret.observation.seq,
      environmentId: 'prod-cluster',
      domain: 'db-ops',
      goal: `Rotate ${secretToken}`,
      stateBefore: 'Expired cert',
      actionTaken: 'Rotated secret',
      stateAfter: 'Healthy',
      outcome: 'succeeded',
      pitfallOrConstraint: null,
      preconditions: ['vault_access'],
      sourceRefs: [{ observation_id: obsSecret.observation.observationId, passage_id: psgSecretId }],
      contentHash: sha256Hex(`traj:${secretToken}`),
      retentionStatus: 'active',
      eventTime: null,
      recordedAt: '2026-08-01T15:00:00.000Z',
    })

    // Confirm trajectory BM25 search works before deletion & fails closed when unbound.
    const preTrajHits = await engine.passages.searchTrajectories(tenant, {
      scopeIds: ['project:l0bak'],
      query: secretToken,
      environmentId: 'prod-cluster',
      outcome: 'succeeded',
      preconditions: ['vault_access'],
      recordedAt: FUTURE_CUTOFF,
      topK: 5,
    })
    expect(preTrajHits.map(t => t.trajectoryId)).toEqual([trajId])

    const unboundTraj = await engine.conn.queryUnbound(
      `SELECT * FROM memory.search_trajectories_bm25('${secretToken}', '', ARRAY['project:l0bak'], NULL, NULL, NULL, NULL, 5)`,
    )
    expect(unboundTraj.rows).toHaveLength(0)

    // 1. Take pre-deletion pg_dump backup using real backup.sh.
    const backupDir1 = await mkdtemp(join(tmpdir(), 'orsus-l0-bak1-'))
    const backupDir2 = await mkdtemp(join(tmpdir(), 'orsus-l0-bak2-'))
    const restoreDb = `agent_memory_l0_restore_${tenant.tenantId.slice(-10)}`
    try {
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [backupDir1], { env: process.env })
      const dump1Name = (await readdir(backupDir1)).find(f => f.endsWith('.dump'))
      expect(dump1Name).toBeDefined()
      if (!dump1Name) {
        throw new Error('Expected pg_dump file')
      }

      // 2. Delete obsSecret via D_closure AFTER backup 1.
      const receipt = await engine.deletion.executeDeletion(tenant, {
        authorizedRequestId: 'req_l0_bak_del',
        targets: [
          {
            scopeId: 'project:l0bak',
            targetType: 'observation',
            targetId: obsSecret.observation.observationId,
          },
        ],
      })
      expect(receipt.purgedCounts.passages).toBe(1)
      expect(receipt.purgedCounts.passageEmbeddings).toBe(1)
      expect(receipt.purgedCounts.trajectories).toBe(1)

      // Live DB must immediately purge passage BM25, passage dense, and trajectory BM25.
      expect(
        await engine.passages.searchPassagesBm25(tenant, {
          scopeIds: ['project:l0bak'],
          query: secretToken,
          topK: 5,
        }),
      ).toHaveLength(0)
      expect(
        await engine.passages.searchPassagesDense(tenant, {
          scopeIds: ['project:l0bak'],
          embeddingSpaceId: embSpaceId,
          queryVector: secretVec,
          topK: 5,
        }),
      ).toHaveLength(0)
      expect(
        await engine.passages.searchTrajectories(tenant, {
          scopeIds: ['project:l0bak'],
          query: secretToken,
          recordedAt: FUTURE_CUTOFF,
          topK: 5,
        }),
      ).toHaveLength(0)

      // 3. Export post-deletion tombstone ledger (includes core + layer0_tombstones).
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [backupDir2], { env: process.env })
      const tomb2Name = (await readdir(backupDir2)).find(f => f.endsWith('.jsonl'))
      expect(tomb2Name).toBeDefined()
      if (!tomb2Name) {
        throw new Error('Expected tombstone ledger file')
      }

      // 4. Restore PRE-deletion dump + POST-deletion tombstone ledger into isolated restore DB.
      await execFileAsync(
        join(INFRA_DIR, 'restore_with_tombstones.sh'),
        [join(backupDir1, dump1Name), join(backupDir2, tomb2Name), restoreDb],
        { env: process.env },
      )

      const restoredEngine = createPgMemoryEngine(getTestPgConfig({ database: restoreDb }))
      try {
        // Deleted passage, passage embedding, and trajectory MUST NOT resurrect!
        expect(
          await restoredEngine.passages.searchPassagesBm25(tenant, {
            scopeIds: ['project:l0bak'],
            query: secretToken,
            topK: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restoredEngine.passages.searchPassagesDense(tenant, {
            scopeIds: ['project:l0bak'],
            embeddingSpaceId: embSpaceId,
            queryVector: secretVec,
            topK: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restoredEngine.passages.searchTrajectories(tenant, {
            scopeIds: ['project:l0bak'],
            query: secretToken,
            recordedAt: FUTURE_CUTOFF,
            topK: 5,
          }),
        ).toHaveLength(0)

        // Surviving Layer 0 passage MUST still be retrievable in the restored DB!
        const survivingHits = await restoredEngine.passages.searchPassagesBm25(tenant, {
          scopeIds: ['project:l0bak'],
          query: survivorToken,
          topK: 5,
        })
        expect(survivingHits.map(h => h.passage.passageId)).toEqual([psgSurvivorId])
      } finally {
        await restoredEngine.close()
      }
    } finally {
      await rm(backupDir1, { recursive: true, force: true })
      await rm(backupDir2, { recursive: true, force: true })
      await execFileAsync('docker', [
        'exec',
        'cantilune-memory-pg',
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-c',
        `DROP DATABASE IF EXISTS "${restoreDb}" WITH (FORCE);`,
      ]).catch(() => undefined)
    }
  }, 60_000)
})
