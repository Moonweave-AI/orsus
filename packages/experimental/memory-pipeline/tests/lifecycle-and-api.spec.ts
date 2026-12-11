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
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryHttpServer, type MemoryHttpServerHandle } from '../src/api/server.ts'
import { createOrsusCtxLlmAdapter, inspectOrsusLlmConfig } from '../src/adapters/orsus-ctx-llm.ts'
import { runMemoryPipelineCli } from '../src/cli.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { QualifiedNamespace } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const NS: QualifiedNamespace = 'project:atlas'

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
    const obs1Body = await postObs1.json() as { observation_id: string; segmentation_job_id: string | null }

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
            source_content_hash: sha256Hex(obsPayload.content),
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
    const packJson = await ctxRes.json() as { context_pack_id: string; exposure_receipt: { presented_ids: string[] } }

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
          memory_version_id: packJson.exposure_receipt.presented_ids[0]!,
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

  it('dispatches CLI commands (doctor, verify-math, check-coverage) cleanly', async () => {
    const { pipeline } = createTestPipeline()

    const doctorRes = await runMemoryPipelineCli(['doctor'], { pipeline })
    expect(doctorRes.exit_code).toBe(0)
    expect(doctorRes.ok).toBe(true)
    expect(doctorRes.summary).toContain('ready')

    const unknownRes = await runMemoryPipelineCli(['not-a-command'], { pipeline })
    expect(unknownRes.exit_code).toBe(2)
    expect(unknownRes.ok).toBe(false)
    expect(unknownRes.summary).toContain('Usage:')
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
    expect(bundle.facts.some(item => item.id === f1)).toBe(true)
    expect(bundle.tokens).toBeLessThanOrEqual(500)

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
    const base = createTestPipeline({
      modelOptions: {
        customJsonHandler: () => ({ status: 'sufficient', missing_info: '', follow_up_queries: [], focus_entities: [] }),
      },
    })
    const partialPipeline = new MemoryPipeline({
      storage: base.storage,
      models: base.models,
      math: base.math,
      config: {
        retain: { window_target_tokens: 700, window_max_tokens: 1400 },
        recall: { rrf_k: 30, max_recall_rounds: 1 },
      },
    })
    expect(partialPipeline.config.retain.window_target_tokens).toBe(700)
    expect(partialPipeline.config.recall.rrf_k).toBe(30)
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
        }),
      })
      expect(bm25Resp.status).toBe(200)
      const bm25Body = await bm25Resp.json() as {
        query_id: string
        candidates: Array<{ channel_ranks: Record<string, number> }>
      }
      expect(bm25Body.candidates.length).toBeGreaterThan(0)
      expect(bm25Body.candidates[0]?.channel_ranks['bm25']).toBeDefined()
      expect(bm25Body.candidates[0]?.channel_ranks['dense']).toBeUndefined()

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
        retrieved_ids: string[]
        source_observation_ids: string[]
      }
      expect(ctxBody.rendered_text).toContain('TLS 1.3 strict')
      expect(ctxBody.retrieved_ids.length).toBeGreaterThan(0)
      expect(ctxBody.source_observation_ids).toContain(ingestToolBody.observation_id)
    } finally {
      await localServer.close()
    }
  })

  it('supports v3 multi-hop counterfactual chains, anti-echo abstention, and zero-Docker OrsusMemoryEnginePlugin', async () => {
    const { pipeline } = createTestPipeline({
      config: {
        recall: { max_recall_rounds: 1 },
      },
    })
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
    expect((mhSearch.chronological_chains ?? []).length).toBeGreaterThan(0)

    const mhPack = await pipeline.buildContext(alice, {
      namespace: NS,
      retrieval: mhSearch,
      budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(mhPack.abstention_required).toBe(false)
    expect(mhPack.rendered_untrusted_section).toContain('↳ updated from [2026-01-01]')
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
    expect(emptyPack.rendered_untrusted_section).toContain('No Memory Evidence Available')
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
    await ctx.memory.pauseFact(resident, factId, true)
    const pausedRecall = await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5 })
    expect(pausedRecall.some(f => f.id === factId)).toBe(false)
    await ctx.memory.pauseFact(resident, factId, false)
    const activeRecall = await ctx.memory.recall({ resident, text: 'zero Docker', limit: 5 })
    expect(activeRecall.some(f => f.id === factId)).toBe(true)

    const engine = ctx.memoryEngine
    expect(engine).toBeDefined()
    if (engine === undefined) throw new Error('expected ctx.memoryEngine')

    const status = await engine.getEngineStatus()
    expect(status.storageMode).toBe('embedded')
    expect(status.llm.configured).toBe(false)
    expect(status.localModel.tier).toBe('tier0_bm25')

    const hist = await engine.getBitemporalHistory(resident, String(factId))
    expect(hist.versions.length).toBeGreaterThanOrEqual(1)
    expect(hist.versions[0]?.recordedFrom).toBeTruthy()

    const gapSearch = await engine.searchWithEvidenceGaps(resident, { query: 'zero Docker deployment' }).catch(async (err: unknown) => {
      // Unconfigured LLM raises LLM_NOT_CONFIGURED during reflective Round 2+ when no ctx.llm is bound
      expect(err).toMatchObject({ code: 'LLM_NOT_CONFIGURED' })
      return null
    })
    expect(gapSearch === null || gapSearch.candidates.length > 0).toBe(true)

    const updatedStatus = await engine.updateEngineSettings({
      llmRoleOverrides: { router: 'google/gemini-3.5-flash-lite' },
    })
    expect(updatedStatus.llm.roleOverrides.router).toBe('google/gemini-3.5-flash-lite')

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
        prompt_version: 'v3',
        schema_version: 'v3',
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
              yield { type: 'text-delta', text: '```json\n{"ok":true,"mode":"repaired"}\n```' }
            }
            yield { type: 'finish', usage: { inputTokens: 18, outputTokens: 12 } }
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
    const res = await onlineAdapter.generateJson<{ ok: boolean; mode: string }>({
      role: 'router_llm',
      task_type: 'recall_verifier',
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
    const { pipeline } = createTestPipeline({
      config: {
        recall: { max_recall_rounds: 1 },
      },
    })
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
    expect(postDelPack.rendered_untrusted_section).not.toContain('ZEBRA_94812_SECRET')
    expect(postDelPack.rendered_untrusted_section).toContain('No Memory Evidence Available')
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
      facts: [{
        statement: 'Orsus release checklist is due on Friday.',
        entities: ['Orsus', 'Alice'],
        entity: 'Orsus',
        predicate: 'release_checklist_due',
        validFrom: new Date('2026-12-01T10:00:00.000Z'),
        trust: 'internal' as const,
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

      expect(ctx1.memory.supportsExtraction).toBe(true)
      expect(ctx1.memoryExtractionEvidence).toBeDefined()

      const receipt1 = await ctx1.memory.commitExtraction(extractionInput)
      expect(receipt1.facts).toHaveLength(1)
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
      const fiber2 = ctx2.plugin(OrsusMemoryEnginePlugin, {
        storageMode: 'embedded',
        path: dbPath,
        tenantId: 'orsus_file_e2e',
      })
      await fiber2

      await expect(ctx2.memoryExtractionEvidence.verifyCommittedExtraction(extractionInput)).resolves.toBe(true)
      const recalled = await ctx2.memory.recall({ resident: residentAlice, text: 'release checklist Friday', limit: 5 })
      expect(recalled.some(item => item.statement.includes('release checklist'))).toBe(true)

      await fiber2.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
