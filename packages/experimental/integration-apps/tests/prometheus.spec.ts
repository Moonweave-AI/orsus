import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { prometheus } from '../src/apps/prometheus.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const AUTH_HEADER = `Basic ${Buffer.from('prom:secret-pass').toString('base64')}`

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    if (request.headers['authorization'] !== AUTH_HEADER) {
      return {
        status: 401,
        headers: { 'www-authenticate': 'Basic realm="Restricted"', 'content-type': 'text/plain; charset=utf-8' },
        body: 'Unauthorized\n',
      }
    }
    return routes(request) ?? {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: '404 page not found\n',
    }
  }
}

const ruleGroup = (index: number): object => ({
  name: `group-${index}`,
  file: '/etc/prometheus/rules.yml',
  interval: 15,
  lastEvaluation: '2026-12-24T10:00:00Z',
  rules: [{
    name: `Rule${index}`,
    query: 'up == 0',
    type: 'alerting',
    state: 'inactive',
    health: 'ok',
    alerts: [],
  }],
})

describe('Prometheus', () => {
  it('checks sign-in with Basic auth and rejects 401', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v1/status/buildinfo'
      ? { json: { status: 'success', data: { version: '3.17.0', revision: 'abc123' } } }
      : undefined))
    const host = new URL(server.url).host
    await expect(prometheus.check(appContext(prometheus, {
      baseUrl: server.url,
      values: { user: 'prom', password: 'secret-pass' },
    }))).resolves.toEqual({ account: host, version: '3.17.0' })
    await expect(prometheus.check(appContext(prometheus, {
      baseUrl: server.url,
      values: { user: 'prom', password: 'wrong' },
    }))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('paginates rule groups across two pages via group_next_token and reports more', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v1/rules') return undefined
      const token = query.get('group_next_token')
      if (token === null) {
        return {
          json: {
            status: 'success',
            data: { groups: [ruleGroup(1), ruleGroup(2)], groupNextToken: 'tok-2' },
          },
        }
      }
      if (token === 'tok-2') {
        return {
          json: {
            status: 'success',
            data: { groups: [ruleGroup(3), ruleGroup(4)], groupNextToken: 'tok-3' },
          },
        }
      }
      return undefined
    }))
    const context = appContext(prometheus, {
      baseUrl: server.url,
      values: { user: 'prom', password: 'secret-pass' },
      maxItems: 3,
    })
    const result = await run(prometheus, 'rules.list', { type: 'alert' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(3)
    expect(server.received.map(req => [req.query.get('group_limit'), req.query.get('group_next_token'), req.query.get('type')])).toEqual([
      ['20', null, 'alert'],
      ['20', 'tok-2', 'alert'],
    ])
  })

  it('runs every read operation and reports 404 on unknown endpoints', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v1/query') {
        return {
          json: {
            status: 'success',
            data: { resultType: 'vector', result: [{ metric: { __name__: 'up', job: 'api' }, value: [1735034400, '1'] }] },
          },
        }
      }
      if (path === '/api/v1/query_range') {
        return {
          json: {
            status: 'success',
            data: { resultType: 'matrix', result: [{ metric: { job: 'api' }, values: [[1735034400, '1'], [1735034460, '1']] }] },
          },
        }
      }
      if (path === '/api/v1/series') {
        return { json: { status: 'success', data: [{ __name__: 'up', job: 'api', instance: '10.0.0.1:9090' }] } }
      }
      if (path === '/api/v1/labels') {
        return { json: { status: 'success', data: ['__name__', 'instance', 'job'] } }
      }
      if (path === '/api/v1/label/job/values') {
        return { json: { status: 'success', data: ['api', 'prometheus'] } }
      }
      if (/^\/api\/v1\/label\/[^/]+\/values$/u.test(path)) {
        return { json: { status: 'success', data: [] } }
      }
      if (path === '/api/v1/alerts') {
        return {
          json: {
            status: 'success',
            data: {
              alerts: [
                {
                  labels: { alertname: 'TargetDown', instance: '10.0.0.2:8080' },
                  annotations: { summary: 'Instance down' },
                  state: 'firing',
                  activeAt: '2026-12-24T10:00:00Z',
                  value: '0',
                },
                {
                  labels: { alertname: 'HighMem', instance: '10.0.0.3:8080' },
                  annotations: { summary: 'Memory warming' },
                  state: 'pending',
                  activeAt: '2026-12-24T10:01:00Z',
                  value: '0.91',
                },
              ],
            },
          },
        }
      }
      if (path === '/api/v1/targets') {
        return {
          json: {
            status: 'success',
            data: {
              activeTargets: [{
                scrapePool: 'api',
                scrapeUrl: 'http://10.0.0.1:8080/metrics',
                health: 'up',
                lastScrape: '2026-12-24T10:00:00Z',
                lastError: '',
                labels: { job: 'api' },
              }],
              droppedTargets: [],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })

    await expect(run(prometheus, 'metrics.query', { query: 'up' }, context)).resolves.toMatchObject({
      more: false,
      data: { resultType: 'vector', result: [{ metric: { __name__: 'up', job: 'api' }, value: '1' }] },
    })
    await expect(run(prometheus, 'metrics.range', {
      query: 'up', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z', step: '60s',
    }, context)).resolves.toMatchObject({
      more: false,
      data: { resultType: 'matrix', series: [{ metric: { job: 'api' }, samples: [{ value: '1' }, { value: '1' }] }] },
    })
    await expect(run(prometheus, 'series.find', { match: ['up{job="api"}'] }, context)).resolves.toMatchObject({
      data: [{ __name__: 'up', job: 'api', instance: '10.0.0.1:9090' }],
    })
    await expect(run(prometheus, 'labels.list', {}, context)).resolves.toMatchObject({
      data: ['__name__', 'instance', 'job'],
    })
    await expect(run(prometheus, 'labels.values', { name: 'job' }, context)).resolves.toMatchObject({
      data: ['api', 'prometheus'],
    })
    await expect(run(prometheus, 'alerts.list', { state: 'firing' }, context)).resolves.toMatchObject({
      data: [{ name: 'TargetDown', state: 'firing', summary: 'Instance down' }],
    })
    await expect(run(prometheus, 'targets.list', { state: 'active' }, context)).resolves.toMatchObject({
      data: { active: [{ pool: 'api', health: 'up' }], dropped: [] },
    })
    await expect(run(prometheus, 'labels.values', { name: 'missing_label' }, context)).resolves.toEqual({
      more: false,
      data: [],
    })
    const missingPrefix = appContext(prometheus, {
      baseUrl: `${server.url}/missing`,
      values: { user: 'prom', password: 'secret-pass' },
    })
    await expect(run(prometheus, 'metrics.query', { query: 'up' }, missingPrefix)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('handles Prometheus 3 native histograms in instant and range queries', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/query' && query.get('query') === 'http_duration_seconds') {
        return {
          json: {
            status: 'success',
            data: {
              resultType: 'vector',
              result: [
                {
                  metric: { __name__: 'http_duration_seconds', job: 'prometheus' },
                  histogram: [1735034400, { count: '12', sum: '0.45', buckets: [[0, '0.01', '0.02', '12']] }],
                },
                {
                  metric: { __name__: 'http_duration_seconds', job: 'idle' },
                  histogram: [1735034400, { count: '0', sum: '0' }],
                },
              ],
            },
          },
        }
      }
      if (path === '/api/v1/query' && query.get('query') === 'http_duration_seconds[2m]') {
        return {
          json: {
            status: 'success',
            data: {
              resultType: 'matrix',
              result: [{
                metric: { __name__: 'http_duration_seconds' },
                histograms: [[1735034400, { count: '4', sum: '0.1' }]],
              }],
            },
          },
        }
      }
      if (path === '/api/v1/query_range') {
        return {
          json: {
            status: 'success',
            data: {
              resultType: 'matrix',
              result: [{
                metric: { __name__: 'mixed_metric' },
                values: [[1735034400, '1']],
                histograms: [[1735034460, { count: '5', sum: '0.2', buckets: [[0, '0.01', '0.05', '5']] }]],
              }],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })

    await expect(run(prometheus, 'metrics.query', { query: 'http_duration_seconds' }, context)).resolves.toMatchObject({
      more: false,
      data: {
        resultType: 'vector',
        result: [
          { value: 'histogram(count=12, sum=0.45)', histogram: { count: '12', sum: '0.45', bucketCount: 1 } },
          { value: 'histogram(count=0, sum=0)', histogram: { count: '0', sum: '0', bucketCount: 0 } },
        ],
      },
    })
    await expect(run(prometheus, 'metrics.query', { query: 'http_duration_seconds[2m]' }, context)).resolves.toMatchObject({
      more: false,
      data: {
        resultType: 'matrix',
        result: [{ samples: [{ value: 'histogram(count=4, sum=0.1)', histogram: { count: '4', sum: '0.1', bucketCount: 0 } }] }],
      },
    })
    await expect(run(prometheus, 'metrics.range', {
      query: 'mixed_metric', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z', step: '60s',
    }, context)).resolves.toMatchObject({
      more: false,
      data: {
        resultType: 'matrix',
        series: [{
          samples: [
            { value: '1' },
            { value: 'histogram(count=5, sum=0.2)', histogram: { count: '5', sum: '0.2', bucketCount: 1 } },
          ],
        }],
      },
    })
  })

  it('previews and runs config.reload with exact POST request', async () => {
    const server = await appServer(product(({ method, path }) => method === 'POST' && path === '/-/reload' ? { body: '' } : undefined))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })
    const result = await run(prometheus, 'config.reload', {}, context)
    expect(result.preview).toBe('Reload Prometheus configuration on the connected server')
    expect(result.data).toEqual({ reloaded: true })
    expect(server.received.map(req => [req.method, req.path, req.body.toString()])).toEqual([['POST', '/-/reload', '']])
  })

  it('rejects HTTP 400 bad_data as rejected and malformed or 200 error-status answers as INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/query' && query.get('query') === 'up[') {
        return { status: 400, json: { status: 'error', errorType: 'bad_data', error: 'parse error' } }
      }
      if (path === '/api/v1/query' && query.get('query') === 'missing_sample') {
        return { json: { status: 'success', data: { resultType: 'vector', result: [{ metric: { __name__: 'broken' } }] } } }
      }
      return { json: { status: 'error', errorType: 'bad_data', error: 'parse error' } }
    }))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })
    await expect(run(prometheus, 'metrics.query', { query: 'up[' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
      status: 400,
    })
    await expect(run(prometheus, 'metrics.query', { query: 'missing_sample' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
    await expect(run(prometheus, 'metrics.query', { query: 'up' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
  })

  it('polls /api/v1/alerts with empty first poll and reports only newly firing alerts', async () => {
    let calls = 0
    const server = await appServer(product(({ path }) => {
      if (path !== '/api/v1/alerts') return undefined
      calls += 1
      if (calls === 1) {
        return {
          json: {
            status: 'success',
            data: {
              alerts: [{
                labels: { alertname: 'OldAlert', instance: 'web-1' },
                annotations: { summary: 'Already firing' },
                state: 'firing',
                activeAt: '2026-12-24T09:00:00Z',
                value: '1',
              }],
            },
          },
        }
      }
      return {
        json: {
          status: 'success',
          data: {
            alerts: [
              {
                labels: { alertname: 'OldAlert', instance: 'web-1' },
                annotations: { summary: 'Already firing' },
                state: 'firing',
                activeAt: '2026-12-24T09:00:00Z',
                value: '1',
              },
              {
                labels: { alertname: 'PendingAlert', instance: 'web-2' },
                annotations: { summary: 'Still pending' },
                state: 'pending',
                activeAt: '2026-12-24T10:04:00Z',
                value: '1',
              },
              {
                labels: { alertname: 'NewAlert', instance: 'db-1' },
                annotations: { summary: 'Database unreachable' },
                state: 'firing',
                activeAt: '2026-12-24T10:05:00Z',
                value: '0',
              },
            ],
          },
        },
      }
    }))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })
    const first = await prometheus.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await prometheus.events?.poll?.(context, first?.cursor)
    expect(next?.events.map(event => [event.trigger, event.subject, event.title])).toEqual([
      ['alert.firing', 'NewAlert (db-1)', 'NewAlert: Database unreachable'],
    ])
    expect(next?.events[0]?.id).toMatch(/^alert\.firing\/NewAlert\/[0-9a-f]{16}\/2026-12-24T10:05:00Z$/u)
  })

  it('matches presentation views and result fields against real Prometheus API v1 answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v1/query') {
        return { json: { status: 'success', data: { resultType: 'vector', result: [{ metric: { __name__: 'up' }, value: [1735034400, '1'] }] } } }
      }
      if (path === '/api/v1/query_range') {
        return { json: { status: 'success', data: { resultType: 'matrix', result: [{ metric: { job: 'api' }, values: [[1735034400, '1']] }] } } }
      }
      if (path === '/api/v1/series') return { json: { status: 'success', data: [{ __name__: 'up', job: 'api' }] } }
      if (path === '/api/v1/labels') return { json: { status: 'success', data: ['__name__', 'job'] } }
      if (path === '/api/v1/label/job/values') return { json: { status: 'success', data: ['api'] } }
      if (path === '/api/v1/alerts') {
        return {
          json: {
            status: 'success',
            data: {
              alerts: [{
                labels: { alertname: 'TargetDown', instance: '10.0.0.2:8080' },
                annotations: { summary: 'Instance down' },
                state: 'firing',
                activeAt: '2026-12-24T10:00:00Z',
                value: '0',
              }],
            },
          },
        }
      }
      if (path === '/api/v1/rules') return { json: { status: 'success', data: { groups: [ruleGroup(1)] } } }
      if (path === '/api/v1/targets') {
        return {
          json: {
            status: 'success',
            data: {
              activeTargets: [{
                scrapePool: 'api',
                scrapeUrl: 'http://10.0.0.1:8080/metrics',
                health: 'up',
                lastScrape: '2026-12-24T10:00:00Z',
                lastError: '',
                labels: { job: 'api' },
              }],
              droppedTargets: [],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(prometheus, { baseUrl: server.url, values: { user: 'prom', password: 'secret-pass' } })
    const presentation = prometheus.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#e6522c')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.group === undefined ? [] : [view.group]),
          ]
        case 'table':
          return (view.columns ?? []).map(col => col.field)
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(prometheus, view.operation, view.input, context)
      const viewSpec = presentation.results[view.operation]
      const rows = viewSpec !== undefined && 'rows' in viewSpec && viewSpec.rows !== undefined
        ? (out.data as Record<string, unknown>)[viewSpec.rows]
        : out.data
      expect(Array.isArray(rows) && rows.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'metrics.query': { query: 'up' },
      'metrics.range': { query: 'up', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z', step: '60s' },
      'series.find': { match: ['up'] },
      'labels.list': {},
      'labels.values': { name: 'job' },
      'alerts.list': {},
      'rules.list': {},
      'targets.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(prometheus, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }
  })
})
