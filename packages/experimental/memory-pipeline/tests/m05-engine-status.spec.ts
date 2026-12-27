/**
 * M05 regression test: unified `EngineStatusSnapshot` and `EngineDoctorReport` expose
 * `engine_id`, `pipeline_version`, `schema_version`, `storageSchemaVersion`, `embedding_space_id`,
 * `raw_events_retained`, `lastSuccessAt`, and `model_status` (`MODEL_UNAVAILABLE` vs `OK`) cleanly.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { EMBEDDED_SCHEMA_VERSION } from '@moonweaveai/orsus-experimental-memory-embedded'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_EMBEDDING_SPACE_ID } from '../src/config.ts'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import { SessionFlushLifecycleController } from '../src/session-flush-lifecycle.ts'

async function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'orsus-m05-'))
  const localModelDir = join(root, 'models')
  const path = join(root, 'memory.sqlite')
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, { path, localModelDir, legacySqlitePath: join(root, 'old.sqlite') })
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Memory engine did not start')
  return {
    engine,
    async [Symbol.asyncDispose]() {
      await fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

afterEach(() => vi.restoreAllMocks())

describe('M05 unified EngineStatusSnapshot diagnostics', () => {
  it('populates engine identity, versions, embedding space, and MODEL_UNAVAILABLE honestly when models are unready', async () => {
    await using host = await openEngine()
    const status = await host.engine.getEngineStatus()
    expect(status.engine_id).toBe('orsus-memory-embedded')
    expect(status.pipeline_version).toBe('pipeline.v9')
    expect(status.schema_version).toBe('memory-system.v3')
    expect(status.storageSchemaVersion).toBe(EMBEDDED_SCHEMA_VERSION)
    expect(status.embedding_space_id).toBe(DEFAULT_EMBEDDING_SPACE_ID)
    expect(status.raw_events_retained).toBe(true)
    expect(status.doctor.raw_events_retained).toBe(true)
    // With no LLM endpoint configured, models are honestly reported degraded/unavailable while storage stays retained.
    expect(['OK', 'MODEL_UNAVAILABLE']).toContain(status.model_status)
    expect(status.doctor.models.code).toBe(status.model_status)

    // Explicit model outage must report MODEL_UNAVAILABLE without marking retained raw events unavailable.
    const checkHealth = vi.spyOn(MemoryPipeline.prototype, 'checkHealth').mockResolvedValueOnce({
      status: 'degraded',
      pipeline_version: 'pipeline.v9',
      raw_events_retained: true,
      pending_derivation_jobs: 3,
      components: {
        database: { ready: true, latency_ms: 1, detail: 'orsus_embedded_sqlite_v20' },
        models: { ready: false, degraded: true, code: 'MODEL_UNAVAILABLE', detail: 'model server unreachable' },
        indexes: { ready: true, detail: 'bm25_and_dense_ready' },
      },
      checked_at: '2026-12-19T12:00:00.000Z',
    })
    const degraded = await host.engine.getEngineStatus()
    expect(checkHealth).toHaveBeenCalledOnce()
    expect(degraded.model_status).toBe('MODEL_UNAVAILABLE')
    expect(degraded.doctor.models.code).toBe('MODEL_UNAVAILABLE')
    expect(degraded.raw_events_retained).toBe(true)
    expect(degraded.pending_derivation_jobs).toBe(3)
    expect(degraded.doctor.status).toBe('degraded')
  })

  it('tracks lastSuccessAt on SessionFlushLifecycleController after a completed flush', async () => {
    const lifecycle = new SessionFlushLifecycleController({
      executeFlush: () => Promise.resolve({
        scope: { layer: 'agent', id: ResidentId('ada') },
        sessionId: 'sess-1',
        memcellsCount: 0,
        addedFactsCount: 0,
        updatedFactsCount: 0,
        extendedFactsCount: 0,
        invalidatedFactsCount: 0,
        unresolvedTransitionCount: 0,
        sessionUnresolvedTransitionCount: 0,
        retainProjection: { status: 'complete' },
      }),
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [],
      namespaceToScope: () => ({ layer: 'agent', id: ResidentId('ada') }),
      reportWarning: () => undefined,
      idleFlushMs: 30_000,
      flushDeadlineMs: 5_000,
      retryMs: 1_000,
      maxTrackedSessions: 8,
      timerHost: {
        setTimeout: (cb, ms) => setTimeout(cb, ms),
        clearTimeout: (handle) => { clearTimeout(handle) },
        now: () => Date.parse('2026-12-19T12:34:56.000Z'),
      },
    })
    expect(lifecycle.getLastSuccessAt()).toBeUndefined()
    lifecycle.recordManualFlushOutcome(
      { layer: 'agent', id: ResidentId('ada') },
      'sess-1',
      {
        scope: { layer: 'agent', id: ResidentId('ada') },
        sessionId: 'sess-1',
        memcellsCount: 1,
        addedFactsCount: 1,
        updatedFactsCount: 0,
        extendedFactsCount: 0,
        invalidatedFactsCount: 0,
        unresolvedTransitionCount: 0,
        sessionUnresolvedTransitionCount: 0,
        retainProjection: { status: 'complete' },
      },
    )
    expect(lifecycle.getLastSuccessAt()).toBe('2026-12-19T12:34:56.000Z')
    await lifecycle.dispose()
  })
})
