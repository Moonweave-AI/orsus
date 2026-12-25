import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { grafana } from '../src/apps/grafana.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'glsa_test_token'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { message: 'Unauthorized' } }
}

const searchHit = (index: number): object => ({
  id: index,
  uid: `dash-${index}`,
  title: `Dashboard ${index}`,
  url: `/d/dash-${index}/dashboard-${index}`,
  type: 'dash-db',
  tags: ['prod'],
  isStarred: index === 1,
  folderUid: 'folder-ops',
  folderTitle: 'Operations',
})

const alertItem = (fingerprint: string, name: string, startsAt: string, state = 'active'): object => ({
  fingerprint,
  startsAt,
  endsAt: '2026-12-24T14:00:00Z',
  updatedAt: startsAt,
  generatorURL: `https://grafana.local/alerting/grafana/${fingerprint}/view`,
  status: { state, silencedBy: [], inhibitedBy: [] },
  labels: { alertname: name, severity: 'critical' },
  annotations: { summary: `${name} firing` },
})

const sign = (body: object, secret: string, timestamp?: string): { headers: Record<string, string>; body: Buffer } => {
  const bytes = Buffer.from(JSON.stringify(body))
  const payload = timestamp === undefined ? bytes : Buffer.concat([Buffer.from(`${timestamp}:`, 'utf8'), bytes])
  const sig = createHmac('sha256', secret).update(payload).digest('hex')
  return {
    headers: {
      'x-grafana-alerting-signature': sig,
      ...timestamp === undefined ? {} : { 'x-grafana-timestamp': timestamp },
    },
    body: bytes,
  }
}

describe('Grafana', () => {
  it('checks sign-in with service account token and rejects 401', async () => {
    const authed = product(({ path }) => {
      if (path === '/api/user') return { json: { id: 0, uid: 'service-account:2', login: 'sa-1-ops', name: 'ops', email: 'sa-1-ops' } }
      return undefined
    })
    const server = await appServer((request) => {
      // Grafana serves /api/health without authentication; /api/user enforces the service account token.
      if (request.path === '/api/health') return { json: { database: 'ok', version: '13.4.1' } }
      return authed(request)
    })
    await expect(grafana.check(appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'sa-1-ops',
      version: '13.4.1',
    })
    await expect(grafana.check(appContext(grafana, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('paginates dashboard search across two pages and reports more', async () => {
    const all = Array.from({ length: 110 }, (_, index) => searchHit(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/search') return undefined
      const page = Number(query.get('page'))
      const limit = Number(query.get('limit'))
      return { json: all.slice((page - 1) * limit, page * limit) }
    }))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 105 })
    const result = await run(grafana, 'dashboards.search', { query: 'Dashboard', tags: ['prod'], type: 'dash-db' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(105)
    expect(server.received.map(req => [req.query.get('page'), req.query.get('limit'), req.query.get('query')])).toEqual([
      ['1', '100', 'Dashboard'],
      ['2', '100', 'Dashboard'],
    ])
  })

  it('runs every read operation and reports 404 when missing', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/dashboards/uid/dash-1') {
        return {
          json: {
            meta: { url: '/d/dash-1/prod', folderTitle: 'Operations', version: 3, updated: '2026-12-24T10:00:00Z', updatedBy: 'mia' },
            dashboard: { uid: 'dash-1', title: 'Production', tags: ['prod'], version: 3, panels: [{ id: 2, title: 'Latency', type: 'timeseries' }] },
          },
        }
      }
      if (path === '/api/datasources') {
        return { json: [{ id: 1, uid: 'prom-1', name: 'Prometheus', type: 'prometheus', access: 'proxy', isDefault: true, readOnly: false }] }
      }
      if (path === '/api/annotations') {
        return {
          json: [
            {
              id: 42, dashboardUID: 'dash-1', panelId: 2, login: 'mia', email: 'mia@example.com',
              time: Date.parse('2026-12-24T09:00:00Z'), timeEnd: Date.parse('2026-12-24T09:15:00Z'), text: 'Deploy v2', tags: ['deploy'],
            },
            {
              id: 43, dashboardUID: '', login: 'mia', email: 'mia@example.com',
              time: Date.parse('2026-12-24T09:20:00Z'), timeEnd: Date.parse('2026-12-24T09:20:00Z'), text: 'Point note', tags: ['deploy'],
            },
          ],
        }
      }
      if (path === '/api/alertmanager/grafana/api/v2/alerts') {
        return { json: [alertItem('fp-1', 'HighCPU', '2026-12-24T10:00:00Z')] }
      }
      if (path === '/api/alertmanager/grafana/api/v2/silences') {
        return {
          json: [
            {
              id: 'sil-1', startsAt: '2026-12-24T10:00:00Z', endsAt: '2026-12-24T12:00:00Z', createdBy: 'mia', comment: 'Maintenance',
              status: { state: 'active' }, matchers: [{ name: 'alertname', value: 'HighCPU', isRegex: false, isEqual: true }],
            },
            {
              id: 'sil-2', startsAt: '2026-12-23T10:00:00Z', endsAt: '2026-12-23T12:00:00Z', createdBy: 'mia', comment: 'Old',
              status: { state: 'expired' }, matchers: [{ name: 'alertname', value: 'Disk', isRegex: false, isEqual: true }],
            },
          ],
        }
      }
      return undefined
    }))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(grafana, 'dashboards.read', { dashboardUid: 'dash-1' }, context)).resolves.toMatchObject({
      url: `${server.url}/d/dash-1/prod`,
      data: { uid: 'dash-1', title: 'Production', panels: [{ id: 2, title: 'Latency', type: 'timeseries' }] },
    })
    await expect(run(grafana, 'datasources.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 1, uid: 'prom-1', name: 'Prometheus', type: 'prometheus', isDefault: true }],
    })
    const listedAnnotations = await run(grafana, 'annotations.list', {
      from: '2026-12-24T08:00:00Z', to: '2026-12-24T10:00:00Z', dashboardUid: 'dash-1', tags: ['deploy'],
    }, context)
    expect(listedAnnotations).toMatchObject({
      more: false,
      data: [
        { id: 42, dashboardUid: 'dash-1', panelId: 2, timeEnd: '2026-12-24T09:15:00.000Z', text: 'Deploy v2', tags: ['deploy'], author: 'mia' },
        { id: 43, dashboardUid: '', panelId: null, text: 'Point note', tags: ['deploy'], author: 'mia' },
      ],
    })
    expect((listedAnnotations.data as readonly Record<string, unknown>[])[1]).not.toHaveProperty('timeEnd')
    await expect(run(grafana, 'alerts.list', { active: true }, context)).resolves.toMatchObject({
      more: false,
      data: [{ fingerprint: 'fp-1', name: 'HighCPU', state: 'active', summary: 'HighCPU firing' }],
    })
    await expect(run(grafana, 'silences.list', { state: 'active' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 'sil-1', state: 'active', createdBy: 'mia', comment: 'Maintenance' }],
    })
    await expect(run(grafana, 'dashboards.read', { dashboardUid: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('previews and executes annotation and silence writes and deletes with exact requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/annotations') return { json: { id: 99, message: 'Annotation added' } }
      if (method === 'DELETE' && path === '/api/annotations/99') return { json: { message: 'Annotation deleted' } }
      if (method === 'POST' && path === '/api/alertmanager/grafana/api/v2/silences') return { status: 202, json: { silenceID: 'sil-99' } }
      if (method === 'DELETE' && path === '/api/alertmanager/grafana/api/v2/silence/sil-99') return { json: { message: 'silence deleted' } }
      return undefined
    }))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } })

    const createdAnn = await run(grafana, 'annotations.create', {
      dashboardUid: 'dash-1',
      panelId: 2,
      time: '2026-12-24T10:00:00Z',
      tags: ['deploy', 'prod'],
      text: 'Released v3.1',
    }, context)
    expect(createdAnn.preview).toBe(
      'Create Grafana annotation on dashboard dash-1 panel #2\nTime: 2026-12-24T10:00:00Z\nTags: deploy, prod\n\nReleased v3.1',
    )
    expect(createdAnn.data).toEqual({ id: 99, message: 'Annotation added' })

    const deletedAnn = await run(grafana, 'annotations.delete', { id: 99 }, context)
    expect(deletedAnn.preview).toBe('Delete Grafana annotation #99')
    expect(deletedAnn.data).toEqual({ id: 99, deleted: true })

    const createdSilence = await run(grafana, 'silences.create', {
      matchers: [{ name: 'alertname', value: 'HighCPU', isRegex: false, isEqual: true }],
      startsAt: '2026-12-24T10:00:00Z',
      endsAt: '2026-12-24T12:00:00Z',
      createdBy: 'mia',
      comment: 'Planned upgrade',
    }, context)
    expect(createdSilence.preview).toBe(
      'Create Grafana alert silence\nWindow: 2026-12-24T10:00:00Z to 2026-12-24T12:00:00Z\nBy: mia\nMatchers: alertname=HighCPU\n\nPlanned upgrade',
    )
    expect(createdSilence.data).toEqual({ silenceId: 'sil-99' })

    const deletedSilence = await run(grafana, 'silences.delete', { id: 'sil-99' }, context)
    expect(deletedSilence.preview).toBe('Expire Grafana alert silence sil-99')
    expect(deletedSilence.data).toEqual({ silenceId: 'sil-99', expired: true })

    expect(server.received.map(req => [req.method, req.path, req.body.toString()])).toEqual([
      [
        'POST',
        '/api/annotations',
        JSON.stringify({ text: 'Released v3.1', tags: ['deploy', 'prod'], dashboardUID: 'dash-1', panelId: 2, time: Date.parse('2026-12-24T10:00:00Z') }),
      ],
      ['DELETE', '/api/annotations/99', ''],
      [
        'POST',
        '/api/alertmanager/grafana/api/v2/silences',
        JSON.stringify({
          matchers: [{ name: 'alertname', value: 'HighCPU', isRegex: false, isEqual: true }],
          startsAt: '2026-12-24T10:00:00Z',
          endsAt: '2026-12-24T12:00:00Z',
          createdBy: 'mia',
          comment: 'Planned upgrade',
        }),
      ],
      ['DELETE', '/api/alertmanager/grafana/api/v2/silence/sil-99', ''],
    ])
  })

  it('rejects answers in an unknown format with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(() => ({ json: { unexpected: true } })))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(grafana, 'datasources.list', {}, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
  })

  it('polls only newly firing alerts and verifies signed webhooks with matching event ids', async () => {
    let pollCalls = 0
    const server = await appServer(product(({ path }) => {
      if (path !== '/api/alertmanager/grafana/api/v2/alerts') return undefined
      pollCalls += 1
      if (pollCalls === 1) return { json: [alertItem('fp-1', 'HighCPU', '2026-12-24T10:00:00Z')] }
      return {
        json: [
          alertItem('fp-1', 'HighCPU', '2026-12-24T10:00:00Z'),
          alertItem('fp-2', 'DiskFull', '2026-12-24T10:05:00Z'),
        ],
      }
    }))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await grafana.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await grafana.events?.poll?.(context, first?.cursor)
    expect(next?.events.map(event => [event.id, event.trigger, event.subject])).toEqual([
      ['alert.firing/fp-2/2026-12-24T10:05:00Z', 'alert.firing', 'DiskFull'],
    ])

    const webhook = grafana.events?.webhook
    const payload = {
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          fingerprint: 'fp-2',
          labels: { alertname: 'DiskFull', severity: 'critical' },
          annotations: { summary: 'DiskFull firing' },
          startsAt: '2026-12-24T10:05:00Z',
          generatorURL: 'https://grafana.local/alerting/grafana/fp-2/view',
        },
        {
          status: 'resolved',
          fingerprint: 'fp-1',
          labels: { alertname: 'HighCPU', severity: 'critical' },
          annotations: { summary: 'HighCPU cleared' },
          startsAt: '2026-12-24T10:00:00Z',
          endsAt: '2026-12-24T10:06:00Z',
        },
      ],
    }
    const delivery = sign(payload, 'shared-secret')
    const timestamped = sign(payload, 'shared-secret', '1735034700')
    expect(webhook?.verify(delivery, 'shared-secret')).toBe(true)
    expect(webhook?.verify(timestamped, 'shared-secret')).toBe(true)
    expect(webhook?.verify(delivery, 'wrong-secret')).toBe(false)
    expect(webhook?.verify({ headers: {}, body: delivery.body }, 'shared-secret')).toBe(false)
    expect(webhook?.read(delivery).map(event => [event.id, event.trigger])).toEqual([
      ['alert.firing/fp-2/2026-12-24T10:05:00Z', 'alert.firing'],
      ['alert.resolved/fp-1/2026-12-24T10:06:00Z', 'alert.resolved'],
    ])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{bad') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and dashboard scope against real answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/search') return { json: [searchHit(1)] }
      if (path === '/api/dashboards/uid/dash-1') {
        return {
          json: {
            meta: { url: '/d/dash-1/prod', folderTitle: 'Operations', version: 3, updated: '2026-12-24T10:00:00Z', updatedBy: 'mia' },
            dashboard: { uid: 'dash-1', title: 'Production', tags: ['prod'], version: 3, panels: [{ id: 2, title: 'Latency', type: 'timeseries' }] },
          },
        }
      }
      if (path === '/api/datasources') {
        return { json: [{ id: 1, uid: 'prom-1', name: 'Prometheus', type: 'prometheus', access: 'proxy', isDefault: true, readOnly: false }] }
      }
      if (path === '/api/annotations') {
        return {
          json: [{
            id: 42, dashboardUID: 'dash-1', panelId: 2, login: 'mia', email: 'mia@example.com',
            time: Date.parse('2026-12-24T09:00:00Z'), timeEnd: Date.parse('2026-12-24T09:00:00Z'), text: 'Deploy v2', tags: ['deploy'],
          }],
        }
      }
      if (path === '/api/alertmanager/grafana/api/v2/alerts') return { json: [alertItem('fp-1', 'HighCPU', '2026-12-24T10:00:00Z')] }
      if (path === '/api/alertmanager/grafana/api/v2/silences') {
        return {
          json: [{
            id: 'sil-1', startsAt: '2026-12-24T10:00:00Z', endsAt: '2026-12-24T12:00:00Z', createdBy: 'mia', comment: 'Maintenance',
            status: { state: 'active' }, matchers: [{ name: 'alertname', value: 'HighCPU', isRegex: false, isEqual: true }],
          }],
        }
      }
      return undefined
    }))
    const context = appContext(grafana, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = grafana.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#f46800')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.person === undefined ? [] : [view.person]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title, ...(draft.place === undefined ? [] : [draft.place]), ...(draft.details ?? [])]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(grafana, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'dashboards.search': {},
      'dashboards.read': { dashboardUid: 'dash-1' },
      'datasources.list': {},
      'annotations.list': {},
      'alerts.list': {},
      'silences.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(grafana, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['annotations.create', 'silences.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = grafana.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'dashboards.search', value: 'uid', label: 'title', parameter: 'dashboardUid' })
  })
})
