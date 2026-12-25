import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openaiCompatible } from '../src/apps/openai-compatible.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const API_KEY = 'local-server-secret'

function protectedRoutes(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${API_KEY}`
    ? routes(request)
    : { status: 401, json: { error: { message: 'invalid api key' } } }
}

describe('openai-compatible', () => {
  it('satisfies the app definition contract and has no vendor default URL', () => {
    expect(openaiCompatible.id).toBe('openai-compatible')
    expect(openaiCompatible.cost).toBe('free')
    expect(openaiCompatible.server).toEqual({ kind: 'self-hosted', placeholder: 'http://localhost:8080' })
    expect(openaiCompatible.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of openaiCompatible.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks sign-in for both open and Bearer-protected servers, and handles a /v1 base address', async () => {
    const server = await appServer(protectedRoutes(({ path }) => {
      if (path === '/v1/models') {
        return {
          json: {
            object: 'list',
            data: [{ id: 'meta-llama/Llama-3.1-8B-Instruct', object: 'model', created: 1_700_000_000, owned_by: 'vllm' }],
          },
        }
      }
      return undefined
    }))

    await expect(openaiCompatible.check(appContext(openaiCompatible, {
      baseUrl: server.url,
      method: 'token',
      values: { token: API_KEY },
    }))).resolves.toEqual({
      account: 'vllm',
      detail: { en: '1 models available', zh: '可用模型 1 个' },
    })

    await expect(openaiCompatible.check(appContext(openaiCompatible, {
      baseUrl: `${server.url}/v1`,
      method: 'token',
      values: { token: API_KEY },
    }))).resolves.toEqual({
      account: 'vllm',
      detail: { en: '1 models available', zh: '可用模型 1 个' },
    })

    await expect(openaiCompatible.check(appContext(openaiCompatible, {
      baseUrl: server.url,
      method: 'token',
      values: { token: 'wrong' },
    }))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('lists and gets models with maxItems, runs chat, completion, and embeddings, and reports 404', async () => {
    const server = await appServer(({ method, path, body }) => {
      if (method === 'GET' && path === '/v1/models') {
        return {
          json: {
            object: 'list',
            data: [
              { id: 'meta-llama/Llama-3.1-8B-Instruct', created: 1_700_000_000, owned_by: 'vllm' },
              { id: 'qwen2.5-coder-7b.gguf', created: 1_700_000_100, owned_by: 'llamacpp' },
              { id: 'bge-small-en-v1.5', created: 1_700_000_200, owned_by: 'vllm' },
            ],
          },
        }
      }
      if (method === 'POST' && path === '/v1/chat/completions') {
        const parsed = JSON.parse(body.toString()) as { readonly model?: string }
        if (parsed.model === 'missing') return { status: 404, json: { error: { message: 'model not found' } } }
        return {
          json: {
            id: 'chatcmpl-1',
            model: 'meta-llama/Llama-3.1-8B-Instruct',
            created: 1_700_000_500,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Ready.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          },
        }
      }
      if (method === 'POST' && path === '/v1/completions') {
        return {
          json: {
            id: 'cmpl-1',
            model: 'qwen2.5-coder-7b.gguf',
            created: 1_700_000_600,
            choices: [{ index: 0, text: ' return a + b', finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
          },
        }
      }
      if (method === 'POST' && path === '/v1/embeddings') {
        return {
          json: {
            object: 'list',
            model: 'bge-small-en-v1.5',
            data: [
              { index: 1, embedding: [0.3, 0.4] },
              { index: 0, embedding: [0.1, 0.2] },
            ],
            usage: { prompt_tokens: 6, total_tokens: 6 },
          },
        }
      }
      return undefined
    })

    const context = appContext(openaiCompatible, { baseUrl: server.url, maxItems: 2 })

    const listed = await run(openaiCompatible, 'models.list', {}, context)
    expect(listed.more).toBe(true)
    expect(listed.data).toHaveLength(2)

    const filtered = await run(openaiCompatible, 'models.list', { query: 'llamacpp' }, context)
    expect(filtered.more).toBe(false)
    expect(filtered.data).toEqual([{
      id: 'qwen2.5-coder-7b.gguf',
      ownedBy: 'llamacpp',
      createdAt: new Date(1_700_000_100 * 1000).toISOString(),
    }])

    const got = await run(openaiCompatible, 'models.get', { model: 'meta-llama/Llama-3.1-8B-Instruct' }, context)
    expect(got.data).toMatchObject({ id: 'meta-llama/Llama-3.1-8B-Instruct', ownedBy: 'vllm' })
    await expect(run(openaiCompatible, 'models.get', { model: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })

    const chat = await run(openaiCompatible, 'chat.complete', {
      model: 'meta-llama/Llama-3.1-8B-Instruct',
      messages: [{ role: 'user', content: 'Say ready' }],
      temperature: 0.1,
      maxTokens: 32,
      topP: 0.9,
      stop: ['\n'],
    }, context)
    expect(chat.data).toEqual({
      id: 'chatcmpl-1',
      model: 'meta-llama/Llama-3.1-8B-Instruct',
      role: 'assistant',
      content: 'Ready.',
      finishReason: 'stop',
      createdAt: new Date(1_700_000_500 * 1000).toISOString(),
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
    })
    const chatRequest = server.received.find(req => req.path === '/v1/chat/completions')
    expect(JSON.parse(chatRequest?.body.toString() ?? '{}')).toEqual({
      model: 'meta-llama/Llama-3.1-8B-Instruct',
      messages: [{ role: 'user', content: 'Say ready' }],
      stream: false,
      temperature: 0.1,
      max_tokens: 32,
      top_p: 0.9,
      stop: ['\n'],
    })

    await expect(run(openaiCompatible, 'chat.complete', {
      model: 'missing',
      messages: [{ role: 'user', content: 'Hi' }],
    }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })

    const completion = await run(openaiCompatible, 'completions.create', {
      model: 'qwen2.5-coder-7b.gguf',
      prompt: 'function add(a, b) {',
      maxTokens: 16,
    }, context)
    expect(completion.data).toMatchObject({ id: 'cmpl-1', text: ' return a + b', finishReason: 'stop' })

    const embeddings = await run(openaiCompatible, 'embeddings.create', {
      model: 'bge-small-en-v1.5',
      input: ['first', 'second'],
      dimensions: 2,
    }, context)
    expect(embeddings.data).toEqual({
      model: 'bge-small-en-v1.5',
      count: 2,
      dimensions: 2,
      embeddings: [[0.1, 0.2], [0.3, 0.4]],
      usage: { promptTokens: 6, completionTokens: null, totalTokens: 6 },
    })
  })

  it('reports an answer in an unknown format as INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(() => ({ json: { unexpected: true } }))
    const context = appContext(openaiCompatible, { baseUrl: server.url })
    await expect(run(openaiCompatible, 'models.list', {}, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
    })
  })

  it('matches presentation views and result fields against real OpenAI-compatible v1 answers', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/v1/models') {
        return {
          json: {
            object: 'list',
            data: [{ id: 'meta-llama/Llama-3.1-8B-Instruct', created: 1_700_000_000, owned_by: 'vllm' }],
          },
        }
      }
      if (method === 'POST' && path === '/v1/chat/completions') {
        return {
          json: {
            id: 'chatcmpl-1',
            model: 'meta-llama/Llama-3.1-8B-Instruct',
            choices: [{ index: 0, message: { role: 'assistant', content: 'Ready.' }, finish_reason: 'stop' }],
          },
        }
      }
      if (method === 'POST' && path === '/v1/completions') {
        return {
          json: {
            id: 'cmpl-1',
            model: 'meta-llama/Llama-3.1-8B-Instruct',
            choices: [{ index: 0, text: ' return a + b', finish_reason: 'stop' }],
          },
        }
      }
      if (method === 'POST' && path === '/v1/embeddings') {
        return {
          json: {
            model: 'bge-small-en-v1.5',
            data: [{ index: 0, embedding: [0.1, 0.2] }],
          },
        }
      }
      return undefined
    })
    const context = appContext(openaiCompatible, { baseUrl: server.url })
    const presentation = openaiCompatible.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#30a2ff')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? []), ...(view.at === undefined ? [] : [view.at])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(openaiCompatible, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'models.list': {},
      'models.get': { model: 'meta-llama/Llama-3.1-8B-Instruct' },
      'chat.complete': { model: 'meta-llama/Llama-3.1-8B-Instruct', messages: [{ role: 'user', content: 'Hi' }] },
      'completions.create': { model: 'meta-llama/Llama-3.1-8B-Instruct', prompt: 'fn' },
      'embeddings.create': { model: 'bge-small-en-v1.5', input: 'Hi' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(openaiCompatible, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }
  })
})
