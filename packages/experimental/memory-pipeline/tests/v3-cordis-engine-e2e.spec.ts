/**
 * Orsus Memory v3 unit tests covering strict `resolvePipelineConfig` validation,
 * `OrsusCtxLlmAdapter` (`LLM_NOT_CONFIGURED` vs wired `ctx.llm` JSON repair + fence stripping),
 * and `OrsusMemoryEnginePlugin` (`listMentalModels`, `triggerReflect`, `flushSession`,
 * backup/restore with MemCell + MentalModel tombstone replay, and `runDoctor`/`repairEngine`).
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it } from 'vitest'
import { createOrsusCtxLlmAdapter, inspectOrsusLlmConfig } from '../src/adapters/orsus-ctx-llm.ts'
import { DEFAULT_PIPELINE_CONFIG, resolvePipelineConfig } from '../src/config.ts'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'

describe('v3 Config Validation, OrsusCtxLlmAdapter & OrsusMemoryEnginePlugin', () => {
  it('enforces strict v3 operational config validation and rejects retired v2 keys with UNKNOWN_CONFIG_KEY', () => {
    const resolved = resolvePipelineConfig({
      retain: { window_target_tokens: 750, window_max_tokens: 1400 },
      recall: { max_recall_rounds: 2, rrf_k: 30 },
    })
    expect(resolved.retain.window_target_tokens).toBe(750)
    expect(resolved.retain.window_max_tokens).toBe(1400)
    expect(resolved.recall.max_recall_rounds).toBe(2)
    expect(resolved.recall.rrf_k).toBe(30)
    expect(resolved.reflect.min_new_facts).toBe(DEFAULT_PIPELINE_CONFIG.reflect.min_new_facts)

    // Retired v2 semantic-gate/profile keys MUST fail loud with UNKNOWN_CONFIG_KEY
    expect(() => resolvePipelineConfig({ write_policy: { propose_fact_threshold: 0.45 } })).toThrow(/Unrecognized pipeline config key/u)
    expect(() => resolvePipelineConfig({ segmentation: { soft_gap_minutes: 30 } })).toThrow(/Unrecognized pipeline config key/u)
    expect(() => resolvePipelineConfig({ extraction_mode: 'local_only' })).toThrow(/Unrecognized pipeline config key/u)
    expect(() => resolvePipelineConfig({ recall: { rrf_k: 0 } })).toThrow(/must be 30 or 60/u)
  })

  it('fails loudly with LLM_NOT_CONFIGURED when Orsus ctx.llm is absent and repairs fenced JSON when wired', async () => {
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
        task_type: 'retain_window',
        prompt_version: 'v3',
        schema_version: 'v3',
        system: 'Return JSON',
        user: 'Extract memories',
        input_source_ids: ['obs_1'],
      }),
    ).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 })

    // Wired ctx.llm succeeds with JSON repair on retry + markdown fence stripping
    const wiredCtx = new Context()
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
              yield { type: 'text-delta', text: 'malformed {{{' }
            } else {
              yield { type: 'text-delta', text: '```json\n{"memories":[],"entity_relations":[]}\n```' }
            }
            yield { type: 'finish', usage: { inputTokens: 20, outputTokens: 10 } }
          },
        })
      },
    })

    const onlineSnap = await inspectOrsusLlmConfig(wiredCtx)
    expect(onlineSnap.configured).toBe(true)
    expect(onlineSnap.defaultProvider).toBe('google')
    expect(onlineSnap.defaultModel).toBe('gemini-3-flash-preview')

    const onlineAdapter = createOrsusCtxLlmAdapter({ ctx: wiredCtx })
    const res = await onlineAdapter.generateJson<{ memories: unknown[]; entity_relations: unknown[] }>({
      role: 'writer_llm',
      task_type: 'retain_window',
      prompt_version: 'v3',
      schema_version: 'v3',
      system: 'Return JSON',
      user: 'Extract',
      input_source_ids: ['obs_1'],
    })
    expect(res.data).toEqual({ memories: [], entity_relations: [] })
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
      prepareCall: (input: { readonly provider: string; readonly model: string; readonly prompt?: string }) => {
        const promptText = input.prompt ?? ''
        return Promise.resolve({
          config: { provider: input.provider, model: input.model },
          async *stream() {
            await Promise.resolve()
            if (promptText.includes('reflect_mental_model') || promptText.includes('Mental Model')) {
              yield {
                type: 'text-delta',
                text: JSON.stringify({
                  title: 'Resident Profile',
                  content: 'Resident prefers concise TypeScript solutions and works in Osaka.',
                }),
              }
            } else {
              yield {
                type: 'text-delta',
                text: JSON.stringify({ memories: [], entity_relations: [] }),
              }
            }
            yield { type: 'finish', usage: { inputTokens: 25, outputTokens: 15 } }
          },
        })
      },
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
      expect(status.llm.configured).toBe(true)

      // v3 Mental Models: flushSession + triggerReflect + listMentalModels
      const flushed = await engine.flushSession?.(resident, 'sess_v3_p')
      expect(flushed).toBeDefined()

      const reflectRes = await engine.triggerReflect?.(resident, { force: true })
      expect(reflectRes).toBeDefined()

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
      const recalled = await ctx.memory.recall({ resident, text: 'alpha_80 port 8080', limit: 20 })
      expect(recalled.some(item => item.statement.includes('alpha_80'))).toBe(true)
    } finally {
      await fiber.dispose()
    }
  })
})
