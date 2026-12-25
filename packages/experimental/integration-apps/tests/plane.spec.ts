import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { plane } from '../src/apps/plane.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const API_KEY = 'plane_api_test'
const WS = 'acme'
const PROJ = 'proj-1'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['x-api-key'] === API_KEY
    ? routes(request)
    : { status: 401, json: { error: 'Invalid API key' } }
}

const workItem = (index: number, extra: object = {}) => ({
  id: `wi-${index}`,
  sequence_id: index,
  name: `Work item ${index}`,
  project: PROJ,
  state: 'st-open',
  priority: 'high',
  description_stripped: 'Fix bug',
  target_date: '2026-12-31',
  updated_at: '2026-12-24T10:00:00Z',
  ...extra,
})

const signed = (body: object, secret = 'plane_wh_secret') => {
  const bytes = Buffer.from(JSON.stringify(body))
  return { headers: { 'x-plane-signature': createHmac('sha256', secret).update(bytes).digest('hex') }, body: bytes }
}

function planeResultFields(view: ResultView): readonly string[] {
  if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
  if (view.kind === 'items') {
    return [
      view.title,
      ...(view.details ?? []),
      ...(view.state === undefined ? [] : [view.state.field]),
      ...(view.at === undefined ? [] : [view.at]),
    ]
  }
  return []
}

function planeDraftFields(draft: DraftView): readonly string[] {
  if (draft.kind === 'message') return [...draft.to, draft.text]
  if (draft.kind === 'entry') {
    return [
      draft.title,
      ...(draft.place === undefined ? [] : [draft.place]),
      ...(draft.text === undefined ? [] : [draft.text]),
      ...(draft.details ?? []),
    ]
  }
  return []
}

describe('Plane', () => {
  it('checks sign-in and refuses an invalid API key', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v1/users/me/'
      ? { json: { id: 'u-1', display_name: 'mia', email: 'mia@example.com' } }
      : undefined))
    await expect(plane.check(appContext(plane, { baseUrl: server.url, values: { token: API_KEY } }))).resolves.toEqual({ account: 'mia' })
    await expect(plane.check(appContext(plane, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists projects, states, search results, one work item, and work items across two pages with more', async () => {
    const page1 = Array.from({ length: 3 }, (_, index) => workItem(index + 1))
    const page2 = Array.from({ length: 3 }, (_, index) => workItem(index + 4))
    const server = await appServer(product(({ path, query }) => {
      if (path === `/api/v1/workspaces/${WS}/projects/`) {
        return { json: { results: [{ id: PROJ, name: 'Mobile', identifier: 'MOB', description: 'App' }], next_page_results: false, next_cursor: null } }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/states/`) {
        return { json: { results: [{ id: 'st-open', name: 'In Progress', group: 'started' }], next_page_results: false, next_cursor: null } }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/`) {
        if (query.get('cursor') === null) return { json: { results: page1, next_page_results: true, next_cursor: '3:1:0' } }
        if (query.get('cursor') === '3:1:0') return { json: { results: page2, next_page_results: true, next_cursor: '3:2:0' } }
      }
      if (path === `/api/v1/workspaces/${WS}/work-items/search/`) {
        return { json: { issues: [workItem(1)] } }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-1/`) {
        return { json: workItem(1) }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-1/comments/`) {
        return {
          json: {
            results: [{ id: 'c-1', comment_stripped: 'Checking now', actor: 'u-2', created_at: '2026-12-24T11:00:00Z' }],
            next_page_results: false,
            next_cursor: null,
          },
        }
      }
      return undefined
    }))
    const context = appContext(plane, { baseUrl: server.url, values: { token: API_KEY }, maxItems: 5 })
    await expect(run(plane, 'projects.list', { workspace: WS }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: PROJ, name: 'Mobile', identifier: 'MOB' }],
    })
    await expect(run(plane, 'states.list', { workspace: WS, projectId: PROJ }, context)).resolves.toEqual({
      more: false,
      data: [{ id: 'st-open', name: 'In Progress', group: 'started' }],
    })
    const listed = await run(plane, 'work-items.list', { workspace: WS, projectId: PROJ }, context)
    expect(listed.more).toBe(true)
    expect(listed.data).toHaveLength(5)
    expect(server.received.filter(request => request.path.endsWith('/work-items/')).map(request => request.query.get('cursor'))).toEqual([null, '3:1:0'])

    await expect(run(plane, 'work-items.search', { workspace: WS, query: 'Work item 1' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 'wi-1', projectId: PROJ }],
    })
    await expect(run(plane, 'work-items.read', { workspace: WS, projectId: PROJ, workItemId: 'wi-1' }, context)).resolves.toMatchObject({
      data: { id: 'wi-1', description: 'Fix bug', comments: [{ id: 'c-1', body: 'Checking now' }] },
    })
  })

  it('creates, updates, comments on, and deletes work items with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/`) return { status: 201, json: workItem(9) }
      if (method === 'PATCH' && path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/`) return { json: workItem(9, { priority: 'urgent' }) }
      if (method === 'POST' && path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/comments/`) {
        return { status: 201, json: { id: 'c-9', created_at: '2026-12-24T12:00:00Z' } }
      }
      if (method === 'DELETE' && path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/`) return { status: 204 }
      return undefined
    }))
    const context = appContext(plane, { baseUrl: server.url, values: { token: API_KEY } })

    const created = await run(plane, 'work-items.create', {
      workspace: WS, projectId: PROJ, name: 'Fix crash', description: 'Crash on <start>', priority: 'high', stateId: 'st-open', targetDate: '2026-12-31',
    }, context)
    expect(created.preview).toBe([
      'Create work item in acme project proj-1',
      'Title: Fix crash',
      'Priority: high',
      'State: st-open',
      'Target date: 2026-12-31',
      '',
      'Crash on <start>',
    ].join('\n'))

    const updated = await run(plane, 'work-items.update', {
      workspace: WS, projectId: PROJ, workItemId: 'wi-9', priority: 'urgent',
    }, context)
    expect(updated.preview).toBe('Update work item wi-9 in acme\nPriority: urgent')

    const commented = await run(plane, 'work-items.comment', {
      workspace: WS, projectId: PROJ, workItemId: 'wi-9', body: 'Reproduced & fixed',
    }, context)
    expect(commented.preview).toBe('Comment on work item wi-9 in acme\n\nReproduced & fixed')
    expect(commented.data).toEqual({ id: 'c-9', at: '2026-12-24T12:00:00Z' })

    const deleted = await run(plane, 'work-items.delete', { workspace: WS, projectId: PROJ, workItemId: 'wi-9' }, context)
    expect(deleted.preview).toBe('Delete Plane work item wi-9 in acme')
    expect(deleted.data).toEqual({ id: 'wi-9', deleted: true })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      [
        'POST',
        `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/`,
        JSON.stringify({ name: 'Fix crash', description_html: '<p>Crash on &lt;start&gt;</p>', priority: 'high', state: 'st-open', target_date: '2026-12-31' }),
      ],
      ['PATCH', `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/`, JSON.stringify({ priority: 'urgent' })],
      ['POST', `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/comments/`, JSON.stringify({ comment_html: '<p>Reproduced &amp; fixed</p>' })],
      ['DELETE', `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-9/`, ''],
    ])
  })

  it('reports 404 and answers in an unknown format', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === `/api/v1/workspaces/${WS}/projects/`) return { json: { results: [{ id: 123 }] } }
      return undefined
    }))
    const context = appContext(plane, { baseUrl: server.url, values: { token: API_KEY } })
    await expect(run(plane, 'work-items.read', { workspace: WS, projectId: PROJ, workItemId: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found',
    })
    await expect(run(plane, 'projects.list', { workspace: WS }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('verifies signed webhooks, refuses forged and unsigned deliveries, and parses events', () => {
    const webhook = plane.events?.webhook
    const createdDelivery = signed({
      event: 'workitem.created',
      action: 'created',
      project_id: PROJ,
      actor: 'usr-1',
      created_at: '2026-12-24T12:00:00Z',
      data: { id: 'wi-42', name: 'Ship v1', priority: 'high', state_id: 'st-open' },
    })
    expect(webhook?.verify(createdDelivery, 'plane_wh_secret')).toBe(true)
    expect(webhook?.verify(createdDelivery, 'wrong')).toBe(false)
    expect(webhook?.verify({ headers: {}, body: createdDelivery.body }, 'plane_wh_secret')).toBe(false)
    expect(webhook?.read(createdDelivery).map(event => [event.id, event.trigger, event.actor])).toEqual([
      ['work-item.created/wi-42', 'work-item.created', 'usr-1'],
    ])

    const commentDelivery = signed({
      event: 'issue_comment',
      action: 'create',
      activity: { actor: { display_name: 'leo' } },
      data: { id: 'c-5', issue: 'wi-42', project: PROJ, comment_stripped: 'Looks good', created_at: '2026-12-24T12:05:00Z' },
    })
    expect(webhook?.read(commentDelivery).map(event => [event.id, event.trigger, event.actor, event.data['body']])).toEqual([
      ['comment.created/c-5', 'comment.created', 'leo', 'Looks good'],
    ])
    const expanded = signed({
      event: 'issue',
      action: 'update',
      data: {
        id: 'wi-43', name: 'Expanded', project: { id: PROJ, name: 'Core' }, assignees: [{ id: 'u1' }], labels: [{ id: 'l1' }],
        state: { id: 'st-open', name: 'In Progress', color: '#f59e0b', group: 'started' },
      },
    })
    expect(webhook?.read(expanded).map(event => [event.data['state'], event.data['projectId']])).toEqual([['In Progress', PROJ]])
    const bare = signed({ event: 'issue', action: 'update', data: { id: 'wi-44', state: { id: 'st-9' } } })
    expect(webhook?.read(bare).map(event => event.data['state'])).toEqual(['st-9'])
    expect(webhook?.read(signed({ event: 'cycle.deleted', data: { id: 'cy-1' } }))).toEqual([])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('exposes valid JSON Schemas and marks webhook-only triggers as deliveryOnly', () => {
    for (const op of plane.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
    for (const trigger of plane.events?.triggers ?? []) {
      expect(trigger.deliveryOnly).toBe(true)
    }
  })

  it('matches presentation views using the connected workspace, result fields, drafts, and project scope', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === `/api/v1/workspaces/${WS}/projects/`) {
        return {
          json: {
            results: [{ id: PROJ, name: 'Mobile', identifier: 'MOB', description: 'App', updated_at: '2026-12-24T10:00:00Z' }],
            next_page_results: false,
            next_cursor: null,
          },
        }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/states/`) {
        return { json: { results: [{ id: 'st-open', name: 'In Progress', group: 'started' }], next_page_results: false, next_cursor: null } }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/`) {
        return { json: { results: [workItem(1, { priority: 'urgent' })], next_page_results: false, next_cursor: null } }
      }
      if (path === `/api/v1/workspaces/${WS}/work-items/search/`) {
        return { json: { results: [workItem(1)] } }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-1/`) {
        return { json: workItem(1) }
      }
      if (path === `/api/v1/workspaces/${WS}/projects/${PROJ}/work-items/wi-1/comments/`) {
        return { json: { results: [], next_page_results: false, next_cursor: null } }
      }
      return undefined
    }))
    const context = appContext(plane, { baseUrl: server.url, values: { workspace: WS, token: API_KEY } })
    const presentation = plane.presentation
    expect(presentation?.accent).toBe('#121212')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(plane, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'projects.list': {},
      'states.list': { projectId: PROJ },
      'work-items.list': { projectId: PROJ },
      'work-items.search': { query: 'Work item 1' },
      'work-items.read': { projectId: PROJ, workItemId: 'wi-1' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(plane, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of planeResultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['work-items.comment', 'work-items.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = plane.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of planeDraftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'projects.list', value: 'id', label: 'name', parameter: 'projectId' })
    if (presentation.scope !== undefined) {
      const choices = await run(plane, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ id: PROJ, name: 'Mobile' }])
    }
  })
})

describe('Plane limited to chosen projects', () => {
  it('changes a work item only when the server has it in the chosen project', async () => {
    const server = await appServer(product(({ method }) => (
      method === 'GET' ? { json: workItem(1, { project: 'proj-2' }) } : { status: 204 }
    )))
    const context = appContext(plane, { baseUrl: server.url, values: { token: API_KEY, workspace: WS } })
    const input = { projectId: PROJ, workItemId: '11111111-1111-4111-8111-111111111111' }
    for (const [id, extra] of [['work-items.update', { name: 'x' }], ['work-items.comment', { body: 'x' }], ['work-items.delete', {}]] as const) {
      await expect(runLimited(plane, id, { ...input, projectId: '22222222-2222-4222-8222-222222222222', ...extra }, context, ['22222222-2222-4222-8222-222222222222']))
        .rejects.toThrow('is not inside them')
    }
    expect(server.received.every(request => request.method === 'GET')).toBe(true)
  })
})
