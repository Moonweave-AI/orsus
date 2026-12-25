import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { github } from '../src/apps/github.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'ghp_test_token'

const issue = (number: number, created = '2026-12-24T10:00:00Z', extra: object = {}): object => ({
  id: 2000 + number,
  number,
  title: `Issue ${number}`,
  body: 'Description text',
  state: 'open',
  html_url: `https://github.com/acme/web/issues/${number}`,
  user: { login: 'mia' },
  labels: [{ name: 'bug' }],
  assignees: [{ login: 'leo' }],
  comments: 1,
  created_at: created,
  updated_at: created,
  repository: { full_name: 'acme/web' },
  ...extra,
})

const pull = (number: number, created = '2026-12-24T10:00:00Z'): object => ({
  id: 3000 + number,
  number,
  title: `PR ${number}`,
  body: 'PR details',
  state: 'open',
  draft: false,
  merged: false,
  html_url: `https://github.com/acme/web/pull/${number}`,
  user: { login: 'mia' },
  labels: [{ name: 'enhancement' }],
  assignees: [],
  comments: 0,
  created_at: created,
  updated_at: created,
  head: { ref: 'feat-auth', sha: 'deadbeef' },
  base: { ref: 'main' },
})

const comment = {
  id: 77,
  body: 'Looks good',
  html_url: 'https://github.com/acme/web/issues/3#issuecomment-77',
  user: { login: 'leo' },
  created_at: '2026-12-24T11:00:00Z',
}

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { message: 'Bad credentials' } }
}

function signed(body: object, kind: string, secret = 'shared'): { headers: Record<string, string>; body: Buffer } {
  const bytes = Buffer.from(JSON.stringify(body))
  const digest = createHmac('sha256', secret).update(bytes).digest('hex')
  return { headers: { 'x-hub-signature-256': `sha256=${digest}`, 'x-github-event': kind }, body: bytes }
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

describe('GitHub', () => {
  it('has valid bilingual metadata, strict schemas, and previews', () => {
    expect(github.id).toBe('github')
    for (const op of github.operations) {
      expect(op.title.en.trim()).not.toBe('')
      expect(op.title.zh.trim()).not.toBe('')
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object', additionalProperties: false })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in with Bearer token and rejects 401', async () => {
    const server = await appServer(product(({ path }) => path === '/user'
      ? { headers: { 'x-github-api-version': '2022-11-28' }, json: { login: 'mia' } }
      : undefined))
    await expect(github.check(appContext(github, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'mia', version: '2022-11-28',
    })
    await expect(github.check(appContext(github, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out', status: 401,
    })
  })

  it('reads issues across two Link pages and reports more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => issue(index + 1))
    let baseUrl = ''
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/repos/acme/web/issues') return undefined
      const page = Number(query.get('page') ?? '1')
      const slice = all.slice((page - 1) * 50, page * 50)
      const headers = page === 1 ? { link: `<${baseUrl}/repos/acme/web/issues?state=open&per_page=50&page=2>; rel="next"` } : {}
      return { headers, json: slice }
    }))
    baseUrl = server.url
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })
    const result = await run(github, 'issues.list', { repository: 'acme/web' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received).toHaveLength(2)
  })

  it('executes every read operation and reports 404 for missing items', async () => {
    const server = await appServer(product(({ path, headers }) => {
      if (path === '/search/repositories') {
        return {
          json: {
            items: [{
              full_name: 'acme/web', description: 'Web app', private: false,
              html_url: 'https://github.com/acme/web', default_branch: 'main', open_issues_count: 5,
            }],
          },
        }
      }
      if (path === '/search/code') {
        return {
          json: {
            items: [{
              name: 'index.ts', path: 'src/index.ts', sha: '111aaa',
              html_url: 'https://github.com/acme/web/blob/main/src/index.ts', repository: { full_name: 'acme/web' },
            }],
          },
        }
      }
      if (path === '/repos/acme/web/issues/3') return { json: issue(3) }
      if (path === '/repos/acme/web/issues/3/comments') return { json: [comment] }
      if (path === '/repos/acme/web/pulls') return { json: [pull(4)] }
      if (path === '/repos/acme/web/pulls/4') {
        return headers['accept'] === 'application/vnd.github.diff' ? { body: 'diff --git a/a b/a' } : { json: pull(4) }
      }
      if (path === '/repos/acme/web/contents/docs/read me.md') {
        return {
          json: {
            path: 'docs/read me.md', type: 'file', size: 5, encoding: 'base64',
            content: `${Buffer.from('Hello').toString('base64')}\n`,
            html_url: 'https://github.com/acme/web/blob/main/docs/read%20me.md',
          },
        }
      }
      return undefined
    }))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(github, 'repositories.search', { query: 'org:acme web' }, context)).resolves.toMatchObject({
      more: false, data: [{ repository: 'acme/web', openIssues: 5 }],
    })
    await expect(run(github, 'code.search', { query: 'repo:acme/web createServer' }, context)).resolves.toMatchObject({
      more: false, data: [{ repository: 'acme/web', path: 'src/index.ts' }],
    })
    await expect(run(github, 'issues.read', { repository: 'acme/web', number: 3 }, context)).resolves.toMatchObject({
      url: 'https://github.com/acme/web/issues/3',
      data: { title: 'Issue 3', discussion: [{ author: 'leo', body: 'Looks good' }] },
    })
    await expect(run(github, 'pull-requests.list', { repository: 'acme/web' }, context)).resolves.toMatchObject({
      more: false, data: [{ number: 4, from: 'feat-auth', into: 'main' }],
    })
    await expect(run(github, 'pull-requests.read', { repository: 'acme/web', number: 4 }, context)).resolves.toMatchObject({
      data: { number: 4, patch: 'diff --git a/a b/a' },
    })
    await expect(run(github, 'files.read', { repository: 'acme/web', path: 'docs/read me.md' }, context)).resolves.toMatchObject({
      data: { path: 'docs/read me.md', text: 'Hello' },
    })
    await expect(run(github, 'issues.read', { repository: 'acme/web', number: 99 }, context)).rejects.toMatchObject({
      problem: 'not-found', status: 404,
    })
  })

  it('previews and sends every write operation accurately', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/repos/acme/web/issues') return { status: 201, json: issue(10) }
      if (method === 'POST' && path === '/repos/acme/web/issues/10/comments') return { status: 201, json: comment }
      if (method === 'PATCH' && path === '/repos/acme/web/issues/10') return { json: issue(10, '2026-12-24T10:00:00Z', { state: 'closed' }) }
      if (method === 'PUT' && path === '/repos/acme/web/pulls/4/merge') return { json: { sha: 'merged123', merged: true } }
      return undefined
    }))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })

    const created = await run(github, 'issues.create', {
      repository: 'acme/web', title: 'Crash on start', body: 'Repro steps', labels: ['bug'],
    }, context)
    expect(created.preview).toBe('Open an issue in acme/web\nTitle: Crash on start\nLabels: bug\n\nRepro steps')
    expect(created.url).toBe('https://github.com/acme/web/issues/10')

    const commented = await run(github, 'issues.comment', { repository: 'acme/web', number: 10, body: 'On it' }, context)
    expect(commented.preview).toBe('Comment on acme/web#10\n\nOn it')

    const closed = await run(github, 'issues.set-state', { repository: 'acme/web', number: 10, state: 'closed' }, context)
    expect(closed.preview).toBe('Close acme/web#10')
    expect(closed.data).toEqual({ number: 10, state: 'closed' })

    const merged = await run(github, 'pull-requests.merge', {
      repository: 'acme/web', number: 4, sha: 'deadbeef', method: 'squash', commitTitle: 'Ship it',
    }, context)
    expect(merged.preview).toBe('Merge acme/web#4 (squash) at deadbeef\nTitle: Ship it')
    expect(merged.data).toEqual({ number: 4, merged: true, sha: 'merged123' })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['POST', '/repos/acme/web/issues', '{"title":"Crash on start","body":"Repro steps","labels":["bug"]}'],
      ['POST', '/repos/acme/web/issues/10/comments', '{"body":"On it"}'],
      ['PATCH', '/repos/acme/web/issues/10', '{"state":"closed"}'],
      ['PUT', '/repos/acme/web/pulls/4/merge', '{"sha":"deadbeef","merge_method":"squash","commit_title":"Ship it"}'],
    ])
  })

  it('rejects unknown server answer format and invalid repository names', async () => {
    const server = await appServer(product(() => ({ json: [{ number: 'three' }] })))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(github, 'issues.list', { repository: 'acme/web' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(github, 'issues.list', { repository: '../admin' }, context)).rejects.toThrow()
  })

  it('polls only new issues and pull requests after the cursor', async () => {
    const server = await appServer(product(({ path }) => path === '/issues'
      ? { json: [issue(1, '2026-12-01T00:00:00Z'), issue(4, '2026-12-24T11:30:00Z'), issue(5, '2026-12-24T12:00:00Z', { pull_request: {} })] }
      : undefined))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await github.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await github.events?.poll?.(context, '2026-12-24T11:00:00.000Z')
    expect(next?.events.map(event => [event.id, event.trigger, event.subject, event.actor])).toEqual([
      ['issue.opened/acme/web#4', 'issue.opened', 'acme/web#4', 'mia'],
      ['pull-request.opened/acme/web#5', 'pull-request.opened', 'acme/web#5', 'mia'],
    ])
    expect(next?.cursor).toBe('2026-12-24T12:00:00.000Z')
  })

  it('verifies X-Hub-Signature-256 and produces ids matching poll', () => {
    const webhook = github.events?.webhook
    const delivery = signed({ action: 'opened', repository: { full_name: 'acme/web' }, issue: issue(4, '2026-12-24T11:30:00Z') }, 'issues')
    expect(webhook?.verify(delivery, 'shared')).toBe(true)
    expect(webhook?.verify(delivery, 'other')).toBe(false)
    expect(webhook?.verify({ headers: { 'x-github-event': 'issues' }, body: delivery.body }, 'shared')).toBe(false)
    expect(webhook?.read(delivery).map(event => event.id)).toEqual(['issue.opened/acme/web#4'])

    const added = webhook?.read(signed({ action: 'created', repository: { full_name: 'acme/web' }, issue: issue(4), comment }, 'issue_comment'))
    expect(added?.map(event => [event.id, event.data['text']])).toEqual([['comment.added/77', 'Looks good']])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and repository scope against real answers', async () => {
    const repoJson = {
      full_name: 'acme/web', description: 'Web app', private: false,
      html_url: 'https://github.com/acme/web', default_branch: 'main', open_issues_count: 5,
    }
    const server = await appServer(product(({ path, headers }) => {
      if (path === '/user/repos') return { json: [repoJson] }
      if (path === '/search/repositories') return { json: { items: [repoJson] } }
      if (path === '/search/code') {
        return {
          json: {
            items: [{
              name: 'index.ts', path: 'src/index.ts', sha: '111aaa',
              html_url: 'https://github.com/acme/web/blob/main/src/index.ts', repository: { full_name: 'acme/web' },
            }],
          },
        }
      }
      if (path === '/issues') return { json: [issue(3), issue(4, '2026-12-24T10:00:00Z', { pull_request: {} })] }
      if (path === '/repos/acme/web/issues') return { json: [issue(3)] }
      if (path === '/repos/acme/web/issues/3') return { json: issue(3) }
      if (path === '/repos/acme/web/issues/3/comments') return { json: [comment] }
      if (path === '/repos/acme/web/pulls') return { json: [pull(4)] }
      if (path === '/repos/acme/web/pulls/4') {
        return headers['accept'] === 'application/vnd.github.diff' ? { body: 'diff --git a/a b/a' } : { json: pull(4) }
      }
      if (path === '/repos/acme/web/contents/README.md') {
        return {
          json: {
            path: 'README.md', type: 'file', size: 5, encoding: 'base64',
            content: Buffer.from('Hello').toString('base64'),
            html_url: 'https://github.com/acme/web/blob/main/README.md',
          },
        }
      }
      return undefined
    }))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = github.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#181717')

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(github, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const readIds = github.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'repositories.search': {},
      'code.search': { query: 'repo:acme/web createServer' },
      'issues.list': { repository: 'acme/web' },
      'issues.read': { repository: 'acme/web', number: 3 },
      'pull-requests.list': { repository: 'acme/web' },
      'pull-requests.read': { repository: 'acme/web', number: 4 },
      'files.read': { repository: 'acme/web', path: 'README.md' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(github, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = github.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = github.operations.find(item => item.id === opId)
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
      const choices = await run(github, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe('acme/web')
    }
  })
})

describe('GitHub limited to chosen repositories', () => {
  it('keeps the pull requests of a named chosen repository, which state no repository themselves', async () => {
    const server = await appServer(() => ({ json: [pull(1)] }))
    const context = appContext(github, { baseUrl: server.url, values: { token: TOKEN } })
    const result = await runLimited(github, 'pull-requests.list', { repository: 'acme/web' }, context, ['acme/web'])
    expect(result.data).toHaveLength(1)
    expect(result.omitted).toBeUndefined()
    await expect(runLimited(github, 'pull-requests.list', { repository: 'acme/other' }, context, ['acme/web']))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  })
})
