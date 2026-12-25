import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ollama } from '../src/apps/ollama.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'ollama-proxy-token'

const sampleModel = (name: string) => ({
  name,
  model: name,
  modified_at: '2026-12-24T08:00:00Z',
  size: 4_700_000_000,
  digest: 'abcdef0123456789abcdef0123456789',
  details: { format: 'gguf', family: 'llama', parameter_size: '8.0B', quantization_level: 'Q4_K_M' },
})

function protectedRoutes(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { error: 'unauthorized' } }
}

describe('ollama', () => {
  it('satisfies the app definition contract', () => {
    expect(ollama.id).toBe('ollama')
    expect(ollama.cost).toBe('free')
    expect(ollama.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of ollama.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks the server without sign-in and enforces Bearer auth when configured', async () => {
    const openServer = await appServer(({ path }) => {
      if (path === '/api/version') return { json: { version: '0.6.4' } }
      if (path === '/api/tags') return { json: { models: [sampleModel('llama3.2:latest')] } }
      return undefined
    })
    await expect(ollama.check(appContext(ollama, { baseUrl: openServer.url }))).resolves.toEqual({
      account: 'Ollama 0.6.4',
      version: '0.6.4',
      detail: { en: '1 models installed', zh: '已安装 1 个模型' },
    })

    const authedServer = await appServer(protectedRoutes(({ path }) => {
      if (path === '/api/version') return { json: { version: '0.6.4' } }
      if (path === '/api/tags') return { json: { models: [] } }
      return undefined
    }))
    await expect(ollama.check(appContext(ollama, { baseUrl: authedServer.url, method: 'token', values: { token: TOKEN } }))).resolves.toEqual({
      account: 'Ollama 0.6.4',
      version: '0.6.4',
      detail: { en: '0 models installed', zh: '已安装 0 个模型' },
    })
    await expect(ollama.check(appContext(ollama, { baseUrl: authedServer.url, method: 'token', values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists installed and running models, respects maxItems, shows a model, chats, embeds, and reports 404', async () => {
    const server = await appServer(({ method, path, body }) => {
      if (method === 'GET' && path === '/api/tags') {
        return { json: { models: [sampleModel('llama3.2:latest'), sampleModel('nomic-embed-text:latest'), sampleModel('qwen2.5:7b')] } }
      }
      if (method === 'GET' && path === '/api/ps') {
        return {
          json: {
            models: [{
              ...sampleModel('llama3.2:latest'),
              size_vram: 4_500_000_000,
              context_length: 8192,
              expires_at: '2026-12-24T09:05:00Z',
            }],
          },
        }
      }
      if (method === 'POST' && path === '/api/show') {
        const parsed = JSON.parse(body.toString()) as { readonly model?: string }
        if (parsed.model === 'missing') return { status: 404, json: { error: 'model not found' } }
        return {
          json: {
            license: 'Llama 3.2 Community License',
            parameters: 'temperature 0.7',
            template: '{{ .Prompt }}',
            capabilities: ['completion', 'tools'],
            modified_at: '2026-12-24T08:00:00Z',
            details: { format: 'gguf', family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
          },
        }
      }
      if (method === 'POST' && path === '/api/chat') {
        return {
          json: {
            model: 'llama3.2:latest',
            created_at: '2026-12-24T09:00:00Z',
            message: { role: 'assistant', content: 'Because of Rayleigh scattering.' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 12,
            eval_count: 6,
          },
        }
      }
      if (method === 'POST' && path === '/api/embed') {
        return {
          json: {
            model: 'nomic-embed-text:latest',
            embeddings: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]],
            prompt_eval_count: 8,
          },
        }
      }
      return undefined
    })

    const context = appContext(ollama, { baseUrl: server.url, maxItems: 2 })
    const listed = await run(ollama, 'models.list', {}, context)
    expect(listed.more).toBe(true)
    expect(listed.data).toHaveLength(2)

    const filtered = await run(ollama, 'models.list', { query: 'qwen' }, context)
    expect(filtered.more).toBe(false)
    expect(filtered.data).toMatchObject([{ name: 'qwen2.5:7b', family: 'llama' }])

    const running = await run(ollama, 'models.running', {}, context)
    expect(running.more).toBe(false)
    expect(running.data).toMatchObject([{ name: 'llama3.2:latest', vramBytes: 4_500_000_000, contextLength: 8192 }])

    const shown = await run(ollama, 'models.show', { model: 'llama3.2:latest' }, context)
    expect(shown.data).toMatchObject({ model: 'llama3.2:latest', capabilities: ['completion', 'tools'], parameterSize: '3.2B' })

    await expect(run(ollama, 'models.show', { model: 'missing' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })

    const chat = await run(ollama, 'models.chat', {
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'Why is the sky blue?' }],
      temperature: 0.2,
      maxTokens: 128,
    }, context)
    expect(chat.data).toEqual({
      model: 'llama3.2:latest',
      role: 'assistant',
      content: 'Because of Rayleigh scattering.',
      doneReason: 'stop',
      promptTokens: 12,
      completionTokens: 6,
      createdAt: '2026-12-24T09:00:00Z',
    })
    const chatRequest = server.received.find(req => req.path === '/api/chat')
    expect(JSON.parse(chatRequest?.body.toString() ?? '{}')).toEqual({
      model: 'llama3.2:latest',
      messages: [{ role: 'user', content: 'Why is the sky blue?' }],
      stream: false,
      options: { temperature: 0.2, num_predict: 128 },
    })

    const embed = await run(ollama, 'models.embed', {
      model: 'nomic-embed-text:latest',
      input: ['alpha', 'beta'],
      dimensions: 3,
    }, context)
    expect(embed.data).toEqual({
      model: 'nomic-embed-text:latest',
      count: 2,
      dimensions: 3,
      embeddings: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]],
      promptTokens: 8,
    })
  })

  it('previews and sends pull and delete requests, and rejects unknown response formats', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'POST' && path === '/api/pull') return { json: { status: 'success' } }
      if (method === 'DELETE' && path === '/api/delete') return { status: 200, body: '' }
      if (method === 'GET' && path === '/api/tags') return { json: { models: [{ size: 'large' }] } }
      return undefined
    })
    const context = appContext(ollama, { baseUrl: server.url })

    const pulled = await run(ollama, 'models.pull', { model: 'llama3.2:latest' }, context)
    expect(pulled.preview).toBe('Pull Ollama model llama3.2:latest')
    expect(pulled.data).toEqual({ model: 'llama3.2:latest', status: 'success' })

    const deleted = await run(ollama, 'models.delete', { model: 'llama3.2:latest' }, context)
    expect(deleted.preview).toBe('Delete Ollama model llama3.2:latest')
    expect(deleted.data).toEqual({ model: 'llama3.2:latest', deleted: true })

    expect(server.received.map(req => [req.method, req.path, req.body.toString()])).toEqual([
      ['POST', '/api/pull', '{"model":"llama3.2:latest","stream":false}'],
      ['DELETE', '/api/delete', '{"model":"llama3.2:latest"}'],
    ])

    await expect(run(ollama, 'models.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, result fields, and pull draft against real Ollama answers', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/api/tags') return { json: { models: [sampleModel('llama3.2:latest')] } }
      if (method === 'GET' && path === '/api/ps') {
        return {
          json: {
            models: [{ ...sampleModel('llama3.2:latest'), size_vram: 4_500_000_000, context_length: 8192, expires_at: '2026-12-24T09:05:00Z' }],
          },
        }
      }
      if (method === 'POST' && path === '/api/show') {
        return {
          json: {
            capabilities: ['completion'],
            details: { format: 'gguf', family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
          },
        }
      }
      if (method === 'POST' && path === '/api/chat') {
        return { json: { model: 'llama3.2:latest', message: { role: 'assistant', content: 'Hello.' } } }
      }
      if (method === 'POST' && path === '/api/embed') {
        return { json: { model: 'nomic-embed-text:latest', embeddings: [[0.1, 0.2]], prompt_eval_count: 4 } }
      }
      return undefined
    })
    const context = appContext(ollama, { baseUrl: server.url })
    const presentation = ollama.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#000000')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? []), ...(view.at === undefined ? [] : [view.at])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(ollama, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'models.list': {},
      'models.running': {},
      'models.show': { model: 'llama3.2:latest' },
      'models.chat': { model: 'llama3.2:latest', messages: [{ role: 'user', content: 'Hi' }] },
      'models.embed': { model: 'nomic-embed-text:latest', input: 'Hi' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(ollama, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {})).toEqual(['models.pull'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = ollama.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
