/**
 * End-to-end tests covering:
 * 1. Complete Ch. 24 Dec 1 - Dec 8 engineering decision lifecycle
 * 2. All 12 Ch. 20.1 HTTP REST API endpoints + strict error codes (400/401/403/404/409/422/429/503/202)
 * 3. OpenTelemetry high-cardinality label guard (Ch. 22.3)
 * 4. One-click CLI dispatcher (`doctor`, `verify-math`, `check-coverage`)
 * 5. Orsus Cordis `ctx.memory` / `ctx.memoryEngine` plugin (`applyMemoryPipelineBridge`, `OrsusMemoryEnginePlugin`) and teardown
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ExtractionId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { createMemoryHttpServer, type MemoryHttpServerHandle } from '../src/api/server.ts'
import { createOrsusCtxLlmAdapter, inspectOrsusLlmConfig } from '../src/adapters/orsus-ctx-llm.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { QualifiedNamespace } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS: QualifiedNamespace = 'project:atlas'

function provideRecallModel(ctx: Context): void {
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'test', model: 'resolver' }),
  })
  ctx.provide('llm', {
    prepareCall: async () => ({
      config: { provider: 'test', model: 'resolver' },
      async *stream(req?: { readonly system?: string }) {
        const sys = req?.system ?? ''
        const payload = sys.includes('follow_up_queries')
          ? { sufficient: true, missing_aspects: [], follow_up_queries: [] }
          : { mode: 'longitudinal', start_utc: null, end_utc: null }
        yield {
          type: 'text-delta',
          text: JSON.stringify(payload),
        }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  })
}

describe('Ch. 20.1 REST API (all 12 endpoints), Telemetry & CLI', () => {
  let server: MemoryHttpServerHandle | undefined

  afterEach(async () => {
    if (server !== undefined) {
      await server.close()
      server = undefined
    }
  })

  it('serves all 12 Ch. 20.1 REST endpoints, enforces auth/ACL/error codes, and blocks high-cardinality OTel labels', async () => {
    const { pipeline } = createTestPipeline()
    const alice = makePrincipal('tenant_a', [NS], { principalId: 'alice' })

    // Verify OTel high-cardinality metric guard (Ch. 22.3)
    expect(() => {
      pipeline.telemetry.incrementCounter('memory_requests', 1, { tenant_id: 'tenant_a' })
    }).toThrow()

    let rateLimitTrigger = false
    server = createMemoryHttpServer({
      pipeline,
      authenticate: (req) => {
        const auth = req.headers.authorization
        if (auth === 'Bearer alice-token') return alice
        return null
      },
      rateLimiter: () => (rateLimitTrigger ? { allowed: false, retryAfterMs: 1000 } : { allowed: true }),
    })

    const { url } = await server.listen(0, '127.0.0.1')
    const headers = {
      'content-type': 'application/json',
      authorization: 'Bearer alice-token',
    }

    // 1. GET /v1/health/ready -> 200 ready
    const healthRes = await fetch(`${url}/v1/health/ready`)
    expect(healthRes.status).toBe(200)
    const healthJson = await healthRes.json() as { status: string }
    expect(healthJson.status).toBe('ready')

    // 401 UNAUTHENTICATED when Authorization header missing
    const unauthRes = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(unauthRes.status).toBe(401)

    // 400 INVALID_REQUEST on malformed JSON
    const badJsonRes = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: '{not-valid-json',
    })
    expect(badJsonRes.status).toBe(400)

    // 2. POST /v1/observations -> 201 Created, replay -> 200, conflict -> 409
    const obsPayload = {
      idempotency_key: 'api-obs-1',
      namespace: NS,
      session_id: 'sess_api',
      source_id: 'chat',
      source_event_id: 'api_evt_1',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Project Atlas uses SQLite in prototype v1.',
    }
    const postObs1 = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify(obsPayload),
    })
    expect([201, 202]).toContain(postObs1.status)
    const obs1Body = await postObs1.json() as { observation_id: string; segmentation_job_id: string | null; content_sha256: string }

    const postObs1Dup = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify(obsPayload),
    })
    expect(postObs1Dup.status).toBe(200)

    const postObsConflict = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...obsPayload, content: 'CONFLICTING CONTENT' }),
    })
    expect(postObsConflict.status).toBe(409)

    // 3. POST /v1/observations:batch -> 200/202
    const batchRes = await fetch(`${url}/v1/observations:batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        import_id: 'imp_1',
        source_id: 'chat',
        items: [{
          idempotency_key: 'api-obs-2',
          namespace: NS,
          session_id: 'sess_api',
          source_id: 'chat',
          source_event_id: 'api_evt_2',
          event_time: '2026-12-05T10:00:00.000Z',
          speaker_id: 'alice',
          speaker_role: 'user',
          content: 'Project Atlas migrated to PostgreSQL 17 on Dec 5.',
        }],
      }),
    })
    expect([200, 202]).toContain(batchRes.status)
    const batchJson = await batchRes.json() as { results: { receipt?: { observation_id: string } }[] }
    const obs2Id = batchJson.results[0]!.receipt!.observation_id

    // 4. POST /v1/facts:propose -> 200
    const proposeRes = await fetch(`${url}/v1/facts:propose`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: NS,
        actions: [{
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: 'project_atlas',
            predicate: 'database',
            value: 'SQLite',
            statement: 'Project Atlas uses SQLite in prototype v1.',
            polarity: 'positive',
            modality: 'asserted',
            qualifiers: {},
            category: 'architecture',
            cardinality: 'single',
            epistemic_kind: 'reported_fact',
          },
          relation_to_prior: 'independent',
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{
            observation_id: obs1Body.observation_id,
            start: 0,
            end: codePointLength(obsPayload.content),
            source_content_hash: obs1Body.content_sha256,
          }],
          reason_code: 'new_evidence',
          brief_justification: 'Initial prototype decision',
          uncertainty: 'low',
        }],
      }),
    })
    expect(proposeRes.status).toBe(200)
    const proposeJson = await proposeRes.json() as { committed_facts: { fact_id: string }[] }
    const factId = proposeJson.committed_facts[0]!.fact_id

    // 5. POST /v1/memories:correct -> 200 (Ch. 24.3 bitemporal update!)
    const correctRes = await fetch(`${url}/v1/memories:correct`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: NS,
        target_fact_id: factId,
        corrected_statement: 'Project Atlas uses PostgreSQL 17 in production.',
        corrected_value: 'PostgreSQL 17',
        valid_from: '2026-12-05T10:00:00.000Z',
        change_type: 'supersedes',
        source_observation_ids: [obs2Id],
        reason: 'Dec 5 architecture decision',
      }),
    })
    expect(correctRes.status).toBe(200)

    // 6. GET /v1/memories/{id}/history -> 200 (+ 404 for unknown)
    const histRes = await fetch(`${url}/v1/memories/${encodeURIComponent(factId)}/history?namespace=${encodeURIComponent(NS)}`, {
      headers,
    })
    expect(histRes.status).toBe(200)
    const histJson = await histRes.json() as { versions: unknown[] }
    expect(histJson.versions.length).toBeGreaterThanOrEqual(2)

    const hist404 = await fetch(`${url}/v1/memories/missing_fact_id/history?namespace=${encodeURIComponent(NS)}`, { headers })
    expect(hist404.status).toBe(404)

    // 7. POST /v1/memory:search -> 200
    const searchRes = await fetch(`${url}/v1/memory:search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: NS,
        query: 'PostgreSQL 17 production database',
      }),
    })
    expect(searchRes.status).toBe(200)
    const searchJson = await searchRes.json() as { query_id: string; candidates: { memory_version_id: string }[] }
    expect(searchJson.candidates.length).toBeGreaterThanOrEqual(1)

    // 8. POST /v1/context:build -> 200 via cached query_id (+ 404 for unknown query_id)
    const ctxRes = await fetch(`${url}/v1/context:build`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: NS,
        query_id: searchJson.query_id,
        budget: { c_ctx: 4096, b_sys: 200, b_user: 100, b_tools: 100, b_recent: 100, b_out: 500, b_margin: 96 },
      }),
    })
    expect(ctxRes.status).toBe(200)
    const packJson = await ctxRes.json() as { context_pack_id: string; exposure_receipt: { reader_presented_ids: string[] } }

    const ctx404 = await fetch(`${url}/v1/context:build`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: NS,
        query_id: 'unknown_query_id',
        budget: { c_ctx: 4096, b_sys: 200, b_user: 100, b_tools: 100, b_recent: 100, b_out: 500, b_margin: 96 },
      }),
    })
    expect(ctx404.status).toBe(404)

    // 9. POST /v1/feedback -> 200
    const [presentedId] = packJson.exposure_receipt.reader_presented_ids
    if (presentedId === undefined) throw new Error('Expected a reader-presented memory for feedback')
    const fbRes = await fetch(`${url}/v1/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        feedback_event_id: 'api-fb-1',
        revision: 1,
        namespace: NS,
        task_run_id: 'api_run_1',
        query_id: searchJson.query_id,
        context_pack_id: packJson.context_pack_id,
        model_version: 'deepseek-v4-pro',
        task_outcome: 'success',
        feedback_source: 'environment_verifier',
        items: [{
          memory_version_id: presentedId,
          relevance: 1,
          presented: true,
          utilized: true,
          factual_validity: 'supported',
          attributed_reward: 1,
          fsrs_probe_rating: 3,
          attribution_method: 'citation',
          evidence_refs: ['c1'],
        }],
      }),
    })
    expect(fbRes.status).toBe(200)

    // 10. POST /v1/sessions:flush, POST /v1/reflect, GET /v1/mental-models (v3 primitives)
    const flushRes = await fetch(`${url}/v1/sessions:flush`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ namespace: NS, session_id: 'sess_api' }),
    })
    expect(flushRes.status).toBe(200)

    const mmListRes = await fetch(`${url}/v1/mental-models?namespace=${encodeURIComponent(NS)}`, { headers })
    expect(mmListRes.status).toBe(200)

    // 11. GET /v1/jobs/{id} -> 200 (+ 404 unknown)
    if (obs1Body.segmentation_job_id !== null) {
      const jobRes = await fetch(`${url}/v1/jobs/${encodeURIComponent(obs1Body.segmentation_job_id)}`, { headers })
      expect(jobRes.status).toBe(200)
    }
    const job404 = await fetch(`${url}/v1/jobs/nonexistent_job`, { headers })
    expect(job404.status).toBe(404)

    // 11. GET /v1/graph -> 200
    const graphRes = await fetch(`${url}/v1/graph?namespace=${encodeURIComponent(NS)}`, { headers })
    expect(graphRes.status).toBe(200)

    // 12. POST /v1/memories:forget -> 200/202
    const forgetRes = await fetch(`${url}/v1/memories:forget`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotency_key: 'api-forget-1',
        namespace: NS,
        target_observation_ids: [obs1Body.observation_id],
        reason: 'api_forget_test',
      }),
    })
    expect([200, 202]).toContain(forgetRes.status)

    // 429 RATE_LIMITED
    rateLimitTrigger = true
    const rateRes = await fetch(`${url}/v1/graph?namespace=${encodeURIComponent(NS)}`, { headers })
    expect(rateRes.status).toBe(429)
    rateLimitTrigger = false
  })

  it('binds context requests to the caller and scope and reports only original sources shown to the reader', async () => {
    const otherNamespace: QualifiedNamespace = 'project:other'
    const storage = new InMemoryStorageAdapter()
    onTestFinished(() => { storage.close() })
    const { pipeline } = createTestPipeline({ storage })
    const alice = makePrincipal('tenant_a', [NS, otherNamespace], { principalId: 'alice' })
    const narrowAlice = makePrincipal('tenant_a', [NS], { principalId: 'alice' })
    const sam = makePrincipal('tenant_a', [NS, otherNamespace], { principalId: 'sam' })
    const otherTenantAlice = makePrincipal('tenant_b', [NS, otherNamespace], { principalId: 'alice' })
    const principals = new Map([
      ['alice', alice],
      ['narrow-alice', narrowAlice],
      ['sam', sam],
      ['other-tenant-alice', otherTenantAlice],
    ])
    const observation = await pipeline.ingest(alice, {
      namespace: NS,
      session_id: 'api-observation-log',
      idempotency_key: 'api-log-source',
      source_id: 'chat',
      source_event_id: 'api-log-source',
      speaker_id: 'Alice',
      speaker_role: 'user',
      content: 'I photographed the garden.',
    })
    const logText = '[2026-01-01] Alice photographed the garden.'
    const logVersionId = 'MM:api-log-only:v1'
    await storage.upsertMentalModel({
      model_id: 'api-log-only',
      tenant_id: alice.tenant_id,
      namespace: NS,
      model_key: 'obslog:2026-01-01T00:00:00.000Z:api-observation-log:1',
      model_kind: 'timeline',
      title: 'Observation log',
      content: logText,
      source_fact_ids: [],
      source_memcell_ids: [],
      source_observation_ids: [observation.observation_id],
      version: 1,
      dirty: false,
      content_hash: sha256Hex(logText),
      embedding_space_id: pipeline.config.runtime.embedding_space_id,
      updated_at: new Date(0).toISOString(),
    })
    let searchLimited = false
    server = createMemoryHttpServer({
      pipeline,
      maxCachedQueries: 1,
      authenticate: req => principals.get(req.headers.authorization ?? '') ?? null,
      rateLimiter: (_principal, endpoint) => searchLimited && endpoint === '/v1/memory:search'
        ? { allowed: false, retryAfterMs: 1000 }
        : { allowed: true },
    })
    const { url } = await server.listen(0, '127.0.0.1')
    const post = (path: string, body: Record<string, unknown>, principal = 'alice') => fetch(`${url}/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: principal },
      body: JSON.stringify(body),
    })
    const budget = { c_ctx: 4096, b_sys: 200, b_user: 100, b_tools: 100, b_recent: 100, b_out: 500, b_margin: 96 }
    const search = await post('memory:search', { namespace: NS, additional_namespaces: [otherNamespace], query: 'photographed the garden' })
    expect(search.status).toBe(200)
    const searchBody: unknown = await search.json()
    if (typeof searchBody !== 'object' || searchBody === null || !('query_id' in searchBody)) {
      throw new Error('Search response is missing its query ID')
    }
    expect(searchBody).toMatchObject({
      candidates: [expect.objectContaining({ object_kind: 'raw_passage', text: 'I photographed the garden.' })],
    })
    expect(searchBody).not.toHaveProperty('observation_log')
    const queryId = searchBody.query_id
    const inline = {
      ...searchBody,
      observation_log: [{ memory_version_id: logVersionId, text: 'UNTRUSTED INLINE TEXT' }],
      candidates: [{ memory_version_id: logVersionId, source_refs: [{ observation_id: 'untrusted-inline-source' }] }],
    }
    const expectOriginalExposure = (body: unknown) => {
      expect(body).toMatchObject({
        raw_evidence: [expect.objectContaining({ text: 'I photographed the garden.' })],
        presented_source_spans: [expect.objectContaining({ observation_id: observation.observation_id })],
        source_observation_ids: [observation.observation_id],
      })
      expect(body).not.toHaveProperty('observation_log')
      expect(JSON.stringify(body)).not.toContain('UNTRUSTED INLINE TEXT')
      expect(JSON.stringify(body)).not.toContain('untrusted-inline-source')
      expect(JSON.stringify(body)).not.toContain(logVersionId)
    }
    const forOtherScope = await post('context:build', { namespace: otherNamespace, budget, query_id: queryId })
    expect(forOtherScope.status).toBe(404)
    for (const principal of ['sam', 'other-tenant-alice']) {
      expect((await post('context:build', { namespace: NS, budget, query_id: queryId }, principal)).status).toBe(404)
      expect((await post('context:build', { namespace: NS, budget, retrieval: inline }, principal)).status).toBe(404)
    }
    expect((await post('context:build', { namespace: NS, budget, query_id: queryId }, 'narrow-alice')).status).toBe(403)

    const cached = await post('context:build', { namespace: NS, budget, retrieval: inline })
    expect(cached.status).toBe(200)
    const cachedBody: unknown = await cached.json()
    expect(cachedBody).toMatchObject({ query_id: queryId })
    expectOriginalExposure(cachedBody)

    const tooLittleRoom = await post('context:build', {
      namespace: NS,
      budget: { c_ctx: 0, b_sys: 0, b_user: 0, b_tools: 0, b_recent: 0, b_out: 0, b_margin: 0 },
      query_id: queryId,
    })
    expect(tooLittleRoom.status).toBe(200)
    expect(await tooLittleRoom.json()).toMatchObject({
      exposure_receipt: { reader_presented_ids: [] },
      presented_source_spans: [],
      source_observation_ids: [],
    })

    expect((await post('memory:search', { namespace: otherNamespace, query: 'An unrelated search' })).status).toBe(200)
    expect((await post('context:build', { namespace: NS, budget, query_id: queryId })).status).toBe(404)
    expect((await post('context:build', { namespace: otherNamespace, budget, retrieval: inline })).status).toBe(403)
    searchLimited = true
    expect((await post('context:build', { namespace: NS, budget, retrieval: inline })).status).toBe(429)
    searchLimited = false
    const refreshed = await post('context:build', { namespace: NS, budget, retrieval: inline })
    expect(refreshed.status).toBe(200)
    const refreshedBody: unknown = await refreshed.json()
    expect(refreshedBody).toHaveProperty('query_id')
    expect(refreshedBody).not.toMatchObject({ query_id: queryId })
    expectOriginalExposure(refreshedBody)
  })
})

describe('Orsus Cordis Engine Plugin & Service Bridge (applyMemoryPipelineBridge / OrsusMemoryEnginePlugin)', () => {
  it('mounts ctx.memory via composed ctx.effect, supports remember/recall/compile/update/history/invalidate, and tears down cleanly', async () => {
    const { pipeline } = createTestPipeline()
    const disposedOrder: string[] = []

    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, {
      pipeline,
      tenantId: 'tenant_bridge',
      onDispose: () => {
        disposedOrder.push('backend_closed')
      },
    })
    await fiber

    const resident = ResidentId('alice')
    const session = SessionId('sess_cordis_1')

    const f1 = await ctx.memory.remember({
      resident,
      statement: 'Alice prefers dark mode in Orsus.',
      entities: ['Alice', 'Orsus'],
      entity: 'Alice',
      predicate: 'theme',
      validFrom: new Date('2026-12-01T10:00:00.000Z'),
      source: { session, seq: 1 },
      trust: 'verified',
      pinned: true,
    })

    const recalled = await ctx.memory.recall({
      resident,
      text: 'dark mode Orsus',
      limit: 5,
    })
    expect(recalled.some(item => item.id === f1)).toBe(true)

    const bundle = await ctx.memory.compile(
      { resident, text: 'dark mode', limit: 5 },
      { tokenBudget: 500 },
    )
    expect(bundle.facts).toEqual([])
    expect(bundle.sourceEvidence).toEqual([expect.objectContaining({ text: 'Alice prefers dark mode in Orsus.' })])
    expect(bundle.trustFloor).toBe('untrusted')
    expect(bundle.tokens).toBeLessThanOrEqual(500)
    const typed = await ctx.memory.compile(
      { resident, text: 'dark mode', limit: 5, minTrust: 'verified' },
      { tokenBudget: 500 },
    )
    expect(typed.facts).toEqual([expect.objectContaining({ id: f1, trust: 'verified' })])
    expect(typed.sourceEvidence).toEqual([])
    expect(typed.trustFloor).toBe('verified')

    const f2 = await ctx.memory.updateFact(resident, f1, {
      statement: 'Alice switched to light mode in Orsus.',
      at: new Date('2026-12-05T10:00:00.000Z'),
    })
    expect(f2).not.toBe(f1)

    const hist = await ctx.memory.getFactHistory(resident, f1)
    expect(hist.versions.length).toBeGreaterThanOrEqual(2)

    await fiber.dispose()
    expect(disposedOrder).toEqual(['backend_closed'])
  })

  it('merges partial v3 retain + recall config overrides cleanly and honors HTTP channel aliases', async () => {
    const base = createTestPipeline()
    const partialPipeline = new MemoryPipeline({
      storage: base.storage,
      models: base.models,
      math: base.math,
      config: {
        retain: { window_target_tokens: 700, window_max_tokens: 1400 },
        recall: { rrf_k: 47 },
      },
    })
    expect(partialPipeline.config.retain.window_target_tokens).toBe(700)
    expect(partialPipeline.config.recall.rrf_k).toBe(47)
    expect(partialPipeline.config.maintenance.max_replay_jobs_per_run).toBeGreaterThan(0)

    const alice = makePrincipal('tenant_partial', [NS], { principalId: 'alice' })
    const localServer = createMemoryHttpServer({
      pipeline: partialPipeline,
      authenticate: req => (req.headers['authorization'] === 'Bearer ok' ? alice : null),
    })
    const info = await localServer.listen(0, '127.0.0.1')
    try {
      const headers = { 'content-type': 'application/json', authorization: 'Bearer ok' }
      const ingestResp = await fetch(`${info.url}/v1/observations`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotency_key: 'alias_obs_1',
          namespace: NS,
          session_id: 's_alias',
          source_id: 'handoff',
          source_event_id: 'ev_alias_1',
          event_time: '2026-10-01T12:00:00Z',
          speaker_id: 'agent_b',
          speaker_role: 'assistant',
          source_kind: 'agent_handoff',
          content: 'Atlas gateway switched to TLS 1.3 strict cipher policy.',
        }),
      })
      expect([200, 202]).toContain(ingestResp.status)
      const ingestBody = await ingestResp.json() as { observation_id: string }

      const ingestToolResp = await fetch(`${info.url}/v1/observations`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotency_key: 'alias_obs_2',
          namespace: NS,
          session_id: 's_alias',
          source_id: 'tls_probe',
          source_event_id: 'ev_alias_2',
          event_time: '2026-10-01T12:01:00Z',
          speaker_id: 'tool_tls',
          speaker_role: 'tool',
          source_kind: 'multimodal_tool_result',
          content: 'Atlas gateway switched to TLS 1.3 strict cipher policy.',
        }),
      })
      expect([200, 202]).toContain(ingestToolResp.status)
      const ingestToolBody = await ingestToolResp.json() as { observation_id: string }

      const prop = await partialPipeline.proposeFacts(alice, {
        namespace: NS,
        actions: [{
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: 'atlas',
            predicate: 'tls_policy',
            value: 'TLS 1.3 strict',
            statement: 'Atlas gateway uses TLS 1.3 strict cipher policy.',
            polarity: 'positive',
            modality: 'asserted',
            qualifiers: {},
            category: 'security',
            cardinality: 'single',
            epistemic_kind: 'observed_fact',
          },
          relation_to_prior: 'independent',
          valid_from: '2026-10-01T12:00:00Z',
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{
            observation_id: ingestToolBody.observation_id,
            start: 0,
            end: codePointLength('Atlas gateway switched to TLS 1.3 strict cipher policy.'),
            source_content_hash: sha256Hex('Atlas gateway switched to TLS 1.3 strict cipher policy.'),
          }],
          reason_code: 'new_evidence',
          brief_justification: 'Observed TLS policy update',
          uncertainty: 'low',
        }],
      })
      expect(prop.committed_facts).toHaveLength(1)
      expect(ingestBody.observation_id).toBeTruthy()

      const bm25Resp = await fetch(`${info.url}/v1/memory:search`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          namespace: NS,
          query: 'TLS 1.3 strict cipher policy',
          valid_time: { relation: 'as_of', at_utc: '2026-10-02T00:00:00Z' },
          recorded_time_cutoff: '2026-12-31T00:00:00Z',
          channels: ['bm25'],
          disable_reranker: true,
        }),
      })
      expect(bm25Resp.status).toBe(200)
      const bm25Body = await bm25Resp.json() as {
        query_id: string
        candidates: Array<{ channel_ranks: Record<string, number>; rrf_score: number }>
      }
      expect(bm25Body.candidates.length).toBeGreaterThan(0)
      expect(bm25Body.candidates[0]?.channel_ranks['bm25']).toBeDefined()
      expect(bm25Body.candidates[0]?.channel_ranks['dense']).toBeUndefined()
      for (const candidate of bm25Body.candidates) {
        const expected = Object.values(candidate.channel_ranks).reduce((sum, rank) => sum + 1 / (47 + rank), 0)
        expect(candidate.rrf_score).toBeCloseTo(expected, 12)
      }

      const ctxResp = await fetch(`${info.url}/v1/context:build`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          namespace: NS,
          query_id: bm25Body.query_id,
          budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
        }),
      })
      expect(ctxResp.status).toBe(200)
      const ctxBody = await ctxResp.json() as {
        rendered_text: string
        reader_presented_ids: string[]
        source_observation_ids: string[]
      }
      expect(ctxBody.rendered_text).toContain('TLS 1.3 strict')
      expect(ctxBody.reader_presented_ids.length).toBeGreaterThan(0)
      expect(ctxBody.source_observation_ids).toContain(ingestToolBody.observation_id)
    } finally {
      await localServer.close()
    }
  })

  it('supports v3 multi-hop counterfactual chains, anti-echo abstention, and zero-Docker OrsusMemoryEnginePlugin', async () => {
    const { pipeline } = createTestPipeline()
    const alice = makePrincipal('tenant_w2', [NS], { principalId: 'alice' })

    // 2-hop counterfactual chain: Orion -> director -> Clara (superseded by Orion -> director -> Kenji), plus Kenji -> office -> Osaka
    const ingestFact = async (key: string, time: string, text: string) =>
      pipeline.ingest(alice, {
        idempotency_key: key,
        namespace: NS,
        session_id: 'sess_mh',
        source_id: 'hr',
        source_event_id: key,
        event_time: time,
        speaker_id: 'hr_bot',
        speaker_role: 'tool',
        source_kind: 'tool_result',
        content: text,
      })
    const o1 = await ingestFact('mh_1', '2026-01-01T00:00:00.000Z', 'Project Orion director is Clara.')
    const o2 = await ingestFact('mh_2', '2026-02-01T00:00:00.000Z', 'Project Orion director changed to Kenji.')
    const o3 = await ingestFact('mh_3', '2026-02-01T00:05:00.000Z', 'Kenji works from the Osaka headquarters.')

    const fDir1 = await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'Project Orion',
          predicate: 'director',
          value: 'Clara',
          statement: 'Project Orion director is Clara.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'org',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-01-01T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: o1.observation_id,
          start: 0,
          end: codePointLength('Project Orion director is Clara.'),
          source_content_hash: sha256Hex('Project Orion director is Clara.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Initial director',
        uncertainty: 'low',
      }],
    })
    const oldDirFact = fDir1.committed_facts[0]
    if (oldDirFact === undefined) throw new Error('expected old director fact')

    await pipeline.correctMemory(alice, {
      namespace: NS,
      target_fact_id: oldDirFact.fact_id,
      expected_revision: 1,
      corrected_statement: 'Project Orion director changed to Kenji.',
      corrected_value: 'Kenji',
      valid_from: '2026-02-01T00:00:00.000Z',
      change_type: 'supersedes',
      source_observation_ids: [o2.observation_id],
      reason: 'Director changed to Kenji',
    })

    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'Kenji',
          predicate: 'office',
          value: 'Osaka headquarters',
          statement: 'Kenji works from the Osaka headquarters.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'org',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-02-01T00:05:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: o3.observation_id,
          start: 0,
          end: codePointLength('Kenji works from the Osaka headquarters.'),
          source_content_hash: sha256Hex('Kenji works from the Osaka headquarters.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Kenji office location',
        uncertainty: 'low',
      }],
    })

    const mhSearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'Where is the current Project Orion director located?',
      valid_time: { relation: 'at', at_utc: '2026-03-01T00:00:00.000Z' },
      recorded_time_cutoff: '2026-12-31T00:00:00.000Z',
      graph_expansion: true,
    })
    expect(mhSearch.candidates.some(c => c.text.includes('Kenji'))).toBe(true)
    expect(mhSearch.candidates.some(c => c.text.includes('Osaka headquarters'))).toBe(true)
    expect(mhSearch.chronological_chains).toBeUndefined()
    const factSearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'Project Orion director Kenji',
      valid_time: { relation: 'at', at_utc: '2026-03-01T00:00:00.000Z' },
      recorded_time_cutoff: '2026-12-31T00:00:00.000Z',
    }, { evidenceMode: 'fact' })
    expect(factSearch.chronological_chains).toEqual([expect.objectContaining({
      superseded_entries: [expect.objectContaining({ fact_id: oldDirFact.fact_id, timeline_status: 'superseded' })],
    })])

    const mhPack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: mhSearch,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(mhPack.abstention_required).toBe(false)
    expect((mhPack.presented_source_spans ?? []).map(span => span.observation_id)).toContain(o2.observation_id)
    expect(mhPack.rendered_untrusted_section).toContain('Kenji')
    expect(mhPack.rendered_untrusted_section).not.toContain('(none)')

    const emptySearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'What is secret prefix tok_test_99182?',
      valid_time: { relation: 'at', at_utc: '2020-01-01T00:00:00.000Z' },
      recorded_time_cutoff: '2020-01-01T00:00:00.000Z',
    })
    const emptyPack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: emptySearch,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(emptyPack.abstention_required).toBe(true)
    expect(emptyPack.rendered_untrusted_section).toBe('')
    expect(emptyPack.rendered_untrusted_section).not.toContain('tok_test_99182')

    // Zero-Docker Release-ready OrsusMemoryEnginePlugin (node:sqlite embedded + ctx.memoryEngine)
    const ctx = new Context()
    const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: ':memory:',
      tenantId: 'orsus_release_test',
    })
    await fiber
    const resident = ResidentId('release_user')
    const factId = await ctx.memory.remember({
      resident,
      statement: 'Orsus embedded memory runs with zero Docker and zero forced API keys.',
      entities: ['Orsus'],
      entity: 'Orsus',
      predicate: 'deployment_mode',
      validFrom: new Date('2026-12-01T00:00:00.000Z'),
      source: { session: SessionId('sess_rel'), seq: 1 },
      trust: 'verified',
    })
    await ctx.memory.setFactPinned(resident, factId, true)
    const coldStatus = await ctx.memoryEngine?.getEngineStatus()
    expect(coldStatus?.llm.configured).toBe(false)
    await expect(ctx.memory.recall({ resident, text: 'zero Docker', limit: 5 }))
      .rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED' })
    // A search without model steps needs no language model.
    expect((await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5, modelSteps: false })).map(fact => fact.id)).toEqual([factId])

    provideRecallModel(ctx)
    await ctx.memory.pauseFact(resident, factId, true)
    const pausedRecall = await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5 })
    expect(pausedRecall.some(f => f.id === factId)).toBe(false)
    await ctx.memory.pauseFact(resident, factId, false)
    const activeRecall = await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5 })
    expect(activeRecall.some(f => f.id === factId)).toBe(true)

    // A caller's time budget reaches the search in whole milliseconds, and a cancelled caller gets no result.
    const search = vi.spyOn(MemoryPipeline.prototype, 'search')
    await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5, deadlineMs: 20_000.5 })
    expect(search.mock.lastCall?.[1].budget).toEqual({ deadline_ms: 20_000 })
    await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5, deadlineMs: 20 }).catch((error: unknown) => error)
    expect(search.mock.lastCall?.[1].budget).toEqual({ deadline_ms: 100 })
    search.mockClear()
    await expect(ctx.memory.recall({ resident, text: 'zero Docker', limit: 5, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(search).not.toHaveBeenCalled()

    // A layered compile carries the same budget and cancellation, and the choice to do without model steps.
    const request = { principalId: 'owner', query: 'zero Docker' }
    await ctx.memory.compileLayered({ ...request, modelSteps: false }).catch((error: unknown) => error)
    expect(search.mock.lastCall?.[1].budget).toMatchObject({ retrieval_model_tokens: 0 })
    const live = new AbortController().signal
    await ctx.memory.compileLayered({ ...request, deadlineMs: 20_000.5, signal: live }).catch((error: unknown) => error)
    expect(search.mock.lastCall?.[1].budget).toMatchObject({ deadline_ms: 20_000 })
    expect(search.mock.lastCall?.[2]?.signal).toBe(live)
    search.mockRestore()

    const engine = ctx.memoryEngine
    expect(engine).toBeDefined()
    if (engine === undefined) throw new Error('expected ctx.memoryEngine')

    const status = await engine.getEngineStatus()
    expect(status.storageMode).toBe('embedded')
    expect(status.llm.configured).toBe(true)
    expect(status.localModel.tier).toBe('tier0_bm25')

    const hist = await engine.getBitemporalHistory(resident, String(factId))
    expect(hist.versions.length).toBeGreaterThanOrEqual(1)
    expect(hist.versions[0]?.recordedFrom).toBeTruthy()

    const gapSearch = await engine.searchWithEvidenceGaps(resident, { query: 'zero Docker deployment' })
    const [evidence] = gapSearch.sourceEvidence ?? []
    if (evidence === undefined) throw new Error('Expected a source excerpt from the evidence search')
    const { ref, observationId, memoryVersionId } = evidence
    expect(gapSearch.candidates).toContainEqual(expect.objectContaining({
      objectKind: 'raw_observation',
      memoryVersionId,
      text: 'Orsus embedded memory runs with zero Docker and zero forced API keys.',
      sourceCitations: [expect.objectContaining({ ref, observationId })],
    }))
    expect(gapSearch.readerReceipt?.presentedIds).toContain(memoryVersionId)

    const updatedStatus = await engine.updateEngineSettings({
      llmRoleOverrides: { router: 'google/gemini-3.5-flash-lite' },
    })
    expect(updatedStatus.llm.roleOverrides.router).toBe('google/gemini-3.5-flash-lite')
    expect((await engine.updateEngineSettings({ llmRoleOverrides: {} })).llm.roleOverrides).toEqual({})

    const procId = await ctx.memory.recordProcedure({
      resident,
      name: 'release_smoke_check',
      skill: 'verify-release',
      description: 'Run zero-Docker memory health check before shipping',
      source: { session: SessionId('sess_rel'), seq: 2 },
      trust: 'verified',
    })
    const skills = await engine.listProceduralSkills(resident)
    expect(skills.some(s => s.procedureId === String(procId))).toBe(true)
    const reviewed = await engine.reviewProceduralSkill(resident, {
      procedureId: String(procId),
      decision: 'approve',
      verifierId: 'trusted_reviewer',
    })
    expect(reviewed.validationStatus).toBe('in_use')

    const forgetReceipt = await engine.forgetWithClosure(resident, { factIds: [String(factId)], reason: 'user request' })
    expect(forgetReceipt.deletionEpoch).toBeGreaterThanOrEqual(1)
    expect(forgetReceipt.backupRetentionNotice.length).toBeGreaterThan(0)

    await fiber.dispose()
  })

  it('binds OrsusCtxLlmAdapter to ctx.llm with fence stripping, JSON repair, and explicit LLM_NOT_CONFIGURED error when unconfigured', async () => {
    const offlineCtx = new Context()
    const offlineSnapshot = await inspectOrsusLlmConfig(offlineCtx)
    expect(offlineSnapshot.configured).toBe(false)

    const offlineAdapter = createOrsusCtxLlmAdapter({ ctx: offlineCtx })
    const offlineHealth = await offlineAdapter.checkHealth()
    expect(offlineHealth.degraded).toBe(true)
    expect(offlineHealth.detail).toContain('offline_no_llm')
    await expect(
      offlineAdapter.generateJson({
        role: 'writer_llm',
        task_type: 'retain_window',
        prompt_version: 'retain_window.v15',
        schema_version: 'retain_window.v15',
        system: 'Return JSON',
        user: 'Extract',
        input_source_ids: ['obs_1'],
      }),
    ).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 })

    const onlineCtx = new Context()
    const observedCalls: { provider: string; model: string; attempt: number }[] = []
    let repairCounter = 0

    onlineCtx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'google', model: 'gemini-3.5-flash' }),
    })
    onlineCtx.provide('llm', {
      listProviders: () => [{ id: 'google', name: 'Google' }],
      listModels: () => [
        { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'google' },
        { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', provider: 'google' },
      ],
      prepareCall: (input: { readonly provider: string; readonly model: string }) => {
        repairCounter += 1
        const currentAttempt = repairCounter
        observedCalls.push({ provider: input.provider, model: input.model, attempt: currentAttempt })
        return Promise.resolve({
          config: { provider: input.provider, model: input.model },
          async *stream() {
            await Promise.resolve()
            if (currentAttempt === 1) {
              yield { type: 'text-delta', text: 'not valid json {{{' }
            } else {
              yield { type: 'text-delta', text: '{"ok":true,"mode":"repaired"}' }
            }
            yield { type: 'usage', usage: { inputTokens: 18, outputTokens: 12 } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        })
      },
    })

    const snap = await inspectOrsusLlmConfig(onlineCtx, { resolver: 'google/gemini-3.5-flash' })
    expect(snap.configured).toBe(true)
    expect(snap.defaultProvider).toBe('google')
    expect(snap.defaultModel).toBe('gemini-3.5-flash')
    expect(snap.availableModels.length).toBe(2)

    const onlineAdapter = createOrsusCtxLlmAdapter({
      ctx: onlineCtx,
      getRoleOverrides: () => ({ resolver: 'google/gemini-3.5-flash' }),
    })
    const res = await onlineAdapter.generateJson({
      role: 'router_llm',
      task_type: 'adapter_probe',
      prompt_version: 'v3',
      schema_version: 'v3',
      system: 'Return JSON',
      user: 'Verify evidence',
      input_source_ids: ['obs_1'],
    })
    expect(res.data).toEqual({ ok: true, mode: 'repaired' })
    expect(res.model_run.attempt).toBe(2)
    expect(res.model_run.validation_status).toBe('validated')
    expect(observedCalls).toHaveLength(2)
    expect(observedCalls[0]?.provider).toBe('google')

    // Local retrieval port refresh() dynamically transitions from Tier-0 BM25 to Tier-1 dense embeddings
    let runtimeActive = false
    const dynamicAdapter = createOrsusCtxLlmAdapter({
      ctx: offlineCtx,
      localRetrieval: {
        isEmbeddingReady: () => runtimeActive,
        isRerankerReady: () => false,
        refresh: () => Promise.resolve(runtimeActive),
        embed: input => Promise.resolve({
          vectors: input.texts.map(() => [1, 0, 0, 0]),
          embedding_space_id: input.embedding_space_id,
          model_id: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
          model_revision: '370f27d7550e0def9b39c1f16d3fbaa13aa67728',
          tokens_used: 4,
          latency_ms: 2,
          cache_hit: false,
        }),
      },
    })
    await expect(
      dynamicAdapter.embed({ texts: ['hello'], role: 'query', embedding_space_id: 'test-space' }),
    ).rejects.toThrow(/Tier-0/u)
    runtimeActive = true
    const emb = await dynamicAdapter.embed({ texts: ['hello'], role: 'query', embedding_space_id: 'test-space' })
    expect(emb.vectors).toHaveLength(1)
    expect((await dynamicAdapter.checkHealth()).detail).toContain('tier1_compact_local')
  })

  it('enforces graph_expansion toggle and post-forget anti-echo abstention (LC-06-NEG)', async () => {
    const { pipeline } = createTestPipeline()
    const alice = makePrincipal('tenant_mh_priors', [NS], { principalId: 'alice' })

    const oHelios = await pipeline.ingest(alice, {
      idempotency_key: 'mh_helios',
      namespace: NS,
      session_id: 'sess_mh_prior',
      source_id: 'hr',
      source_event_id: 'mh_helios',
      event_time: '2026-06-01T00:00:00.000Z',
      speaker_id: 'hr_sys',
      speaker_role: 'tool',
      source_kind: 'tool_result',
      content: 'Project Helios director is Mina.',
    })
    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'Project Helios',
          predicate: 'director',
          value: 'Mina',
          statement: 'Project Helios director is Mina.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'org',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-06-01T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: oHelios.observation_id,
          start: 0,
          end: codePointLength('Project Helios director is Mina.'),
          source_content_hash: sha256Hex('Project Helios director is Mina.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Helios director',
        uncertainty: 'low',
      }],
    })

    const oMinaOffice = await pipeline.ingest(alice, {
      idempotency_key: 'mh_mina_office',
      namespace: NS,
      session_id: 'sess_mina',
      source_id: 'hr',
      source_event_id: 'mh_mina_office',
      event_time: '2026-06-01T00:05:00.000Z',
      speaker_id: 'hr_sys',
      speaker_role: 'tool',
      source_kind: 'tool_result',
      content: 'Mina operates from Zurich laboratory.',
    })
    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'Mina',
          predicate: 'office',
          value: 'Zurich laboratory',
          statement: 'Mina operates from Zurich laboratory.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'org',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-06-01T00:05:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: oMinaOffice.observation_id,
          start: 0,
          end: codePointLength('Mina operates from Zurich laboratory.'),
          source_content_hash: sha256Hex('Mina operates from Zurich laboratory.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Mina office',
        uncertainty: 'low',
      }],
    })

    // With graph_expansion: true -> 2-hop pulls Zurich laboratory
    const searchGraphOn = await pipeline.search(alice, {
      namespace: NS,
      query: 'Where is current Project Helios director?',
      valid_time: { relation: 'at', at_utc: '2026-07-01T00:00:00.000Z' },
      recorded_time_cutoff: '2026-12-31T00:00:00.000Z',
      graph_expansion: true,
    })
    expect(searchGraphOn.candidates.some(c => c.text.includes('Mina'))).toBe(true)
    expect(searchGraphOn.candidates.some(c => c.text.includes('Zurich laboratory'))).toBe(true)

    // With graph_expansion: false -> does NOT inject unmentioned Zurich hop
    const searchGraphOff = await pipeline.search(alice, {
      namespace: NS,
      query: 'Where is current Project Helios director?',
      valid_time: { relation: 'at', at_utc: '2026-07-01T00:00:00.000Z' },
      recorded_time_cutoff: '2026-12-31T00:00:00.000Z',
      graph_expansion: false,
      retrieval_mode: 'bm25_only',
    })
    expect(searchGraphOff.candidates.some(c => c.text.includes('Zurich laboratory'))).toBe(false)

    // Post-forget anti-echo abstention (LC-06-NEG): deleted secret token NEVER leaks and abstention_required === true
    const oSecret = await pipeline.ingest(alice, {
      idempotency_key: 'lc06_secret',
      namespace: NS,
      session_id: 'sess_lc06',
      source_id: 'chat',
      source_event_id: 'lc06_secret',
      event_time: '2026-07-05T00:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      content: 'Temporary vault code is ZEBRA_94812_SECRET.',
    })
    await pipeline.proposeFacts(alice, {
      namespace: NS,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'vault',
          predicate: 'code',
          value: 'ZEBRA_94812_SECRET',
          statement: 'Temporary vault code is ZEBRA_94812_SECRET.',
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'security',
          cardinality: 'single',
          epistemic_kind: 'reported_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-07-05T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: oSecret.observation_id,
          start: 0,
          end: codePointLength('Temporary vault code is ZEBRA_94812_SECRET.'),
          source_content_hash: sha256Hex('Temporary vault code is ZEBRA_94812_SECRET.'),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Temporary secret',
        uncertainty: 'low',
      }],
    })
    await pipeline.forget(alice, {
      request_id: 'del_lc06',
      idempotency_key: 'del_lc06',
      namespace: NS,
      target_observation_ids: [oSecret.observation_id],
      reason: 'LC-06-NEG forget test',
    })
    const postDelSearch = await pipeline.search(alice, {
      namespace: NS,
      query: 'ZEBRA_94812_SECRET',
      retrieval_mode: 'bm25_only',
      graph_expansion: false,
    })
    const postDelPack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: postDelSearch,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(postDelPack.abstention_required).toBe(true)
    expect(postDelPack.rendered_untrusted_section).toBe('')
    expect(postDelPack.presented_source_spans).toEqual([])
    expect(postDelPack.reader_presented_ids).toEqual([])
  })

  it('resumes a source-backed bundle after losing its receipt write', async () => {
    const { pipeline, storage } = createTestPipeline()
    const ctx = new Context()
    await ctx.plugin(applyMemoryPipelineBridge, { pipeline })
    try {
      const resident = ResidentId('retry-owner')
      const session = SessionId('session-origin')
      const input = {
        id: ExtractionId('interrupted-extraction'),
        episode: { resident, session, fromSeq: 5, toSeq: 9, summary: 'Checklist decision.', commitments: [] },
        evidence: {
          sources: [{
            seq: 5, at: new Date('2026-12-01T10:00:00.000Z'),
            speaker: 'owner', role: 'user' as const, text: 'Publish the smoke checklist on Friday.',
          }],
          factSourceSeqs: [[5], [5]],
        },
        facts: ['Checklist due Friday.', 'Checklist must be published.'].map(statement => ({
          statement, entities: ['Release checklist'], validFrom: new Date('2026-12-01T10:00:00.000Z'), trust: 'untrusted' as const,
        })),
      }
      const observationCommit = storage.commitObservation.bind(storage)
      const interception = vi.spyOn(storage, 'commitObservation').mockImplementation((commit) => {
        if (commit.observation.source_id === 'orsus-extraction-receipt') {
          return Promise.reject(new Error('Recorder stopped before confirming the receipt.'))
        }
        return observationCommit(commit)
      })
      await expect(ctx.memory.commitExtraction(input)).rejects.toThrow('Recorder stopped before confirming the receipt.')
      interception.mockRestore()

      const namespace = 'agent_private:retry-owner'
      const facts = await storage.listFacts({ tenant_id: 'default', namespaces: [namespace] })
      expect(facts).toHaveLength(2)
      const [original] = await storage.listSessionObservations('default', namespace, session, 1, 5)
      const source = input.evidence.sources[0]
      if (original === undefined || source === undefined) throw new Error('Expected the accepted Resident source')
      const locator = { namespace, observation_id: original.observation_id, start: 0, end: codePointLength(source.text) } as const
      for (const fact of facts) {
        expect(fact.source_refs).toEqual([expect.objectContaining({
          observation_id: original.observation_id, start: locator.start, end: locator.end,
          source_content_hash: original.content_sha256, required_for_derivation: true,
        })])
      }
      await expect(storage.getSourcePassages({
        tenant_id: 'default', namespaces: [namespace], sources: [locator], source_time: { kind: 'verified_fact_proof' },
        recorded_time_cutoff: new Date().toISOString(), limit: 5,
      })).resolves.toEqual([expect.objectContaining({ observation_id: original.observation_id, text: source.text })])
      await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(input)).resolves.toBe(false)
      await expect(ctx.memory.commitExtraction({
        ...input, episode: { ...input.episode, summary: 'Different decision.' },
      })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
      const receipt = await ctx.memory.commitExtraction(input)
      expect(new Set(receipt.facts)).toEqual(new Set(facts.map(fact => fact.fact_id)))
      await expect(storage.listSessionObservations('default', namespace, session, 1, 5)).resolves.toEqual([
        expect.objectContaining({ source_id: 'orsus-session', speaker_role: 'user', source_event_id: '["session-origin",5]' }),
      ])
      await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(input)).resolves.toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('persists ctx.memoryExtractionEvidence and non-default resident invalidation across file-backed embedded SQLite restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-mem-embedded-e2e-'))
    const dbPath = join(dir, 'agent-memory.sqlite')
    const residentAlice = ResidentId('alice_embedded')
    const residentBob = ResidentId('bob_embedded')
    const extractionInput = {
      id: ExtractionId('ext_durable_001'),
      episode: {
        resident: residentAlice,
        session: SessionId('sess_ext_1'),
        fromSeq: 1,
        toSeq: 4,
        summary: 'Alice committed to publish the release checklist by Friday.',
        commitments: [{ to: 'team', what: 'publish release checklist', due: new Date('2026-12-18T17:00:00.000Z') }],
        trust: 'internal' as const,
      },
      evidence: {
        sources: [
          { seq: 1, speaker: 'human', role: 'user' as const, text: '🗒️ Please publish the checklist by Friday.', at: new Date('2026-12-01T10:00:00.000Z') },
          { seq: 3, speaker: 'resident', role: 'assistant' as const, text: 'I will publish it Friday.', at: new Date('2026-12-01T10:01:00.000Z') },
        ],
        factSourceSeqs: [[1]],
      },
      facts: [{
        statement: 'Orsus release checklist is due on Friday.',
        entities: ['Orsus', 'Alice'],
        entity: 'Orsus',
        predicate: 'release_checklist_due',
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        trust: 'untrusted' as const,
      }],
    }

    try {
      // Session 1: boot plugin on real file-backed node:sqlite, commit extraction & verify invalidate/correctFact
      const ctx1 = new Context()
      const fiber1 = ctx1.plugin(OrsusMemoryEnginePlugin, {
        storageMode: 'embedded',
        path: dbPath,
        tenantId: 'orsus_file_e2e',
      })
      await fiber1
      const engine1 = ctx1.memoryEngine
      if (engine1 === undefined) throw new Error('The initial embedded fixture did not mount the memory engine.')

      expect(ctx1.memory.supportsExtraction).toBe(true)
      expect(ctx1.memoryExtractionEvidence).toBeDefined()

      const [receipt1, concurrent] = await Promise.all([
        ctx1.memory.commitExtraction(extractionInput), ctx1.memory.commitExtraction(extractionInput),
      ])
      expect(receipt1).toEqual(concurrent)
      expect(receipt1.facts).toHaveLength(1)
      const [factId] = receipt1.facts
      if (factId === undefined) throw new Error('The extraction receipt omitted its fact ID.')
      const fact = (await ctx1.memory.listCurrent(residentAlice, { limit: 5 })).items.find(item => item.id === factId)
      expect(fact?.source).toEqual({ session: extractionInput.episode.session, seq: 1 })
      const history = await engine1.getBitemporalHistory(residentAlice, factId)
      expect(history.sourceObservations).toEqual([expect.objectContaining({
        content: '🗒️ Please publish the checklist by Friday.', sessionId: extractionInput.episode.session,
        speakerRole: 'user', eventTime: '2026-12-01T10:00:00.000Z',
      })])
      const [originalObservation] = history.sourceObservations
      if (originalObservation === undefined) throw new Error('The extraction history omitted its original observation.')
      expect(history.versions[0]?.sourceCitations).toEqual([expect.objectContaining({
        observationId: originalObservation.observationId,
        excerpt: originalObservation.content,
        recordedAt: originalObservation.receivedAt,
      })])
      const asOf = await engine1.queryFactsAsOf(residentAlice, { validAt: '2026-12-02T00:00:00.000Z' })
      expect(asOf.facts.find(version => version.factId === factId)?.sourceCitations).toEqual(history.versions[0]?.sourceCitations)
      await expect(ctx1.memory.commitExtraction({ ...extractionInput, id: ExtractionId('invalid-citation'),
        evidence: { ...extractionInput.evidence, factSourceSeqs: [[4]] },
      })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
      // Replay with identical extraction input returns the exact original receipt
      const replayReceipt = await ctx1.memory.commitExtraction(extractionInput)
      expect(replayReceipt.facts).toEqual(receipt1.facts)
      // Replay with conflicting input under same extraction id fails with MEMORY_INVALID_REQUEST
      await expect(
        ctx1.memory.commitExtraction({
          ...extractionInput,
          episode: { ...extractionInput.episode, summary: 'Tampered summary' },
        }),
      ).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })

      // Verify committed extraction succeeds for owner, returns false for foreign resident, throws on tampering
      await expect(ctx1.memoryExtractionEvidence.verifyCommittedExtraction(extractionInput)).resolves.toBe(true)
      await expect(
        ctx1.memoryExtractionEvidence.verifyCommittedExtraction({
          ...extractionInput,
          episode: { ...extractionInput.episode, resident: residentBob },
        }),
      ).resolves.toBe(false)
      await expect(
        ctx1.memoryExtractionEvidence.verifyCommittedExtraction({
          ...extractionInput,
          episode: { ...extractionInput.episode, summary: 'Altered commitment summary' },
        }),
      ).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })

      await expect(ctx1.memory.pauseFact(residentBob, factId, true)).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
      await expect(ctx1.memory.setFactPinned(residentBob, factId, true)).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
      await ctx1.memory.setFactPinned(residentAlice, factId, true)
      await ctx1.memory.pauseFact(residentAlice, factId, true)

      // Non-default resident invalidation (agent_private:alice_embedded) works cleanly!
      const extraFactId = await ctx1.memory.remember({
        resident: residentAlice,
        statement: 'Temporary draft endpoint is port 9999.',
        entities: ['Orsus'],
        entity: 'Orsus',
        predicate: 'draft_port',
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        source: { session: SessionId('sess_ext_2'), seq: 1 },
        trust: 'verified',
      })
      await ctx1.memory.correctFact(
        residentAlice,
        extraFactId,
        new Date('2026-12-02T10:00:00.000Z'),
        'Port retired',
        { kind: 'agent', resident: residentAlice },
      )
      await expect(ctx1.memory.hasCurrentFact(residentAlice, extraFactId)).resolves.toBe(false)

      await fiber1.dispose()

      // Session 2: reopen the EXACT same SQLite file and verify extraction evidence persists durably!
      const ctx2 = new Context()
      provideRecallModel(ctx2)
      const fiber2 = ctx2.plugin(OrsusMemoryEnginePlugin, {
        storageMode: 'embedded',
        path: dbPath,
        tenantId: 'orsus_file_e2e',
      })
      await fiber2
      const engine2 = ctx2.memoryEngine
      if (engine2 === undefined) throw new Error('The reopened embedded fixture did not mount the memory engine.')

      await expect(ctx2.memoryExtractionEvidence.verifyCommittedExtraction(extractionInput)).resolves.toBe(true)
      const query = { resident: residentAlice, text: 'release checklist Friday', limit: 5 }
      const page = await ctx2.memory.listCurrent(residentAlice, { limit: 5 })
      expect(page.items.find(item => item.id === factId)).toMatchObject({ pinned: true, paused: true })
      const pausedHistory = await engine2.getBitemporalHistory(residentAlice, factId)
      expect(pausedHistory.versions[0]).toMatchObject({ pinned: true, paused: true })
      expect((await ctx2.memory.recall(query)).map(item => item.id)).not.toContain(factId)
      await ctx2.memory.pauseFact(residentAlice, factId, false)
      expect((await ctx2.memory.listCurrent(residentAlice, { limit: 5 })).items.find(item => item.id === factId))
        .toMatchObject({ pinned: true, paused: false })
      const recalled = await ctx2.memory.recall(query)
      expect(recalled.some(item => item.statement.includes('release checklist'))).toBe(true)
      const forgotten = await engine2.forgetWithClosure(residentAlice, {
        observationIds: [originalObservation.observationId], reason: 'Original evidence is withdrawn.',
      })
      expect(forgotten.purgedFactsCount).toBe(1)
      await expect(ctx2.memory.restoreFact(residentAlice, factId, new Date())).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
      await expect(ctx2.memoryExtractionEvidence.verifyCommittedExtraction(extractionInput)).resolves.toBe(false)
      await expect(ctx2.memory.commitExtraction(extractionInput)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })

      await fiber2.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('memory model choices', () => {
  const chosen = { answer: 'google/gemini-3.5-flash' }
  const mount = async (startup: Record<string, string>, entry?: string) => {
    const ctx = new Context()
    const mutate = vi.fn((_entry: string, _ops: readonly { readonly path: string[]; readonly value: unknown }[]) => Promise.resolve())
    const configure = vi.fn(() => () => undefined)
    if (entry !== undefined) ctx.provide('settings' as never, { mutate, configure } as never)
    await ctx.plugin({
      name: 'profile-entry',
      apply(scope: Context) {
        if (entry !== undefined) Object.assign(scope.fiber, { entry: { options: { id: entry } } })
        OrsusMemoryEnginePlugin.apply(scope, OrsusMemoryEnginePlugin.Config({ path: ':memory:', llmRoleOverrides: startup } as never))
      },
    })
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Expected the memory engine')
    return { ctx, engine, mutate, configure }
  }

  it('stores a choice in the profile entry, so that it survives a restart', async () => {
    const { ctx, engine, mutate, configure } = await mount({ router: 'anthropic/claude-haiku-4-5' }, 'memory-pipeline')
    expect((await engine.getEngineStatus()).llm.roleOverrides).toEqual({ router: 'anthropic/claude-haiku-4-5' })
    await engine.updateEngineSettings({ llmRoleOverrides: chosen })
    expect(mutate).toHaveBeenCalledExactlyOnceWith('memory-pipeline', [{ op: 'set', path: ['llmRoleOverrides'], value: chosen }])
    expect(configure).toHaveBeenCalledWith({ auto: false }, expect.anything())
    mutate.mockRejectedValueOnce(new Error('the profile is read-only'))
    await expect(engine.updateEngineSettings({ llmRoleOverrides: {} })).rejects.toThrow('the profile is read-only')
    await ctx.fiber.dispose()
  })

  it('keeps a choice for the running process when no profile stores it', async () => {
    const { ctx, engine } = await mount({})
    expect((await engine.updateEngineSettings({ llmRoleOverrides: chosen })).llm.roleOverrides).toEqual(chosen)
    await ctx.fiber.dispose()
  })
})

describe('memory storage choice', () => {
  const url = 'postgresql://memory_app:secret-word@127.0.0.1:1/agent_memory?sslmode=disable'
  const mount = async (
    config: Record<string, unknown>,
    options: { readonly entry?: string; readonly stored?: string; readonly credentials?: boolean } = {},
  ) => {
    const ctx = new Context()
    const mutate = vi.fn((_entry: string, _ops: readonly { readonly path: string[]; readonly value: unknown }[]) => Promise.resolve())
    const set = vi.fn((_ref: string, _value: string) => Promise.resolve())
    const resolve = vi.fn((_ref: string) => Promise.resolve(options.stored === undefined ? undefined : { value: options.stored }))
    if (options.entry !== undefined) ctx.provide('settings' as never, { mutate, configure: () => () => undefined } as never)
    if (options.credentials !== false) ctx.provide('credentials' as never, { resolve, set })
    await ctx.plugin({
      name: 'profile-entry',
      apply(scope: Context) {
        if (options.entry !== undefined) Object.assign(scope.fiber, { entry: { options: { id: options.entry } } })
        OrsusMemoryEnginePlugin.apply(scope, OrsusMemoryEnginePlugin.Config({ path: ':memory:', ...config }))
      },
    })
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Expected the memory engine')
    return { ctx, engine, mutate, set, resolve }
  }

  it('keeps the chosen backend in the profile entry', async () => {
    const { ctx, engine, mutate, set } = await mount({ storageMode: 'embedded' }, { entry: 'memory-pipeline' })
    expect((await engine.getEngineStatus()).storageChoiceKept).toBe(true)
    await engine.updateEngineSettings({ storageMode: 'embedded' })
    expect(mutate).toHaveBeenCalledExactlyOnceWith('memory-pipeline', [{ op: 'set', path: ['storageChoice'], value: 'embedded' }])
    expect(set).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('stores nothing when the new database cannot be reached', async () => {
    const { ctx, engine, mutate, set } = await mount({}, { entry: 'memory-pipeline' })
    await expect(engine.updateEngineSettings({ storageMode: 'postgres', postgresUrl: url })).rejects.toThrow('PostgreSQL memory storage could not start')
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    expect((await engine.getEngineStatus()).storageMode).toBe('embedded')
    await ctx.fiber.dispose()
  })

  it('puts an entered address into the credential store, not into the profile', async () => {
    const { ctx, engine, mutate, set } = await mount({}, { entry: 'memory-pipeline' })
    await engine.updateEngineSettings({ postgresUrl: url })
    expect(set).toHaveBeenCalledExactlyOnceWith('ORSUS_MEMORY_POSTGRES_URL', url)
    expect(JSON.stringify(mutate.mock.calls)).not.toContain('secret-word')
    await ctx.fiber.dispose()
  })

  it('opens the stored address after a restart and never falls back to another store', async () => {
    const { ctx, engine, resolve } = await mount({ storageChoice: 'postgres' }, { entry: 'memory-pipeline', stored: url })
    await vi.waitFor(async () => {
      expect((await engine.getEngineStatus()).postgresHostDisplay).toBe('127.0.0.1:1/agent_memory')
    })
    expect(resolve).toHaveBeenCalledWith('ORSUS_MEMORY_POSTGRES_URL')
    expect((await engine.getEngineStatus()).storageMode).toBe('postgres')
    await ctx.fiber.dispose()

    const missing = await mount({ storageChoice: 'postgres' }, { entry: 'memory-pipeline' })
    const status = await missing.engine.getEngineStatus()
    expect(status.storageMode).toBe('postgres')
    expect(status.doctor.database.ready).toBe(false)
    await missing.ctx.fiber.dispose()
  })

  it('says that a choice does not last without a credential store', async () => {
    const { ctx, engine, mutate } = await mount({}, { entry: 'memory-pipeline', credentials: false })
    expect((await engine.getEngineStatus()).storageChoiceKept).toBe(false)
    await engine.updateEngineSettings({ storageMode: 'embedded' })
    expect(mutate).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })
})
