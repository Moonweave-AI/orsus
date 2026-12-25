import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { forgejo } from '../src/apps/forgejo.ts'
import { gitea } from '../src/apps/gitea.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'token-for-tests'

const issue = (number: number, created = '2026-12-24T10:00:00Z', extra: object = {}): object => ({
  id: 1000 + number, number, title: `Issue ${number}`, body: 'Text', state: 'open', html_url: `http://git.local/acme/web/issues/${number}`,
  user: { login: 'mia' }, labels: [{ name: 'bug' }], assignees: null, comments: 1, created_at: created, updated_at: created,
  pull_request: null, repository: { full_name: 'acme/web' }, ...extra,
})

const comment = { id: 7, body: 'Looks good', html_url: 'http://git.local/acme/web/issues/3#c7', user: { login: 'leo' }, created_at: '2026-12-24T11:00:00Z' }

/** Answers like the product: every path needs the token. */
function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `token ${TOKEN}` ? routes(request) : { status: 401, json: { message: 'token is required' } }
}

const signed = (
  body: object, header: string, kindHeader: string, kind: string, secret = 'shared',
): { headers: Record<string, string>; body: Buffer } => {
  const bytes = Buffer.from(JSON.stringify(body))
  return { headers: { [header]: createHmac('sha256', secret).update(bytes).digest('hex'), [kindHeader]: kind }, body: bytes }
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

describe.each<[string, AppDefinition, string, string, string]>([
  ['Forgejo', forgejo, 'x-forgejo-signature', 'x-forgejo-event', '#fb923c'],
  ['Gitea', gitea, 'x-gitea-signature', 'x-gitea-event', '#609926'],
])('%s', (_name, app, signatureHeader, eventHeader, expectedAccent) => {
  it('checks the sign-in and names the account and the version', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v1/version') return { json: { version: '15.0.15' } }
      return path === '/api/v1/user' ? { json: { login: 'mia' } } : undefined
    }))
    await expect(app.check(appContext(app, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({ account: 'mia', version: '15.0.15' })
    await expect(app.check(appContext(app, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('reads issues across pages and says when there are more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => issue(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v1/repos/acme/web/issues') return undefined
      const page = Number(query.get('page'))
      return { json: all.slice((page - 1) * 50, page * 50) }
    }))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })
    const result = await run(app, 'issues.list', { repository: 'acme/web' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received.map(request => request.query.get('state'))).toEqual(['open', 'open'])
  })

  it('reads one issue with its discussion, a pull request with its patch, and a file', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/repos/acme/web/issues/3') return { json: issue(3) }
      if (path === '/api/v1/repos/acme/web/issues/3/comments') return { json: [comment] }
      if (path === '/api/v1/repos/acme/web/pulls/4') return { json: { ...issue(4), draft: false, merged: false, head: { ref: 'fix', sha: 'abc' }, base: { ref: 'main' } } }
      if (path === '/api/v1/repos/acme/web/pulls/4.diff') return { body: 'diff --git a/a b/a' }
      if (path === '/api/v1/repos/acme/web/contents/docs/read me.md') {
        return { json: { path: 'docs/read me.md', type: 'file', size: 5, encoding: 'base64', content: Buffer.from('Hello').toString('base64') } }
      }
      if (path === '/api/v1/repos/acme/web/contents/docs') {
        return { json: [{ path: 'docs/read me.md', type: 'file', size: 5, encoding: null, content: null }] }
      }
      if (path === '/api/v1/repos/search') {
        const needle = query.get('q') ?? ''
        const includeDesc = query.get('includeDesc') === 'true'
        const repo = {
          full_name: 'acme/web', description: 'Customer portal', private: false,
          html_url: 'http://git.local/acme/web', default_branch: 'main', open_issues_count: 2,
        }
        const matches = needle === '' || repo.full_name.includes(needle) || (includeDesc && repo.description.includes(needle))
        return { json: { ok: true, data: matches ? [repo] : [] } }
      }
      return undefined
    }))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(app, 'repositories.search', { query: 'portal' }, context)).resolves.toMatchObject({
      data: [{ repository: 'acme/web', description: 'Customer portal' }],
    })
    await expect(run(app, 'issues.read', { repository: 'acme/web', number: 3 }, context)).resolves.toMatchObject({
      url: 'http://git.local/acme/web/issues/3', data: { title: 'Issue 3', labels: ['bug'], discussion: [{ author: 'leo', body: 'Looks good' }] },
    })
    await expect(run(app, 'pull-requests.read', { repository: 'acme/web', number: 4 }, context)).resolves.toMatchObject({ data: { from: 'fix', into: 'main', patch: 'diff --git a/a b/a' } })
    await expect(run(app, 'files.read', { repository: 'acme/web', path: 'docs/read me.md' }, context)).resolves.toMatchObject({ data: { text: 'Hello' } })
    await expect(run(app, 'files.read', { repository: 'acme/web', path: 'docs' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    await expect(run(app, 'issues.read', { repository: 'acme/web', number: 9 }, context)).rejects.toMatchObject({ problem: 'not-found' })
  })

  it('shows the exact comment and merge preview and sends each once', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v1/repos/acme/web/issues/3/comments') return { status: 201, json: comment }
      if (method === 'POST' && path === '/api/v1/repos/acme/web/pulls/4/merge') return { status: 200, body: '' }
      return undefined
    }))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    const result = await run(app, 'issues.comment', { repository: 'acme/web', number: 3, body: 'Looks good' }, context)
    expect(result.preview).toBe('Comment on acme/web#3\n\nLooks good')
    expect(result.url).toBe('http://git.local/acme/web/issues/3#c7')
    const merged = await run(app, 'pull-requests.merge', { repository: 'acme/web', number: 4, sha: 'abc123', method: 'squash' }, context)
    expect(merged.preview).toBe('Merge acme/web#4 (squash) at abc123')
    expect(merged.data).toEqual({ number: 4, merged: true, method: 'squash', sha: 'abc123' })
    expect(server.received.map(request => [request.method, request.body.toString()])).toEqual([
      ['POST', '{"body":"Looks good"}'],
      ['POST', '{"Do":"squash","head_commit_id":"abc123"}'],
    ])
  })

  it('does not repeat a change that failed, and repeats a read the server slowed down', async () => {
    let reads = 0
    const server = await appServer(product(({ method }) => {
      if (method === 'POST') return { status: 503, json: {} }
      return ++reads === 1 ? { status: 429, headers: { 'retry-after': '1' }, json: {} } : { json: [] }
    }))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(app, 'issues.create', { repository: 'acme/web', title: 'New' }, context)).rejects.toMatchObject({ problem: 'server-error' })
    await expect(run(app, 'issues.list', { repository: 'acme/web' }, context)).resolves.toMatchObject({ data: [] })
    expect(server.received.map(request => request.method)).toEqual(['POST', 'GET', 'GET'])
  })

  it('reports an answer in an unknown format, and refuses a repository that is not owner/name', async () => {
    const server = await appServer(product(() => ({ json: [{ number: 'three' }] })))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(app, 'issues.list', { repository: 'acme/web' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(app, 'issues.list', { repository: '../admin' }, context)).rejects.toThrow()
  })

  it('finds new issues and pull requests after the cursor', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v1/repos/issues/search'
      ? { json: [issue(5, '2026-12-24T12:00:00Z', { pull_request: { merged: false } }), issue(4, '2026-12-24T11:30:00Z'), issue(1, '2026-12-01T00:00:00Z')] }
      : undefined))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await app.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await app.events?.poll?.(context, '2026-12-24T11:00:00.000Z')
    expect(next?.events.map(event => [event.trigger, event.subject, event.actor])).toEqual([['issue.opened', 'acme/web#4', 'mia'], ['pull-request.opened', 'acme/web#5', 'mia']])
    expect(next?.cursor).toBe('2026-12-24T12:00:00.000Z')
  })

  it('accepts a signed delivery and refuses a forged one; both ways name a change alike', () => {
    const body = { action: 'opened', repository: { full_name: 'acme/web' }, issue: issue(4, '2026-12-24T11:30:00Z') }
    const delivery = signed(body, signatureHeader, eventHeader, 'issues')
    const webhook = app.events?.webhook
    expect(webhook?.verify(delivery, 'shared')).toBe(true)
    expect(webhook?.verify(delivery, 'other')).toBe(false)
    expect(webhook?.verify({ ...delivery, headers: { [eventHeader]: 'issues' } }, 'shared')).toBe(false)
    expect(webhook?.read(delivery).map(event => event.id)).toEqual(['issue.opened/acme/web#4'])
    const added = webhook?.read(signed({ action: 'created', repository: { full_name: 'acme/web' }, issue: issue(4), comment }, signatureHeader, eventHeader, 'issue_comment'))
    expect(added?.map(event => [event.id, event.data['text']])).toEqual([['comment.added/7', 'Looks good']])
    expect(webhook?.read(signed({ action: 'deleted', repository: { full_name: 'acme/web' } }, signatureHeader, eventHeader, 'release'))).toEqual([])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and repository scope against real answers', async () => {
    const pull = { ...issue(4), draft: false, merged: false, head: { ref: 'fix', sha: 'abc' }, base: { ref: 'main' } }
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/repos/search') {
        return {
          json: {
            data: [{
              full_name: 'acme/web', description: 'Web app', private: false,
              html_url: 'http://git.local/acme/web', default_branch: 'main', open_issues_count: 2,
            }],
          },
        }
      }
      if (path === '/api/v1/repos/issues/search') {
        return {
          json: query.get('type') === 'pulls'
            ? [issue(4, '2026-12-24T10:00:00Z', { pull_request: { merged: false } })]
            : [issue(3)],
        }
      }
      if (path === '/api/v1/repos/acme/web/issues') return { json: [issue(3)] }
      if (path === '/api/v1/repos/acme/web/issues/3') return { json: issue(3) }
      if (path === '/api/v1/repos/acme/web/issues/3/comments') return { json: [comment] }
      if (path === '/api/v1/repos/acme/web/pulls') return { json: [pull] }
      if (path === '/api/v1/repos/acme/web/pulls/4') return { json: pull }
      if (path === '/api/v1/repos/acme/web/pulls/4.diff') return { body: 'diff --git a/a b/a' }
      if (path === '/api/v1/repos/acme/web/contents/README.md') {
        return { json: { path: 'README.md', type: 'file', size: 5, encoding: 'base64', content: Buffer.from('Hello').toString('base64') } }
      }
      return undefined
    }))
    const context = appContext(app, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = app.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe(expectedAccent)

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(app, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const readIds = app.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'repositories.search': {},
      'issues.search': { type: 'pulls' },
      'issues.list': { repository: 'acme/web' },
      'issues.read': { repository: 'acme/web', number: 3 },
      'pull-requests.list': { repository: 'acme/web' },
      'pull-requests.read': { repository: 'acme/web', number: 4 },
      'files.read': { repository: 'acme/web', path: 'README.md' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(app, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = app.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = app.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    const { scope } = presentation
    expect(scope).toMatchObject({ operation: 'repositories.search', value: 'repository', parameter: 'repository' })
    if (scope !== undefined) {
      const choices = await run(app, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe('acme/web')
    }
  })
})
