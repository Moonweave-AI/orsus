/** Exercise the integration HTTP client against local response fixtures. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workflowApps } from '../src/apps/workflow-services.ts'
import { appContext, run, runLimited } from './support/app-server.ts'

const baseUrl = 'https://127.0.0.1/org'
const values = { token: 'fixture-token', namespace: 'research', projectId: 'project1' }
const row = { id: 'one', name: 'Digest' }
const privateData = { credentials: { secret: 'private-token' }, data: 'private-flow', flowData: 'private-plan' }
const fixtures = [
  {
    id: 'flowise', path: 'api/v1/chatflows?page=1&limit=1',
    response: { data: [{ ...row, ...privateData, deployed: true }], total: 12 }, expected: { ...row, status: 'deployed' }, more: true,
  },
  {
    id: 'langflow', path: 'api/v1/flows/?header_flows=true&remove_example_flows=true&get_all=false&page=1&size=1',
    response: { items: [{ ...row, ...privateData }], total: 1 }, expected: row, more: false,
  },
  {
    id: 'activepieces', path: 'api/v1/flows?projectId=project1&limit=1',
    response: {
      data: [{ id: 'one', projectId: 'project1', status: 'ENABLED', version: { displayName: 'Digest', ...privateData } }],
      next: 'cursor',
    },
    expected: { ...row, status: 'ENABLED' }, more: true,
  },
  {
    id: 'node-red', path: 'flows',
    response: { flows: [
      { id: 'node1', type: 'function', ...privateData },
      { id: 'one', type: 'tab', label: 'Digest', disabled: true, ...privateData },
      { id: 'two', type: 'tab', label: 'Next' },
    ] },
    expected: { ...row, status: 'disabled' }, more: true,
  },
  {
    id: 'prefect', path: 'flows/filter', response: [{ ...row, ...privateData }], expected: row, more: false,
  },
  {
    id: 'dagster', path: 'graphql',
    response: { data: { repositoriesOrError: { __typename: 'RepositoryConnection', nodes: [{
      location: { name: 'dev' }, name: 'repo', pipelines: [{ name: 'Digest', ...privateData }],
    }] } } },
    expected: { id: 'dev/repo/Digest', name: 'Digest' }, more: false,
  },
  {
    id: 'temporal', path: 'api/v1/namespaces/research/workflows?pageSize=1',
    response: { executions: [{ execution: { workflowId: 'one' }, type: { name: 'Digest' }, status: 'Running', memo: privateData }] },
    expected: { ...row, status: 'Running' }, more: false,
  },
]

afterEach(() => { vi.unstubAllGlobals() })

describe.each(fixtures)('$id', ({ id, path, response, expected, more }) => {
  const app = workflowApps.find(candidate => candidate.id === id)!
  it('checks access and projects only allowed workflow metadata', async () => {
    const fetch = vi.fn(async () => Response.json(response))
    vi.stubGlobal('fetch', fetch)
    const context = appContext(app, { baseUrl, values, maxItems: 1 })
    expect(app).toMatchObject({ cost: 'free', server: { kind: 'self-hosted' } })
    expect(app.operations.map(op => op.effect)).toEqual(id === 'flowise' ? ['read', 'send'] : ['read'])
    await expect(app.check(context)).resolves.toEqual({ account: '127.0.0.1' })
    expect(await run(app, 'workflows.list', {}, context)).toEqual({ data: [expected], more })
    const headers = id === 'langflow' ? { 'x-api-key': values.token }
      : id === 'dagster' ? { 'dagster-cloud-api-token': values.token }
        : { authorization: 'Bearer ' + values.token, ...(id === 'node-red' ? { 'node-red-api-version': 'v2' } : {}) }
    expect(fetch.mock.calls[0]).toMatchObject([baseUrl + '/' + path, {
      method: id === 'prefect' || id === 'dagster' ? 'POST' : 'GET', headers,
    }])
    if (id === 'prefect') expect(fetch.mock.calls[0]).toMatchObject([baseUrl + '/' + path, { body: '{"limit":2,"offset":0}' }])
    if (id === 'dagster') expect(JSON.stringify(fetch.mock.calls[0])).toContain('query OrsusJobs')
    const scoped = await runLimited(app, 'workflows.list', {}, context, ['other'])
    expect(scoped.data).toEqual([])
    await expect(runLimited(app, 'workflows.list', { workflow: expected.id }, context, ['other']))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await expect(run(app, 'workflows.list', { path: 'run' }, context)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('refuses cleartext, missing credentials and invalid vendor responses', async () => {
    const fetch = vi.fn(async () => Response.json({ errors: [{ message: 'private' }] }))
    vi.stubGlobal('fetch', fetch)
    await expect(app.check(appContext(app, { baseUrl: 'http://127.0.0.1', values })))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    await expect(app.check(appContext(app, { baseUrl, values: { ...values, token: '' } })))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
    await expect(app.check(appContext(app, { baseUrl, values }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    expect(fetch).toHaveBeenCalledOnce()
  })
})

it('refuses a server that echoes the connection token in workflow metadata', async () => {
  const app = workflowApps.find(candidate => candidate.id === 'flowise')!
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'one', name: 'Digest ' + values.token }])))
  await expect(run(app, 'workflows.list', {}, appContext(app, { baseUrl, values })))
    .rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('rejects foreign Activepieces projects even when the server ignores the project filter', async () => {
  const app = workflowApps.find(candidate => candidate.id === 'activepieces')!
  const fetch = vi.fn(async () => Response.json({
    data: [{ id: 'one', projectId: 'foreign', status: 'ENABLED', version: { displayName: 'Digest' } }],
  }))
  vi.stubGlobal('fetch', fetch)
  await expect(app.check(appContext(app, { baseUrl, values }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it.each(['activepieces', 'temporal'])('requires a single configured scope before contacting %s', async (id) => {
  const app = workflowApps.find(candidate => candidate.id === id)!
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(app.check(appContext(app, { baseUrl, values: { ...values, namespace: '../other', projectId: '' } })))
    .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  expect(fetch).not.toHaveBeenCalled()
})
