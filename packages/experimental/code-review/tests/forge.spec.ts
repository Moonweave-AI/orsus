import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brandString } from '@moonweaveai/orsus-brand'
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, AppId, ConnectionId, ConnectionView, IntegrationsService } from '@moonweaveai/orsus-experimental-integrations/types'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { forgeProvider } from '../src/forge.ts'
import type { ReviewSource } from '../src/types.ts'

/** A local server that answers like the products for the paths a test names. */
const routes = new Map<string, unknown>()
const seen: { method: string; path: string; body: unknown }[] = []
let server: Server
let baseUrl: string
const signal = new AbortController().signal
const parsed = (text: string): unknown => text === '' ? undefined : JSON.parse(text)

beforeAll(async () => {
  server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk) => { text += String(chunk) })
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://x')
      const method = request.method ?? 'GET'
      seen.push({ method, path: `${url.pathname}${url.search}`, body: parsed(text) })
      const answer = routes.get(`${method} ${url.pathname}`)
      if (answer === undefined) response.writeHead(404).end()
      else if (typeof answer === 'number') response.writeHead(answer).end()
      else if (typeof answer === 'string') response.writeHead(200, { 'content-type': 'text/plain' }).end(answer)
      else response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => { server.close() })

const opened: unknown[] = []

function source(app: string, use: { sessionId?: string; scope?: readonly string[] } = {}): ReviewSource {
  const connection: Partial<ConnectionView> = {
    id: brandString<ConnectionId>('c1'), app: brandString<AppId>(app), label: 'git.example', account: 'ada', baseUrl, status: 'ready', rules: {},
    ...use.scope === undefined ? {} : { scope: use.scope },
  }
  const context: Partial<AppContext> = {
    connection: connection as ConnectionView,
    signal,
    http: createAppHttp({
      baseUrl, signal, timeoutMs: 5_000, maxBytes: 1_000_000, maxRetries: 0, maxWaitMs: 0, sleep: () => Promise.resolve(),
      values: () => Promise.resolve({}),
      method: { id: 'none', label: { en: '', zh: '' }, kind: 'none', fields: [], authorize: request => request },
    }),
  }
  const integrations: Pick<IntegrationsService, 'connections' | 'open'> = {
    connections: () => [connection as ConnectionView],
    open: (_actor, _id, _signal, limits) => {
      opened.push(limits)
      return Promise.resolve(context as AppContext)
    },
  }
  const found = forgeProvider(integrations as IntegrationsService, { maxDiffLines: 100, maxFiles: 10, teamRepositories: 5 })
    .sources({ kind: 'human', id: 'ada', spaceId: 's', ...use.sessionId === undefined ? {} : { sessionId: use.sessionId } })[0]
  if (found === undefined) throw new Error('no source')
  return found
}

const DIFF = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n'
const person = (login: string) => ({ login })
const at = '2026-12-01T10:00:00Z'
const key = { provider: 'c1', repository: 'o/r', number: '4' }

describe.each(['forgejo', 'gitea'])('%s', (app) => {
  const pull = {
    number: 4, title: 'Fix', body: 'Closes #2', state: 'open', html_url: 'u', user: person('ren'), requested_reviewers: [person('ada')],
    head: { ref: 'fix', sha: 'h1' }, base: { ref: 'main' }, updated_at: at, mergeable: true, labels: [],
  }
  beforeAll(() => {
    routes.clear()
    const found = { number: 4, title: 'Fix', state: 'open', html_url: 'u', user: person('ren'), updated_at: at, repository: { full_name: 'o/r' }, pull_request: {} }
    routes.set('GET /api/v1/repos/issues/search', [found])
    routes.set('GET /api/v1/repos/o/r/pulls/4', pull)
    routes.set('GET /api/v1/repos/o/r', { permissions: { push: true }, allow_merge_commits: true, allow_squash_merge: true, allow_rebase: false, default_merge_style: 'squash' })
    routes.set('GET /api/v1/repos/o/r/pulls/4/reviews', [{ id: 9, user: person('bo'), state: 'REQUEST_CHANGES', submitted_at: at, comments_count: 1, body: 'no' }])
    routes.set('GET /api/v1/repos/o/r/pulls/4/reviews/9/comments', [{ id: 1, body: 'here', path: 'a.txt', position: 1, created_at: at, user: person('bo') }])
    routes.set('GET /api/v1/repos/o/r/issues/4/comments', [])
    routes.set('GET /api/v1/repos/o/r/commits/h1/status', { statuses: [{ context: 'ci', status: 'failure' }] })
    routes.set('GET /api/v1/repos/o/r/pulls/4.diff', DIFF)
    routes.set('POST /api/v1/repos/o/r/pulls/4/reviews', {})
    routes.set('POST /api/v1/repos/o/r/pulls/4/merge', 409)
  })

  it('lists the pull request as needing the account', async () => {
    const page = await source(app).list({ state: 'open', limit: 10 }, signal)
    expect(page.items).toMatchObject([{ key, reference: '#4', needsMe: true, mine: false }])
  })

  it('reads detail, abilities, files, and threads', async () => {
    const detail = await source(app).detail(key, signal)
    expect(detail.item.checks).toMatchObject({ state: 'failed', failed: 1 })
    expect(detail.reviewers.map(item => [item.verdict, item.asked])).toEqual([['changes-requested', undefined], ['requested', true]])
    expect(detail.linked).toMatchObject([{ kind: 'issue', id: '2' }])
    expect(detail.abilities.methods).toEqual(['squash', 'merge'])
    expect(detail.abilities.reply.able).toBe(false)
    expect(detail.abilities.reply.reason?.zh).toBeTruthy()
    const files = await source(app).files(key, signal)
    expect(files).toMatchObject({ head: 'h1', files: [{ path: 'a.txt' }], threads: [{ path: 'a.txt', line: 1, side: 'new' }] })
  })

  it('keeps an agent inside the chosen repositories and leaves the member alone', async () => {
    const agent = source(app, { sessionId: 'a1', scope: ['o/other'] })
    expect((await agent.list({ state: 'open', limit: 10 }, signal)).items).toEqual([])
    seen.length = 0
    await expect(agent.detail(key, signal)).rejects.toThrow('may not use o/r')
    await expect(agent.files(key, signal)).rejects.toThrow('may not use o/r')
    await expect(agent.comment({ key, body: 'x' }, signal)).rejects.toThrow('may not use o/r')
    await expect(agent.merge({ key, method: 'squash', head: 'h1' }, signal)).rejects.toThrow('may not use o/r')
    expect(seen).toEqual([])
    expect(opened.at(-1)).toEqual({ sessionId: 'a1', within: ['o/other'] })
    expect((await source(app, { scope: ['o/other'] }).list({ state: 'open', limit: 10 }, signal)).items).toHaveLength(1)
    expect((await source(app, { sessionId: 'a1', scope: ['o/r'] }).list({ state: 'open', limit: 10 }, signal)).items).toHaveLength(1)
  })

  it('comments on a line of the head commit', async () => {
    seen.length = 0
    await source(app).comment({ key, body: 'x', path: 'a.txt', line: 1, head: 'h1' }, signal)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', body: { commit_id: 'h1', comments: [{ new_position: 1 }] } })
  })

  it('refuses a moved head before sending and reports a conflict of the server', async () => {
    seen.length = 0
    await expect(source(app).merge({ key, method: 'merge', head: 'old' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_HEAD_MOVED' })
    expect(seen.every(request => request.method === 'GET')).toBe(true)
    await expect(source(app).merge({ key, method: 'merge', head: 'h1' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_CONFLICT' })
  })

  it('knows its own web addresses', () => {
    expect(source(app).parseLink(new URL(`${baseUrl}/o/r/pulls/4/files`))).toEqual({ repository: 'o/r', number: '4' })
    expect(source(app).parseLink(new URL('https://elsewhere.example/o/r/pulls/4'))).toBeUndefined()
  })
})

describe('github', () => {
  const pull = {
    number: 4, title: 'Fix', state: 'open', html_url: 'u', user: person('ren'), head: { ref: 'fix', sha: 'h1' }, base: { ref: 'main' },
    updated_at: at, mergeable: true,
  }
  beforeAll(() => {
    routes.clear()
    routes.set('GET /repos/o/r/pulls/4', pull)
    routes.set('GET /repos/o/r', { full_name: 'o/r', permissions: { push: false } })
    for (const path of ['pulls/4/reviews', 'issues/4/comments', 'pulls/4/commits']) routes.set(`GET /repos/o/r/${path}`, [])
    routes.set('GET /repos/o/r/commits/h1/check-runs', { check_runs: [{ name: 'test', status: 'in_progress' }] })
    routes.set('GET /repos/o/r/pulls/4/files', [
      { filename: 'a.txt', status: 'modified', additions: 1, deletions: 1, changes: 2, patch: '@@ -1 +1 @@\n-a\n+b' },
      { filename: 'big.json', status: 'modified', additions: 9000, deletions: 0, changes: 9000 },
      { filename: 'logo.png', status: 'added', additions: 0, deletions: 0, changes: 0 },
    ])
    routes.set('GET /repos/o/r/pulls/4/comments', [
      { id: 1, path: 'a.txt', line: 1, side: 'RIGHT', body: 'why', created_at: at },
      { id: 2, in_reply_to_id: 1, path: 'a.txt', line: 1, body: 'because', created_at: at },
    ])
    routes.set('POST /repos/o/r/pulls/4/comments/1/replies', {})
    routes.set('PUT /repos/o/r/pulls/4/merge', 409)
  })

  it('says why merging is off and reads checks', async () => {
    const detail = await source('github').detail(key, signal)
    expect(detail.abilities.merge).toMatchObject({ able: false })
    expect(detail.checks).toMatchObject([{ name: 'test', state: 'running' }])
  })

  it('handles large and binary files and groups a thread', async () => {
    const files = await source('github').files(key, signal)
    expect(files.files.map(file => file.diff.kind)).toEqual(['text', 'oversized', 'binary'])
    expect(files.threads).toMatchObject([{ id: '1', comments: [{ body: 'why' }, { body: 'because' }] }])
  })

  it('replies in a thread and treats 409 as a moved head', async () => {
    await source('github').reply({ key, thread: '1', body: 'ok' }, signal)
    expect(seen.at(-1)).toMatchObject({ path: '/repos/o/r/pulls/4/comments/1/replies', body: { body: 'ok' } })
    await expect(source('github').merge({ key, method: 'squash', head: 'h1' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_HEAD_MOVED' })
  })
})

describe('gitlab', () => {
  const request = {
    iid: 4, title: 'Fix', state: 'opened', source_branch: 'fix', target_branch: 'main', sha: 'h1', updated_at: at, web_url: 'u',
    author: { username: 'ren' }, references: { full: 'g/s/p!4' }, diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h1' },
  }
  const project = '/api/v4/projects/g%2Fs%2Fp'
  const nested = { ...key, repository: 'g/s/p' }
  beforeAll(() => {
    routes.clear()
    routes.set(`GET ${project}/merge_requests/4`, request)
    routes.set(`GET ${project}`, { id: 1, path_with_namespace: 'g/s/p', permissions: { project_access: { access_level: 30 } } })
    routes.set(`GET ${project}/merge_requests/4/discussions`, [{
      id: 'd1', notes: [{ id: 1, type: 'DiffNote', body: 'why', created_at: at, position: { new_path: 'a.txt', new_line: 1, head_sha: 'h1' } }],
    }])
    routes.set(`GET ${project}/merge_requests/4/commits`, [])
    routes.set(`GET ${project}/merge_requests/4/diffs`, [{ old_path: 'a.txt', new_path: 'a.txt', diff: '@@ -1,2 +1,2 @@\n same\n-a\n+b' }])
    routes.set(`POST ${project}/merge_requests/4/discussions`, {})
  })

  it('offers no request for changes and says why', async () => {
    const detail = await source('gitlab').detail(nested, signal)
    expect(detail.abilities.requestChanges).toMatchObject({ able: false })
    await expect(source('gitlab').submit({ key: nested, verdict: 'request-changes', head: 'h1', body: 'x' }, signal))
      .rejects.toMatchObject({ code: 'CODE_REVIEW_UNAVAILABLE' })
  })

  it('keeps a reviewer who approved, and one who left the project, when another is added', async () => {
    routes.set(`GET ${project}/merge_requests/4`, { ...request, reviewers: [{ id: 5, username: 'ada' }, { id: 6, username: 'gone' }] })
    routes.set(`GET ${project}/merge_requests/4/approvals`, { approved_by: [{ user: { id: 5, username: 'ada' } }] })
    routes.set(`GET ${project}/members/all`, [{ id: 5, username: 'ada' }, { id: 7, username: 'bo' }])
    routes.set(`PUT ${project}/merge_requests/4`, {})
    const { reviewers } = await source('gitlab').detail(nested, signal)
    expect(reviewers).toMatchObject([{ name: 'ada', verdict: 'approved', asked: true }, { name: 'gone', verdict: 'requested', asked: true }])
    await source('gitlab').setReviewers(nested, [...reviewers.map(item => item.name), 'bo'], signal)
    expect(seen.at(-1)).toMatchObject({ body: { reviewer_ids: [5, 6, 7] } })
    routes.set(`GET ${project}/merge_requests/4`, request)
  })

  it('places a comment on an unchanged line with both numbers', async () => {
    await source('gitlab').comment({ key: nested, body: 'x', path: 'a.txt', line: 1, head: 'h1' }, signal)
    expect(seen.at(-1)).toMatchObject({ body: { position: { old_line: 1, new_line: 1, head_sha: 'h1' } } })
  })

  it('reads a nested project address', () => {
    expect(source('gitlab').parseLink(new URL(`${baseUrl}/g/s/p/-/merge_requests/4`))).toEqual({ repository: 'g/s/p', number: '4' })
  })
})
