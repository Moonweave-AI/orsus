import { Context } from '@moonweaveai/cordis'
import { ModelGateway, resolveModelProfile } from '@moonweaveai/orsus-experimental-memory-models'
import { describe, expect, it } from 'vitest'
import { createModelGatewayAdapter } from '../src/adapters/model-gateway.ts'
import { createOrsusCtxLlmAdapter, type OrsusLlmRoleOverrides } from '../src/adapters/orsus-ctx-llm.ts'
import { EXTRACT_WINDOW_V9_SCHEMA } from '../src/adapters/structured-task.ts'
import { buildExtractWindowPrompt, PROMPT_VERSIONS } from '../src/prompts.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { modelFixtureCredentials } from './model-fixture-credentials.ts'

const request = {
  role: 'writer_llm',
  task_type: 'synthesize_community',
  prompt_version: PROMPT_VERSIONS.synthesize_community,
  schema_version: PROMPT_VERSIONS.synthesize_community,
  system: 'Synthesize supported community facts into a concise summary.',
  user: 'An example community.',
  input_source_ids: ['obs_1'],
} satisfies Parameters<MemoryModelPort['generateJson']>[0]

const valid = { summary_text: 'The inventory was checked.', valid_from: null, valid_to: null, cited_item_indices: [] }
const malformed = { ...valid, summary_text: 5 }
type Completion = { readonly content: unknown; readonly finish?: string }
type Route = { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }

function native(
  completions: readonly Completion[],
  roleOverrides?: OrsusLlmRoleOverrides,
  providerTemperature: number | null = 0.25,
  supportsJsonSchemaOutput = false,
  efforts?: readonly { readonly id: string }[],
) {
  const ctx = new Context()
  const calls: Route[] = []
  const chosenEfforts: unknown[] = []
  const requests: {
    readonly system: string
    readonly jsonSchemaOutput?: { readonly name: string; readonly schema: Readonly<Record<string, unknown>> }
    readonly messages: readonly { readonly content: readonly { readonly text: string }[] }[]
  }[] = []
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'default', model: 'selected', reasoningEffort: 'low' }),
  })
  ctx.provide('llm', {
    async prepareCall(
      config: Route, _signal: AbortSignal,
      configure: (controls: object, model: {
        readonly defaultMaxTokens: number
        readonly reasoning?: { readonly efforts: readonly { readonly id: string }[] }
      }) => { readonly maxTokens: number; readonly reasoningEffort?: string },
    ) {
      const completion = completions[calls.length]
      if (completion === undefined) throw new Error('Unexpected extra call')
      calls.push(config)
      const { provider: _provider, model: _model, ...controls } = config
      const configured = configure(controls, { defaultMaxTokens: 300, ...(efforts === undefined ? {} : { reasoning: { efforts } }) })
      chosenEfforts.push(configured.reasoningEffort)
      return {
        config: { ...config, temperature: providerTemperature ?? undefined, ...configured },
        ...(supportsJsonSchemaOutput ? { supportsJsonSchemaOutput: true } : {}),
        async *stream(input: (typeof requests)[number]) {
          requests.push(input)
          yield { type: 'text-delta', text: JSON.stringify(completion.content) }
          yield { type: 'usage', usage: { inputTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 2, outputTokens: 5 } }
          yield { type: 'finish', reason: { kind: completion.finish ?? 'stop' } }
        },
      }
    },
  })
  return { adapter: createOrsusCtxLlmAdapter({ ctx, getRoleOverrides: () => roleOverrides ?? {} }), calls, requests, chosenEfforts }
}

function gateway(completions: readonly Completion[]) {
  const requests: string[] = []
  const profile = resolveModelProfile('api_gemini_balanced_local_light')
  const writer = profile.roles.writer_llm
  if (writer === undefined) throw new Error('The Gemini test profile must provide a writer')
  const modelGateway = new ModelGateway({
    profile: {
      ...profile,
      roles: { ...profile.roles, writer_llm: { ...writer, temperature: 0.25, maxOutputTokens: 300 } },
    },
    credentials: modelFixtureCredentials,
    transport: {
      fetchImpl: async (_url, init) => {
        const completion = completions[requests.length]
        if (completion === undefined) throw new Error('Unexpected extra call')
        requests.push(typeof init?.body === 'string' ? init.body : '')
        return new Response(JSON.stringify({
          modelVersion: 'served-revision',
          candidates: [{ content: { parts: [{ text: JSON.stringify(completion.content) }] }, finishReason: completion.finish ?? 'STOP' }],
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 5 },
        }))
      },
    },
  })
  return { adapter: createModelGatewayAdapter({ gateway: modelGateway }), requests }
}

describe('memory model structured output', () => {
  it('asks a reasoning model to reason as little as it can, whatever level the person chose for conversations', async () => {
    const reasoning = native([{ content: valid }], undefined, 0.25, false, [{ id: 'off' }, { id: 'low' }, { id: 'high' }])
    await reasoning.adapter.generateJson(request)
    expect(reasoning.chosenEfforts).toEqual(['off'])
    const plain = native([{ content: valid }])
    await plain.adapter.generateJson(request)
    expect(plain.chosenEfforts).toEqual(['low'])
  })

  it('uses the same versioned V9 extract_window schema and instructions through the native model service', async () => {
    const response = { episodes: [], assertions: [] }
    const { adapter, requests } = native([{ content: response }], undefined, null, true)
    const prompt = buildExtractWindowPrompt('{"rolling_summary":"","recent_context":[],"units":[{"index":0,"text":"Thank you."}]}')
    const result = await adapter.generateJson({
      ...request,
      system: prompt.system,
      user: prompt.user,
      task_type: 'extract_window',
      schema_version: PROMPT_VERSIONS.extract_window,
      prompt_version: PROMPT_VERSIONS.extract_window,
      response_schema: EXTRACT_WINDOW_V9_SCHEMA,
    })
    expect(result.data).toEqual(response)
    expect(requests[0]?.jsonSchemaOutput).toMatchObject({
      name: 'extract_window',
      schema: { additionalProperties: false, required: ['episodes', 'assertions'] },
    })
    expect(requests[0]?.system).not.toContain('matching this schema')
  })

  it.each([['native', native], ['gateway', gateway]] as const)(
    '%s rejects a malformed V9 extract_window response after one request',
    async (_name, create) => {
      const { adapter, requests } = create([{ content: { episodes: 'invalid', assertions: [] } }])
      await expect(adapter.generateJson({
        ...request,
        task_type: 'extract_window',
        schema_version: PROMPT_VERSIONS.extract_window,
        prompt_version: PROMPT_VERSIONS.extract_window,
        response_schema: EXTRACT_WINDOW_V9_SCHEMA,
      })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
      expect(requests).toHaveLength(1)
    },
  )

  it.each([
    ['native', native],
    ['gateway', gateway],
  ] as const)('%s repairs one invalid schema result and records actual control values and usage', async (_name, make) => {
    const { adapter, requests } = make([{ content: malformed }, { content: valid }])
    const result = await adapter.generateJson(request)
    expect(result.data).toEqual(valid)
    expect(result.model_run).toMatchObject({
      temperature: 0.25,
      max_output_tokens: 300,
      status: 'repaired',
      validation_status: 'validated',
      attempt: 2,
      usage: { input_tokens: 30, output_tokens: 10 },
    })
    expect(requests).toHaveLength(2)
    expect(JSON.stringify(requests[0])).toContain('summary_text')
    expect(JSON.stringify(requests[1])).toContain('TYPE_MISMATCH')
  })

  it.each([
    ['native', native, 'max-tokens'],
    ['gateway', gateway, 'MAX_TOKENS'],
  ] as const)('%s rejects truncated responses without repair', async (_name, make, finish) => {
    const { adapter, requests } = make([{ content: valid, finish }])
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(requests).toHaveLength(1)
  })

  it.each([
    ['native', native],
    ['gateway', gateway],
  ] as const)('%s rejects repeated wrong-shaped JSON after one repair', async (_name, make) => {
    const { adapter, requests } = make([{ content: {} }, { content: [] }])
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(requests).toHaveLength(2)
  })

  it.each([
    ['native', native, 'tool-calls'],
    ['gateway', gateway, 'SAFETY'],
  ] as const)('%s rejects a noncompletion despite valid-looking JSON', async (_name, make, finish) => {
    const { adapter, requests } = make([{ content: valid, finish }])
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    expect(requests).toHaveLength(1)
  })

  it('does not fall back to prompt-only generation after a strict shape failure', async () => {
    const { adapter, requests } = native([{ content: { ...valid, extra: true } }], undefined, 0.25, true)
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(requests).toHaveLength(1)
  })

  it('leaves native provider-owned sampling controls unspecified', async () => {
    const { adapter, calls } = native([{ content: valid }], undefined, null)
    const result = await adapter.generateJson(request)
    expect(calls[0]).not.toHaveProperty('temperature')
    expect(result.model_run.temperature).toBeNull()
  })

  it('uses the configured default reasoning effort and each supplied role route', async () => {
    const { adapter, calls } = native(Array.from({ length: 5 }, () => ({ content: valid })), {
      router: 'test/router',
      resolver: 'test/resolver',
      judge: 'test/judge',
      answer: 'test/answer',
    })
    for (const role of ['writer_llm', 'router_llm', 'resolver_llm', 'judge_llm', 'answer_llm'] as const) {
      const result = await adapter.generateJson({ ...request, role })
      expect(result.model_run.model_id).toEqual(role === 'writer_llm' ? 'default/selected' : `test/${role.slice(0, -4)}`)
    }
    expect(calls[0]).toMatchObject({ reasoningEffort: 'low' })
    expect(calls[1]).not.toHaveProperty('reasoningEffort')
  })
})
