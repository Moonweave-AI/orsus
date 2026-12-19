/**
 * M03 regression suite:
 * - Refuses incompatible embedding-space overwrites while allowing status transitions;
 * - Preserves monotonic durable segmentation cursors across reopen;
 * - Unifies manual retry/cancel controls on the single durable `jobs` queue with fencing and namespace isolation;
 * - Reports honest `MODEL_UNAVAILABLE` health distinguishing retained raw events from scoped pending jobs;
 * - Fails safe to `'current'` when `resolve_query_time` throws, returns invalid output, or inverts bounds.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from '../src/errors.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS_A = 'project:m03-alpha' as const
const NS_B = 'project:m03-beta' as const

function makeTempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-m03-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return join(dir, 'memory.sqlite')
}

function makeSpace(overrides: Partial<Parameters<ReturnType<typeof createEmbeddedMemoryStorage>['registerEmbeddingSpace']>[0]> = {}) {
  return {
    tenant_id: 'tenant-m03',
    embedding_space_id: 'qwen_v1',
    model_id: 'Qwen/Qwen3-Embedding-0.6B',
    model_revision: 'rev-1',
    tokenizer_revision: 'tok-1',
    dimensions: 4,
    pooling: 'last_token',
    normalize: true,
    query_template_version: 'q.v1',
    document_template_version: 'd.v1',
    status: 'active' as const,
    created_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('M03 incremental ingestion, safe space migration, unified job controls, and fail-safe recall', () => {
  it('rejects incompatible embedding-space re-registration while permitting status updates', async () => {
    const dbPath = makeTempDb()
    const storage = createEmbeddedMemoryStorage({ dbPath })
    onTestFinished(() => { storage.close() })

    await storage.registerEmbeddingSpace(makeSpace())
    await expect(storage.registerEmbeddingSpace(makeSpace({ model_revision: 'rev-2' })))
      .rejects.toMatchObject({ code: 'EMBEDDING_SPACE_ERROR' })
    await expect(storage.registerEmbeddingSpace(makeSpace({ dimensions: 8 })))
      .rejects.toMatchObject({ code: 'EMBEDDING_SPACE_ERROR' })
    await expect(storage.registerEmbeddingSpace(makeSpace({ pooling: 'cls' })))
      .rejects.toMatchObject({ code: 'EMBEDDING_SPACE_ERROR' })

    // Compatible status transition on the same pinned space succeeds.
    await storage.registerEmbeddingSpace(makeSpace({ status: 'draining' }))
    const spaces = await storage.listEmbeddingSpaces('tenant-m03')
    expect(spaces).toHaveLength(1)
    expect(spaces[0]).toMatchObject({ model_revision: 'rev-1', dimensions: 4, pooling: 'last_token', status: 'draining' })
  })

  it('keeps next_segment_start_seq monotonic across stale commits and database reopen', async () => {
    const dbPath = makeTempDb()
    const first = createEmbeddedMemoryStorage({ dbPath })
    await first.commitSegmentation({
      tenant_id: 'tenant-m03',
      namespace: NS_A,
      session_id: 'sess-cursor',
      finalized_spans: [],
      provisional_span: null,
      next_segment_start_seq: 10,
      late_revisions: [],
    })
    // Stale commit proposing an earlier cursor must never regress durable progress.
    await first.commitSegmentation({
      tenant_id: 'tenant-m03',
      namespace: NS_A,
      session_id: 'sess-cursor',
      finalized_spans: [],
      provisional_span: null,
      next_segment_start_seq: 4,
      late_revisions: [],
    })
    first.close()

    const reopened = createEmbeddedMemoryStorage({ dbPath })
    onTestFinished(() => { reopened.close() })
    expect(await reopened.getSegmentationCursor('tenant-m03', NS_A, 'sess-cursor'))
      .toMatchObject({ next_segment_start_seq: 10 })
  })

  it('supports fenced cancel/retry on the shared jobs queue and enforces namespace isolation', async () => {
    const userA = makePrincipal('tenant-m03', [NS_A])
    const userB = makePrincipal('tenant-m03', [NS_B])
    const workerA = makePrincipal('tenant-m03', [NS_A], { actorType: 'service' })
    let failModel = true
    const { pipeline, storage } = createTestPipeline({
      config: { reflect: { session_scenes_enabled: false } },
      modelOptions: {
        customJsonHandler(input) {
          if (failModel && input.task_type === 'extract_window') {
            throw new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'Offline model' })
          }
          return
        },
      },
    })

    const ingested = await pipeline.ingest(userA, {
      namespace: NS_A,
      session_id: 'sess-jobs',
      source_id: 'log',
      source_event_id: 'evt-1',
      idempotency_key: 'evt-1',
      speaker_id: 'Ada',
      speaker_role: 'user',
      content: 'Cobaltmarker remains retained offline.',
    })
    const jobId = ingested.segmentation_job_id
    if (jobId === null) throw new Error('Expected durable segment job')

    // Foreign namespace cannot cancel or retry another namespace's job.
    await expect(pipeline.cancelJob(userB, jobId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(pipeline.retryJob(userB, jobId)).rejects.toMatchObject({ code: 'NOT_FOUND' })

    // Invalid retry while pending fails closed.
    await expect(pipeline.retryJob(userA, jobId)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    // Cancel bumps fence and is idempotent.
    const cancelled = await pipeline.cancelJob(userA, jobId)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.fence).toBeGreaterThan(0)
    expect((await pipeline.cancelJob(userA, jobId)).fence).toBe(cancelled.fence)

    // Retry re-queues the same job cleanly and bumps fence again.
    const retried = await pipeline.retryJob(userA, jobId)
    expect(retried.status).toBe('pending')
    expect(retried.attempts).toBe(0)
    expect(retried.last_error).toBeUndefined()
    expect(retried.fence).toBeGreaterThan(cancelled.fence)

    // Model failure leaves raw text BM25-searchable and moves job to retry.
    await pipeline.drainSessionDerivations(workerA, { namespace: NS_A, session_id: 'sess-jobs' })
    expect((await pipeline.getJob(userA, jobId)).status).toBe('retry')
    const rawHits = await storage.searchPassagesBm25({
      tenant_id: 'tenant-m03',
      namespaces: [NS_A],
      query: 'Cobaltmarker',
      source_atoms_only: true,
      limit: 2,
      valid_time: { relation: 'any' },
      recorded_time_cutoff: new Date().toISOString(),
    })
    expect(rawHits.map(hit => hit.passage.observation_id)).toEqual([ingested.observation_id])

    // Manual retry after model recovery succeeds on the same durable job row.
    failModel = false
    await pipeline.retryJob(userA, jobId)
    await pipeline.drainSessionDerivations(workerA, { namespace: NS_A, session_id: 'sess-jobs' })
    const finished = await pipeline.getJob(userA, jobId)
    expect(finished.status).toBe('succeeded')
    await expect(pipeline.cancelJob(userA, jobId)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  })

  it('reports MODEL_UNAVAILABLE honestly while distinguishing retained raw events and scoped pending jobs', async () => {
    const userA = makePrincipal('tenant-m03', [NS_A])
    const userB = makePrincipal('tenant-m03', [NS_B])
    let modelReady = false
    const { pipeline, models } = createTestPipeline()
    models.checkHealth = () => Promise.resolve(modelReady
      ? { ready: true, degraded: false, detail: 'model ok' }
      : { ready: false, degraded: true, detail: 'endpoint offline' })

    await pipeline.ingest(userA, {
      namespace: NS_A,
      session_id: 'sess-h1',
      source_id: 'log',
      source_event_id: 'h1',
      idempotency_key: 'h1',
      speaker_id: 'Ada',
      speaker_role: 'user',
      content: 'Alpha pending item.',
    })
    await pipeline.ingest(userB, {
      namespace: NS_B,
      session_id: 'sess-h2',
      source_id: 'log',
      source_event_id: 'h2',
      idempotency_key: 'h2',
      speaker_id: 'Bea',
      speaker_role: 'user',
      content: 'Beta pending item.',
    })

    // Unscoped health never leaks cross-tenant pending job counts.
    const unscoped = await pipeline.checkHealth()
    expect(unscoped.status).toBe('degraded')
    expect(unscoped.raw_events_retained).toBe(true)
    expect(unscoped.pending_derivation_jobs).toBeUndefined()
    expect(unscoped.components.models.code).toBe('MODEL_UNAVAILABLE')

    // Scoped health counts strictly authorized namespaces (each ingest creates 1 segment + 1 source-encode job).
    const userBoth = makePrincipal('tenant-m03', [NS_A, NS_B])
    const scopedA = await pipeline.checkHealth(userA)
    const scopedB = await pipeline.checkHealth(userB)
    const scopedBoth = await pipeline.checkHealth(userBoth)
    expect(scopedA.pending_derivation_jobs).toBe(2)
    expect(scopedB.pending_derivation_jobs).toBe(2)
    expect(scopedBoth.pending_derivation_jobs).toBe(4)
    expect(scopedA.raw_events_retained).toBe(true)
    expect(scopedA.components.models.code).toBe('MODEL_UNAVAILABLE')

    modelReady = true
    const healthy = await pipeline.checkHealth(userA)
    expect(healthy.status).toBe('ready')
    expect(healthy.components.models.code).toBe('OK')
  })

  it('fails safe to current mode on resolve_query_time error, invalid JSON, or inverted bounds', async () => {
    const user = makePrincipal('tenant-m03', [NS_A])
    let routerMode: 'throw' | 'garbage' | 'inverted' | 'longitudinal' = 'throw'
    const { pipeline } = createTestPipeline({
      config: { reflect: { session_scenes_enabled: false } },
      modelOptions: {
        customJsonHandler(input) {
          if (input.task_type !== 'resolve_query_time') return undefined
          if (routerMode === 'throw') throw new Error('router unavailable')
          if (routerMode === 'garbage') return { unexpected: true }
          if (routerMode === 'inverted') {
            return { mode: 'interval', start_utc: '2026-12-10T00:00:00.000Z', end_utc: '2026-12-01T00:00:00.000Z' }
          }
          return { mode: 'longitudinal', start_utc: null, end_utc: null }
        },
      },
    })

    for (const mode of ['throw', 'garbage', 'inverted'] as const) {
      routerMode = mode
      const res = await pipeline.search(user, { namespace: NS_A, query: 'status' })
      expect(res.query_temporal_mode).toBe('current')
    }
    routerMode = 'longitudinal'
    const explicit = await pipeline.search(user, { namespace: NS_A, query: 'status' })
    expect(explicit.query_temporal_mode).toBe('longitudinal')
  })
})
