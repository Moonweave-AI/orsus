import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { uptimeKuma } from '../src/apps/uptime-kuma.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const API_KEY = 'uk2_test_api_key'
const EXPECTED_BASIC = `Basic ${Buffer.from(`:${API_KEY}`).toString('base64')}`

const SAMPLE_METRICS = [
  '# HELP monitor_status Monitor Status (1 = UP, 0 = DOWN, 2 = PENDING, 3 = MAINTENANCE)',
  '# TYPE monitor_status gauge',
  'monitor_status{monitor_id="1",monitor_name="Main Website",monitor_type="http",monitor_url="https://example.com"} 1',
  'monitor_status{monitor_id="2",monitor_name="Billing API",monitor_type="http",monitor_url="https://api.example.com"} 0',
  'monitor_status{monitor_id="3",monitor_name="Docs",monitor_type="http",monitor_url="https://docs.example.com"} 1',
  'monitor_status{monitor_id="4",monitor_name="Worker",monitor_type="push",monitor_url="https://"} 3',
  '# TYPE monitor_response_time gauge',
  'monitor_response_time{monitor_id="1",monitor_name="Main Website",monitor_type="http",monitor_url="https://example.com"} 42',
  'monitor_response_time{monitor_id="2",monitor_name="Billing API",monitor_type="http",monitor_url="https://api.example.com"} 0',
  '# TYPE monitor_cert_days_remaining gauge',
  'monitor_cert_days_remaining{monitor_id="1",monitor_name="Main Website",monitor_type="http",monitor_url="https://example.com"} 45',
  'monitor_cert_days_remaining{monitor_id="3",monitor_name="Docs",monitor_type="http",monitor_url="https://docs.example.com"} 7',
  '# TYPE monitor_cert_is_valid gauge',
  'monitor_cert_is_valid{monitor_id="1",monitor_name="Main Website",monitor_type="http",monitor_url="https://example.com"} 1',
  'monitor_cert_is_valid{monitor_id="3",monitor_name="Docs",monitor_type="http",monitor_url="https://docs.example.com"} 1',
].join('\n')

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    if (request.path === '/metrics' && request.headers['authorization'] !== EXPECTED_BASIC) {
      return { status: 401, body: 'Unauthorized' }
    }
    return routes(request)
  }
}

describe('Uptime Kuma', () => {
  it('authenticates /metrics with API key as Basic password and rejects 401', async () => {
    const server = await appServer(product(({ path }) => path === '/metrics' ? { body: SAMPLE_METRICS } : undefined))
    const host = new URL(server.url).host
    await expect(uptimeKuma.check(appContext(uptimeKuma, {
      baseUrl: server.url,
      values: { apiKey: API_KEY },
    }))).resolves.toEqual({
      account: host,
      detail: { en: '4 monitors', zh: '4 个监控项' },
    })
    expect(server.received[0]?.headers['authorization']).toBe(EXPECTED_BASIC)
    await expect(uptimeKuma.check(appContext(uptimeKuma, {
      baseUrl: server.url,
      values: { apiKey: 'wrong' },
    }))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('caps monitor listing at maxItems with more and runs every read operation', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/metrics') return { body: SAMPLE_METRICS }
      if (path === '/api/status-page/default') {
        return {
          json: {
            config: { slug: 'default', title: 'Acme Status', description: 'Live status', published: true },
            incident: { id: 5, title: 'Billing outage', content: 'Investigating', style: 'danger', createdDate: '2026-12-24T10:00:00Z' },
            publicGroupList: [{
              id: 1, name: 'Core', monitorList: [{ id: 1, name: 'Main Website', type: 'http' }],
            }],
          },
        }
      }
      if (path === '/api/status-page/heartbeat/default') {
        return {
          json: {
            heartbeatList: {
              '1': [{ status: 1, time: '2026-12-24 10:00:00', msg: '200 - OK', ping: 42 }],
              '2': [{ status: 0, time: '2026-12-24 10:00:00', msg: 'Timeout', ping: null }],
            },
            uptimeList: { '1_24': 0.999, '2_24': 0.85 },
          },
        }
      }
      return undefined
    }))
    const cappedContext = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY }, maxItems: 2 })
    const listed = await run(uptimeKuma, 'monitors.list', {}, cappedContext)
    expect(listed.more).toBe(true)
    expect(listed.data).toHaveLength(2)

    const context = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY } })
    await expect(run(uptimeKuma, 'monitors.list', { status: 'down' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: '2', name: 'Billing API', status: 'down' }],
    })
    await expect(run(uptimeKuma, 'monitors.certificates', { expiringWithinDays: 14 }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: '3', name: 'Docs', certDaysRemaining: 7, certValid: true }],
    })
    await expect(run(uptimeKuma, 'status-page.read', { slug: 'default' }, context)).resolves.toMatchObject({
      url: `${server.url}/status/default`,
      data: {
        slug: 'default',
        title: 'Acme Status',
        incident: { title: 'Billing outage', style: 'danger' },
        groups: [{ id: 1, name: 'Core', monitors: [{ id: 1, name: 'Main Website' }] }],
      },
    })
    await expect(run(uptimeKuma, 'status-page.heartbeats', { slug: 'default', monitorId: 1 }, context)).resolves.toMatchObject({
      more: false,
      data: [{ monitorId: '1', uptime24h: 0.999, latestStatus: 'up', latestPingMs: 42 }],
    })
    await expect(run(uptimeKuma, 'status-page.read', { slug: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('previews and sends a push heartbeat with exact query parameters', async () => {
    const server = await appServer(product(({ method, path }) => method === 'GET' && path === '/api/push/tok123'
      ? { json: { ok: true } }
      : undefined))
    const context = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY } })
    const result = await run(uptimeKuma, 'push.send', {
      token: 'tok123',
      status: 'up',
      message: 'Backup finished',
      pingMs: 120,
    }, context)
    expect(result.preview).toBe('Send Uptime Kuma push heartbeat to monitor tok123\nStatus: up\nMessage: Backup finished\nPing: 120 ms')
    expect(result.data).toEqual({ ok: true, status: 'up', message: 'Backup finished' })
    expect(server.received.map(req => [req.method, req.path, req.query.get('status'), req.query.get('msg'), req.query.get('ping')])).toEqual([
      ['GET', '/api/push/tok123', 'up', 'Backup finished', '120'],
    ])
  })

  it('rejects non-metrics and malformed status page answers with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(({ path }) => path === '/metrics'
      ? { body: '<html>login page</html>' }
      : { json: { unexpected: true } }))
    const context = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY } })
    await expect(run(uptimeKuma, 'monitors.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(uptimeKuma, 'status-page.read', { slug: 'default' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls /metrics with empty first poll and reports down and recovery transitions', async () => {
    let calls = 0
    const metricsFor = (status1: number, status2: number): string => [
      '# TYPE monitor_status gauge',
      `monitor_status{monitor_id="1",monitor_name="Web",monitor_type="http",monitor_url="https://example.com"} ${status1}`,
      `monitor_status{monitor_id="2",monitor_name="API",monitor_type="http",monitor_url="https://api.example.com"} ${status2}`,
    ].join('\n')
    const server = await appServer(product(({ path }) => {
      if (path !== '/metrics') return undefined
      calls += 1
      if (calls === 1) return { body: metricsFor(1, 0) }
      if (calls === 2) return { body: metricsFor(0, 0) }
      return { body: metricsFor(1, 0) }
    }))
    const context = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY } })
    const first = await uptimeKuma.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const second = await uptimeKuma.events?.poll?.(context, first?.cursor)
    expect(second?.events.map(event => [event.trigger, event.subject, event.title])).toEqual([
      ['monitor.down', 'Web', 'Web is down'],
    ])
    const third = await uptimeKuma.events?.poll?.(context, second?.cursor)
    expect(third?.events.map(event => [event.trigger, event.subject, event.title])).toEqual([
      ['monitor.up', 'Web', 'Web is up'],
    ])
  })

  it('matches presentation views and result fields against real /metrics and status-page answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/metrics') return { body: SAMPLE_METRICS }
      if (path === '/api/status-page/default') {
        return {
          json: {
            config: { slug: 'default', title: 'Acme Status', description: 'Live status', published: true },
            publicGroupList: [{ id: 1, name: 'Core', monitorList: [{ id: 1, name: 'Main Website', type: 'http' }] }],
          },
        }
      }
      if (path === '/api/status-page/heartbeat/default') {
        return {
          json: {
            heartbeatList: { '1': [{ status: 1, time: '2026-12-24 10:00:00', msg: '200 - OK', ping: 42 }] },
            uptimeList: { '1_24': 0.999 },
          },
        }
      }
      return undefined
    }))
    const context = appContext(uptimeKuma, { baseUrl: server.url, values: { apiKey: API_KEY } })
    const presentation = uptimeKuma.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#5cdd8b')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        case 'figures':
          return [view.name, view.value]
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(uptimeKuma, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'monitors.list': {},
      'monitors.certificates': {},
      'status-page.read': { slug: 'default' },
      'status-page.heartbeats': { slug: 'default' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(uptimeKuma, opId, sampleInputs[opId], context)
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
