import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { experimentServiceApps } from '../src/apps/experiment-services.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

function app(id: string) {
  const found = experimentServiceApps.find(item => item.id === id)
  if (!found) throw new Error(id)
  return found
}

const tensorboard = app('tensorboard')
const langgraph = app('langgraph')
const id = '3c90c3cc-0d44-4b50-8888-8dd25736052a'
const other = '587575cd-1ce7-4f44-86f7-414015bc8b22'
const assistant = { assistant_id: id, graph_id: 'qa', name: 'Agent', version: 2, config: { private: true } }
const thread = { thread_id: id, status: 'idle', updated_at: '2026-12-26T09:00:00Z', values: { messages: ['private'] } }

it('exposes schema-valid operations and distinct credential methods', () => {
  for (const entry of experimentServiceApps) {
    expect(new Set(entry.auth.map(item => item.id)).size).toBe(entry.auth.length)
    expect(entry.presentation?.scope).toBeDefined()
    for (const op of entry.operations) {
      expect(op.effect).toBe(op.id === 'assistants.create' ? 'write' : 'read')
      expect(entry.presentation?.results[op.id]).toBeDefined()
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  }
})

describe('TensorBoard', () => {
  it('reads tag names without descriptions and respects the chosen runs', async () => {
    const server = await appServer(({ path, headers }) => {
      if (headers['authorization'] !== 'Bearer example') return { status: 401 }
      if (path === '/tb/data/plugin/scalars/tags') {
        return { json: { train: { loss: { description: 'private' } }, validation: { loss: {} } } }
      }
      return undefined
    })
    const baseUrl = server.url + '/tb'
    const context = appContext(tensorboard, { baseUrl, method: 'token', values: { token: 'example' } })
    await tensorboard.check(context)
    await expect(tensorboard.check(appContext(tensorboard, { baseUrl }))).rejects.toMatchObject({ problem: 'signed-out' })
    expect(await runLimited(tensorboard, 'runs.list', {}, context, ['train'])).toMatchObject({
      data: [{ run: 'train', tagCount: 1 }], omitted: 1,
    })
    expect(await runLimited(tensorboard, 'tags.list', { run: 'train' }, context, ['train']))
      .toEqual({ data: [{ run: 'train', tag: 'loss' }], more: false })
    const calls = server.received.length
    await expect(runLimited(tensorboard, 'scalars.history', { run: 'validation', tag: 'loss' }, context, ['train']))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(server.received).toHaveLength(calls)
  })

  it('filters inclusive step bounds, pages from the end and preserves repeated steps', async () => {
    const server = await appServer(({ path }) => path === '/data/plugin/scalars/scalars'
      ? { json: [[1, 0, 9], [2, 1, 8], [3.5, 1, 7], [4, 2, 6], [5, 3, 4]] }
      : undefined)
    const context = appContext(tensorboard, { baseUrl: server.url, maxItems: 2 })
    const input = { run: 'train & eval', tag: 'test/loss', fromStep: 1, throughStep: 2 }
    expect(await run(tensorboard, 'scalars.history', input, context)).toMatchObject({
      data: [{ wallTimeSeconds: 3.5, step: 1, value: 7 }, { step: 2, value: 6 }], more: true,
    })
    expect(await run(tensorboard, 'scalars.history', { ...input, offset: 2 }, context))
      .toMatchObject({ data: [{ step: 1, value: 8 }], more: false })
    expect(server.received[0]?.query.get('run')).toBe(input.run)
    expect(server.received[0]?.query.get('tag')).toBe(input.tag)
    await expect(run(tensorboard, 'scalars.history', { ...input, fromStep: 4 }, context))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(server.received).toHaveLength(2)
  })

  it('rejects malformed scalar tuples', async () => {
    const server = await appServer(() => ({ json: [[123, 1]] }))
    await expect(run(tensorboard, 'scalars.history', { run: 'train', tag: 'loss' }, appContext(tensorboard, { baseUrl: server.url })))
      .rejects.toMatchObject({ problem: 'bad-answer' })
  })
})

describe('LangGraph', () => {
  it('requests only projected fields and never forwards configuration or thread values', async () => {
    const server = await appServer(({ method, headers, path }) => {
      if (headers['x-api-key'] !== 'sample') return { status: 401 }
      if (method !== 'POST') return undefined
      if (path === '/assistants/search') return { json: [assistant] }
      if (path === '/threads/search') return { json: [thread] }
      return undefined
    })
    const context = appContext(langgraph, { baseUrl: server.url, values: { token: 'sample' } })
    await langgraph.check(context)
    expect(server.received).toHaveLength(1)
    expect(server.received[0]?.path).toBe('/assistants/search')
    await expect(langgraph.check(appContext(langgraph, { baseUrl: server.url, method: 'none' })))
      .rejects.toMatchObject({ problem: 'signed-out' })
    const bots = await run(langgraph, 'assistants.search', { graphId: 'qa', offset: 2 }, context)
    expect(bots.data).toEqual([{ assistantId: id, graphId: 'qa', name: 'Agent', version: 2, resource: 'assistant:' + id }])
    expect(JSON.parse(server.received[2]?.body.toString() ?? '')).toMatchObject({
      select: ['assistant_id', 'graph_id', 'name', 'version'], graph_id: 'qa', offset: 2,
    })
    const rows = await run(langgraph, 'threads.search', { status: 'idle' }, context)
    expect(rows.data).toEqual([{ threadId: id, status: 'idle', updatedAt: thread.updated_at, resource: 'thread:' + id }])
    expect(JSON.parse(server.received[3]?.body.toString() ?? '')).toMatchObject({
      select: ['thread_id', 'status', 'updated_at'], status: 'idle',
    })
    expect(await run(langgraph, 'resources.list', {}, context)).toMatchObject({
      data: [{ resource: 'assistant:' + id }, { resource: 'thread:' + id }],
    })
  })

  it('separates assistant and thread permissions even when their UUIDs coincide', async () => {
    const server = await appServer(({ path }) => ({ json: path === '/threads/search' ? [thread] : [assistant] }))
    const context = appContext(langgraph, { baseUrl: server.url, method: 'none' })
    const input = { resource: 'thread:' + id }
    await expect(runLimited(langgraph, 'threads.status', input, context, ['assistant:' + id]))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(server.received).toHaveLength(0)
    expect(await runLimited(langgraph, 'threads.status', input, context, [input.resource])).toMatchObject({ data: [{ threadId: id }] })
    expect(JSON.parse(server.received[0]?.body.toString() ?? '')).toMatchObject({ ids: [id], limit: 1 })
    expect(await runLimited(langgraph, 'threads.search', {}, context, ['assistant:' + id])).toMatchObject({ data: [], omitted: 1 })
    expect(await runLimited(langgraph, 'assistants.search', {}, context, [input.resource])).toMatchObject({ data: [], omitted: 1 })
    await expect(run(langgraph, 'threads.status', { resource: 'thread:' + other }, context))
      .rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('requires HTTPS for credentials sent to remote deployments', async () => {
    const context = appContext(langgraph, { baseUrl: 'http://remote.example', values: { token: 'sample' } })
    await expect(langgraph.check(context)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })
})
