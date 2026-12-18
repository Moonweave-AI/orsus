/** Shared test helper returning a complete non-optional {@link KnowledgePort} stub. */

import { vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  KnowledgeAnswer,
  MemoryExplorerBatchRequest,
  MemoryExplorerEngineStatus,
  MemoryExplorerExportRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerUpdateEntityRequest,
} from '../../src/types.ts'
import type { KnowledgePort } from '../../src/client/port.ts'

/** Default engine status returned by {@link makeStubKnowledgePort}. */
export const DEFAULT_STUB_ENGINE_STATUS: MemoryExplorerEngineStatus = {
  storageMode: 'embedded',
  postgresConfigured: false,
  llm: {
    configured: true,
    defaultProvider: 'openai',
    defaultModel: 'gpt-4o-mini',
    availableModels: [{ provider: 'openai', model: 'gpt-4o-mini' }],
    roleOverrides: {},
    offlineFallbackActive: false,
  },
  localModel: {
    tier: 'tier0_bm25',
    diskMb: 0,
    ramMb: 0,
    maxRecommendedDiskMb: 600,
    maxRecommendedRamMb: 1024,
    lowRamProtected: false,
    state: 'ready',
  },
  doctor: {
    status: 'ready',
    checkedAt: '2026-11-05T00:00:00.000Z',
    database: { ready: true, detail: 'Embedded SQLite ready' },
    models: { ready: true, detail: 'Orsus default model configured' },
    indexes: { ready: true, detail: 'FTS5 lexical index ready' },
    retainFlush: { ready: true, detail: 'Retain flush healthy' },
  },
}

/**
 * Create a complete {@link KnowledgePort} test double satisfying every required `orsusMem` RPC.
 * @param overrides - per-method overrides for individual test cases.
 * @param options - optional default answer or snapshot overrides.
 * @returns complete {@link KnowledgePort} stub.
 */
export function makeStubKnowledgePort(
  overrides: Partial<KnowledgePort> = {},
  options?: {
    readonly answer?: KnowledgeAnswer | undefined
    readonly snapshot?: MemoryExplorerSnapshot | undefined
  },
): KnowledgePort {
  const spaceId = options?.snapshot?.spaceId
    ?? options?.answer?.spaceId
    ?? brandString<KnowledgeAnswer['spaceId']>('space-1')
  const defaultAnswer: KnowledgeAnswer = options?.answer ?? {
    spaceId,
    threadId: 'thread-1',
    question: '',
    answer: '',
    citations: [],
  }
  const defaultSnapshot: MemoryExplorerSnapshot = options?.snapshot ?? {
    spaceId,
    facts: [],
    episodes: [],
    procedures: [],
    edges: [],
    contradictions: [],
    consolidationRuns: [],
  }

  return {
    ask: vi.fn(async () => ({ ok: true as const, value: defaultAnswer })),
    saveAsPage: vi.fn(async () => ({ ok: true as const, value: { pageId: 'saved' } })),
    makeTask: vi.fn(async () => ({ ok: true as const, value: { pageId: 'task' } })),
    listMemories: vi.fn(async () => ({ ok: true as const, value: defaultSnapshot })),
    createMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-new' } })),
    updateMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-updated' } })),
    verifyMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-verified' } })),
    pinMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    pauseMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    resolveGovernance: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    reviewProcedure: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'proc-1', operation: 'UPDATE' as const } })),
    flushSession: vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        flushedSessions: 1,
        memcellsWritten: 1,
        factsExtracted: 2,
        projectionStatus: 'ready' as const,
      },
    })),
    forgetMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    forgetSource: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, operation: 'DELETE' as const } })),
    restoreMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-restored' } })),
    resolveContradiction: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    consolidateMemories: vi.fn(async () => ({
      ok: true as const,
      value: { promoted: 0, merged: 0, invalidatedCount: 0, decayed: 0, contradictions: [], summary: 'ok' },
    })),
    traceRecall: vi.fn(async () => ({
      ok: true as const,
      value: {
        query: '',
        answer: '',
        scopesSearched: [],
        seedEntities: [],
        pprHops: 0,
        pprPaths: [],
        candidatesEvaluated: 0,
        scoreBreakdown: [],
        contradictions: [],
        tokenBudgetUsed: 0,
        tokenBudgetMax: 1200,
        layerTokenUsage: {},
        durationMs: 1,
        compiledFactsCount: 0,
        compiledEpisodesCount: 0,
        compiledProceduresCount: 0,
        recentConsolidations: [],
      },
    })),
    getFactHistory: vi.fn(async () => ({
      ok: true as const,
      value: { factId: 'fact-1', versions: [], lifecycleEvents: [] },
    })),
    queryGraph: vi.fn(async () => ({
      ok: true as const,
      value: { edges: [], communities: [], entitySummaries: [] },
    })),
    batchMutateMemories: vi.fn(async (req: MemoryExplorerBatchRequest) => ({
      ok: true as const,
      value: { succeeded: [...req.factIds], failed: [] },
    })),
    createEdge: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, edgeId: 'edge-new' } })),
    invalidateEdge: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, edgeId: 'edge-1' } })),
    updateEntityProfile: vi.fn(async (req: MemoryExplorerUpdateEntityRequest) => ({
      ok: true as const,
      value: {
        entityName: req.entityName,
        entityType: req.entityType ?? 'concept',
        summary: req.summary ?? '',
        mentionCount: 1,
        updatedAt: '2026-11-05T00:00:00.000Z',
      },
    })),
    mergeEntities: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, updatedReferences: 1 } })),
    triggerBackfill: vi.fn(async () => ({
      ok: true as const,
      value: { processedSources: 0, ingestedFacts: 0, ingestedEdges: 0, ingestedEpisodes: 0, updatedEntities: 0, skippedWatermarks: 0 },
    })),
    exportMemories: vi.fn(async (req: MemoryExplorerExportRequest) => ({
      ok: true as const,
      value: { format: req.format, filename: `export.${req.format === 'json' ? 'json' : 'md'}`, content: '{}', factCount: 0, edgeCount: 0 },
    })),
    setClientAcl: vi.fn(async (req: MemoryExplorerSetClientAclRequest) => ({
      ok: true as const,
      value: {
        clientId: req.clientId,
        paused: req.paused ?? false,
        canRead: req.canRead ?? true,
        canWrite: req.canWrite ?? true,
        updatedAt: '2026-11-05T00:00:00.000Z',
      },
    })),
    getEngineStatus: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS })),
    getLocalModelStatus: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS.localModel })),
    updateEngineSettings: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS })),
    testPostgresConnection: vi.fn(async () => ({ ok: true as const, value: { ok: true, latencyMs: 5, detail: 'Connected' } })),
    manageLocalModel: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS })),
    runEngineDoctor: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS.doctor })),
    createBackup: vi.fn(async () => ({
      ok: true as const,
      value: { ok: true, backupPath: '/tmp/backup.sqlite', bytes: 4096, tombstonesCount: 0, createdAt: '2026-11-05T00:00:00.000Z', detail: 'ok' },
    })),
    restoreBackup: vi.fn(async () => ({
      ok: true as const,
      value: { ok: true, restoredFromPath: '/tmp/backup.sqlite', factsPurgedByTombstones: 0, readBarrierLifted: true, restoredAt: '2026-11-05T00:00:00.000Z', detail: 'ok' },
    })),
    repairEngine: vi.fn(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS })),
    listMentalModels: vi.fn(async () => ({ ok: true as const, value: { models: [] } })),
    triggerReflect: vi.fn(async () => ({ ok: true as const, value: { updatedModels: [] } })),
    ...overrides,
  }
}
