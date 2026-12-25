import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openproject } from '../src/apps/openproject.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'op-secret-token'
const AUTH = `Basic ${Buffer.from(`apikey:${TOKEN}`).toString('base64')}`

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === AUTH
    ? routes(request)
    : { status: 401, json: { _type: 'Error', errorIdentifier: 'urn:openproject-org:api:v3:errors:Unauthenticated' } }
}

const wp = (id: number, createdAt = '2026-12-24T10:00:00Z', updatedAt = createdAt, extra: object = {}) => ({
  _type: 'WorkPackage',
  id,
  lockVersion: 2,
  subject: `Work package ${id}`,
  description: { format: 'markdown', raw: 'Plan steps' },
  startDate: '2026-12-24',
  dueDate: '2026-12-30',
  createdAt,
  updatedAt,
  _links: {
    project: { href: '/api/v3/projects/1', title: 'Core' },
    type: { href: '/api/v3/types/1', title: 'Task' },
    status: { href: '/api/v3/statuses/1', title: 'New' },
    priority: { href: '/api/v3/priorities/8', title: 'Normal' },
    assignee: { href: '/api/v3/users/3', title: 'Mia' },
    author: { href: '/api/v3/users/2', title: 'Leo' },
  },
  ...extra,
})

const halCollection = (elements: readonly unknown[]) => ({
  _type: 'Collection',
  total: elements.length,
  count: elements.length,
  _embedded: { elements },
})

function opResultFields(view: ResultView): readonly string[] {
  if (view.kind === 'document') {
    return [
      view.text,
      ...(view.title === undefined ? [] : [view.title]),
      ...(view.url === undefined ? [] : [view.url]),
    ]
  }
  if (view.kind === 'items') {
    return [
      view.title,
      ...(view.details ?? []),
      ...(view.state === undefined ? [] : [view.state.field]),
      ...(view.person === undefined ? [] : [view.person]),
      ...(view.at === undefined ? [] : [view.at]),
      ...(view.group === undefined ? [] : [view.group]),
      ...(view.url === undefined ? [] : [view.url]),
    ]
  }
  return []
}

function opDraftFields(draft: DraftView): readonly string[] {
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

describe('OpenProject', () => {
  it('checks sign-in with Basic apikey:<token> and refuses an invalid token', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v3') return { json: { _type: 'Root', coreVersion: '15.2.0', instanceName: 'OpenProject' } }
      if (path === '/api/v3/users/me') return { json: { _type: 'User', id: 2, login: 'leo', name: 'Leo' } }
      return undefined
    }))
    await expect(openproject.check(appContext(openproject, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'leo',
      version: '15.2.0',
    })
    await expect(openproject.check(appContext(openproject, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists projects, statuses, one work package, and work packages across two pages with more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => wp(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v3/projects') {
        return { json: halCollection([{ id: 1, identifier: 'core', name: 'Core', active: true, description: { raw: 'Main project' } }]) }
      }
      if (path === '/api/v3/statuses') {
        return { json: halCollection([{ id: 1, name: 'New', isClosed: false, isDefault: true }, { id: 12, name: 'Closed', isClosed: true, isDefault: false }]) }
      }
      if (path === '/api/v3/projects/1/work_packages') {
        const offset = Number(query.get('offset'))
        return { json: halCollection(all.slice((offset - 1) * 50, offset * 50)) }
      }
      if (path === '/api/v3/work_packages/4') return { json: wp(4) }
      if (path === '/api/v3/work_packages/4/activities') {
        return {
          json: halCollection([
            { id: 10, comment: { raw: '' }, createdAt: '2026-12-24T10:00:00Z', _links: { user: { title: 'Leo' } } },
            { id: 11, comment: { raw: 'Looks solid' }, createdAt: '2026-12-24T11:00:00Z', _links: { user: { title: 'Mia' } } },
          ]),
        }
      }
      return undefined
    }))
    const context = appContext(openproject, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })
    await expect(run(openproject, 'projects.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 1, identifier: 'core', name: 'Core', active: true }],
    })
    await expect(run(openproject, 'statuses.list', {}, context)).resolves.toEqual({
      more: false,
      data: [
        { id: 1, name: 'New', closed: false, isDefault: true },
        { id: 12, name: 'Closed', closed: true, isDefault: false },
      ],
    })
    const listed = await run(openproject, 'work-packages.list', { projectId: 1, status: 'open', query: 'Work' }, context)
    expect(listed.more).toBe(true)
    expect(listed.data).toHaveLength(55)
    const offsets = server.received
      .filter(request => request.path === '/api/v3/projects/1/work_packages')
      .map(request => request.query.get('offset'))
    expect(offsets).toEqual(['1', '2'])

    await expect(run(openproject, 'work-packages.read', { id: 4 }, context)).resolves.toMatchObject({
      url: `${server.url}/work_packages/4`,
      data: { id: 4, lockVersion: 2, description: 'Plan steps', comments: [{ id: 11, author: 'Mia', body: 'Looks solid' }] },
    })
  })

  it('creates, updates, comments on, and deletes work packages with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v3/work_packages') return { status: 201, json: wp(42) }
      if (method === 'PATCH' && path === '/api/v3/work_packages/42') {
        return { json: wp(42, '2026-12-24T10:00:00Z', '2026-12-24T10:05:00Z', { lockVersion: 3 }) }
      }
      if (method === 'POST' && path === '/api/v3/work_packages/42/activities') {
        return { status: 201, json: { id: 88, comment: { raw: 'Shipped' }, createdAt: '2026-12-24T10:10:00Z', _links: { user: { title: 'Leo' } } } }
      }
      if (method === 'DELETE' && path === '/api/v3/work_packages/42') return { status: 204 }
      return undefined
    }))
    const context = appContext(openproject, { baseUrl: server.url, values: { token: TOKEN } })

    const created = await run(openproject, 'work-packages.create', {
      projectId: 1, subject: 'Release checklist', description: 'Verify builds', typeId: 1, statusId: 1, dueDate: '2026-12-30',
    }, context)
    expect(created.preview).toBe('Create work package in project #1\nSubject: Release checklist\nType: #1\nStatus: #1\nDue date: 2026-12-30\n\nVerify builds')
    expect(created.url).toBe(`${server.url}/work_packages/42`)

    const updated = await run(openproject, 'work-packages.update', {
      id: 42, lockVersion: 2, subject: 'Release checklist v2', statusId: 12,
    }, context)
    expect(updated.preview).toBe('Update work package #42\nSubject: Release checklist v2\nStatus: #12')
    expect(updated.data).toMatchObject({ id: 42, lockVersion: 3 })

    const commented = await run(openproject, 'work-packages.comment', { id: 42, body: 'Shipped' }, context)
    expect(commented.preview).toBe('Comment on OpenProject work package #42\n\nShipped')
    expect(commented.url).toBe(`${server.url}/work_packages/42#activity-88`)

    const deleted = await run(openproject, 'work-packages.delete', { id: 42 }, context)
    expect(deleted.preview).toBe('Delete OpenProject work package #42')
    expect(deleted.data).toEqual({ id: 42, deleted: true })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      [
        'POST',
        '/api/v3/work_packages',
        JSON.stringify({
          subject: 'Release checklist',
          description: { format: 'markdown', raw: 'Verify builds' },
          dueDate: '2026-12-30',
          _links: { project: { href: '/api/v3/projects/1' }, type: { href: '/api/v3/types/1' }, status: { href: '/api/v3/statuses/1' } },
        }),
      ],
      [
        'PATCH',
        '/api/v3/work_packages/42',
        JSON.stringify({ lockVersion: 2, subject: 'Release checklist v2', _links: { status: { href: '/api/v3/statuses/12' } } }),
      ],
      ['POST', '/api/v3/work_packages/42/activities', JSON.stringify({ comment: { raw: 'Shipped' } })],
      ['DELETE', '/api/v3/work_packages/42', ''],
    ])
  })

  it('reports 404 and answers in an unknown format', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v3/statuses') return { json: { _embedded: { elements: [{ id: 'one' }] } } }
      return undefined
    }))
    const context = appContext(openproject, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(openproject, 'work-packages.read', { id: 999 }, context)).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(openproject, 'statuses.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls work packages: first poll is empty and next returns only new and updated items', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v3/work_packages'
      ? {
        json: halCollection([
          wp(9, '2026-12-24T12:00:00Z', '2026-12-24T12:00:00Z'),
          wp(7, '2026-12-20T09:00:00Z', '2026-12-24T11:30:00Z'),
          wp(1, '2026-12-01T08:00:00Z', '2026-12-01T08:00:00Z'),
        ]),
      }
      : undefined))
    const context = appContext(openproject, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await openproject.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await openproject.events?.poll?.(context, '2026-12-24T11:00:00.000Z')
    expect(next?.events.map(event => [event.id, event.trigger, event.actor])).toEqual([
      ['work-package.updated/7/2026-12-24T11:30:00Z', 'work-package.updated', 'Leo'],
      ['work-package.created/9', 'work-package.created', 'Leo'],
    ])
    expect(next?.cursor).toBe('2026-12-24T12:00:00.000Z')
    // Without `filters` OpenProject answers only open work packages, so a closing would never be seen.
    expect(server.received.at(-1)?.query.get('filters')).toBe('[]')
    await run(openproject, 'work-packages.list', { status: 'all' }, context)
    expect(server.received.at(-1)?.query.get('filters')).toBe('[]')
  })

  it('exposes valid JSON Schemas for every operation', () => {
    for (const op of openproject.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('matches presentation views, result fields, drafts, and project scope against HAL+JSON answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v3/projects') {
        return {
          json: halCollection([{
            id: 1,
            identifier: 'core',
            name: 'Core',
            active: true,
            description: { raw: 'Main project' },
            updatedAt: '2026-12-24T10:00:00Z',
          }]),
        }
      }
      if (path === '/api/v3/statuses') {
        return { json: halCollection([{ id: 1, name: 'New', isClosed: false, isDefault: true }]) }
      }
      if (path === '/api/v3/work_packages') return { json: halCollection([wp(4)]) }
      if (path === '/api/v3/work_packages/4') return { json: wp(4) }
      if (path === '/api/v3/work_packages/4/activities') return { json: halCollection([]) }
      return undefined
    }))
    const context = appContext(openproject, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = openproject.presentation
    expect(presentation?.accent).toBe('#0770b8')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(openproject, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'projects.list': {},
      'statuses.list': {},
      'work-packages.list': {},
      'work-packages.read': { id: 4 },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(openproject, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of opResultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['work-packages.comment', 'work-packages.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = openproject.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of opDraftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'projects.list', value: 'id', label: 'name', parameter: 'projectId' })
    if (presentation.scope !== undefined) {
      const choices = await run(openproject, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ id: 1, name: 'Core' }])
      const listed = await run(openproject, 'work-packages.list', {}, context)
      expect(listed.data).toMatchObject([{ id: 4, projectId: 1 }])
    }
  })
})
