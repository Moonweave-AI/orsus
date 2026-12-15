/** OpenAI structured output through the production Cordis and SDK dispatch path. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime from '@moonweaveai/orsus-llm'
import type { LlmJsonSchemaOutput } from '@moonweaveai/orsus-llm'
import * as LlmPiAi from '@moonweaveai/orsus-llm-pi-ai'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

const model = 'gpt-4o-mini-2024-07-18'
const output: LlmJsonSchemaOutput = {
  name: 'sample_number',
  schema: { type: 'object', properties: { number: { type: 'number' } }, required: ['number'], additionalProperties: false },
}
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function harness(api: 'openai-responses' | 'openai-completions', baseURL: string, enable: boolean) {
  vi.stubEnv('OPENAI_SCHEMA_TEST_KEY', 'test-key')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, {
    providers: {
      openai: {
        api, baseURL, apiKeyEnv: 'OPENAI_SCHEMA_TEST_KEY',
        models: [{ id: model, contextWindow: 128_000, maxTokens: 16_384 }],
        ...(enable ? { jsonSchemaOutputModels: [model] } : {}),
      },
    },
  })
  return ctx
}

function responseFrames(): string[] {
  const item = {
    type: 'message', id: 'msg_example', role: 'assistant',
    content: [{ type: 'output_text', text: '{"number":3}', annotations: [] }],
  }
  return [
    JSON.stringify({ type: 'response.created', response: { id: 'resp_example' } }),
    JSON.stringify({ type: 'response.output_item.added', output_index: 0, item }),
    JSON.stringify({ type: 'response.output_item.done', output_index: 0, item }),
    JSON.stringify({ type: 'response.completed', response: {
      id: 'resp_example', status: 'completed', output: [item],
      usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
    } }),
  ]
}

describe('native OpenAI JSON Schema output', () => {
  it.each(['openai-responses', 'openai-completions'] as const)('%s sends the strict wire field through the SDK', async (api) => {
    const responses = api === 'openai-responses'
    const events = responses ? responseFrames() : textEvents
    const server = await mockServer([{ events }])
    const ctx = await harness(api, server.url, true)
    const prepared = await ctx.llm.prepareCall({ provider: 'openai', model })
    expect(prepared.supportsJsonSchemaOutput).toBe(true)
    const chunks = []
    for await (const chunk of prepared.stream({
      ...prepared.config, messages: [{ role: 'user', content: [{ type: 'text', text: 'Return the number three.' }] }],
      jsonSchemaOutput: output,
    })) chunks.push(chunk)

    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(server.paths).toEqual([responses ? '/responses' : '/chat/completions'])
    expect(server.headers[0]?.authorization).toBe('Bearer test-key')
    expect(server.requests[0]).toMatchObject(responses
      ? { text: { format: { type: 'json_schema', ...output, strict: true } } }
      : { response_format: { type: 'json_schema', json_schema: { ...output, strict: true } } })
  })

  it('reports an OpenAI refusal without forwarding its text as structured output', async () => {
    const events = [
      JSON.stringify({ type: 'response.created', response: { id: 'resp_refused' } }),
      JSON.stringify({ type: 'response.refusal.delta', delta: 'refusal body', output_index: 0 }),
    ]
    const server = await mockServer([{ events }])
    const ctx = await harness('openai-responses', server.url, true)
    const chunks = []
    for await (const chunk of ctx.llm.stream({ provider: 'openai', model, messages: [], jsonSchemaOutput: output })) {
      chunks.push(chunk)
    }

    expect(chunks.at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'error', failure: { code: 'STRUCTURED_OUTPUT_REFUSED' } },
    })
    expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(false)
    expect(server.requests).toHaveLength(1)
  })

  it('rejects a schema on a request with tools before provider dispatch', async () => {
    const server = await mockServer([])
    const ctx = await harness('openai-completions', server.url, true)
    const chunks = []
    for await (const chunk of ctx.llm.stream({
      provider: 'openai', model, messages: [], jsonSchemaOutput: output,
      tools: [{ name: 'lookup', description: 'Look up a number.', parameters: { type: 'object' } }],
    })) chunks.push(chunk)

    expect(chunks).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_OPTION' } } }])
    expect(server.requests).toEqual([])
  })

  it('refuses a required schema on an undeclared route and leaves ordinary requests unchanged', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness('openai-completions', server.url, false)
    const prepared = await ctx.llm.prepareCall({ provider: 'openai', model })
    expect(prepared.supportsJsonSchemaOutput).toBeUndefined()
    const unsupported = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [], jsonSchemaOutput: output })) {
      unsupported.push(chunk)
    }
    expect(unsupported).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_OPTION' } } }])
    expect(server.requests).toEqual([])
    for await (const _chunk of ctx.llm.stream({ provider: 'openai', model, messages: [] })) {
      // Drain the stream so the transport receives the ordinary request.
    }
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]).not.toHaveProperty('response_format')
  })
})
