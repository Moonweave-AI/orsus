import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { nextcloud } from '../src/apps/nextcloud.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const AUTH_VALUES = { user: 'alice', password: 'nc-app-password' }
const BASIC_HEADER = `Basic ${Buffer.from('alice:nc-app-password').toString('base64')}`

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === BASIC_HEADER
    ? routes(request)
    : { status: 401, json: { ocs: { meta: { status: 'failure', statuscode: 997, message: 'Unauthorized' }, data: [] } } }
}

function multistatus(entries: readonly string[]): string {
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`
}

function davFolder(href: string): string {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:getlastmodified>Thu, 24 Dec 2026 09:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

function davFile(href: string, size: number): string {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:getlastmodified>Thu, 24 Dec 2026 10:00:00 GMT</d:getlastmodified><d:getetag>"nc-${size}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

const activityItem = (id: number, subject = `Changed file ${id}`): object => ({
  activity_id: id,
  app: 'files',
  type: 'file_changed',
  user: 'bob',
  subject,
  message: '',
  object_type: 'files',
  object_id: id,
  object_name: `/Documents/file-${id}.md`,
  link: `http://cloud.local/index.php/f/${id}`,
  datetime: '2026-12-24T12:00:00+00:00',
})

describe('Nextcloud', () => {
  it('exposes valid JSON schemas for every operation', () => {
    for (const op of nextcloud.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks sign-in via OCS user and capabilities, and refuses 401', async () => {
    const server = await appServer(product(({ path, headers }) => {
      if (headers['ocs-apirequest'] !== 'true') return { status: 400 }
      if (path === '/ocs/v1.php/cloud/user') return { json: { ocs: { data: { id: 'alice' } } } }
      if (path === '/ocs/v1.php/cloud/capabilities') return { json: { ocs: { data: { version: { string: '35.0.1' } } } } }
      return undefined
    }))
    await expect(nextcloud.check(appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({
      account: 'alice',
      version: '35.0.1',
    })
    await expect(nextcloud.check(appContext(nextcloud, { baseUrl: server.url, values: { user: 'alice', password: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('lists activity across two Link-header pages and reports more', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/ocs/v2.php/apps/activity/api/v2/activity') return undefined
      if (query.get('since') === '100') {
        return { json: { ocs: { data: [activityItem(99), activityItem(98), activityItem(97)] } } }
      }
      return {
        headers: { link: '</ocs/v2.php/apps/activity/api/v2/activity?since=100&limit=50>; rel="next"' },
        json: { ocs: { data: [activityItem(102), activityItem(101), activityItem(100)] } },
      }
    }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 5 })
    const result = await run(nextcloud, 'activity.list', {}, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(5)
    expect(server.received.map(req => req.query.get('since'))).toEqual([null, '100'])
  })

  it('runs every read operation under /remote.php/dav/files/{user}/ and OCS shares, and reports 404', async () => {
    const server = await appServer(product(({ method, path, headers }) => {
      if (method === 'PROPFIND' && path === '/remote.php/dav/files/alice/Docs' && headers['depth'] === '1') {
        return {
          status: 207,
          body: multistatus([
            davFolder('/remote.php/dav/files/alice/Docs/'),
            davFile('/remote.php/dav/files/alice/Docs/plan.txt', 12),
          ]),
        }
      }
      if (method === 'PROPFIND' && path === '/remote.php/dav/files/alice/Docs/plan.txt' && headers['depth'] === '0') {
        return { status: 207, body: multistatus([davFile('/remote.php/dav/files/alice/Docs/plan.txt', 12)]) }
      }
      if (method === 'GET' && path === '/remote.php/dav/files/alice/Docs/plan.txt') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'Launch steps' }
      }
      if (method === 'GET' && path === '/ocs/v2.php/apps/files_sharing/api/v1/shares' && headers['ocs-apirequest'] === 'true') {
        return {
          json: {
            ocs: {
              data: [{
                id: 14,
                share_type: 3,
                path: '/Docs/plan.txt',
                url: 'https://cloud.example.com/s/abc',
                permissions: 1,
                stime: 1766570400,
              }],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(nextcloud, 'files.list', { path: 'Docs' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ path: 'Docs/plan.txt', name: 'plan.txt', kind: 'file', size: 12 }],
    })
    await expect(run(nextcloud, 'files.info', { path: 'Docs/plan.txt' }, context)).resolves.toMatchObject({
      data: { path: 'Docs/plan.txt', size: 12 },
    })
    await expect(run(nextcloud, 'files.read', { path: 'Docs/plan.txt' }, context)).resolves.toMatchObject({
      data: { path: 'Docs/plan.txt', text: 'Launch steps' },
    })
    await expect(run(nextcloud, 'shares.list', { path: '/Docs/plan.txt' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: '14', path: '/Docs/plan.txt', url: 'https://cloud.example.com/s/abc' }],
    })
    await expect(run(nextcloud, 'files.read', { path: 'Docs/missing.txt' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('writes, creates folders, moves, and deletes under /remote.php/dav/files/{user}/ with exact previews', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'PUT' && path === '/remote.php/dav/files/alice/Notes/a.md') return { status: 201, headers: { etag: '"nc-1"' } }
      if (method === 'MKCOL' && path === '/remote.php/dav/files/alice/Archive') return { status: 201 }
      if (method === 'MOVE' && path === '/remote.php/dav/files/alice/Notes/a.md') return { status: 201 }
      if (method === 'DELETE' && path === '/remote.php/dav/files/alice/Archive/a.md') return { status: 204 }
      return undefined
    }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES })

    const written = await run(nextcloud, 'files.write', { path: 'Notes/a.md', content: 'Body text' }, context)
    expect(written.preview).toBe('Write file Notes/a.md (text/plain; charset=utf-8)\n\nBody text')

    const folder = await run(nextcloud, 'folders.create', { path: 'Archive' }, context)
    expect(folder.preview).toBe('Create folder Archive')

    const moved = await run(nextcloud, 'files.move', { from: 'Notes/a.md', to: 'Archive/a.md' }, context)
    expect(moved.preview).toBe('Move Notes/a.md to Archive/a.md')

    const deleted = await run(nextcloud, 'files.delete', { path: 'Archive/a.md' }, context)
    expect(deleted.preview).toBe('Delete Archive/a.md')

    expect(server.received.map(req => [req.method, req.path, req.headers['destination'] ?? null, req.headers['overwrite'] ?? null, req.body.toString()])).toEqual([
      ['PUT', '/remote.php/dav/files/alice/Notes/a.md', null, null, 'Body text'],
      ['MKCOL', '/remote.php/dav/files/alice/Archive', null, null, ''],
      ['MOVE', '/remote.php/dav/files/alice/Notes/a.md', `${server.url}/remote.php/dav/files/alice/Archive/a.md`, 'F', ''],
      ['DELETE', '/remote.php/dav/files/alice/Archive/a.md', null, null, ''],
    ])
  })

  it('rejects unknown response formats with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(() => ({ json: { unexpected: true } })))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(nextcloud, 'shares.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls Activity API v2: first call returns empty with cursor, next returns only new items', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/ocs/v2.php/apps/activity/api/v2/activity') return undefined
      if (!query.has('since')) return { json: { ocs: { data: [activityItem(50)] } } }
      if (query.get('since') === '50' && query.get('sort') === 'asc') {
        return { json: { ocs: { data: [activityItem(50), activityItem(51, 'Created report.md'), activityItem(52, 'Shared report.md')] } } }
      }
      return { status: 304 }
    }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES })
    const first = await nextcloud.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '50' })
    const second = await nextcloud.events?.poll?.(context, first?.cursor)
    expect(second?.cursor).toBe('52')
    expect(second?.events.map(ev => [ev.id, ev.trigger, ev.title, ev.actor])).toEqual([
      ['activity/51', 'activity.recorded', 'Created report.md', 'bob'],
      ['activity/52', 'activity.recorded', 'Shared report.md', 'bob'],
    ])
    const third = await nextcloud.events?.poll?.(context, second?.cursor)
    expect(third).toEqual({ events: [], cursor: '52' })
  })

  it('matches presentation views, result fields, drafts, and folder scope against Nextcloud answers', async () => {
    const server = await appServer(product(({ method, path, headers }) => {
      if (method === 'PROPFIND' && path === '/remote.php/dav/files/alice/' && headers['depth'] === '1') {
        return {
          status: 207,
          body: multistatus([
            davFolder('/remote.php/dav/files/alice/'),
            davFile('/remote.php/dav/files/alice/welcome.txt', 18),
            davFolder('/remote.php/dav/files/alice/Docs/'),
          ]),
        }
      }
      if (method === 'PROPFIND' && path === '/remote.php/dav/files/alice/Docs/plan.txt' && headers['depth'] === '0') {
        return { status: 207, body: multistatus([davFile('/remote.php/dav/files/alice/Docs/plan.txt', 12)]) }
      }
      if (method === 'GET' && path === '/remote.php/dav/files/alice/Docs/plan.txt') {
        return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'Launch steps' }
      }
      if (method === 'GET' && path === '/ocs/v2.php/apps/activity/api/v2/activity' && headers['ocs-apirequest'] === 'true') {
        return { json: { ocs: { data: [activityItem(60)] } } }
      }
      if (method === 'GET' && path === '/ocs/v2.php/apps/files_sharing/api/v1/shares' && headers['ocs-apirequest'] === 'true') {
        return {
          json: {
            ocs: {
              data: [{ id: 14, share_type: 3, path: '/Docs/plan.txt', url: 'https://cloud.example.com/s/abc', stime: 1766570400 }],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: AUTH_VALUES })
    const presentation = nextcloud.presentation
    expect(presentation?.accent).toBe('#0082c9')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(nextcloud, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const fieldsOf = (view: ResultView): readonly string[] => {
      if (view.kind === 'files') {
        return [
          view.name,
          ...(view.folder === undefined ? [] : [view.folder]),
          ...(view.size === undefined ? [] : [view.size]),
          ...(view.at === undefined ? [] : [view.at]),
        ]
      }
      if (view.kind === 'items') {
        return [
          view.title,
          ...(view.details ?? []),
          ...(view.person === undefined ? [] : [view.person]),
          ...(view.at === undefined ? [] : [view.at]),
          ...(view.url === undefined ? [] : [view.url]),
        ]
      }
      if (view.kind === 'table') return (view.columns ?? []).map(col => col.field)
      if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
      return []
    }
    const sampleInputs: Readonly<Record<string, unknown>> = {
      'folders.list': {},
      'files.list': {},
      'files.info': { folder: 'Docs', path: 'plan.txt' },
      'files.read': { folder: 'Docs', path: 'plan.txt' },
      'activity.list': {},
      'shares.list': { folder: 'Docs' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(nextcloud, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of fieldsOf(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    const draftOf = (draft: DraftView): readonly string[] => (
      draft.kind === 'entry'
        ? [draft.title, draft.place, draft.text, ...(draft.details ?? [])].filter(field => field !== undefined)
        : []
    )
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['files.write', 'folders.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = nextcloud.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftOf(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'folders.list', value: 'path', label: 'name', parameter: 'folder' })
    if (presentation.scope !== undefined) {
      const choices = await run(nextcloud, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ path: 'Docs', name: 'Docs', kind: 'folder' }])
    }
  })
})

describe('Nextcloud limited to chosen folders', () => {
  it('keeps the shares of a named nested folder and does not take another app object name for a folder', async () => {
    const activity = (id: number, type: string) => ({
      activity_id: id, app: 'x', type: 'x', subject: 's', object_type: type, object_name: 'Projects', datetime: '2026-12-24T10:00:00Z',
    })
    const server = await appServer(({ path }) => (path.endsWith('/shares')
      ? { json: { ocs: { data: [{ id: 1, share_type: 3, path: '/Projects/sub/a.txt' }, { id: 2, share_type: 3, path: '/Secret/b.txt' }] } } }
      : { json: { ocs: { data: [activity(1, 'files'), activity(2, 'calendar')] } } }))
    const context = appContext(nextcloud, { baseUrl: server.url, values: { user: 'alice', password: 'p' } })
    const shares = await runLimited(nextcloud, 'shares.list', { folder: 'Projects/sub' }, context, ['Projects/sub'])
    expect(shares.data).toMatchObject([{ path: '/Projects/sub/a.txt' }])
    const activities = await runLimited(nextcloud, 'activity.list', {}, context, ['Projects'])
    expect(activities.data).toMatchObject([{ id: 1 }])
    expect(activities.omitted).toBe(1)
  })
})
