import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { vikunja } from '../src/apps/vikunja.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'tk_vikunja_test'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { title: 'Unauthorized', status: 401 } }
}

const taskObj = (id: number, created = '2026-12-24T10:00:00Z', extra: object = {}) => ({
  id,
  project_id: 5,
  title: `Task ${id}`,
  description: 'Details',
  done: false,
  due_date: '2026-12-30T17:00:00Z',
  priority: 2,
  labels: [{ id: 1, title: 'backend' }],
  assignees: [{ id: 2, username: 'mia' }],
  created_by: { id: 2, username: 'mia' },
  created,
  updated: created,
  ...extra,
})

const envelope = (items: readonly unknown[], page = 1, perPage = 50) => ({
  items,
  total: items.length,
  page,
  per_page: perPage,
  total_pages: 1,
})

const signed = (body: object, secret = 'shared') => {
  const bytes = Buffer.from(JSON.stringify(body))
  return { headers: { 'x-vikunja-signature': createHmac('sha256', secret).update(bytes).digest('hex') }, body: bytes }
}

function viewFields(view: ResultView): readonly string[] {
  if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
  if (view.kind === 'items') {
    return [
      view.title,
      ...(view.details ?? []),
      ...(view.state === undefined ? [] : [view.state.field]),
      ...(view.person === undefined ? [] : [view.person]),
      ...(view.at === undefined ? [] : [view.at]),
      ...(view.tags === undefined ? [] : [view.tags]),
    ]
  }
  return []
}

function draftInputFields(draft: DraftView): readonly string[] {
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

describe('Vikunja', () => {
  it('checks sign-in and refuses an invalid token', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v2/user') return { json: { id: 2, username: 'mia' } }
      if (path === '/api/v2/info') return { json: { version: '2.4.0' } }
      return undefined
    }))
    await expect(vikunja.check(appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'mia',
      version: '2.4.0',
    })
    await expect(vikunja.check(appContext(vikunja, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists projects, labels, one task, and tasks across two pages with more', async () => {
    const allTasks = Array.from({ length: 60 }, (_, index) => taskObj(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v2/projects') return { json: envelope([{ id: 5, title: 'Launch', identifier: 'LNC', is_archived: false }]) }
      if (path === '/api/v2/labels') return { json: envelope([{ id: 1, title: 'backend', hex_color: '3b82f6' }]) }
      if (path === '/api/v2/projects/5/tasks') {
        const page = Number(query.get('page'))
        return { json: envelope(allTasks.slice((page - 1) * 50, page * 50), page) }
      }
      if (path === '/api/v2/tasks/3') {
        return {
          json: taskObj(3, '2026-12-24T10:00:00Z', {
            comments: [{ id: 9, comment: 'Ready to ship', author: { id: 3, username: 'leo' }, created: '2026-12-24T11:00:00Z' }],
          }),
        }
      }
      return undefined
    }))
    const context = appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })
    await expect(run(vikunja, 'projects.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 5, title: 'Launch', identifier: 'LNC', archived: false }],
    })
    await expect(run(vikunja, 'labels.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 1, title: 'backend', color: '3b82f6' }],
    })
    const tasks = await run(vikunja, 'tasks.list', { projectId: 5 }, context)
    expect(tasks.more).toBe(true)
    expect(tasks.data).toHaveLength(55)
    await expect(run(vikunja, 'tasks.read', { taskId: 3 }, context)).resolves.toMatchObject({
      data: { id: 3, title: 'Task 3', comments: [{ id: 9, author: 'leo', body: 'Ready to ship' }] },
    })
  })

  it('creates projects and tasks, comments, updates tasks, and moves tasks to trash with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v2/projects') return { status: 201, json: { id: 7, title: 'Q1' } }
      if (method === 'POST' && path === '/api/v2/projects/7/tasks') return { status: 201, json: taskObj(12) }
      if (method === 'PATCH' && path === '/api/v2/tasks/12') return { json: taskObj(12, '2026-12-24T10:00:00Z', { done: true }) }
      if (method === 'POST' && path === '/api/v2/tasks/12/comments') {
        return {
          status: 201,
          json: { id: 33, comment: 'Shipped to staging', author: { id: 2, username: 'mia' }, created: '2026-12-24T12:00:00Z' },
        }
      }
      if (method === 'DELETE' && path === '/api/v2/tasks/12') return { status: 204 }
      return undefined
    }))
    const context = appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN } })

    const project = await run(vikunja, 'projects.create', { title: 'Q1', description: 'Quarter plan' }, context)
    expect(project.preview).toBe('Create Vikunja project "Q1"\n\nQuarter plan')
    expect(project.data).toEqual({ id: 7, title: 'Q1' })

    const created = await run(vikunja, 'tasks.create', {
      projectId: 7, title: 'Ship release', description: 'Tag v2', dueDate: '2026-12-30T17:00:00Z', priority: 3,
    }, context)
    expect(created.preview).toBe('Create task in project #7\nTitle: Ship release\nDue: 2026-12-30T17:00:00Z\nPriority: 3\n\nTag v2')
    expect(created.data).toMatchObject({ id: 12 })

    const updated = await run(vikunja, 'tasks.update', { taskId: 12, done: true }, context)
    expect(updated.preview).toBe('Update task #12\nDone: yes')
    expect(updated.data).toMatchObject({ id: 12, done: true })

    const commented = await run(vikunja, 'tasks.comment', { taskId: 12, comment: 'Shipped to staging' }, context)
    expect(commented.preview).toBe('Comment on Vikunja task #12\n\nShipped to staging')
    expect(commented.data).toEqual({
      id: 33,
      taskId: 12,
      author: 'mia',
      at: '2026-12-24T12:00:00Z',
      comment: 'Shipped to staging',
    })

    const trashOp = vikunja.operations.find(item => item.id === 'tasks.delete')
    expect(trashOp?.effect).toBe('write')
    expect(trashOp?.description).toContain('trash')
    expect(trashOp?.description).toContain('30 days')
    const deleted = await run(vikunja, 'tasks.delete', { taskId: 12 }, context)
    expect(deleted.preview).toBe('Move Vikunja task #12 to the trash (kept for 30 days)')
    expect(deleted.data).toEqual({ id: 12, deleted: true })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['POST', '/api/v2/projects', JSON.stringify({ title: 'Q1', description: 'Quarter plan' })],
      ['POST', '/api/v2/projects/7/tasks', JSON.stringify({ title: 'Ship release', description: 'Tag v2', due_date: '2026-12-30T17:00:00Z', priority: 3 })],
      ['PATCH', '/api/v2/tasks/12', JSON.stringify({ done: true })],
      ['POST', '/api/v2/tasks/12/comments', JSON.stringify({ comment: 'Shipped to staging' })],
      ['DELETE', '/api/v2/tasks/12', ''],
    ])
  })

  it('reports 404 and answers in an unknown format', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v2/projects') return { json: { items: [{ id: 'five' }] } }
      return undefined
    }))
    const context = appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(vikunja, 'tasks.read', { taskId: 999 }, context)).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(vikunja, 'projects.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls new tasks and verifies webhook deliveries with matching ids', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v2/tasks'
      ? { json: envelope([taskObj(42, '2026-12-24T12:00:00Z'), taskObj(10, '2026-12-20T09:00:00Z')]) }
      : undefined))
    const context = appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await vikunja.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await vikunja.events?.poll?.(context, '2026-12-24T11:00:00.000Z')
    expect(next?.events.map(event => [event.id, event.trigger, event.actor])).toEqual([['task.created/42', 'task.created', 'mia']])
    expect(next?.cursor).toBe('2026-12-24T12:00:00.000Z')

    const webhook = vikunja.events?.webhook
    const createdDelivery = signed({
      event_name: 'task.created',
      time: '2026-12-24T12:00:00Z',
      data: { task: taskObj(42, '2026-12-24T12:00:00Z'), doer: { id: 2, username: 'mia' } },
    })
    expect(webhook?.verify(createdDelivery, 'shared')).toBe(true)
    expect(webhook?.verify(createdDelivery, 'other')).toBe(false)
    expect(webhook?.verify({ headers: {}, body: createdDelivery.body }, 'shared')).toBe(false)
    expect(webhook?.read(createdDelivery).map(event => event.id)).toEqual(['task.created/42'])

    const commentDelivery = signed({
      event_name: 'task.comment.created',
      time: '2026-12-24T12:05:00Z',
      data: { task: taskObj(42), comment: { id: 77, comment: 'Looks done' }, doer: { id: 3, username: 'leo' } },
    })
    expect(webhook?.read(commentDelivery).map(event => [event.id, event.actor, event.data['comment']])).toEqual([
      ['task.comment.created/77', 'leo', 'Looks done'],
    ])
    expect(webhook?.read(signed({ event_name: 'project.deleted', data: {} }))).toEqual([])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('exposes valid JSON Schemas, Vikunja 2.9.1 metadata, required token permissions, and &&/|| filter guidance', () => {
    expect(vikunja.tested).toBe('Vikunja 2.9.1')
    const help = vikunja.auth[0]?.help
    for (const permission of ['projects', 'tasks', 'labels', 'tasks_comments', 'other: user']) {
      expect(help?.en).toContain(permission)
      expect(help?.zh).toContain(permission)
    }
    const listOp = vikunja.operations.find(item => item.id === 'tasks.list')
    const listSchema = listOp === undefined ? undefined : z.toJSONSchema(listOp.input, { io: 'input' }) as { properties?: Record<string, { description?: string }> }
    expect(listSchema?.properties?.['filter']?.description).toContain('&&')
    expect(listSchema?.properties?.['filter']?.description).toContain('||')
    for (const op of vikunja.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('matches presentation views, one-click completion action, result fields, drafts, and project scope', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v2/projects') return { json: envelope([{ id: 5, title: 'Launch', identifier: 'LNC', description: 'Release list' }]) }
      if (path === '/api/v2/tasks') return { json: envelope([taskObj(3)]) }
      if (path === '/api/v2/tasks/3') return { json: taskObj(3) }
      if (path === '/api/v2/labels') return { json: envelope([{ id: 1, title: 'backend', description: 'Server', hex_color: '3b82f6' }]) }
      return undefined
    }))
    const context = appContext(vikunja, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = vikunja.presentation
    expect(presentation?.accent).toBe('#196aff')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(vikunja, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }
    const filters = server.received.filter(req => req.path === '/api/v2/tasks').map(req => req.query.get('filter'))
    expect(filters).toEqual(['done = false', 'done = false && due_date < now+7d'])
    expect(presentation.views[0]?.action).toMatchObject({
      operation: 'tasks.update',
      input: { taskId: '{{id}}', done: true },
    })

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'projects.list': {},
      'tasks.list': {},
      'tasks.read': { taskId: 3 },
      'labels.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(vikunja, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of viewFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['projects.create', 'tasks.comment', 'tasks.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = vikunja.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftInputFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'projects.list', value: 'id', label: 'title', parameter: 'projectId' })
    if (presentation.scope !== undefined) {
      const choices = await run(vikunja, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ id: 5, title: 'Launch' }])
    }
  })
})
