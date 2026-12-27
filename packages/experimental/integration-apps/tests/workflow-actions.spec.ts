import { afterEach, describe, expect, it, vi } from 'vitest'
import { experimentServiceApps } from '../src/apps/experiment-services.ts'
import { workflowApps } from '../src/apps/workflow-services.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

const langgraph = experimentServiceApps.find(app => app.id === 'langgraph')!
const flowise = workflowApps.find(app => app.id === 'flowise')!
const id = '3c90c3cc-0d44-4b50-8888-8dd25736052a'
const other = '587575cd-1ce7-4f44-86f7-414015bc8b22'
const create = { resource: 'assistant:' + id, graphId: 'support', name: 'Review' }
const predict = { workflow: id, name: 'Digest', question: 'Summarize this\n"report"' }
const flow = { id, name: predict.name, type: 'CHATFLOW', deployed: true, flowData: 'private' }
const values = { token: 'workspace-token', flowKey: 'prediction-token' }
const baseUrl = 'https://127.0.0.1/org'
const flowContext = () => appContext(flowise, { baseUrl, values })
const action = 'chatflows.predict'
const creation = 'assistants.create'

afterEach(() => { vi.unstubAllGlobals() })

it('requires individual approvals that identify the target, payload and possible charges', () => {
  for (const [app, operation, input] of [[langgraph, creation, create], [flowise, action, predict]] as const) {
    const op = app.operations.find(item => item.id === operation)!
    expect(op.requireApproval).toBe(true)
    const preview = op.preview!(input)
    expect(preview).toContain(JSON.stringify(input))
    if (app === flowise) expect(preview).toContain('charges')
  }
})

it('rejects unselected resources, arbitrary configuration and path substitutions before any request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const graph = appContext(langgraph, { baseUrl, values })
  await expect(runLimited(langgraph, creation, create, graph, ['thread:' + id])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(runLimited(flowise, action, predict, flowContext(), [other])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  for (const extra of [{ resource: 'thread:' + id }, { config: {} }, { context: {} }, { name: 'a\nb' }]) {
    await expect(run(langgraph, creation, { ...create, ...extra }, graph)).rejects.toThrow()
  }
  for (const extra of [{ workflow: '../' }, { overrideConfig: {} }, { uploads: [] }, { history: [] }, { question: '  ' }]) {
    await expect(run(flowise, action, { ...predict, ...extra }, flowContext())).rejects.toThrow()
  }
  await expect(run(langgraph, creation, create, appContext(langgraph, { baseUrl, method: 'none' })))
    .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(run(flowise, action, predict, appContext(flowise, { baseUrl, values: { token: values.token } })))
    .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(run(flowise, action, predict, appContext(flowise, { baseUrl, values: { ...values, flowKey: values.token } })))
    .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  expect(fetch).not.toHaveBeenCalled()
})

describe('LangGraph', () => {
  it('verifies the selected graph then posts only its ID and the approved name', async () => {
    const server = await appServer(request => ({ json: {
      assistant_id: request.method === 'GET' ? id : other, graph_id: create.graphId, version: 1,
      name: create.name, config: { password: 'secret' }, metadata: { token: values.token },
    } }))
    const graph = appContext(langgraph, { baseUrl: server.url, values })
    expect(await runLimited(langgraph, creation, create, graph, [create.resource])).toEqual({
      data: [{ assistantId: other, graphId: create.graphId, version: 1, name: create.name }],
    })
    expect(server.received).toMatchObject([
      { path: '/assistants/' + id, method: 'GET', headers: { 'x-api-key': values.token } },
      { path: '/assistants', method: 'POST', headers: { 'x-api-key': values.token } },
    ])
    expect(JSON.parse(server.received[1]!.body.toString())).toEqual({ graph_id: create.graphId, name: create.name })
  })

  it('stops before creation when the graph has changed', async () => {
    const server = await appServer(() => ({ json: { assistant_id: id, graph_id: 'different' } }))
    const graph = appContext(langgraph, { baseUrl: server.url, values, method: 'token' })
    await expect(run(langgraph, creation, create, graph)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(server.received).toMatchObject([{ method: 'GET', headers: { authorization: 'Bearer ' + values.token } }])
  })
})

describe('Flowise', () => {
  it('separates discovery and flow credentials and projects only prediction text', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(flow)).mockResolvedValueOnce(Response.json({
      text: 'Done', usedTools: [{ output: values.token }], sessionId: values.flowKey, sourceDocuments: ['private'],
    }))
    vi.stubGlobal('fetch', fetch)
    expect(await runLimited(flowise, action, predict, flowContext(), [id])).toEqual({ data: { workflow: id, text: 'Done' } })
    expect(fetch.mock.calls).toMatchObject([
      [baseUrl + '/api/v1/chatflows/' + id, { method: 'GET', headers: { authorization: 'Bearer ' + values.token } }],
      [baseUrl + '/api/v1/prediction/' + id, {
        method: 'POST', headers: { authorization: 'Bearer ' + values.flowKey },
        body: JSON.stringify({ question: predict.question, streaming: false }),
      }],
    ])
    expect(JSON.stringify(fetch.mock.calls[1])).not.toContain(values.token)
    expect(JSON.stringify(fetch.mock.calls[0])).not.toContain(values.flowKey)
  })

  it.each([{ id: other }, { type: 'AGENTFLOW' }, { deployed: false }, { name: 'Different' }])('stops before prediction for %o', async (change) => {
    const fetch = vi.fn(async () => Response.json({ ...flow, ...change }))
    vi.stubGlobal('fetch', fetch)
    await expect(run(flowise, action, predict, flowContext())).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each([{ text: values.flowKey }, { text: values.token }, { usedTools: [] }])('does not repeat a prediction after an unsafe response', async (answer) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(flow)).mockResolvedValueOnce(Response.json(answer))
    vi.stubGlobal('fetch', fetch)
    await expect(run(flowise, action, predict, flowContext())).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER', uncertain: true })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
