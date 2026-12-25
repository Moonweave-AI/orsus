/**
 * Orsus Memory v3 unit tests covering strict `resolvePipelineConfig` validation,
 * `OrsusCtxLlmAdapter` (`LLM_NOT_CONFIGURED` and bounded `ctx.llm` JSON repair),
 * and `OrsusMemoryEnginePlugin` (`listMentalModels`, `triggerReflect`, `flushSession`,
 * backup/restore with MemCell + MentalModel tombstone replay, and `runDoctor`/`repairEngine`).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import { type FactId, type MemoryEdgeId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it } from 'vitest'
import { createOrsusCtxLlmAdapter, inspectOrsusLlmConfig } from '../src/adapters/orsus-ctx-llm.ts'
import { DEFAULT_PIPELINE_CONFIG, resolvePipelineConfig } from '../src/config.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { PROMPT_VERSIONS } from '../src/prompts.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

interface MemoryModelMessage {
  readonly content: readonly { readonly text?: string }[]
}

function isFixtureRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function modelFixtureResponse(messages: readonly MemoryModelMessage[]) {
  const [section, body] = messages[0]?.content[0]?.text?.split('\n', 2) ?? []
  if (section === undefined || body === undefined) throw new Error('Memory model fixture expected a framed request')
  const payload: unknown = JSON.parse(body)
  if (!isFixtureRecord(payload)) throw new Error('Memory model fixture expected a JSON object')
  const records = (key: string) => {
    const value = payload[key]
    return Array.isArray(value) ? value.filter(isFixtureRecord) : []
  }

  if (section.includes('extract_window')) return { episodes: [], assertions: [] }
  if (section.includes('reconcile_state')) return { decisions: [] }
  if (section.includes('resolve_query_time')) {
    return { mode: 'longitudinal', start_utc: null, end_utc: null }
  }
  if (section.includes('assess_evidence_gap')) {
    return { sufficient: true, gap_queries: [] }
  }
  if (section.includes('synthesize_community')) {
    const statements: string[] = []
    for (const fact of records('facts')) {
      if (typeof fact['statement'] === 'string') statements.push(fact['statement'])
    }
    const ep = records('episodes')[0]?.['narrative_text']
    return {
      summary_text: statements.length > 0 ? statements.join('\n') : typeof ep === 'string' ? ep : 'Summary',
      valid_from: null,
      valid_to: null,
      cited_item_indices: [],
    }
  }
  throw new Error('Memory model fixture received an unexpected request: ' + section)
}

describe('v3 Config Validation, OrsusCtxLlmAdapter & OrsusMemoryEnginePlugin', () => {
  it('enforces strict v3 operational config validation and rejects retired v2 keys with UNKNOWN_CONFIG_KEY', () => {
    const resolved = resolvePipelineConfig({
      retain: { window_target_tokens: 750, window_max_tokens: 1400 },
      recall: { rrf_k: 30 },
    })
    expect(resolved.retain.window_target_tokens).toBe(750)
    expect(resolved.retain.window_max_tokens).toBe(1400)
    expect(resolved.recall.rrf_k).toBe(30)
    expect(resolved.reflect.session_scenes_enabled).toBe(DEFAULT_PIPELINE_CONFIG.reflect.session_scenes_enabled)

    expect(resolvePipelineConfig({ reflect: { session_scenes_enabled: false } }).reflect.session_scenes_enabled).toBe(false)
    expect(() => resolvePipelineConfig({ reflect: { session_scenes_enabled: 'false' } })).toThrow(/must be boolean/u)
    expect(() => resolvePipelineConfig({ reflect: { memscene_similarity_threshold: 0.45 } })).toThrow(/Unrecognized pipeline config key/u)

    // Retired v2 semantic-gate/profile keys MUST fail loud with UNKNOWN_CONFIG_KEY
    expect(() => resolvePipelineConfig({ write_policy: { propose_fact_threshold: 0.45 } })).toThrow(/Unrecognized pipeline config key/u)
    expect(() => resolvePipelineConfig({ segmentation: { soft_gap_minutes: 30 } })).toThrow(/Unrecognized pipeline config key/u)
    expect(() => resolvePipelineConfig({ extraction_mode: 'local_only' })).toThrow(/Unrecognized pipeline config key/u)
  })

  it('accepts positive safe integer RRF smoothing constants and retains the default', () => {
    expect(resolvePipelineConfig().recall.rrf_k).toBe(60)
    expect(resolvePipelineConfig({ recall: { rrf_k: 30 } }).recall.rrf_k).toBe(30)
    expect(resolvePipelineConfig({ recall: { rrf_k: 47 } }).recall.rrf_k).toBe(47)
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '47']) {
      expect(() => resolvePipelineConfig({ recall: { rrf_k: invalid } }))
        .toThrow(/recall\.rrf_k must be an integer >= 1/u)
    }
  })

  it('fails loudly with LLM_NOT_CONFIGURED when Orsus ctx.llm is absent and repairs invalid output when wired', async () => {
    const unconfiguredCtx = new Context()
    const snap = await inspectOrsusLlmConfig(unconfiguredCtx)
    expect(snap.configured).toBe(false)

    const unconfiguredAdapter = createOrsusCtxLlmAdapter({ ctx: unconfiguredCtx })
    const health = await unconfiguredAdapter.checkHealth()
    expect(health.degraded).toBe(true)
    expect(health.detail).toContain('offline_no_llm')

    await expect(
      unconfiguredAdapter.generateJson({
        role: 'writer_llm',
        task_type: 'extract_window',
        prompt_version: PROMPT_VERSIONS.extract_window,
        schema_version: PROMPT_VERSIONS.extract_window,
        system: 'Return JSON',
        user: 'Extract memories',
        input_source_ids: ['obs_1'],
      }),
    ).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 })

    // A non-Writer request still allows transport syntax repair.
    const wiredCtx = new Context()
    const repairedOutput = {
      summary_text: 'Inventory checked.',
      valid_from: null,
      valid_to: null,
      cited_item_indices: [],
    }
    const jsonOutput = JSON.stringify(repairedOutput)
    let attempt = 0
    wiredCtx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'google', model: 'gemini-3-flash-preview' }),
    })
    wiredCtx.provide('llm', {
      listProviders: () => [{ id: 'google', name: 'Google' }],
      listModels: () => [{ id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', provider: 'google' }],
      prepareCall: (input: { readonly provider: string; readonly model: string }) => {
        attempt += 1
        const cur = attempt
        return Promise.resolve({
          config: { provider: input.provider, model: input.model },
          async *stream() {
            await Promise.resolve()
            if (cur === 1) {
              yield { type: 'text-delta', text: '```json\n' + jsonOutput + '\n```' }
            } else {
              yield { type: 'text-delta', text: jsonOutput }
            }
            yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        })
      },
    })

    const onlineSnap = await inspectOrsusLlmConfig(wiredCtx)
    expect(onlineSnap.configured).toBe(true)
    expect(onlineSnap.defaultProvider).toBe('google')
    expect(onlineSnap.defaultModel).toBe('gemini-3-flash-preview')

    const onlineAdapter = createOrsusCtxLlmAdapter({ ctx: wiredCtx })
    const res = await onlineAdapter.generateJson({
      role: 'writer_llm',
      task_type: 'synthesize_community',
      prompt_version: PROMPT_VERSIONS.synthesize_community,
      schema_version: PROMPT_VERSIONS.synthesize_community,
      system: 'Summarize supported findings.',
      user: 'Inventory checked.',
      input_source_ids: ['obs_1'],
    })
    expect(res.data).toEqual(repairedOutput)
    expect(res.model_run.attempt).toBe(2)
    expect(res.model_run.validation_status).toBe('validated')
  })

  it('exposes v3 OrsusMemoryEnginePlugin (listMentalModels, triggerReflect, flushSession, status, backup/restore tombstone replay, doctor/repair)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-v3-plugin-'))
    const dbPath = join(dir, 'agent-memory.sqlite')
    const ctx = new Context()
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'google', model: 'gemini-3-flash-preview' }),
    })
    ctx.provide('llm', {
      listProviders: () => [{ id: 'google', name: 'Google' }],
      listModels: () => [{ id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', provider: 'google' }],
      prepareCall: async (input: { readonly provider: string; readonly model: string }) => ({
        config: { provider: input.provider, model: input.model },
        async *stream(request: { readonly messages: readonly MemoryModelMessage[] }) {
          yield { type: 'text-delta', text: JSON.stringify(modelFixtureResponse(request.messages)) }
          yield { type: 'usage', usage: { inputTokens: 25, outputTokens: 15 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    })

    const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: dbPath,
      tenantId: 'orsus_v3_plugin_test',
    })
    try {
      await fiber

      const resident = ResidentId('v3_user')
      const factId = await ctx.memory.remember({
        resident,
        statement: 'User prefers concise TypeScript solutions and works in Osaka.',
        entities: ['User', 'Osaka'],
        entity: 'User',
        predicate: 'work_preference',
        validFrom: new Date('2026-12-01T00:00:00.000Z'),
        source: { session: SessionId('sess_v3_p'), seq: 1 },
        trust: 'verified',
      })

      const engine = ctx.memoryEngine
      expect(engine).toBeDefined()
      if (engine === undefined) throw new Error('expected ctx.memoryEngine')

      const status = await engine.getEngineStatus()
      expect(status.storageMode).toBe('embedded')
      expect(status.localModel).toMatchObject({ tier: 'tier0_bm25', rerankerActive: false, state: 'ready' })
      expect(status.llm.configured).toBe(true)

      // v3 Mental Models: flushSession + triggerReflect + listMentalModels
      const flushed = await engine.flushSession?.(resident, 'sess_v3_p')
      expect(flushed).toBeDefined()

      const reflectRes = await engine.triggerReflect?.(resident, { force: true })
      expect(reflectRes?.updatedModels.some(model => model.sourceFactIds.includes(factId))).toBe(true)

      const modelsList = await engine.listMentalModels?.(resident)
      expect(Array.isArray(modelsList)).toBe(true)

      // Doctor & repair run cleanly
      const doc = await engine.runDoctor?.()
      expect(doc?.database.ready).toBe(true)
      const repaired = await engine.repairEngine?.({ action: 'none' })
      expect(repaired?.storageMode).toBe('embedded')

      // Backup -> Forget -> Restore replays tombstones so forgotten fact NEVER resurrects!
      const backup = await engine.createBackup?.()
      expect(backup?.ok).toBe(true)
      if (backup === undefined) throw new Error('expected backup result')
      expect(backup.backupPath.length).toBeGreaterThan(0)

      await engine.forgetWithClosure(resident, { factIds: [String(factId)], reason: 'User delete before restore' })
      const restoreRes = await engine.restoreBackup?.({ backupPath: backup.backupPath, replayTombstones: true })
      expect(restoreRes?.ok).toBe(true)
      expect(restoreRes?.factsPurgedByTombstones).toBeGreaterThanOrEqual(1)
      const afterRestore = await ctx.memory.recall({ resident, text: 'Osaka TypeScript', limit: 5 })
      expect(afterRestore.some(f => f.id === factId)).toBe(false)
    } finally {
      await fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists authored edges across a SQLite restart and erases linked edge history with its fact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-graph-authoring-'))
    const dbPath = join(dir, 'memory.sqlite')
    const resident = ResidentId('author')
    const scope = { layer: 'project', id: 'studio' } as const
    const tenantId = 'graph-authoring'
    const validFrom = new Date('2025-01-01T00:00:00.000Z')
    const invalidatedAt = new Date('2025-05-01T00:00:00.000Z')
    const recordedBy = new Date('2099-01-01T00:00:00.000Z')
    let store = createEmbeddedMemoryStorage({ dbPath })
    const open = async () => {
      const ctx = new Context()
      const { pipeline } = createTestPipeline({ storage: store })
      const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId })
      await fiber
      return { ctx, fiber }
    }
    try {
      const first = await open()
      let id: MemoryEdgeId
      let siblingId: MemoryEdgeId
      let factId: FactId
      try {
        factId = await first.ctx.memory.remember({
          resident, scope, statement: 'Amber owns Birch', entities: ['Amber', 'Birch'], source: { session: SessionId('graph'), seq: 1 },
          validFrom, trust: 'verified',
        })
        const write = { resident, scope, sourceEntity: 'Amber', relation: 'reports to', targetEntity: 'Birch', validFrom }
        id = await first.ctx.memory.recordEdge({ ...write, factId, multiValued: true })
        siblingId = await first.ctx.memory.recordEdge({ ...write, targetEntity: 'Cedar' })
        await expect(first.ctx.memory.recordEdge({ ...write, scope: { layer: 'project', id: 'other' }, factId }))
          .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
        await expect(first.ctx.memory.invalidateEdge(ResidentId('outsider'), id, invalidatedAt))
          .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
        await first.ctx.memory.invalidateEdge(resident, id, invalidatedAt, undefined, [scope])
      } finally {
        await first.fiber.dispose()
        store.close()
      }

      store = createEmbeddedMemoryStorage({ dbPath })
      const second = await open()
      try {
        const rows = await second.ctx.memory.listEdges(resident, { scope, includeInvalidated: true, limit: 10 })
        expect(rows).toHaveLength(2)
        expect(rows.find(edge => edge.id === id)).toMatchObject({ relation: 'reports to', factId, multiValued: true, invalidatedAt })
        const latest = await second.ctx.memory.listEdges(resident, { scope, limit: 10 })
        expect(latest.map(edge => edge.id)).toEqual([siblingId])
        const historical = await second.ctx.memory.listEdges(resident, { scope, asOf: validFrom, recordedBy, limit: 10 })
        expect(historical.some(edge => edge.id === id)).toBe(true)
        const engine = second.ctx.memoryEngine
        if (engine === undefined) throw new Error('Memory engine was not registered')
        const receipt = await engine.forgetWithClosure(resident, { scope, factIds: [factId] })
        expect(receipt.purgedEdgesCount).toBe(1)
        const recorded = await engine.listDeletionReceipts?.(resident, { scopes: [scope], limit: 10 })
        expect(recorded).toEqual([expect.objectContaining({ factIds: [factId], purgedFactsCount: 1, purgedEdgesCount: 1 })])
        expect(await engine.listDeletionReceipts?.(resident, { scopes: [], limit: 10 })).toEqual([])
        const afterDelete = await second.ctx.memory.listEdges(resident, { scope, includeInvalidated: true, limit: 10 })
        expect(afterDelete.map(edge => edge.id)).toEqual([siblingId])
      } finally {
        await second.fiber.dispose()
      }
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('restores SQLite through Memory Studio without resurrecting deleted passages, models, or graph edges', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-engine-restore-'))
    const dbPath = join(dir, 'agent-memory.sqlite')
    const sourceBackup = join(dir, 'original.sqlite')
    const badBackup = join(dir, 'invalid.sqlite')
    const tenant = 'restore-studio'
    const ns = 'project:restore'
    const recorded = '2026-01-12T00:00:00.000Z'
    const storage = createEmbeddedMemoryStorage({ dbPath })
    let observationId: string
    try {
      const { pipeline } = createTestPipeline({ storage })
      const principal = makePrincipal(tenant, [ns])
      const source = await pipeline.ingest(principal, {
        namespace: ns,
        source_id: 'chat',
        source_event_id: 'erase',
        session_id: 'session',
        idempotency_key: 'erase',
        speaker_id: 'Owner',
        speaker_role: 'user',
        event_time: recorded,
        content: 'Erase my private association.',
      })
      await pipeline.flushSession(principal, { namespace: ns, session_id: 'session' })
      observationId = source.observation_id
      await storage.saveGraphEdge({
        tenant_id: tenant,
        namespace: ns,
        edge_id: 'secret-edge',
        source_id: 'owner',
        target_id: 'private association',
        relation: 'related_to',
        source_refs: [{ observation_id: observationId, start: 0, end: 5, source_content_hash: sha256Hex('Erase my private association.') }],
        valid_from: recorded,
        valid_to: null,
        recorded_from: recorded,
        recorded_to: null,
        epistemic_status: 'supported',
        retention_status: 'active',
        weight: 1,
      })
      const secretModel = {
        tenant_id: tenant,
        namespace: ns,
        model_id: 'secret-model',
        model_key: 'entity:owner',
        model_kind: 'entity',
        source_observation_ids: [observationId],
        source_fact_ids: [],
        source_memcell_ids: [],
        title: 'Private model',
        content: 'Private association',
        version: 1,
        dirty: false,
        content_hash: sha256Hex('Private association'),
        embedding_space_id: 'restore-space',
        updated_at: recorded,
      } as const
      await storage.upsertMentalModel(secretModel)
      await storage.upsertMentalModel({
        ...secretModel,
        model_id: 'public-model',
        model_key: 'entity:team',
        title: 'Public model',
        content: 'Shared note',
        content_hash: sha256Hex('Shared note'),
        source_observation_ids: [],
      })
    } finally {
      storage.close()
    }

    const ctx = new Context()
    const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      path: dbPath,
      tenantId: tenant,
      legacySqlitePath: join(dir, 'absent-legacy.sqlite'),
      localModelDir: join(dir, 'models'),
    })
    const resident = ResidentId('owner')
    const scope = { layer: 'project', id: 'restore' } as const
    try {
      await fiber
      const engine = ctx.memoryEngine
      if (engine === undefined) throw new Error('Memory engine was not registered')
      const backup = await engine.createBackup?.({ targetPath: sourceBackup })
      expect(backup).toMatchObject({ ok: true, tombstonesCount: 0 })
      const deletion = await engine.forgetWithClosure(resident, { scope, observationIds: [observationId] })
      expect(deletion.purgedEdgesCount).toBe(1)

      const verifiedBackup = await engine.createBackup?.({ targetPath: join(dir, 'post-deletion.sqlite') })
      expect(verifiedBackup?.tombstonesCount).toBeGreaterThanOrEqual(3)

      expect(await engine.restoreBackup?.({ backupPath: sourceBackup, replayTombstones: false })).toMatchObject({ ok: false })
      writeFileSync(badBackup, '', 'utf8')
      expect(await engine.restoreBackup?.({ backupPath: badBackup })).toMatchObject({ ok: false })
      const survivors = await engine.listMentalModels?.(resident, { scopes: [scope] })
      expect(survivors?.map(model => model.modelId)).toEqual(['public-model'])

      const restored = await engine.restoreBackup?.({ backupPath: sourceBackup })
      expect(restored).toMatchObject({ ok: true, readBarrierLifted: true })
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        expect(db.prepare("SELECT edge_id FROM relation_edges WHERE edge_id = 'secret-edge'").get()).toBeUndefined()
        expect(db.prepare("SELECT content FROM mental_models WHERE model_id = 'secret-model'").get()).toEqual({ content: '' })
        expect(db.prepare("SELECT content FROM mental_models WHERE model_id = 'public-model'").get()).toEqual({ content: 'Shared note' })
        expect(db.prepare('SELECT content FROM observations WHERE observation_id = ?').get(observationId)).toEqual({ content: null })
        expect(db.prepare("SELECT 1 FROM memcells WHERE retention_status = 'active'").get()).toBeUndefined()
        expect(db.prepare("SELECT 1 FROM memcells_fts WHERE memcells_fts MATCH 'private'").get()).toBeUndefined()
      } finally {
        db.close()
      }
    } finally {
      await fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('commits >window_target_tokens explicit ctx.memory.remember writes without invoking LLM retain_window (#252)', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: ':memory:',
      tenantId: 'orsus_seed_no_llm',
    })
    await fiber
    try {
      const resident = ResidentId('seed_user')
      const sess = SessionId('sess_seed_loop')
      // Write 80 multi-word structured facts (>1600 window_target_tokens) into one session with NO ctx.llm configured!
      for (let i = 1; i <= 80; i += 1) {
        const id = await ctx.memory.remember({
          resident,
          statement: `Structured architecture fact number ${String(i)}: microservice alpha_${String(i)} runs deterministic health checks on port ${String(8000 + i)}.`,
          entities: [`alpha_${String(i)}`],
          entity: `alpha_${String(i)}`,
          predicate: 'health_port',
          validFrom: new Date('2026-12-01T00:00:00.000Z'),
          source: { session: sess, seq: i },
          trust: 'verified',
        })
        expect(String(id).length).toBeGreaterThan(0)
      }
      const stored = await ctx.memory.listCurrent(resident, { limit: 80 })
      expect(stored.items).toHaveLength(80)
      expect(stored.items.some(item => item.statement.includes('alpha_80'))).toBe(true)
      await expect(ctx.memory.recall({ resident, text: 'alpha_80 port 8080', limit: 20 }))
        .rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED' })
    } finally {
      await fiber.dispose()
    }
  })
})
