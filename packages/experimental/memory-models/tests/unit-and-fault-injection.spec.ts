/**
 * Unit and deterministic fault-injection tests for @moonweaveai/orsus-experimental-memory-models.
 * Mocks are strictly limited to transport/timeout/429/malformed-JSON/near-zero-norm fault injection.
 */

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  DeletionAwareModelCache,
  MEMORY_ACTIONS_JSON_SCHEMA,
  MODEL_PROFILES,
  ModelGateway,
  ModelGatewayError,
  OrsusLocalModelManager,
  SUPPORTED_PLATFORM_TARGETS,
  UNPINNED_REVISION_PLACEHOLDER,
  asEmbeddingSpaceId,
  assertMatchingEmbeddingSpace,
  checkAndTrimTokenBudget,
  computeBackoffDelayMs,
  computeEmbeddingCacheKey,
  computeEmbeddingSpaceId,
  computeGenerationCacheKey,
  convertJsonSchemaToGeminiSchema,
  createEmbeddingSpaceBinding,
  detectHostPlatformTarget,
  downloadVerifiedLocalAsset,
  estimateTokensConservative,
  formatDoctorReport,
  invokeChatCompletionAdapter,
  invokeGeminiEmbedContent,
  invokeVllmEmbeddings,
  invokeVllmScore,
  isSupportedPlatformTarget,
  loadRuntimeCredentials,
  orderLocalModelOrigins,
  resolveModelProfile,
  routeDeterministicEscalation,
  selectModelByRoutingObjective,
  validateDenseVectors,
  validateProfileForDeployment,
  validateStructuredOutput,
} from '../src/index.ts'
import type { FetchLike } from '../src/adapters.ts'
import type { LocalModelAssetSpec } from '../src/local-manager.ts'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('model_registry & 6-arch portability', () => {
  it('isolates verbatim spec profile from >3B API substitution profiles explicitly', () => {
    const specRef = resolveModelProfile('spec_qwen_local_reference')
    const activeDs = resolveModelProfile('api_deepseek_local_06b')
    const hybridGpt = resolveModelProfile('api_gpt_deepseek_local_06b')
    const bgeComp = resolveModelProfile('comparison_bge_m3')

    expect(specRef.isSpecVerbatimReference).toBe(true)
    expect(specRef.replacements).toHaveLength(0)
    expect(validateProfileForDeployment(specRef).length).toBeGreaterThan(0)
    expect(specRef.roles.writer_llm?.modelRevision).toBe(UNPINNED_REVISION_PLACEHOLDER)

    expect(activeDs.isSpecVerbatimReference).toBe(false)
    expect(activeDs.replacements.length).toBeGreaterThanOrEqual(3)
    expect(validateProfileForDeployment(activeDs)).toEqual([])
    expect(activeDs.roles.embedding_text?.modelId).toBe('Qwen/Qwen3-Embedding-0.6B')
    expect(activeDs.roles.reranker_text?.modelId).toBe('Qwen/Qwen3-Reranker-0.6B')
    expect(activeDs.roles.nli_triage?.modelId).toBe('MoritzLaurer/mDeBERTa-v3-base-mnli-xnli')

    expect(hybridGpt.roles.writer_llm?.backend).toBe('openai')
    expect(hybridGpt.roles.resolver_llm?.backend).toBe('deepseek')
    expect(validateProfileForDeployment(hybridGpt)).toEqual([])

    expect(bgeComp.embeddingSpace.modelId).toBe('BAAI/bge-m3')
    expect(bgeComp.embeddingSpace.pooling).toBe('cls_token')
    expect(bgeComp.embeddingSpace.spaceId).not.toBe(activeDs.embeddingSpace.spaceId)
  })

  it('refuses mixing same-dimension vectors from distinct models, revisions, pooling, or templates', () => {
    const qwen1024 = createEmbeddingSpaceBinding('qwen3_06b', 1024)
    const bge1024 = createEmbeddingSpaceBinding('bge_m3', 1024)
    const qwen512 = createEmbeddingSpaceBinding('qwen3_06b', 512)
    const qwenDifferentTemplate = computeEmbeddingSpaceId({
      modelId: qwen1024.modelId,
      modelRevision: qwen1024.modelRevision,
      dimensions: 1024,
      pooling: 'last_valid_token',
      queryTemplateVersion: 'memory-query-v2',
      documentTemplateVersion: qwen1024.documentTemplateVersion,
    })

    expect(qwen1024.dimensions).toBe(1024)
    expect(bge1024.dimensions).toBe(1024)
    expect(() => { assertMatchingEmbeddingSpace(qwen1024.spaceId, qwen1024.spaceId) }).not.toThrow()
    expect(() => { assertMatchingEmbeddingSpace(qwen1024.spaceId, bge1024.spaceId) }).toThrow(ModelGatewayError)
    expect(() => { assertMatchingEmbeddingSpace(qwen1024.spaceId, qwen512.spaceId) }).toThrow(ModelGatewayError)
    expect(() => { assertMatchingEmbeddingSpace(qwen1024.spaceId, qwenDifferentTemplate) }).toThrow(ModelGatewayError)
  })

  it('supports all 6 OS x Arch targets with zero OS-specific shell/binary assumptions in TS core', () => {
    expect(SUPPORTED_PLATFORM_TARGETS).toEqual([
      'win32-x64',
      'win32-arm64',
      'darwin-x64',
      'darwin-arm64',
      'linux-x64',
      'linux-arm64',
    ])
    expect(isSupportedPlatformTarget(detectHostPlatformTarget())).toBe(true)

    const srcDir = join(import.meta.dirname, '..', 'src')
    const tsFiles = readdirSync(srcDir).filter(name => name.endsWith('.ts'))
    expect(tsFiles.length).toBeGreaterThanOrEqual(7)
    for (const file of tsFiles) {
      const text = readFileSync(join(srcDir, file), 'utf8')
      expect(text).not.toMatch(/execSync|spawnSync|shell:\s*true|\/opt\/homebrew|cmd\.exe|powershell\.exe/i)
    }
  })

  it('registers api_gemini_balanced_local_light and orsus_desktop_embedded_default profiles with pinned revisions', () => {
    const geminiProfile = resolveModelProfile('api_gemini_balanced_local_light')
    expect(geminiProfile.isSpecVerbatimReference).toBe(false)
    expect(validateProfileForDeployment(geminiProfile)).toEqual([])
    expect(geminiProfile.roles.router_llm?.modelId).toBe('gemini-3.5-flash-lite')
    expect(geminiProfile.roles.writer_llm?.modelId).toBe('gemini-3.5-flash')
    expect(geminiProfile.roles.writer_llm?.thinkingMode).toBe('disabled')
    expect(geminiProfile.roles.resolver_llm?.thinkingMode).toBe('enabled')
    expect(geminiProfile.roles.judge_llm?.modelId).toBe('gemini-3.8-flash')
    expect(geminiProfile.roles.reranker_text?.modelId).toBe('BAAI/bge-reranker-v2-m3')

    const desktopProfile = resolveModelProfile('orsus_desktop_embedded_default')
    expect(validateProfileForDeployment(desktopProfile)).toEqual([])
    expect(desktopProfile.roles.writer_llm).toBeUndefined()
    expect(desktopProfile.roles.embedding_text?.backend).toBe('llamacpp')
  })
})

describe('MATH-079 token budget & COMM-01 deletion-aware cache', () => {
  it('trims low-relevance optional prior facts while protecting counter-evidence and fails on core overflow', async () => {
    const res = await checkAndTrimTokenBudget({
      systemPrompt: 'sys',
      inputContent: 'input',
      priorItems: [
        { id: 'counter-ev', text: 'counter evidence that must never be dropped', protected: true, relevanceScore: 0.1 },
        { id: 'high-rel', text: 'high relevance fact', relevanceScore: 0.9 },
        { id: 'low-rel', text: 'low relevance fact', relevanceScore: 0.2 },
      ],
      reserveOutputTokens: 20,
      serveContextLimitTokens: 100,
      framingOverheadTokens: 10,
      exactTokenCounter: async texts => texts.map((_, idx) => (idx < 3 ? 10 : 20)),
    })

    expect(res.exactness).toBe('exact_tokenizer')
    expect(res.withinBudget).toBe(true)
    expect(res.keptPriorIds).toContain('counter-ev')
    expect(res.keptPriorIds).toContain('high-rel')
    expect(res.droppedPriorIds).toEqual(['low-rel'])

    await expect(
      checkAndTrimTokenBudget({
        systemPrompt: 'sys',
        inputContent: 'input',
        priorItems: [{ id: 'counter-ev', text: 'massive protected evidence', protected: true }],
        reserveOutputTokens: 50,
        serveContextLimitTokens: 80,
        exactTokenCounter: async () => [20, 20, 0, 30],
      }),
    ).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
  })

  it('derives COMM-01 keys sensitive to every version/epoch dimension and supports deletion purge', () => {
    const base = {
      tenantId: 'tenant-a',
      taskType: 'calibrate',
      role: 'writer_llm' as const,
      inputHash: 'abc123',
      modelId: 'deepseek-v4-pro',
      modelRevision: 'rev-1',
      promptVersion: 'p.v1',
      schemaVersion: 's.v1',
      policyVersion: 'pol.v1',
      aclEpoch: 1,
      snapshotVersion: 5,
      generationConfig: { temperature: 0.1 },
    }
    const k1 = computeGenerationCacheKey(base)
    const kSame = computeGenerationCacheKey({ ...base })
    const kAcl = computeGenerationCacheKey({ ...base, aclEpoch: 2 })
    const kSnap = computeGenerationCacheKey({ ...base, snapshotVersion: 6 })
    const kSchema = computeGenerationCacheKey({ ...base, schemaVersion: 's.v2' })
    expect(k1).toBe(kSame)
    expect(new Set([k1, kAcl, kSnap, kSchema]).size).toBe(4)

    const eQuery = computeEmbeddingCacheKey({
      tenantId: 'tenant-a',
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'rev',
      role: 'query',
      dimensions: 1024,
      normalize: true,
      pooling: 'last_valid_token',
      templateVersion: 'memory-query-v1',
      returnSparse: false,
      inputHash: 'same',
    })
    const eDoc = computeEmbeddingCacheKey({
      tenantId: 'tenant-a',
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'rev',
      role: 'document',
      dimensions: 1024,
      normalize: true,
      pooling: 'last_valid_token',
      templateVersion: 'memory-document-v1',
      returnSparse: false,
      inputHash: 'same',
    })
    expect(eQuery).not.toBe(eDoc)

    const cache = new DeletionAwareModelCache()
    cache.set(k1, { ok: true }, { tenantId: 'tenant-a', sourceIds: ['obs-1', 'ep-2'] })
    cache.set(kAcl, { ok: true }, { tenantId: 'tenant-a', sourceIds: ['obs-9'] })
    // Cross-tenant isolation:
    expect(cache.get(k1, 'tenant-b')).toBeUndefined()
    expect(cache.get(k1, 'tenant-a')).toEqual({ value: { ok: true } })
    // Deletion closure purge:
    expect(cache.purgeBySourceIds('tenant-a', ['ep-2'])).toBe(1)
    expect(cache.get(k1, 'tenant-a')).toBeUndefined()
    expect(cache.get(kAcl, 'tenant-a')).toEqual({ value: { ok: true } })
  })
})

describe('4-layer validator, repair bounds & escalation routing', () => {
  const validActionPayload = {
    episode_id: 'ep-10',
    snapshot_version: 2,
    actions: [
      {
        op: 'update',
        target_id: 'fact-1',
        statement: 'Project Atlas uses Rust from 2026-11-01.',
        source_message_ids: ['m-1'],
        valid_from: '2026-11-01',
        valid_until: null,
        uncertainty: 'low',
        reason_code: 'state_change',
      },
    ],
  }

  const context = {
    expectedEpisodeId: 'ep-10',
    expectedSnapshotVersion: 2,
    knownTargetIds: new Set(['fact-1']),
    suppliedSources: new Map([
      ['m-1', { messageId: 'm-1', sourceKind: 'direct_statement' as const }],
      ['m-agent', { messageId: 'm-agent', sourceKind: 'agent_inference' as const }],
    ]),
  }

  it('refuses duplicate JSON keys in a closed schema before either value can win', () => {
    const schema = {
      ...MEMORY_ACTIONS_JSON_SCHEMA,
      schema: {
        type: 'object',
        properties: { decision: { type: 'string' } },
        required: ['decision'],
        additionalProperties: false,
      },
    }
    const result = validateStructuredOutput('{"decision":"first","dec\\u0069sion":"second"}', schema)
    expectTypeOf(result.parsed).toBeUnknown()
    expect(result).toMatchObject({
      valid: false, failedLayer: 'syntax', issues: [{ code: 'DUPLICATE_JSON_KEY', path: '$' }],
    })
    expect(validateStructuredOutput('{"decision":"quoted braces: { [ ] }"}', schema).valid).toBe(true)
  })

  it('rejects malformed evidence fields even when the caller schema permits them', () => {
    const result = validateStructuredOutput(
      JSON.stringify({
        ...validActionPayload,
        actions: [{ ...validActionPayload.actions[0], target_id: 7 }],
      }),
      { ...MEMORY_ACTIONS_JSON_SCHEMA, schema: { type: 'object' } },
      { context },
    )
    expect(result).toMatchObject({
      valid: false,
      failedLayer: 'business',
      parsed: null,
      issues: [{ code: 'INVALID_MEMORY_ACTION', path: '$/actions/0' }],
    })
  })

  it('enforces all 4 layers independently with accurate failedLayer classification', () => {
    expect(
      validateStructuredOutput(JSON.stringify(validActionPayload), MEMORY_ACTIONS_JSON_SCHEMA, { context }).valid,
    ).toBe(true)

    // Layer 1: Truncated output refused even if JSON happens to parse
    const trunc = validateStructuredOutput(JSON.stringify(validActionPayload), MEMORY_ACTIONS_JSON_SCHEMA, {
      finishReason: 'length',
      context,
    })
    expect(trunc.valid).toBe(false)
    expect(trunc.failedLayer).toBe('syntax')

    // Layer 2: Additional property forbidden
    const extraProp = validateStructuredOutput(
      JSON.stringify({ ...validActionPayload, sneaky: true }),
      MEMORY_ACTIONS_JSON_SCHEMA,
      { context },
    )
    expect(extraProp.valid).toBe(false)
    expect(extraProp.failedLayer).toBe('schema')

    // Layer 3: new with non-null target_id OR inverted valid_from > valid_until
    const badBusiness = validateStructuredOutput(
      JSON.stringify({
        episode_id: 'ep-10',
        snapshot_version: 2,
        actions: [
          {
            ...validActionPayload.actions[0],
            op: 'new',
            target_id: 'fact-1',
            valid_from: '2026-12-01',
            valid_until: '2026-11-01',
          },
        ],
      }),
      MEMORY_ACTIONS_JSON_SCHEMA,
      { context },
    )
    expect(badBusiness.valid).toBe(false)
    expect(badBusiness.failedLayer).toBe('business')

    // Layer 4: Hallucinated source_message_ids & agent self-confirmation
    const hallucinated = validateStructuredOutput(
      JSON.stringify({
        ...validActionPayload,
        actions: [{ ...validActionPayload.actions[0], source_message_ids: ['m-fake'] }],
      }),
      MEMORY_ACTIONS_JSON_SCHEMA,
      { context },
    )
    expect(hallucinated.valid).toBe(false)
    expect(hallucinated.failedLayer).toBe('evidence')

    const selfConfirm = validateStructuredOutput(
      JSON.stringify({
        ...validActionPayload,
        actions: [{ ...validActionPayload.actions[0], source_message_ids: ['m-agent'] }],
      }),
      MEMORY_ACTIONS_JSON_SCHEMA,
      { context },
    )
    expect(selfConfirm.valid).toBe(false)
    expect(selfConfirm.failedLayer).toBe('evidence')
    expect(selfConfirm.issues[0]?.code).toBe('AGENT_SELF_CONFIRMATION_FORBIDDEN')
  })

  it('executes bounded max-1 syntax/schema repair and never repairs Layer 4 evidence failures', async () => {
    let calls = 0
    const mockRepairFetch: FetchLike = async () => {
      calls += 1
      if (calls === 1) {
        return jsonResponse({
          model: 'deepseek-v4-pro',
          choices: [{ message: { content: '{ invalid json' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
        })
      }
      return jsonResponse({
        model: 'deepseek-v4-pro',
        choices: [{ message: { content: JSON.stringify(validActionPayload) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
      })
    }

    const gateway = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      credentials: {
        deepseekApiKey: 'test-key',
        localWorkerUrl: 'http://127.0.0.1:8765',
        deepseekBaseUrl: 'https://api.deepseek.com/v1',
        openaiBaseUrl: 'https://api.openai.com/v1',
        geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        vllmBaseUrl: 'http://127.0.0.1:8000/v1',
        llamacppBaseUrl: 'http://127.0.0.1:8080/v1',
      },
      transport: { fetchImpl: mockRepairFetch, sleepImpl: async () => {} },
    })

    const res = await gateway.generateStructured({
      tenantId: 't1',
      taskType: 'extract',
      role: 'writer_llm',
      systemPrompt: 'sys',
      userContent: 'user',
      schema: MEMORY_ACTIONS_JSON_SCHEMA,
      promptVersion: 'v1',
      validationContext: context,
    })

    expect(res.repairAttempted).toBe(true)
    expectTypeOf(res.data).toBeUnknown()
    expect(calls).toBe(2)
    expect(res.cacheHit).toBe(false)

    // Second call with identical inputs hits cache and marks cacheHit=true transparently!
    const cached = await gateway.generateStructured({
      tenantId: 't1',
      taskType: 'extract',
      role: 'writer_llm',
      systemPrompt: 'sys',
      userContent: 'user',
      schema: MEMORY_ACTIONS_JSON_SCHEMA,
      promptVersion: 'v1',
      validationContext: context,
    })
    expect(cached.cacheHit).toBe(true)
    expect(cached.estimatedCostUsd).toBe(0)
    expect(calls).toBe(2)
    expect(gateway.ledger.summarize().freshRuns).toBe(1)
    expect(gateway.ledger.summarize().cacheHits).toBe(1)

    // Evidence failure MUST NOT trigger JSON repair and escalates writer -> resolver -> defer
    let evCalls = 0
    const badEvidenceFetch: FetchLike = async () => {
      evCalls += 1
      return jsonResponse({
        model: 'deepseek-v4-pro',
        choices: [
          {
            message: {
              content: JSON.stringify({
                ...validActionPayload,
                actions: [{ ...validActionPayload.actions[0], source_message_ids: ['hallucinated-id'] }],
              }),
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
      })
    }
    const escGateway = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      enableCaching: false,
      credentials: {
        deepseekApiKey: 'test-key',
        localWorkerUrl: 'http://127.0.0.1:8765',
        deepseekBaseUrl: 'https://api.deepseek.com/v1',
        openaiBaseUrl: 'https://api.openai.com/v1',
        geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        vllmBaseUrl: 'http://127.0.0.1:8000/v1',
        llamacppBaseUrl: 'http://127.0.0.1:8080/v1',
      },
      transport: { fetchImpl: badEvidenceFetch, sleepImpl: async () => {} },
    })

    const esc = await escGateway.generateWithEscalation({
      tenantId: 't1',
      taskType: 'extract',
      role: 'writer_llm',
      systemPrompt: 'sys',
      userContent: 'user',
      schema: MEMORY_ACTIONS_JSON_SCHEMA,
      promptVersion: 'v1',
      validationContext: context,
    })
    expect(esc.outcome).toBe('deferred')
    if (esc.outcome === 'deferred') {
      expect(esc.triedRoles).toEqual(['writer_llm', 'resolver_llm'])
    }
    // Exactly 2 calls total (1 writer + 1 resolver), ZERO JSON repair calls on Layer 4!
    expect(evCalls).toBe(2)
  })

  it('routes escalation deterministically and evaluates MATH-073 deferral when risk ceiling cannot be met', () => {
    expect(
      routeDeterministicEscalation({ currentRole: 'router_llm', failureKind: 'ambiguous_temporal_or_entity' }),
    ).toMatchObject({ action: 'escalate', nextRole: 'writer_llm' })
    expect(
      routeDeterministicEscalation({ currentRole: 'writer_llm', failureKind: 'evidence_conflict' }),
    ).toMatchObject({ action: 'escalate', nextRole: 'resolver_llm' })
    expect(
      routeDeterministicEscalation({ currentRole: 'resolver_llm', failureKind: 'resolver_uncertain' }),
    ).toMatchObject({ action: 'defer', nextRole: null })

    const feasible = selectModelByRoutingObjective({
      profile: MODEL_PROFILES.api_deepseek_local_06b,
      candidateRoles: ['router_llm', 'writer_llm', 'resolver_llm'],
      estimatedInputTokens: 1000,
      estimatedOutputTokens: 200,
      lambdaLatency: 0.01,
      lambdaError: 1.0,
      maxAcceptableErrorRisk: 0.05,
    })
    expect(feasible.action).toBe('select')
    expect(feasible.selectedRole === 'writer_llm' || feasible.selectedRole === 'resolver_llm').toBe(true)

    const impossible = selectModelByRoutingObjective({
      profile: MODEL_PROFILES.api_deepseek_local_06b,
      candidateRoles: ['router_llm', 'writer_llm', 'resolver_llm'],
      estimatedInputTokens: 1000,
      estimatedOutputTokens: 200,
      lambdaLatency: 0.01,
      lambdaError: 1.0,
      maxAcceptableErrorRisk: 0.001,
    })
    expect(impossible.action).toBe('defer')
    expect(impossible.selectedRole).toBeNull()
  })
})

describe('fault injection: 429 retry, 401 fail-fast, near-zero norm, reranker degradation & vLLM/llama.cpp payloads', () => {
  it('retries explicit generation rate limits with bounded jittered exponential backoff and fails fast on 401', async () => {
    expect(computeBackoffDelayMs(0, { baseDelayMs: 200, maxDelayMs: 1000, maxRetries: 3, jitterMin: 0.5, jitterMax: 1.5 }, 0)).toBe(100)
    expect(computeBackoffDelayMs(0, { baseDelayMs: 200, maxDelayMs: 1000, maxRetries: 3, jitterMin: 0.5, jitterMax: 1.5 }, 1)).toBe(300)
    expect(computeBackoffDelayMs(8, { baseDelayMs: 200, maxDelayMs: 1000, maxRetries: 3, jitterMin: 0.5, jitterMax: 1.5 }, 1)).toBe(1500)

    let attempts = 0
    const flakyFetch: FetchLike = async () => {
      attempts += 1
      if (attempts === 1) return jsonResponse({ error: { message: 'rate limit' } }, 429)
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      })
    }

    const slept: number[] = []
    const ok = await invokeChatCompletionAdapter({
      backend: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'secret-never-logged',
      model: 'deepseek-flash',
      modelRevision: 'rev',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0,
      maxOutputTokens: 32,
      thinkingMode: 'disabled',
      transport: {
        fetchImpl: flakyFetch,
        sleepImpl: async (ms) => {
          slept.push(ms)
        },
        randomUnitImpl: () => 0.5,
      },
    })
    expect(ok.attempts).toBe(2)
    expect(slept).toHaveLength(1)

    let authAttempts = 0
    const authFailFetch: FetchLike = async () => {
      authAttempts += 1
      return jsonResponse({ error: { message: 'expired key', code: 'expired_secret_key' } }, 401)
    }
    await expect(
      invokeChatCompletionAdapter({
        backend: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-expired-never-printed',
        model: 'gpt-4.1-mini',
        modelRevision: 'rev',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0,
        maxOutputTokens: 32,
        thinkingMode: 'disabled',
        transport: { fetchImpl: authFailFetch, sleepImpl: async () => {} },
      }),
    ).rejects.toMatchObject({ code: 'AUTH_ERROR', status: 401, retryable: false })
    expect(authAttempts).toBe(1)
  })

  it('rejects near-zero, NaN, and wrong-dimension embeddings client-side and degrades reranker connection failures safely', async () => {
    expect(() => validateDenseVectors([[0, 0, 0, 0]], 4, true)).toThrow(ModelGatewayError)
    expect(() => validateDenseVectors([[Number.NaN, 1, 0, 0]], 4, true)).toThrow(ModelGatewayError)
    expect(() => validateDenseVectors([[1, 0, 0]], 4, true)).toThrow(ModelGatewayError)

    const unavailableFetch: FetchLike = async () => {
      throw new TypeError('simulated connection failure')
    }
    const gw = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      transport: {
        fetchImpl: unavailableFetch,
        backoff: { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 0, jitterMin: 1, jitterMax: 1 },
        sleepImpl: async () => {},
      },
    })

    const degraded = await gw.rerank({
      tenantId: 't1',
      query: 'atlas',
      candidates: [
        { id: 'rrf-1', text: 'first' },
        { id: 'rrf-2', text: 'second' },
      ],
      degradeToInputOrderOnTimeout: true,
    })
    expect(degraded.degraded).toBe(true)
    expect(degraded.scoreType).toBe('degraded_rrf_order')
    expect(degraded.items.map(i => i.id)).toEqual(['rrf-1', 'rrf-2'])
    expect(Number.isNaN(degraded.items[0]?.rawScore)).toBe(true)
  })

  it('formats vLLM chat/embeddings/score and llama.cpp requests per Spec 9.5.5 & 9.7.1', async () => {
    const captured: { readonly url: string; readonly body: unknown }[] = []
    const captureFetch: FetchLike = async (url, init) => {
      const parsedBody: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      captured.push({ url, body: parsedBody })
      if (url.endsWith('/embeddings')) {
        return jsonResponse({ data: [{ index: 0, embedding: [0.6, 0.8] }] })
      }
      if (url.endsWith('/score')) {
        return jsonResponse({
          data: [
            { index: 0, score: -1.5 },
            { index: 1, score: 3.2 },
          ],
        })
      }
      return jsonResponse({
        model: 'Qwen/Qwen3.5-9B',
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      })
    }

    await invokeChatCompletionAdapter({
      backend: 'vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen/Qwen3.5-9B',
      modelRevision: 'vllm-pin',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      maxOutputTokens: 256,
      thinkingMode: 'disabled',
      jsonSchema: {
        name: 'probe',
        version: 'v1',
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      },
      transport: { fetchImpl: captureFetch },
    })

    const vllmBody = captured[0]?.body as Record<string, unknown>
    expect(vllmBody.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(vllmBody.response_format).toBeDefined()
    expect('guided_json' in vllmBody).toBe(false)

    const embRes = await invokeVllmEmbeddings({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen/Qwen3-Embedding-0.6B',
      texts: ['hello'],
      expectedDim: 2,
      transport: { fetchImpl: captureFetch },
    })
    expect(embRes.vectors).toEqual([[0.6, 0.8]])

    const scoreRes = await invokeVllmScore({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen/Qwen3-Reranker-0.6B',
      query: 'q',
      candidates: [
        { id: 'a', text: 'irrelevant' },
        { id: 'b', text: 'relevant' },
      ],
      transport: { fetchImpl: captureFetch },
    })
    expect(scoreRes.items.map(i => i.id)).toEqual(['b', 'a'])

    // Verify cross-space error thrown when mocked worker returns wrong embedding_space_id
    const wrongSpaceGw = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      enableCaching: false,
      transport: {
        fetchImpl: async () =>
          jsonResponse({
            request_id: 'r1',
            model_id: 'BAAI/bge-m3',
            model_revision: 'rev-other',
            tokenizer_revision: 'rev-other',
            chat_template_hash: 'h',
            embedding_space_id: asEmbeddingSpaceId('emb-wrong-space'),
            pooling: 'cls_token',
            role: 'document',
            query_template_version: 'v1',
            document_template_version: 'v1',
            dimensions: 2,
            raw_dimensions: 2,
            normalize: true,
            dtype: 'float16',
            device: 'mps',
            vectors: [[0.6, 0.8]],
            raw_norms: [1.0],
            token_counts: [2],
            truncated_indices: [],
            latency_ms: 5,
          }),
      },
    })
    await expect(
      wrongSpaceGw.embed({ tenantId: 't1', role: 'document', texts: ['test'] }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_SPACE_MISMATCH' })
  })

  it('exercises conservative CJK/Latin token estimation, cache TTL/tenant purge, gateway NLI/embed cache, and doctor formatting', async () => {
    expect(estimateTokensConservative('')).toBe(0)
    expect(estimateTokensConservative('项目 Atlas 迁移至 Rust 1.84')).toBeGreaterThan(8)

    const cache = new DeletionAwareModelCache({ defaultTtlMs: 100, maxEntries: 2 })
    const k1 = computeGenerationCacheKey({
      tenantId: 't1',
      taskType: 'a',
      role: 'router_llm',
      inputHash: 'h1',
      modelId: 'm',
      modelRevision: 'r',
      promptVersion: 'p',
      schemaVersion: 's',
      policyVersion: 'pol',
      aclEpoch: 0,
      snapshotVersion: 0,
      generationConfig: {},
    })
    cache.set(k1, 'v1', { tenantId: 't1', nowMs: 1000 })
    expect(cache.size()).toBe(1)
    expect(cache.get(k1, 't1', 1050)).toEqual({ value: 'v1' })
    expect(cache.get(k1, 't1', 1200)).toBeUndefined()
    cache.set(k1, 'v2', { tenantId: 't1', nowMs: 2000 })
    expect(cache.purgeTenant('t1')).toBe(1)
    expect(cache.size()).toBe(0)

    const creds = loadRuntimeCredentials({
      envFilePaths: [],
      env: {
        DEEPSEEK_API_KEY: 'env-ds-key',
        MEMORY_MODEL_WORKER_URL: 'http://127.0.0.1:9999',
      },
    })
    expect(creds.deepseekApiKey).toBe('env-ds-key')
    expect(creds.localWorkerUrl).toBe('http://127.0.0.1:9999')

    const expectedSpace = MODEL_PROFILES.api_deepseek_local_06b.embeddingSpace.spaceId
    let workerCalls = 0
    const gw = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      credentials: creds,
      transport: {
        fetchImpl: async (url) => {
          workerCalls += 1
          if (url.endsWith('/internal/nli')) {
            return jsonResponse({
              request_id: 'n1',
              model_id: 'MoritzLaurer/mDeBERTa-v3-base-mnli-xnli',
              model_revision: '8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c',
              tokenizer_revision: '8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c',
              id2label_raw: { '0': 'entailment', '1': 'neutral', '2': 'contradiction' },
              items: [
                {
                  id: 'p1',
                  label: 'contradiction',
                  probabilities: { entailment: 0.02, neutral: 0.05, contradiction: 0.93 },
                  logits: { entailment: -2.0, neutral: -1.0, contradiction: 3.1 },
                  truncated: false,
                  pair_tokens: 18,
                },
              ],
              truncated_ids: [],
              dtype: 'float32',
              device: 'mps',
              latency_ms: 14.5,
            })
          }
          return jsonResponse({
            request_id: 'e1',
            model_id: 'Qwen/Qwen3-Embedding-0.6B',
            model_revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3',
            tokenizer_revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3',
            chat_template_hash: 'h',
            embedding_space_id: expectedSpace,
            pooling: 'last_valid_token',
            role: 'document',
            query_template_version: 'memory-query-v1',
            document_template_version: 'memory-document-v1',
            dimensions: 2,
            raw_dimensions: 2,
            normalize: true,
            dtype: 'float16',
            device: 'mps',
            vectors: [[0.6, 0.8]],
            raw_norms: [1.0],
            token_counts: [4],
            truncated_indices: [],
            latency_ms: 8.2,
          })
        },
      },
    })

    const e1 = await gw.embed({
      tenantId: 't1',
      role: 'document',
      texts: ['hello'],
      sourceIds: ['obs-100'],
    })
    const e2 = await gw.embed({
      tenantId: 't1',
      role: 'document',
      texts: ['hello'],
      sourceIds: ['obs-100'],
    })
    expect(e1.cacheHit).toBe(false)
    expect(e2.cacheHit).toBe(true)
    expect(workerCalls).toBe(1)
    expect(gw.purgeDeletedSources('t1', ['obs-100'])).toBe(1)

    const nliRes = await gw.nliTriage({
      tenantId: 't1',
      pairs: [{ id: 'p1', premise: 'No Python', hypothesis: 'Likes Python' }],
    })
    expect(nliRes.items[0]?.label).toBe('contradiction')
    expect(workerCalls).toBe(2)

    const formatted = formatDoctorReport({
      generatedAt: '2026-12-09T00:00:00Z',
      hostTarget: 'darwin-arm64',
      activeProfile: 'api_deepseek_local_06b',
      overallPassed: true,
      requiredChecksPassed: 1,
      requiredChecksTotal: 1,
      resolvedRevisions: {},
      workerMemorySnapshot: null,
      checks: [
        {
          id: 'platform-target',
          category: 'platform',
          status: 'pass',
          requiredForActiveProfile: true,
          latencyMs: 1,
          summary: 'ok',
          details: {},
        },
      ],
    })
    expect(formatted).toContain('Overall: PASS')
    expect(formatted).toContain('[PASS][REQ] platform-target')
  })
})

describe('GeminiAdapter & OrsusLocalModelManager (Tier 0/1 Release lifecycle)', () => {
  it('converts JSON Schema to Gemini responseSchema, uses x-goog-api-key header, sets thinkingBudget=0 only on non-lite models, and meters usageMetadata', async () => {
    const converted = convertJsonSchemaToGeminiSchema(MEMORY_ACTIONS_JSON_SCHEMA.schema)
    expect(converted.type).toBe('OBJECT')
    expect('additionalProperties' in converted).toBe(false)
    const props = converted.properties as Record<string, Record<string, unknown>>
    const actionsItems = props.actions?.items as Record<string, unknown>
    const itemProps = actionsItems.properties as Record<string, Record<string, unknown>>
    expect(itemProps.target_id).toEqual({ type: 'STRING', nullable: true })

    const seen: { readonly url: string; readonly headers: Record<string, string>; readonly body: Record<string, unknown> }[] = []
    const mockGeminiFetch: FetchLike = async (url, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      seen.push({ url, headers: hdrs, body })
      if (url.includes(':batchEmbedContents')) {
        return jsonResponse({ embeddings: [{ values: [0.6, 0.8] }] })
      }
      return jsonResponse({
        modelVersion: 'gemini-3.6-flash',
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: '{"ok":true}' }] },
          },
        ],
        usageMetadata: {
          promptTokenCount: 40,
          candidatesTokenCount: 12,
          thoughtsTokenCount: 5,
          totalTokenCount: 57,
        },
      })
    }

    const resFlash = await invokeChatCompletionAdapter({
      backend: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret-gemini-never-in-url',
      model: 'gemini-3.5-flash',
      modelRevision: 'gemini-api:gemini-3.5-flash:nothink',
      messages: [
        { role: 'system', content: 'Return JSON.' },
        { role: 'user', content: 'Test' },
      ],
      temperature: 0.1,
      maxOutputTokens: 128,
      thinkingMode: 'disabled',
      jsonSchema: {
        name: 'probe',
        version: 'v1',
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      },
      transport: { fetchImpl: mockGeminiFetch },
    })

    expect(resFlash.result.resolvedModel).toBe('gemini-3.6-flash')
    expect(resFlash.result.finishReason).toBe('stop')
    expect(resFlash.result.promptTokens).toBe(40)
    expect(resFlash.result.completionTokens).toBe(12)
    expect(resFlash.result.reasoningTokens).toBe(5)
    expect(seen[0]?.url).not.toContain('secret-gemini')
    expect(seen[0]?.headers['x-goog-api-key']).toBe('secret-gemini-never-in-url')
    const genCfgFlash = seen[0]?.body.generationConfig as Record<string, unknown>
    expect(genCfgFlash.thinkingConfig).toEqual({ thinkingBudget: 0 })

    // Flash-Lite must NOT send thinkingConfig: { thinkingBudget: 0 } (API returns HTTP 400).
    await invokeChatCompletionAdapter({
      backend: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret-gemini-never-in-url',
      model: 'gemini-3.5-flash-lite',
      modelRevision: 'gemini-api:gemini-3.5-flash-lite',
      messages: [{ role: 'user', content: 'Test' }],
      temperature: 0.1,
      maxOutputTokens: 64,
      thinkingMode: 'disabled',
      transport: { fetchImpl: mockGeminiFetch },
    })
    const genCfgLite = seen[1]?.body.generationConfig as Record<string, unknown>
    expect('thinkingConfig' in genCfgLite).toBe(false)

    // Gemini batchEmbedContents normalizes and verifies output dimension.
    const emb = await invokeGeminiEmbedContent({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret-gemini-never-in-url',
      model: 'gemini-embedding-2',
      role: 'document',
      texts: ['hello'],
      outputDimensionality: 2,
      transport: { fetchImpl: mockGeminiFetch },
    })
    expect(emb.dimensions).toBe(2)
    expect(emb.vectors).toEqual([[0.6, 0.8]])
  })

  it('manages Tier 0 default, <8GB low-RAM guard, mirror ordering, HTTP Range resume + SHA-256 verification, and managed child lifecycle', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orsus-local-mgr-'))
    try {
      const payload = Buffer.from('ORSUS_COMPACT_GGUF_PAYLOAD_0123456789', 'utf8')
      const expectedSha = createHash('sha256').update(payload).digest('hex')
      const testAsset: LocalModelAssetSpec = {
        id: 'compact_embed_test',
        role: 'embedding',
        dimensions: 1024,
        pooling: 'last',
        name: 'compact-embed.gguf',
        repoId: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        revision: '370f27d7550e0def9b39c1f16d3fbaa13aa67728',
        urlPath: '/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/test/compact-embed.gguf',
        sha256: expectedSha,
        bytes: payload.byteLength,
        estimatedRamMb: 512,
        optional: false,
      }

      // 1. Low-RAM (<8 GiB) host protection forces Tier 0 and blocks Tier 1 start without explicit override.
      const lowRamMgr = new OrsusLocalModelManager({
        storageDir: tmpDir,
        assets: [testAsset],
        totalMemBytesImpl: () => 6 * 1024 * 1024 * 1024,
        freeMemBytesImpl: () => 2 * 1024 * 1024 * 1024,
      })
      const rec = lowRamMgr.recommendTier()
      expect(rec.recommendedTier).toBe('tier0_zero_download')
      expect(rec.lowRamProtected).toBe(true)
      const doc0 = await lowRamMgr.runLocalDoctor()
      expect(doc0.healthy).toBe(true)
      expect(doc0.activeTier).toBe('tier0_zero_download')
      await expect(lowRamMgr.startRuntime()).rejects.toMatchObject({ code: 'MEMORY_BUDGET_EXCEEDED' })

      // 2. Mirror probing selects fastest healthy origin.
      const ordered = await orderLocalModelOrigins(
        testAsset.urlPath,
        ['https://slow-mirror.example', 'https://fast-mirror.example'],
        2000,
        undefined,
        async (url) => {
          if (url.startsWith('https://slow-mirror.example')) {
            return new Response(null, { status: 503 })
          }
          return new Response(null, { status: 200 })
        },
      )
      expect(ordered[0]).toContain('https://fast-mirror.example')

      // 3. Resumable HTTP 206 download + SHA-256 verification + atomic rename.
      const partialPath = join(tmpDir, `${testAsset.name}.part`)
      writeFileSync(partialPath, payload.subarray(0, 10))
      const progressEvents: number[] = []
      const downloadedPath = await downloadVerifiedLocalAsset({
        asset: testAsset,
        storageDir: tmpDir,
        candidateUrls: ['https://fast-mirror.example/model.gguf'],
        onProgress: (p) => { progressEvents.push(p.percent) },
        fetchImpl: async (_url, init) => {
          const hdrs = (init?.headers ?? {}) as Record<string, string>
          expect(hdrs.Range).toBe('bytes=10-')
          return new Response(payload.subarray(10), { status: 206 })
        },
      })
      expect(readFileSync(downloadedPath).equals(payload)).toBe(true)
      expect(progressEvents.at(-1)).toBe(100)

      // 4. Corrupted SHA-256 download is rejected and never published.
      const corruptAsset: LocalModelAssetSpec = {
        ...testAsset,
        id: 'corrupt_test',
        name: 'corrupt.gguf',
        sha256: '0'.repeat(64),
      }
      await expect(
        downloadVerifiedLocalAsset({
          asset: corruptAsset,
          storageDir: tmpDir,
          candidateUrls: ['https://fast-mirror.example/corrupt.gguf'],
          fetchImpl: async () => new Response(payload, { status: 200 }),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

      // 5. Managed child-process start + /health check + status + clean stop + uninstall.
      const fakeBinary = join(tmpDir, 'fake-llama-server')
      writeFileSync(fakeBinary, '#!/bin/sh\n', { mode: 0o755 })
      let killedSignal: string | null = null
      const mgr = new OrsusLocalModelManager({
        storageDir: tmpDir,
        assets: [testAsset],
        binaryPath: fakeBinary,
        totalMemBytesImpl: () => 16 * 1024 * 1024 * 1024,
        freeMemBytesImpl: () => 8 * 1024 * 1024 * 1024,
        idleEvictMs: 60_000,
        fetchImpl: async (url) => {
          if (url.endsWith('/health')) return new Response('{"status":"ok"}', { status: 200 })
          return new Response(null, { status: 404 })
        },
        spawnImpl: () => {
          const emitter = new EventEmitter()
          const fakeProc = Object.assign(emitter, {
            exitCode: null as number | null,
            killed: false,
            kill(sig?: NodeJS.Signals) {
              killedSignal = sig ?? 'SIGTERM'
              fakeProc.killed = true
              fakeProc.exitCode = 0
              emitter.emit('exit', 0, sig ?? 'SIGTERM')
              return true
            },
          })
          return fakeProc as ChildProcess
        },
      })

      const endpoint = await mgr.startRuntime({ port: 18991 })
      expect(endpoint).toBe('http://127.0.0.1:18991/v1')
      const runningDoctor = await mgr.runLocalDoctor()
      expect(runningDoctor.healthy).toBe(true)
      expect(runningDoctor.activeTier).toBe('tier1_compact_local')

      const removed = await mgr.uninstallTier1()
      expect(killedSignal).toBe('SIGTERM')
      expect(removed.length).toBe(1)
      const afterStatus = await mgr.getStatus()
      expect(afterStatus.activeTier).toBe('tier0_zero_download')
      expect(afterStatus.runtimeState).toBe('stopped')
      expect(afterStatus.downloadState).toBe('idle')
      expect(mgr.cancelDownload()).toBe(false)

      // 6. Preferred mirror override + in-flight cancelDownload() cleanly aborts & resets state.
      let mirrorUsed: string | null = null
      let releaseSlowFetch: (() => void) | null = null
      const cancelMgr = new OrsusLocalModelManager({
        storageDir: tmpDir,
        assets: [testAsset],
        origins: ['https://primary.example'],
        fetchImpl: async (url, init) => {
          if (init?.method === 'HEAD') return new Response(null, { status: 503 })
          mirrorUsed = url
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            })
            releaseSlowFetch?.()
          })
        },
      })
      const fetchStarted = new Promise<void>((resolve) => { releaseSlowFetch = resolve })
      const pendingInstall = cancelMgr.installTier1({ mirror: 'https://custom-mirror.example' })
      await fetchStarted
      const duringStatus = await cancelMgr.getStatus()
      expect(duringStatus.downloadState).toBe('downloading')
      expect(cancelMgr.cancelDownload()).toBe(true)
      await expect(pendingInstall).rejects.toThrow()
      expect(mirrorUsed).toContain('https://custom-mirror.example')
      const canceledStatus = await cancelMgr.getStatus()
      expect(canceledStatus.downloadState).toBe('idle')
      expect(canceledStatus.downloadProgress).toBeNull()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
