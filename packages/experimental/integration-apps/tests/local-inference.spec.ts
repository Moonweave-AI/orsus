/** Local HTTP checks for each serving protocol without real models or credentials. */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { localInferenceApps } from '../src/apps/local-inference.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const model = 'demo'
const prompt = 'Once upon a time'
const text = 'there was a cat'
const models = { data: [{ id: model, max_model_len: 4096 }, { id: 'other' }] }
const version = { version: '1.2' }
const fixtures = [
  {
    id: 'llama-cpp', get: { '/health': { status: 'ok' }, '/props': { model_path: '/private/demo', total_slots: 3 } },
    path: '/completion', body: { prompt, n_predict: 24, stream: false }, answer: { content: text }, meta: { slots: 3 },
  },
  {
    id: 'vllm', get: { '/health': '', '/version': version, '/v1/models': models },
    path: '/v1/completions', body: { model, prompt, max_tokens: 24, stream: false }, answer: { choices: [{ text }] }, meta: { context: 4096 },
  },
  {
    id: 'sglang', get: { '/model_info': { model_path: '/private/file', served_model_name: model, is_generation: true, load_format: 'auto' } },
    path: '/generate', body: { text: prompt, sampling_params: { max_new_tokens: 24 }, stream: false }, answer: { text }, meta: { format: 'auto' },
  },
  {
    id: 'localai', get: { '/readyz': 'OK', '/version': version, '/v1/models': models },
    path: '/v1/chat/completions', body: { model, messages: [{ role: 'user', content: prompt }], max_tokens: 24, stream: false },
    answer: { choices: [{ message: { content: text } }] }, meta: version,
  },
  {
    id: 'koboldcpp', get: { '/api/v1/model': { result: model }, '/api/extra/perf': { last_token_count: 5, last_eval_speed: 4 } },
    path: '/api/v1/generate', body: { prompt, max_length: 24 }, answer: { results: [{ text }] }, meta: { tokens: 5, tokensPerSecond: 4 },
  },
]

function find(id: string) {
  const app = localInferenceApps.find(item => item.id === id)
  if (!app) throw new Error(id)
  return app
}

describe('Self-hosted text generation', () => {
  it.each(fixtures)('checks $id without a prompt and sends only bounded requests to its own API', async (fixture) => {
    const app = find(fixture.id)
    const routes = new Map<string, unknown>(Object.entries(fixture.get))
    let invalid = false
    const server = await appServer(({ path, method }) => {
      if (method === 'GET' && routes.has(path)) return { json: routes.get(path) }
      if (method === 'POST' && path === fixture.path) return { json: invalid ? {} : fixture.answer }
      return undefined
    })
    const ctx = appContext(app, { baseUrl: server.url, maxItems: 1, method: 'token', values: { token: 'fixture' } })
    await app.check(ctx)
    expect(server.received.map(row => row.path)).toEqual([...routes.keys()])
    expect(server.received.every(row => row.method === 'GET' && row.headers['authorization'] === 'Bearer fixture')).toBe(true)
    const view = await run(app, 'models.list', {}, ctx)
    expect(view.data).toMatchObject([{ model, ...fixture.meta }])
    expect(JSON.stringify(view.data)).not.toContain('/private/')
    expect(view.more).toBe(routes.has('/v1/models'))
    const op = app.operations.find(item => item.id === 'text.generate')
    expect(op?.effect).toBe('send')
    expect(app.presentation?.drafts?.['text.generate']).toBeDefined()
    for (const item of app.operations) expect(z.toJSONSchema(item.input, { io: 'input' }).type).toBe('object')
    const input = { prompt, model, maxTokens: 24 }
    for (const patch of [{ maxTokens: 513 }, { maxTokens: 0 }, { prompt: 'a'.repeat(4001) }, { stream: true }, { model: 'unlisted' }]) {
      await expect(run(app, 'text.generate', { ...input, ...patch }, ctx)).rejects.toThrow()
    }
    expect(server.received.every(row => row.method === 'GET')).toBe(true)
    const result = await run(app, 'text.generate', input, ctx)
    expect(result.data).toEqual([{ model, text }])
    expect(result.preview).toBe(`${app.name} · demo · ≤ 24 tokens\n${prompt}`)
    const sent = server.received.filter(row => row.method === 'POST')
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]?.body.toString() ?? '')).toEqual(fixture.body)
    invalid = true
    await expect(run(app, 'text.generate', input, ctx)).rejects.toThrow()
  })

  it('refuses an embedding engine before submitting any text', async () => {
    const app = find('sglang')
    const server = await appServer(() => ({ json: { model_path: model, is_generation: false } }))
    const ctx = appContext(app, { baseUrl: server.url })
    await expect(run(app, 'text.generate', { model, prompt }, ctx)).rejects.toThrow()
    expect(server.received.map(row => row.method)).toEqual(['GET'])
  })

  it('queries LocalAI system data only on request and omits process details', async () => {
    const app = find('localai')
    const server = await appServer(({ path }) => path === '/system'
      ? { json: { loaded_models: [{ id: model, backend: 'llama-cpp', process: { pid: 22 } }, { id: 'other' }] } }
      : undefined)
    const ctx = appContext(app, { baseUrl: server.url, maxItems: 1 })
    const result = await run(app, 'backends.list', {}, ctx)
    expect(result.data).toEqual([{ id: model, backend: 'llama-cpp', tokensPerSecond: null }])
    expect(result.more).toBe(true)
    expect(server.received[0]?.headers['authorization']).toBeUndefined()
  })
})
