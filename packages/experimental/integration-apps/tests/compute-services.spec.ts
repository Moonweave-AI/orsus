/** Compute protocol fixtures use the integration HTTP client and intercept only the final HTTPS request. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeApps } from '../src/apps/compute-services.ts'
import { appContext, run } from './support/app-server.ts'

const baseUrl = 'https://127.0.0.1'
const values = { token: 'fixture', namespace: 'research', job: 'daily', user: 'alice' }
const fixtures = [
  ['kubernetes', '/api/v1/namespaces/research/pods?limit=1', 'authorization', 'Bearer fixture',
    { metadata: { continue: 'next' }, items: [{ metadata: { uid: '1', name: 'batch' }, status: { phase: 'Running' } }] }],
  ['docker-engine', '/containers/json?all=true', 'authorization', 'Bearer fixture',
    [{ Id: '1', Names: ['/batch'], State: 'Running', Command: 'sensitive' }]],
  ['nomad', '/v1/jobs', 'x-nomad-token', 'fixture', [{ ID: '1', Name: 'batch', Status: 'Running' }]],
  ['slurm', '/jobs/', 'x-slurm-user-token', 'fixture', { errors: [], jobs: [{ job_id: 1, name: 'batch', job_state: ['Running'] }] }],
  ['ray', '/api/jobs', 'authorization', 'Bearer fixture',
    [{ job_id: '1', submission_id: 'batch', status: 'Running', entrypoint: 'private' }, { job_id: null, submission_id: '2', status: 'Pending' }]],
  ['jupyterlab', '/api/kernels', 'authorization', 'token fixture', [{ id: '1', name: 'batch', execution_state: 'Running' }]],
] as const

afterEach(() => { vi.unstubAllGlobals() })

describe.each(fixtures)('%s', (id, path, header, value, body) => {
  const app = computeApps.find(item => item.id === id)!
  it('checks access, limits the list and returns only workload identity and status', async () => {
    const fetch = vi.fn(async () => Response.json(body))
    vi.stubGlobal('fetch', fetch)
    const context = appContext(app, { baseUrl, values, maxItems: 1 })
    await expect(app.check(context)).resolves.toEqual({ account: '127.0.0.1' })
    expect(await run(app, 'workloads.list', {}, context)).toMatchObject({
      data: [{ id: '1', name: 'batch', status: 'Running' }], more: id === 'ray' || id === 'kubernetes',
    })
    expect(fetch.mock.calls[0]).toMatchObject([baseUrl + path, {
      method: 'GET', headers: { [header]: value, ...(id === 'slurm' ? { 'x-slurm-user-name': 'alice' } : {}) },
    }])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refuses cleartext before sending credentials and rejects malformed responses', async () => {
    const malformed = id === 'ray' ? [{ job_id: null, submission_id: null, status: 'Pending' }] : { error: 'unauthorized' }
    const fetch = vi.fn(async () => Response.json(malformed))
    vi.stubGlobal('fetch', fetch)
    await expect(app.check(appContext(app, { baseUrl: 'http://127.0.0.1', values }))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
    await expect(app.check(appContext(app, { baseUrl, values }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })
})

it('dispatches only the connection-approved Nomad job with no supplied parameters', async () => {
  const app = computeApps.find(item => item.id === 'nomad')!
  const fetch = vi.fn(async () => Response.json({ DispatchedJobID: 'daily/dispatch-1' }))
  vi.stubGlobal('fetch', fetch)
  const context = appContext(app, { baseUrl, values })
  await expect(run(app, 'jobs.dispatch', { job: 'other' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(run(app, 'jobs.dispatch', { job: 'daily', payload: 'unexpected' }, context)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  const result = await run(app, 'jobs.dispatch', { job: 'daily' }, context)
  expect(result.data).toEqual({ id: 'daily/dispatch-1' })
  expect(result.preview).toContain('daily')
  expect(fetch).toHaveBeenCalledWith(baseUrl + '/v1/job/daily/dispatch', expect.objectContaining({ method: 'POST', body: '{}' }))
})
