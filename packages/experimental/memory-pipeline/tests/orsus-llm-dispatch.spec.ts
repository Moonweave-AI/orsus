/** Memory model requests through the real Orsus model service, which refuses a call whose prepared settings changed. */

import { Context } from '@moonweaveai/cordis'
import { loadRuntimeCredentials, ModelGateway, resolveModelProfile } from '@moonweaveai/orsus-experimental-memory-models'
import LlmRuntime, { LlmAdapter, LlmError, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createModelGatewayAdapter } from '../src/adapters/model-gateway.ts'
import { createOrsusCtxLlmAdapter } from '../src/adapters/orsus-ctx-llm.ts'
import { PROMPT_VERSIONS } from '../src/prompts.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { isRecoverableStructuredOutputError, MemoryPipelineError } from '../src/errors.ts'
import { pendingDerivationCode } from '../src/utils.ts'
import { modelFixtureCredentials } from './model-fixture-credentials.ts'

const summary = { summary_text: 'The inventory was checked.', valid_from: null, valid_to: null, cited_item_indices: [] }
const request = {
  role: 'writer_llm',
  task_type: 'synthesize_community',
  prompt_version: PROMPT_VERSIONS.synthesize_community,
  schema_version: PROMPT_VERSIONS.synthesize_community,
  system: 'Synthesize supported community facts into a concise summary.',
  user: 'An example community.',
  input_source_ids: ['obs_1'],
  max_output_tokens: 4_096,
} satisfies Parameters<MemoryModelPort['generateJson']>[0]

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly limits: Pick<LlmResolvedModelInfo, 'context' | 'defaultMaxTokens'>,
    private readonly failure?: string,
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, ...this.limits })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.failure !== undefined) throw new LlmError('scripted failure', this.failure)
    const text = JSON.stringify(summary)
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 10, cacheReadTokens: 5, outputTokens: 5 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function connect(
  limits: Pick<LlmResolvedModelInfo, 'context' | 'defaultMaxTokens'>, failure?: string, selection: object = {},
) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  const adapter = new ScriptedAdapter(limits, failure)
  ctx.llm.registerAdapter(['scripted'], adapter)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'scripted', model: 'writer', ...selection }) })
  return { models: createOrsusCtxLlmAdapter({ ctx }), adapter }
}

describe('memory requests through the Orsus model service', () => {
  it.each([
    ['the requested length when the model declares no limits', {}, 4_096],
    ['the output limit of the route', { defaultMaxTokens: 1_000 }, 1_000],
    ['the requested length below the output limit of the route', { defaultMaxTokens: 8_000 }, 4_096],
    ['a share of a small context window', { context: { contextWindow: 4_000 } }, 1_500],
    ['the smaller of a route limit and a context share', { context: { contextWindow: 4_000 }, defaultMaxTokens: 3_000 }, 1_500],
  ])('sends the request with %s', async (_name, limits, maxTokens) => {
    const { models, adapter } = await connect(limits)
    const plan = await models.planStructuredRequest?.(request)
    const result = await models.generateJson(request)
    expect(result.data).toEqual(summary)
    expect(adapter.requests).toMatchObject([{ provider: 'scripted', model: 'writer', maxTokens }])
    expect(result.model_run).toMatchObject({ max_output_tokens: maxTokens, usage: { input_tokens: 15, output_tokens: 5 } })
    expect(plan?.reserve_output_tokens).toBe(maxTokens)
  })

  it.each([
    ['TRANSPORT', 'MODEL_UNAVAILABLE'],
    ['RATE_LIMIT', 'MODEL_UNAVAILABLE'],
    ['SERVER', 'MODEL_UNAVAILABLE'],
    ['QUOTA', 'MODEL_UNAVAILABLE'],
    ['AUTH', 'MODEL_UNAVAILABLE'],
    ['MISSING_CREDENTIAL', 'MODEL_UNAVAILABLE'],
    ['HTTP_404', 'MODEL_UNAVAILABLE'],
    ['NO_ADAPTER', 'LLM_NOT_CONFIGURED'],
    ['INVALID_REQUEST', undefined],
    ['HTTP_422', undefined],
    ['MALFORMED_RESPONSE', undefined],
    ['PI_AI_ERROR', undefined],
    ['STRUCTURED_OUTPUT_REFUSED', undefined],
    ['CONTEXT_WINDOW_EXCEEDED', undefined],
  ] as const)('reports provider failure %s as pending reason %s', async (failure, code) => {
    const { models } = await connect({}, failure)
    const error: unknown = await models.generateJson(request).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(MemoryPipelineError)
    expect(pendingDerivationCode(error)).toBe(code)
    expect(isRecoverableStructuredOutputError(error)).toBe(failure === 'CONTEXT_WINDOW_EXCEEDED')
  })

  it.each([
    ['is not registered', { provider: 'removed' }, 'LLM_NOT_CONFIGURED'],
    ['does not support the selected effort', { reasoningEffort: 'high' }, 'MODEL_UNAVAILABLE'],
  ])('keeps the reason when the selected provider %s while the request is planned', async (_name, selection, code) => {
    const { models, adapter } = await connect({}, undefined, selection)
    const error: unknown = await Promise.resolve(models.planStructuredRequest?.(request)).catch((reason: unknown) => reason)
    expect(pendingDerivationCode(error)).toBe(code)
    expect(adapter.requests).toEqual([])
  })

  it('reports an expired deadline when preparing the request takes too long', async () => {
    const { models } = await connect({})
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
    const error: unknown = await Promise.resolve(models.planStructuredRequest?.(request)).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 'DEADLINE_EXCEEDED' })
    expect(pendingDerivationCode(error)).toBe('MODEL_UNAVAILABLE')
  })
})

describe('memory requests through a service that prepares no calls', () => {
  it('sends the selected route and keeps the conversation pending when the call ends without a reason', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const requests: unknown[] = []
    ctx.provide('llm', { async * stream(input: unknown) {
      requests.push(input)
      yield { type: 'finish', reason: { kind: 'aborted' } }
    } })
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'scripted', model: 'writer' }) })
    const error: unknown = await createOrsusCtxLlmAdapter({ ctx }).generateJson(request).catch((reason: unknown) => reason)
    expect(requests).toEqual([expect.objectContaining({ provider: 'scripted', model: 'writer', maxTokens: 4_096 })])
    expect(error).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    expect(pendingDerivationCode(error)).toBe('MODEL_UNAVAILABLE')
  })
})

describe('memory requests through the model gateway', () => {
  it('keeps the conversation pending while the gateway has no credential', async () => {
    const gateway = new ModelGateway({
      profile: resolveModelProfile('api_gemini_balanced_local_light'),
      credentials: loadRuntimeCredentials({ envFilePaths: [], env: {} }),
    })
    const error: unknown = await createModelGatewayAdapter({ gateway }).generateJson(request).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 'AUTH_ERROR' })
    expect(pendingDerivationCode(error)).toBe('MODEL_UNAVAILABLE')
  })

  it.each([
    ['a refused connection', () => { throw new TypeError('fetch failed') }, 'MODEL_UNAVAILABLE'],
    ['HTTP 500', () => new Response('{}', { status: 500 }), 'MODEL_UNAVAILABLE'],
    ['HTTP 401', () => new Response('{}', { status: 401 }), 'MODEL_UNAVAILABLE'],
    ['HTTP 402', () => new Response('{}', { status: 402 }), 'MODEL_UNAVAILABLE'],
    ['HTTP 404', () => new Response('{}', { status: 404 }), 'MODEL_UNAVAILABLE'],
    ['HTTP 408', () => new Response('{}', { status: 408 }), 'MODEL_UNAVAILABLE'],
    ['HTTP 429', () => new Response('{}', { status: 429 }), 'MODEL_UNAVAILABLE'],
    ['the page of another server', () => new Response('<html></html>'), 'MODEL_UNAVAILABLE'],
    ['HTTP 400', () => new Response('{}', { status: 400 }), undefined],
    ['HTTP 413', () => new Response('{}', { status: 413 }), undefined],
    ['HTTP 422', () => new Response('{}', { status: 422 }), undefined],
    ['an answer without a candidate', () => Response.json({}), undefined],
  ])('reports %s as pending reason %3$s', async (_name, answer, code) => {
    const gateway = new ModelGateway({
      profile: resolveModelProfile('api_gemini_balanced_local_light'),
      credentials: modelFixtureCredentials,
      transport: { fetchImpl: async () => answer(), sleepImpl: async () => {} },
    })
    const error: unknown = await createModelGatewayAdapter({ gateway }).generateJson(request).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(Error)
    expect(pendingDerivationCode(error)).toBe(code)
  })
})
