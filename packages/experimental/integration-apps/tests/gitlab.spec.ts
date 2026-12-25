import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { gitlab } from '../src/apps/gitlab.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'glpat-test-token'

const issue = (iid: number, created = '2026-12-24T10:00:00Z', extra: object = {}): object => ({
  iid,
  title: `Issue ${iid}`,
  description: 'Details',
  state: 'opened',
  web_url: `https://gitlab.local/acme/web/-/issues/${iid}`,
  author: { username: 'mia' },
  labels: ['bug'],
  assignees: [{ username: 'leo' }],
  user_notes_count: 1,
  created_at: created,
  updated_at: created,
  references: { full: `acme/web#${iid}` },
  ...extra,
})

const mergeRequest = (iid: number, created = '2026-12-24T10:00:00Z', extra: object = {}): object => ({
  iid,
  title: `MR ${iid}`,
  description: 'Change description',
  state: 'opened',
  draft: false,
  source_branch: 'fix-login',
  target_branch: 'main',
  sha: 'abc123',
  web_url: `https://gitlab.local/acme/web/-/merge_requests/${iid}`,
  author: { username: 'mia' },
  labels: ['review'],
  assignees: [],
  user_notes_count: 0,
  created_at: created,
  updated_at: created,
  references: { full: `acme/web!${iid}` },
  ...extra,
})

const note = { id: 19, body: 'Looks good', author: { username: 'leo' }, created_at: '2026-12-24T11:00:00Z', system: false }

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['private-token'] === TOKEN ? routes(request) : { status: 401, json: { message: '401 Unauthorized' } }
}

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function draftFields(draft: DraftView): readonly string[] {
  switch (draft.kind) {
    case 'message': return [...draft.to, draft.text]
    case 'mail': return [draft.to, draft.subject, draft.text]
    case 'entry': return [draft.title, ...present(draft.place), ...present(draft.text), ...(draft.details ?? [])]
    case 'event': return [draft.title, draft.start, ...present(draft.end), ...present(draft.place)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

describe('GitLab', () => {
  it('has valid bilingual metadata, strict schemas, and previews', () => {
    expect(gitlab.id).toBe('gitlab')
    for (const op of gitlab.operations) {
      expect(op.title.en.trim()).not.toBe('')
      expect(op.title.zh.trim()).not.toBe('')
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object', additionalProperties: false })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in with PRIVATE-TOKEN and rejects 401', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v4/version') return { json: { version: '18.6.0' } }
      return path === '/api/v4/user' ? { json: { username: 'mia' } } : undefined
    }))
    await expect(gitlab.check(appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({ account: 'mia', version: '18.6.0' })
    await expect(gitlab.check(appContext(gitlab, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out', status: 401,
    })
  })

  it('lists issues across two pages and reports more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => issue(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v4/projects/acme/web/issues') return undefined
      const page = Number(query.get('page'))
      return { json: all.slice((page - 1) * 50, page * 50) }
    }))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })
    const result = await run(gitlab, 'issues.list', { project: 'acme/web' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received.map(request => request.query.get('page'))).toEqual(['1', '2'])
  })

  it('executes every read operation and reports 404 for missing items', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v4/projects') {
        return {
          json: [{
            path_with_namespace: 'acme/web', description: 'Web app', visibility: 'private',
            default_branch: 'main', open_issues_count: 3, web_url: 'https://gitlab.local/acme/web',
          }],
        }
      }
      if (path === '/api/v4/projects/acme/web/issues/3') return { json: issue(3) }
      if (path === '/api/v4/projects/acme/web/issues/3/notes') {
        return { json: [note, { id: 20, body: 'changed label', author: { username: 'mia' }, created_at: '2026-12-24T11:01:00Z', system: true }] }
      }
      if (path === '/api/v4/projects/acme/web/merge_requests') return { json: [mergeRequest(4)] }
      if (path === '/api/v4/projects/acme/web/merge_requests/4') return { json: mergeRequest(4) }
      if (path === '/api/v4/projects/acme/web/merge_requests/4/diffs') {
        return { json: [{ old_path: 'a.ts', new_path: 'a.ts', diff: '@@ -1 +1 @@\n-old\n+new' }] }
      }
      if (path === '/api/v4/projects/acme/web/repository/files/docs/read me.md' && query.get('ref') === 'main') {
        return { json: { file_path: 'docs/read me.md', size: 5, encoding: 'base64', content: Buffer.from('Hello').toString('base64') } }
      }
      return undefined
    }))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(gitlab, 'projects.search', { query: 'web' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ project: 'acme/web', visibility: 'private', openIssues: 3 }],
    })
    await expect(run(gitlab, 'issues.read', { project: 'acme/web', iid: 3 }, context)).resolves.toMatchObject({
      url: 'https://gitlab.local/acme/web/-/issues/3',
      data: { iid: 3, title: 'Issue 3', discussion: [{ author: 'leo', body: 'Looks good' }] },
    })
    await expect(run(gitlab, 'merge-requests.list', { project: 'acme/web' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ iid: 4, from: 'fix-login', into: 'main' }],
    })
    await expect(run(gitlab, 'merge-requests.read', { project: 'acme/web', iid: 4 }, context)).resolves.toMatchObject({
      data: { iid: 4, patch: '--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old\n+new' },
    })
    await expect(run(gitlab, 'files.read', { project: 'acme/web', path: 'docs/read me.md', ref: 'main' }, context)).resolves.toMatchObject({
      data: { path: 'docs/read me.md', size: 5, text: 'Hello' },
    })
    await expect(run(gitlab, 'issues.read', { project: 'acme/web', iid: 99 }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('previews and sends every write operation accurately', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v4/projects/acme/web/issues') return { status: 201, json: issue(12) }
      if (method === 'POST' && path === '/api/v4/projects/acme/web/issues/12/notes') return { status: 201, json: note }
      if (method === 'PUT' && path === '/api/v4/projects/acme/web/issues/12') return { json: issue(12, '2026-12-24T10:00:00Z', { state: 'closed' }) }
      if (method === 'POST' && path === '/api/v4/projects/acme/web/merge_requests/4/notes') return { status: 201, json: note }
      if (method === 'PUT' && path === '/api/v4/projects/acme/web/merge_requests/4/merge') {
        return { json: { ...mergeRequest(4, '2026-12-24T10:00:00Z', { state: 'merged' }), squash_commit_sha: 'sq999' } }
      }
      return undefined
    }))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } })

    const created = await run(gitlab, 'issues.create', {
      project: 'acme/web', title: 'Fix crash', description: 'Stack trace here', labels: ['bug', 'p1'],
    }, context)
    expect(created.preview).toBe('Open an issue in acme/web\nTitle: Fix crash\nLabels: bug, p1\n\nStack trace here')
    expect(created.url).toBe('https://gitlab.local/acme/web/-/issues/12')

    const commented = await run(gitlab, 'issues.comment', { project: 'acme/web', iid: 12, body: 'Investigating' }, context)
    expect(commented.preview).toBe('Comment on acme/web#12\n\nInvestigating')

    const closed = await run(gitlab, 'issues.set-state', { project: 'acme/web', iid: 12, state: 'closed' }, context)
    expect(closed.preview).toBe('Close acme/web#12')
    expect(closed.data).toEqual({ iid: 12, state: 'closed' })

    const mrCommented = await run(gitlab, 'merge-requests.comment', { project: 'acme/web', iid: 4, body: 'Approved' }, context)
    expect(mrCommented.preview).toBe('Comment on acme/web!4\n\nApproved')

    const mrMerged = await run(gitlab, 'merge-requests.merge', {
      project: 'acme/web', iid: 4, sha: 'abc123', squash: true, message: 'Merge MR 4',
    }, context)
    expect(mrMerged.preview).toBe('Merge acme/web!4 (squash) at abc123\n\nMerge MR 4')
    expect(mrMerged.data).toEqual({ iid: 4, state: 'merged', sha: 'sq999' })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['POST', '/api/v4/projects/acme/web/issues', '{"title":"Fix crash","description":"Stack trace here","labels":"bug,p1"}'],
      ['POST', '/api/v4/projects/acme/web/issues/12/notes', '{"body":"Investigating"}'],
      ['PUT', '/api/v4/projects/acme/web/issues/12', '{"state_event":"close"}'],
      ['POST', '/api/v4/projects/acme/web/merge_requests/4/notes', '{"body":"Approved"}'],
      ['PUT', '/api/v4/projects/acme/web/merge_requests/4/merge', '{"sha":"abc123","squash":true,"squash_commit_message":"Merge MR 4"}'],
    ])
  })

  it('rejects unknown server answer format and invalid project paths', async () => {
    const server = await appServer(product(() => ({ json: [{ iid: 'not-a-number' }] })))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(gitlab, 'issues.list', { project: 'acme/web' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(gitlab, 'issues.list', { project: '../admin' }, context)).rejects.toThrow()
  })

  it('polls every member project for items of all authors, without repeating or losing one', async () => {
    const paths = Array.from({ length: 22 }, (_, index) => `acme/p${index}`)
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v4/projects' && query.get('membership') === 'true') {
        return { json: paths.map(item => ({ path_with_namespace: item, last_activity_at: '2026-12-24T12:00:00Z' })) }
      }
      if (query.get('scope') !== 'all') return undefined
      const after = Date.parse(query.get('created_after') ?? '')
      // Each entry is one row and the time it was created.
      const listed: readonly (readonly [object, string])[] = path === '/api/v4/projects/acme/p0/issues'
        ? ['2026-12-01T00:00:00Z', '2026-12-24T11:30:00Z'].map((at, index) => [issue(index === 0 ? 1 : 4, at), at] as const)
        : path === '/api/v4/projects/acme/p21/merge_requests' ? [[mergeRequest(5, '2026-12-24T11:15:00Z'), '2026-12-24T11:15:00Z']] : []
      if (path === '/api/v4/projects/acme/p1/issues') return { status: 403, json: { message: '403 Forbidden' } }
      return { json: listed.filter(([, at]) => Date.parse(at) >= after).map(([row]) => row) }
    }))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await gitlab.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const second = await gitlab.events?.poll?.(context, '2026-12-24T11:00:00.000Z')
    expect(second?.events.map(event => event.id)).toEqual(['issue.opened/acme/p0#4'])
    expect(server.received.length).toBeLessThanOrEqual(1 + 2 * 20)
    const third = await gitlab.events?.poll?.(context, second?.cursor)
    expect(third?.events.map(event => [event.id, event.actor])).toEqual([['merge-request.opened/acme/p21!5', 'mia']])
    const fourth = await gitlab.events?.poll?.(context, third?.cursor)
    expect(fourth?.events).toEqual([])
  })

  it('verifies X-Gitlab-Token and maps webhook deliveries with matching ids', () => {
    const webhook = gitlab.events?.webhook
    const issueDelivery = {
      headers: { 'x-gitlab-token': 'shared-secret', 'x-gitlab-event': 'Issue Hook' },
      body: Buffer.from(JSON.stringify({
        object_kind: 'issue',
        user: { username: 'mia' },
        project: { path_with_namespace: 'acme/web' },
        object_attributes: {
          iid: 4, title: 'Issue 4', url: 'https://gitlab.local/acme/web/-/issues/4',
          created_at: '2026-12-24 11:30:00 UTC', action: 'open',
        },
      })),
    }
    expect(webhook?.verify(issueDelivery, 'shared-secret')).toBe(true)
    expect(webhook?.verify(issueDelivery, 'wrong-secret')).toBe(false)
    expect(webhook?.verify({ headers: {}, body: issueDelivery.body }, 'shared-secret')).toBe(false)
    expect(webhook?.read(issueDelivery).map(event => [event.id, event.actor])).toEqual([['issue.opened/acme/web#4', 'mia']])

    const noteDelivery = {
      headers: { 'x-gitlab-token': 'shared-secret', 'x-gitlab-event': 'Note Hook' },
      body: Buffer.from(JSON.stringify({
        object_kind: 'note',
        user: { username: 'leo' },
        project: { path_with_namespace: 'acme/web' },
        object_attributes: {
          id: 19, note: 'Looks good', noteable_type: 'Issue',
          url: 'https://gitlab.local/acme/web/-/issues/4#note_19', created_at: '2026-12-24T11:45:00Z',
        },
        issue: { iid: 4, title: 'Issue 4' },
      })),
    }
    expect(webhook?.read(noteDelivery).map(event => [event.id, event.data['text']])).toEqual([['comment.added/19', 'Looks good']])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and project scope against real answers', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v4/projects') {
        return {
          json: [{
            path_with_namespace: 'acme/web', description: 'Web app', visibility: 'private',
            default_branch: 'main', open_issues_count: 3, web_url: 'https://gitlab.local/acme/web',
          }],
        }
      }
      if (path === '/api/v4/issues' && query.get('scope') === 'assigned_to_me') return { json: [issue(3)] }
      if (path === '/api/v4/merge_requests' && query.get('scope') === 'all') return { json: [mergeRequest(4)] }
      if (path === '/api/v4/projects/acme/web/issues') return { json: [issue(3)] }
      if (path === '/api/v4/projects/acme/web/issues/3') return { json: issue(3) }
      if (path === '/api/v4/projects/acme/web/issues/3/notes') return { json: [note] }
      if (path === '/api/v4/projects/acme/web/merge_requests') return { json: [mergeRequest(4)] }
      if (path === '/api/v4/projects/acme/web/merge_requests/4') return { json: mergeRequest(4) }
      if (path === '/api/v4/projects/acme/web/merge_requests/4/diffs') {
        return { json: [{ old_path: 'a.ts', new_path: 'a.ts', diff: '@@ -1 +1 @@\n-old\n+new' }] }
      }
      if (path === '/api/v4/projects/acme/web/repository/files/README.md') {
        return { json: { file_path: 'README.md', size: 5, encoding: 'base64', content: Buffer.from('Hello').toString('base64') } }
      }
      return undefined
    }))
    const context = appContext(gitlab, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = gitlab.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#fc6d26')

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(gitlab, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const readIds = gitlab.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'projects.search': {},
      'issues.list': { project: 'acme/web' },
      'issues.read': { project: 'acme/web', iid: 3 },
      'merge-requests.list': { project: 'acme/web' },
      'merge-requests.read': { project: 'acme/web', iid: 4 },
      'files.read': { project: 'acme/web', path: 'README.md' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(gitlab, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = gitlab.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = gitlab.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    const { scope } = presentation
    expect(scope).toMatchObject({ operation: 'projects.search', value: 'project', parameter: 'project' })
    if (scope !== undefined) {
      const choices = await run(gitlab, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe('acme/web')
    }
  })
})
