/** Memory Settings against an isolated Cordis engine and its real embedded store. */

import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { WorkerEmbeddedStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { OrsusLocalModelManager } from '@moonweaveai/orsus-experimental-memory-models'
import { PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterEach, expect, it, vi } from 'vitest'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'

async function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'orsus-settings-'))
  const localModelDir = join(root, 'models')
  const path = join(root, 'memory.sqlite')
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, { path, localModelDir, legacySqlitePath: join(root, 'old.sqlite') })
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Memory engine did not start')
  return {
    engine, localModelDir, path, memory: ctx.memory,
    async [Symbol.asyncDispose]() {
      await fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

afterEach(() => vi.restoreAllMocks())

it('checks the local catalog and probes health once per engine status, with no disk scans on lexical refresh', async () => {
  await using host = await openEngine()
  const inventory = vi.spyOn(OrsusLocalModelManager.prototype, 'inspectAssets')
  const doctor = vi.spyOn(OrsusLocalModelManager.prototype, 'runLocalDoctor')
  const usage = { input_tokens: 30, output_tokens: 5, estimated_usd: 0.002 }
  const runs = vi.spyOn(WorkerEmbeddedStorage.prototype, 'listModelRuns').mockResolvedValue([{
    run_id: 'fixture', tenant_id: 'local', task_type: 'retain', model_id: 'fixture', model_revision: 'v1',
    served_name: 'local', prompt_version: '1', schema_version: '1', input_source_ids: [], input_hash: '', temperature: null,
    max_output_tokens: 16, attempt: 1, status: 'succeeded', validation_status: 'validated', usage,
    latency_ms: 1, cache_hit: false, created_at: '2026-12-01T00:00:00.000Z',
  }])
  const status = await host.engine.getEngineStatus()
  expect(status.tokenUsage).toMatchObject({ totalPromptTokens: 30, totalCompletionTokens: 5, estimatedCostUsd: 0.002 })
  expect(inventory).toHaveBeenCalledTimes(1)
  expect(doctor).toHaveBeenCalledTimes(1)
  expect(status.localModel).toMatchObject({
    verified: true,
    reindex: { phase: 'idle' },
    tiers: [
      { tier: 'tier0_zero_download', verified: true, offlineReady: true },
      { tier: 'tier1_eco', verified: false, offlineReady: false },
      { tier: 'tier1_balanced', verified: false, offlineReady: false },
    ],
  })
  const manager = inventory.mock.contexts[0]
  if (!(manager instanceof OrsusLocalModelManager)) throw new Error('Missing active local manager')
  const port = manager.createLocalRetrievalPort()
  await expect(port.refresh()).resolves.toBe(false)
  await expect(host.engine.getLocalModelStatus?.()).resolves.toMatchObject({ reindex: { phase: 'idle' } })
  expect(runs).toHaveBeenCalledTimes(1)
  expect(doctor).toHaveBeenCalledTimes(1)
  expect(inventory).toHaveBeenCalledTimes(1)
})

it('verifies the selected files and removes only that pack', async () => {
  await using host = await openEngine()
  const { engine, localModelDir } = host
  const verify = vi.spyOn(OrsusLocalModelManager.prototype, 'verifyTierAssets')
  mkdirSync(localModelDir, { recursive: true })
  const status = await engine.verifyLocalModelPack?.({ tier: 'tier1_eco' })
  expect(status?.localModel.tiers).toContainEqual(expect.objectContaining({ tier: 'tier1_eco', verified: false }))
  expect(verify).toHaveBeenCalledWith('tier1_eco')
  const manager = verify.mock.contexts[0]
  if (!(manager instanceof OrsusLocalModelManager)) throw new Error('Missing active local manager')
  const eco = manager.assets.find(asset => asset.tier === 'tier1_eco')
  const balanced = manager.assets.find(asset => asset.tier === 'tier1_balanced')
  if (eco === undefined || balanced === undefined) throw new Error('Missing local retrieval pack')
  const ecoPath = join(localModelDir, eco.name + '.part')
  const balancedPath = join(localModelDir, balanced.name + '.part')
  writeFileSync(ecoPath, 'eco')
  writeFileSync(balancedPath, 'balanced')
  await engine.removeLocalModelPack?.({ tier: 'tier1_eco' })
  expect(existsSync(ecoPath)).toBe(false)
  expect(existsSync(balancedPath)).toBe(true)
  await expect(engine.removeLocalModelPack?.()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
})

it('reindexes only admitted Residents after activation and cancels a switch between encoder pages', async () => {
  const manager = OrsusLocalModelManager.prototype
  const gate = Promise.withResolvers<undefined>()
  const encoded: string[] = []
  vi.spyOn(manager, 'installTier').mockImplementation(tier => Promise.resolve({ tier, runtimeBinaryPath: null, assetPaths: {} }))
  vi.spyOn(manager, 'startRuntime').mockImplementation(async function (this: OrsusLocalModelManager, options) {
    if (options?.tier === undefined) throw new Error('Expected explicit hardware tier')
    await this.setActiveTier(options.tier)
    return 'http://127.0.0.1'
  })
  vi.spyOn(manager, 'createLocalRetrievalPort').mockImplementation(function (this: OrsusLocalModelManager) {
    const active = () => this.getEmbeddingSpaceForTier(this.activeHardwareTier) ?? undefined
    return {
      currentEmbeddingSpace: active,
      isEmbeddingReady: () => active() !== undefined,
      isRerankerReady: () => false,
      refresh: () => Promise.resolve(active() !== undefined),
      rerank: () => Promise.reject(new Error('Unexpected reranker call')),
      embed: async ({ texts }) => {
        const space = active()
        if (space === undefined) throw new Error('Missing encoder')
        encoded.push(...texts)
        if (this.activeHardwareTier === 'tier1_eco') await gate.promise
        const vector = [1, ...Array<number>(space.dimensions - 1).fill(0)]
        return {
          vectors: texts.map(() => vector), embedding_space_id: space.id,
          model_id: space.modelId, model_revision: space.modelRevision, tokens_used: 0, latency_ms: 1, cache_hit: false,
        }
      },
    }
  })
  await using host = await openEngine()
  const { memory, engine } = host
  const admitted = ResidentId('admitted')
  for (const resident of [admitted, ResidentId('excluded')]) {
    await memory.remember({
      resident, statement: 'Document for ' + resident, entities: [], validFrom: new Date(),
      source: { session: SessionId('local-' + resident), seq: 1 }, trust: 'verified',
    })
  }
  const stop = memory.registerWorkSourceProjection?.(() => [admitted])
  try {
    await engine.downloadLocalModelPack?.({ tier: 'tier1_eco' })
    await expect.poll(() => encoded.length).toBeGreaterThan(0)
    await expect(engine.getLocalModelStatus?.()).resolves.toMatchObject({ reindex: { phase: 'running', totalItems: 1 } })
    await expect(engine.cancelLocalModelReindex?.()).resolves.toMatchObject({
      localModel: { reindex: { phase: 'cancelled' } },
    })
    gate.resolve(undefined)
    await engine.downloadLocalModelPack?.({ tier: 'tier1_balanced' })
    await expect.poll(async () => (await engine.getLocalModelStatus?.())?.reindex).toMatchObject({
      phase: 'completed', processedItems: 1, percent: 100, fromTier: 'tier1_eco', toTier: 'tier1_balanced',
    })
    expect(encoded.length).toBeGreaterThanOrEqual(2)
    expect(encoded.every(text => text.includes('Document for admitted'))).toBe(true)
  } finally {
    gate.resolve(undefined)
    await stop?.()
  }
})

it('waits for storage before taking a conversation turn and stores nothing for a turn without sources', async () => {
  await using host = await openEngine()
  const commit = vi.spyOn(WorkerEmbeddedStorage.prototype, 'commitObservation')

  await host.memory.retainConversationTurn?.({ layer: 'space', id: 'research' }, SessionId('conversation-plugin'), [])

  expect(commit).not.toHaveBeenCalled()
})

it('passes explicit pool and TLS options to PostgreSQL and never exposes credentials on a failed probe', async () => {
  await using host = await openEngine()
  const probe = vi.spyOn(PgMemoryEngine.prototype, 'healthReady').mockRejectedValue(new Error('sensitive'))
  const connectionString = 'postgresql://app:sensitive@localhost/agent_memory?sslmode=verify-full&pool_max=6'
  const result = await host.engine.testPostgresConnection({ connectionString })
  expect(result.ok).toBe(false)
  expect(result.detail).not.toContain('sensitive')
  const pg = probe.mock.contexts[0]
  if (!(pg instanceof PgMemoryEngine)) throw new Error('Missing PostgreSQL engine')
  expect(pg.conn.appPool.options).toMatchObject({ ssl: true, max: 6, connectionTimeoutMillis: 5000 })
  await expect(host.engine.updateEngineSettings({ storageMode: 'postgres', postgresUrl: connectionString }))
    .rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
  const status = await host.engine.getEngineStatus()
  expect(status).toMatchObject({ storageMode: 'embedded', postgresConfigured: false })
  expect(JSON.stringify(status)).not.toContain('sensitive')
  for (const invalid of ['sslmode=undecided', 'pool_max=129', 'pool_max=NaN', 'pool_max=0']) {
    await expect(host.engine.testPostgresConnection({ connectionString: 'postgres://localhost/db?' + invalid }))
      .resolves.toMatchObject({ ok: false })
  }
  expect(probe).toHaveBeenCalledTimes(2)
})

it.each(['pack', 'runtime'])('keeps an aborted %s installation exclusive until its last write settles', async (kind) => {
  await using host = await openEngine()
  const write = Promise.withResolvers<undefined>()
  const manager = OrsusLocalModelManager.prototype
  const start = vi.spyOn(manager, 'startRuntime')
  vi.spyOn(manager, 'installTier').mockImplementation(async (tier, options) => {
    await write.promise
    options?.signal?.throwIfAborted()
    return { tier, runtimeBinaryPath: null, assetPaths: {} }
  })
  vi.spyOn(manager, 'provisionRuntime').mockImplementation(async (options) => {
    await write.promise
    options?.signal?.throwIfAborted()
    return 'fixture-runtime'
  })
  const pending = kind === 'pack'
    ? host.engine.downloadLocalModelPack?.({ tier: 'tier1_eco' })
    : host.engine.repairEngine?.({ action: 'provision_runtime' })
  const cancel = host.engine.cancelLocalModelDownload?.()
  try {
    await expect(host.engine.getLocalModelStatus?.()).resolves.toMatchObject({ state: 'downloading' })
    await expect(host.engine.downloadLocalModelPack?.({ tier: 'tier1_balanced' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    await expect(host.engine.removeLocalModelPack?.({ tier: 'tier1_eco' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  } finally {
    write.resolve(undefined)
  }
  await expect(pending).resolves.toMatchObject({ localModel: { state: 'ready' } })
  await expect(cancel).resolves.toMatchObject({ localModel: { state: 'ready' } })
  expect(start).not.toHaveBeenCalled()
})

it('rebuilds the postings of every FTS index without losing documents', async () => {
  await using host = await openEngine()
  // The database is created on the storage thread; wait until it answers.
  await host.engine.getEngineStatus()
  const db = new DatabaseSync(host.path)
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE sql LIKE 'CREATE VIRTUAL TABLE % USING fts5%'").all()
    expect(tables).toHaveLength(7)
    for (const { name } of tables) {
      if (typeof name !== 'string' || !/^\w+_fts$/u.test(name)) throw new Error('Unexpected FTS index')
      db.exec(`INSERT INTO ${name} (cjk_text) VALUES ('before')`)
      db.exec(`INSERT INTO ${name} (cjk_text) VALUES ('after')`)
      expect(db.prepare(`SELECT DISTINCT segid FROM ${name}_idx`).all()).toHaveLength(2)
    }
    await host.engine.repairEngine?.({ action: 'reindex_storage' })
    for (const { name } of tables) {
      expect(db.prepare(`SELECT DISTINCT segid FROM ${String(name)}_idx`).all()).toHaveLength(1)
      expect(db.prepare(`SELECT 1 FROM ${String(name)} WHERE ${String(name)} MATCH 'before OR after'`).all()).toHaveLength(2)
    }
  } finally {
    db.close()
  }
})

it('reports intervals left unorganised and retries them for their own scopes from the settings action', async () => {
  await using host = await openEngine()
  const list = vi.spyOn(WorkerEmbeddedStorage.prototype, 'listRejectedPieces').mockResolvedValue([{
    tenant_id: 'local', job_id: 'job-1', namespace: 'project:research', session_id: 'chat', seq_start: 1, seq_end: 2,
  }])
  const retry = vi.spyOn(MemoryPipeline.prototype, 'retryRejectedPieces').mockResolvedValue({ organised: 1, rejected: 0 })
  expect((await host.engine.getEngineStatus()).doctor.rejectedPieces).toBe(1)

  await host.engine.repairEngine?.({ action: 'retry_rejected_pieces' })
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({
    actor_type: 'service', allowed_namespaces: ['project:research'], writable_namespaces: ['project:research'],
    deletable_namespaces: [],
  }))

  retry.mockResolvedValue({ organised: 0, rejected: 0, stopped: 'MODEL_UNAVAILABLE' })
  await expect(host.engine.repairEngine?.({ action: 'retry_rejected_pieces' }))
    .rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
  list.mockResolvedValue([])
  expect((await host.engine.getEngineStatus()).doctor.rejectedPieces).toBeUndefined()
})
