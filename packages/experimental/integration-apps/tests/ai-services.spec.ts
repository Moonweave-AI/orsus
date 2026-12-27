/** Provider request paths and minimized results through the shared integration HTTP client. */
import { expect, it } from 'vitest'
import { aiApps } from '../src/apps/ai-services.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const cases = [
  ['huggingface', 'models.search', '/api/models', [{ id: 'lab/a' }], 'lab/a'],
  ['huggingface', 'datasets.search', '/api/datasets', [{ id: 'lab/b' }], 'lab/b'],
  ['huggingface', 'spaces.search', '/api/spaces', [{ id: 'lab/c', sdk: 'gradio' }], 'lab/c'],
  ['kaggle', 'datasets.search', '/v1/datasets/list', [{ ref: 'lab/demo', title: 'Demo' }], 'Demo'],
  ['modelscope', 'models.get', '/api/v1/models/Qwen/Qwen3-0.6B', { Code: 200, Data: { Path: 'Qwen', Name: 'Qwen3-0.6B' } }, 'Qwen/Qwen3-0.6B'],
  ['openml', 'datasets.list', '/api/v1/json/data/list/limit/2/offset/0', { data: { dataset: [{ did: 1, name: 'iris', version: 1 }] } }, 'iris'],
  ['zenodo', 'records.search', '/api/records', { hits: { hits: [{ id: 1, metadata: { title: 'Demo' } }] } }, 'Demo'],
  ['figshare', 'articles.search', '/v2/articles', [{ title: 'Sample', id: 123 }], 'Sample'],
  ['comfyui', 'devices.list', '/system_stats', { devices: [{ name: 'Metal', vram_free: 12345 }] }, 'Metal'],
  ['comfyui', 'queue.list', '/queue', { queue_pending: [[1, 'abc', { prompt: 'private text' }]], queue_running: [] }, 'abc'],
  ['gradio', 'endpoints.list', '/gradio_api/info', { named_endpoints: { '/run': { parameters: [], returns: [] } } }, '/run'],
  ['invokeai', 'app.version', '/api/v1/app/version', { version: '6.0' }, 'InvokeAI'],
  ['invokeai', 'boards.list', '/api/v1/boards/', { items: [{ board_name: 'Sketch', image_count: 5 }] }, 'Sketch'],
] as const

it.each(cases)('%s %s returns bounded public fields', async (id, op, route, json, title) => {
  const app = aiApps.find(item => item.id === id)!
  const server = await appServer(({ path, method }) => path === route && method === 'GET' ? { json } : undefined)
  const context = appContext(app, { baseUrl: server.url, maxItems: 1 })
  const view = app.presentation!.views[0]!
  if (view.operation === op) await app.check(context)
  const result = await run(app, op, view.input, context)
  expect(result.data).toMatchObject([{ title }])
  expect(JSON.stringify(result.data)).not.toContain('private text')
})

it('sends Figshare search as JSON and marks additional records', async () => {
  const app = aiApps.find(item => item.id === 'figshare')!
  const server = await appServer(() => ({ json: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }] }))
  const result = await run(app, 'articles.search', { query: 'z & x' }, appContext(app, { baseUrl: server.url, maxItems: 1 }))
  expect(server.received[0]).toMatchObject({ method: 'POST', path: '/v2/articles/search' })
  expect(JSON.parse(server.received[0]!.body.toString())).toEqual({ page_size: 2, search_for: 'z & x' })
  expect(result).toMatchObject({ more: true, data: [{ title: 'A' }] })
})

it('requests removal of exactly the previewed pending job and refuses batch input', async () => {
  const app = aiApps.find(item => item.id === 'comfyui')!
  const server = await appServer(() => ({ status: 200, body: '' }))
  const ctx = appContext(app, { baseUrl: server.url })
  await expect(run(app, 'queue.cancel', { promptId: 'a', clear: true }, ctx)).rejects.toThrow()
  expect(server.received).toHaveLength(0)
  const result = await run(app, 'queue.cancel', { promptId: 'job-42' }, ctx)
  expect(result.preview).toContain('job-42')
  expect(server.received[0]).toMatchObject({ method: 'POST', path: '/queue' })
  expect(JSON.parse(server.received[0]!.body.toString())).toEqual({ delete: ['job-42'] })
})

it('rejects a mismatched server response during connection', async () => {
  const app = aiApps.find(item => item.id === 'gradio')!
  const server = await appServer(() => ({ json: { error: 'no app' } }))
  await expect(app.check(appContext(app, { baseUrl: server.url }))).rejects.toThrow()
})
