/** Wire fixtures for model calls. No live prompts, model downloads or personal credentials. */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { modelToolsApps } from '../src/apps/model-tools.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function find(id: string) {
  const app = modelToolsApps.find(item => item.id === id)
  if (!app) throw new Error(id)
  return app
}

describe('Model tools', () => {
  it('has a read-only connection check and requires a preview for every inference', () => {
    for (const app of modelToolsApps) {
      const overview = app.presentation?.views[0]
      const first = app.operations.find(op => op.id === overview?.operation)
      expect(first?.effect).toBe('read')
      expect(first?.input.safeParse(overview?.input).success).toBe(true)
      for (const op of app.operations) {
        expect(z.toJSONSchema(op.input, { io: 'input' }).type).toBe('object')
        if (op.effect === 'read') continue
        expect(op.effect).toBe('send')
        expect(typeof op.preview).toBe('function')
        expect(app.presentation?.drafts?.[op.id]).toBeDefined()
      }
    }
  })

  it('reads a public OpenDataLab repository without retrieving files', async () => {
    const app = find('opendatalab')
    const server = await appServer(() => ({ json: {
      data: { id: 2802, name: 'OpenDataLab/SearchQA', introduction: { zh: '问答' }, fileNum: 5, readme: 'excluded' },
    } }))
    const ctx = appContext(app, { baseUrl: server.url })
    await app.check(ctx)
    expect(server.received[0]?.path).toBe('/datasets/api/v2/datasets/OpenDataLab,SearchQA')
    const result = await run(app, 'datasets.get', { owner: 'OpenDataLab', dataset: 'SearchQA' }, ctx)
    expect(result.data).toEqual([{ id: 2802, name: 'OpenDataLab/SearchQA', description: '问答', files: 5, bytes: null, samples: null }])
    await expect(run(app, 'datasets.get', { owner: '..', dataset: 'SearchQA' }, ctx)).rejects.toThrow()
    expect(server.received).toHaveLength(2)
  })

  it.each(['cohere', 'mlx', 'lmarena'])('checks %s via GET and sends only a single explicit text request', async (id) => {
    const app = find(id)
    const local = id === 'mlx'
    const cohere = id === 'cohere'
    const model = local ? 'default_model' : 'example'
    const server = await appServer(({ path }) => {
      if (path === '/v1/models') return { json: cohere
        ? { models: [{ name: model }], next_page_token: 'next' }
        : { data: [{ id: model }] } }
      if (path === '/v2/chat') return { json: { message: { content: [{ type: 'text', text: 'Answer' }] } } }
      if (path === '/v1/chat/completions') return { json: { choices: [{ message: { content: 'Answer' } }] } }
      return undefined
    })
    const ctx = appContext(app, { baseUrl: server.url, values: { token: 'test-value' } })
    expect(app.cost).toBe(local ? 'free' : 'metered')
    await app.check(ctx)
    expect(server.received).toHaveLength(1)
    expect(server.received[0]?.method).toBe('GET')
    expect(server.received[0]?.headers['authorization']).toBe(local ? undefined : 'Bearer test-value')
    if (cohere) {
      const page = await run(app, 'models.list', { cursor: 'prev' }, ctx)
      expect(page).toMatchObject({ data: [{ id: model, nextCursor: 'next' }], more: true })
      expect(server.received.at(-1)?.query.get('page_token')).toBe('prev')
    }
    if (local) await expect(run(app, 'chat.send', { model: 'other/model', prompt: 'Hello' }, ctx)).rejects.toThrow()
    const result = await run(app, 'chat.send', { ...local ? {} : { model }, prompt: 'Hello', maxTokens: 10 }, ctx)
    expect(result.data).toEqual([{ model, text: 'Answer' }])
    expect(result.preview).toContain('Hello')
    const request = server.received.at(-1)
    expect(request?.path).toBe(cohere ? '/v2/chat' : '/v1/chat/completions')
    expect(JSON.parse(request?.body.toString() ?? '')).toEqual({
      model, messages: [{ role: 'user', content: 'Hello' }], max_tokens: 10, stream: false,
    })
    expect(server.received.filter(row => row.method === 'POST')).toHaveLength(1)
  })

  it('uses the Aim UI routes, limits runs and validates experiment IDs', async () => {
    const id = '095be615-a8ad-4c33-8e9c-c7612fbf6c9f'
    const app = find('aim')
    const row = { name: 'training', creation_time: 0, end_time: null, archived: false }
    const server = await appServer(({ path }) => {
      if (path === '/api/experiments/') return { json: [{ id, name: 'Train', run_count: 2, archived: false }] }
      if (path === `/api/experiments/${id}/runs/`) return { json: { id, runs: [{ ...row, run_id: '1' }, { ...row, run_id: '2' }] } }
      return undefined
    })
    const ctx = appContext(app, { baseUrl: server.url, maxItems: 1 })
    expect(await run(app, 'experiments.list', { query: 'tra' }, ctx)).toMatchObject({ data: [{ id, run_count: 2 }] })
    expect(await run(app, 'runs.list', { experiment: id }, ctx)).toMatchObject({ data: [{ run_id: '1' }], more: true })
    expect(server.received[1]?.query.get('limit')).toBe('2')
    await expect(run(app, 'runs.list', { experiment: 'invalid' }, ctx)).rejects.toThrow()
  })

  it('binds ONNX inference to a specific backend and validates every dimension before sending', async () => {
    const app = find('onnx-runtime')
    const config = {
      name: 'double', platform: 'onnxruntime_onnx', backend: 'onnxruntime', max_batch_size: 4,
      input: [{ name: 'x', data_type: 'TYPE_FP32', dims: ['2'] }], output: [{ name: 'y', data_type: 'TYPE_FP32', dims: [2] }],
    }
    const output = { name: 'y', shape: [1, 2], datatype: 'FP32', data: [4, 6] }
    const server = await appServer(({ path }) => {
      if (path === '/v2/models/double/config') return { json: config }
      if (path === '/v2/models/double/infer') return { json: { model_name: 'double', outputs: [output] } }
      return undefined
    })
    const ctx = appContext(app, { baseUrl: server.url, values: { model: 'double' } })
    await app.check(ctx)
    const input = { shape: [1, 2], values: [2, 3] }
    expect(await run(app, 'tensor.infer', input, ctx)).toMatchObject({ data: [output] })
    expect(JSON.parse(server.received.at(-1)?.body.toString() ?? '')).toEqual({
      inputs: [{ name: 'x', shape: [1, 2], datatype: 'FP32', data: [2, 3] }], outputs: [{ name: 'y' }],
    })
    await expect(run(app, 'tensor.infer', { ...input, shape: [2, 1] }, ctx)).rejects.toThrow()
    await expect(run(app, 'tensor.infer', { ...input, values: [1] }, ctx)).rejects.toThrow()
    config.backend = 'python'
    await expect(run(app, 'tensor.infer', input, ctx)).rejects.toThrow()
    expect(server.received.filter(row => row.method === 'POST')).toHaveLength(1)
  })
})
