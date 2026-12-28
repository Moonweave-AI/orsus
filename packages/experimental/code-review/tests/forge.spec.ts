import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brandString } from '@moonweaveai/orsus-brand'
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, AppId, ConnectionId, ConnectionView, IntegrationsService } from '@moonweaveai/orsus-experimental-integrations/types'
import { installProxyFromEnvironment } from '@moonweaveai/orsus-http-proxy'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asReviewError } from '../src/errors.ts'
import { optional } from '../src/shared.ts'
import { forgeProvider } from '../src/forge.ts'
import { createCodeReview } from '../src/service.ts'
import type { ReviewProvider, ReviewSource } from '../src/types.ts'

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
      const path = `${method} ${url.pathname}`
      const answer = routes.get(`${path} ${url.searchParams.get('q') ?? ''}`) ?? routes.get(path)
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

  it('keeps searches for the connected login when repository discovery is unavailable', async () => {
    seen.length = 0
    routes.set('GET /search/issues', { items: [{ ...pull, repository_url: 'https://api.github.com/repos/o/r' }] })
    routes.set('GET /user/repos', 403)
    const page = await source('github').list({ state: 'open', limit: 10 }, signal)
    expect(page.items).toMatchObject([{ key, needsMe: true }])
    expect(page.notice?.problem).toBe('forbidden')
    expect(page.notice?.details).toMatchObject([{ step: 'repositories' }])
    const searches = seen.filter(call => call.path.startsWith('/search/')).map(call => new URL(call.path, baseUrl).searchParams.get('q'))
    expect(searches.sort()).toEqual(['is:pr is:open author:ada', 'is:pr is:open review-requested:ada'])
  })

  it('keeps the six authored rows and identifies a single denied repository even when search recovers its rows', async () => {
    const listed = { ...pull, repository_url: 'https://api.example/repos/o/r' }
    const owned = Array.from({ length: 6 }, (_, i) => ({ ...listed, user: person('ada'), number: i + 10, html_url: String(i) }))
    routes.set('GET /search/issues', { items: [] })
    routes.set('GET /search/issues is:pr is:open author:ada', { items: owned })
    routes.set('GET /search/issues is:pr is:open repo:o/r', { items: [listed, { ...listed, repository_url: 'https://api.example/repos/o/x' }] })
    routes.set('GET /user/repos', [{ full_name: 'o/r' }])
    routes.set('GET /repos/o/r/pulls', 403)
    const read = () => source('github').list({ state: 'open', limit: 10 }, signal)
    const page = await read()
    expect(page.items.filter(row => row.mine)).toHaveLength(6)
    expect(page.items).toHaveLength(7)
    expect(page.notice?.details).toMatchObject([{ step: 'pulls', problem: 'forbidden', repository: 'o/r' }])
    expect(page.notice?.message.en).toContain('o/r')
    expect(page.notice?.message.zh).toContain('可能不完整')
    routes.set('GET /repos/o/r/pulls', [pull])
    seen.length = 0
    const recovered = await read()
    expect(recovered.notice).toBeUndefined()
    expect(recovered.items).toHaveLength(7)
    expect(seen.filter(call => call.path.startsWith('/search/'))).toHaveLength(2)
    routes.delete('GET /search/issues is:pr is:open author:ada')
    routes.delete('GET /search/issues is:pr is:open repo:o/r')
  })

  it('attributes independent search and repository failures without exposing an unselected repository', async () => {
    seen.length = 0
    routes.set('GET /search/issues', 403)
    routes.set('GET /repos/o/r/pulls', 403)
    const agent = source('github', { sessionId: 's', scope: ['o/r'] })
    const page = await agent.list({ state: 'open', limit: 10 }, signal)
    expect(page.notice?.details?.map(item => [item.step, item.repository])).toEqual([
      ['requested', undefined], ['authored', undefined], ['pulls', 'o/r'], ['search', 'o/r'],
    ])
    expect(seen.some(call => call.path.startsWith('/user/repos'))).toBe(false)
    const closed = await agent.list({ state: 'closed', limit: 10 }, signal)
    expect(closed.notice?.details?.map(item => item.step)).toEqual(['authored', 'involved'])
  })

  it('keeps team pull requests after a search refusal and one malformed repository response', async () => {
    routes.set('GET /search/issues', 422)
    routes.set('GET /user/repos', [{ full_name: 'o/bad' }, { full_name: 'o/r' }])
    routes.set('GET /repos/o/bad/pulls', [{}])
    routes.set('GET /repos/o/r/pulls', [{ ...pull, requested_reviewers: [person('ada')] }])
    const page = await source('github').list({ state: 'open', limit: 10 }, signal)
    expect(page.items).toMatchObject([{ key, needsMe: true }])
    expect(page.notice?.problem).toBe('rejected')
    expect(page.notice?.details).toMatchObject([
      { step: 'requested' }, { step: 'authored' }, { step: 'pulls', repository: 'o/bad', problem: 'bad-answer' },
    ])
    routes.set('GET /search/issues', 401)
    await expect(source('github').list({ state: 'open', limit: 10 }, signal)).rejects.toMatchObject({ problem: 'signed-out' })
  })

  it('clears a denied team query only when search confirms full coverage', async () => {
    const result = { ...pull, repository_url: 'https://api.example/repos/o/r' }
    routes.set('GET /search/issues', { items: [] })
    routes.set('GET /user/repos', [{ full_name: 'o/r' }])
    routes.set('GET /repos/o/r/pulls', 403)
    const query = 'GET /search/issues is:pr is:open repo:o/r'
    const read = () => source('github').list({ state: 'open', limit: 10 }, signal)
    for (const missing of [{ total_count: 2 }, { incomplete_results: true }]) {
      routes.set(query, { items: [result], total_count: 1, incomplete_results: false, ...missing })
      expect((await read()).notice?.problem).toBe('forbidden')
    }
    routes.set(query, { items: [result], total_count: 1, incomplete_results: false })
    const recovered = await read()
    expect(recovered.items).toMatchObject([{ key }])
    expect(recovered.notice).toBeUndefined()
    routes.delete(query)
  })

  it('keeps pull details and file changes during secondary failures without claiming merge access', async () => {
    routes.set('GET /repos/o/r', 403)
    routes.set('GET /repos/o/r/pulls/4/reviews', 500)
    routes.set('GET /repos/o/r/pulls/4/comments', 403)
    try {
      const detail = await source('github').detail(key, signal)
      expect(detail.item.title).toBe('Fix')
      expect(detail.warnings?.some(w => w.en.includes('Review history'))).toBe(true)
      expect(detail.abilities.merge.able).toBe(false)
      const files = await source('github').files(key, signal)
      expect(files.files).toHaveLength(3)
      expect(files.warnings?.[0]?.en).toContain('Line comments')
    } finally {
      routes.set('GET /repos/o/r', { full_name: 'o/r', permissions: { push: false } })
      routes.set('GET /repos/o/r/pulls/4/reviews', [])
      routes.set('GET /repos/o/r/pulls/4/comments', [
        { id: 1, path: 'a.txt', line: 1, side: 'RIGHT', body: 'why', created_at: at },
        { id: 2, in_reply_to_id: 1, path: 'a.txt', line: 1, body: 'because', created_at: at },
      ])
    }
  })

  it('prevents self-approval and stale reviews, and verifies the submitted verdict and commit', async () => {
    const input = { key, head: 'h1', verdict: 'approve' as const }
    const target = source('github')
    const route = 'POST /repos/o/r/pulls/4/reviews'
    const answer = { id: 8, state: 'APPROVED', submitted_at: at, commit_id: 'h1' }
    seen.length = 0
    routes.set('GET /repos/o/r/pulls/4', { ...pull, user: person('ADA') })
    try {
      expect((await target.detail(key, signal)).abilities.approve.able).toBe(false)
      await expect(target.submit(input, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_UNAVAILABLE' })
    } finally {
      routes.set('GET /repos/o/r/pulls/4', pull)
    }
    await expect(target.submit({ ...input, head: 'old' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_HEAD_MOVED' })
    expect(seen.some(call => call.path.endsWith('/reviews') && call.method === 'POST')).toBe(false)
    for (const denied of [403, { ...answer, state: 'PENDING' }, { ...answer, commit_id: 'old' }, { ...answer, submitted_at: null }]) {
      routes.set(route, denied)
      await expect(target.submit(input, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_FAILED' })
    }
    routes.set(route, answer)
    await target.submit(input, signal)
    expect(seen.at(-1)?.body).toEqual({ event: 'APPROVE', body: '', commit_id: 'h1' })
  })

  it('posts line suggestions only on visible new lines together with one reviewed comment', async () => {
    const target = source('github')
    const line = { path: 'a.txt', line: 1, body: 'Suggestion' }
    const input = { key, head: 'h1', verdict: 'comment' as const, body: 'Read this', comments: [line] }
    seen.length = 0
    for (const invalid of [{ line: 2 }, { path: 'big.json' }, { path: 'unrelated' }]) {
      await expect(target.submit({ ...input, comments: [{ ...line, ...invalid }] }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    }
    await expect(target.submit({ ...input, verdict: 'approve' }, signal)).rejects.toThrow()
    routes.set('POST /repos/o/r/pulls/4/reviews', { id: 7, state: 'COMMENTED', submitted_at: at, commit_id: 'h1' })
    await target.submit(input, signal)
    expect(seen.filter(call => call.method === 'POST' && call.path !== '/graphql')).toEqual([{
      method: 'POST', path: '/repos/o/r/pulls/4/reviews',
      body: { event: 'COMMENT', body: input.body, commit_id: 'h1', comments: [{ ...line, side: 'RIGHT' }] },
    }])
  })

  it('checks inline fields, verdict, aggregate budget and provider before any network access', async () => {
    const service = createCodeReview({ cacheMs: 1, pageSize: 10, maxBodyChars: 10, listLimit: 10 }, () => 0)
    const actor = { kind: 'human' as const, id: 'ada', spaceId: 's' }
    const register = (app: string) => service.registerProvider({
      id: 'test' as ReviewProvider['id'], sources: () => [source(app)],
    })
    const comment = { path: 'a.txt', line: 1, body: 'ok' }
    const input = { key, head: 'h1', verdict: 'comment' as const, body: 'Feedback', comments: [comment] }
    seen.length = 0
    const remove = register('gitlab')
    await expect(service.submit(actor, input, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    remove()
    register('github')
    const invalid = [
      { comments: [] }, { verdict: 'approve' as const }, { comments: [comment, comment] },
      { comments: [{ ...comment, body: ' ' }] }, { comments: [{ ...comment, line: -1 }] },
      { comments: [{ ...comment, side: 'LEFT' }] },
    ]
    for (const patch of invalid) {
      await expect(service.submit(actor, { ...input, ...patch }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    }
    expect(seen).toEqual([])
    routes.set('POST /repos/o/r/pulls/4/reviews', { id: 7, state: 'COMMENTED', submitted_at: at, commit_id: 'h1' })
    await service.submit(actor, input, signal)
    expect(seen.map(item => item.method)).toEqual(['GET', 'GET', 'GET', 'POST'])
  })

  it('keeps issue comments separate from line comments and requires matching commit confirmation', async () => {
    const target = source('github')
    const input = { key, head: 'h1', body: 'Thoughts' }
    routes.set('POST /repos/o/r/issues/4/comments', { id: 42 })
    await target.comment(input, signal)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', path: '/repos/o/r/issues/4/comments', body: { body: 'Thoughts' } })
    const line = { ...input, path: 'a.txt', line: 1 }
    const route = 'POST /repos/o/r/pulls/4/comments'
    routes.set(route, { id: 43, commit_id: 'old' })
    await expect(target.comment(line, signal)).rejects.toMatchObject({ problem: 'bad-answer' })
    routes.set(route, { id: 44, commit_id: 'h1' })
    await target.comment(line, signal)
    expect(seen.at(-1)?.body).toEqual({ body: 'Thoughts', path: 'a.txt', side: 'RIGHT', line: 1, commit_id: 'h1' })
  })

  it('requires a positive merge result and a commit before reporting success', async () => {
    const merge = () => source('github').merge({ key, method: 'squash', head: 'h1', message: 'Title\nBody' }, signal)
    const route = 'PUT /repos/o/r/pulls/4/merge'
    try {
      for (const denial of [403, 405, 409, { merged: false, sha: 'bad' }, { merged: true, sha: '' }, 'invalid']) {
        routes.set(route, denial)
        await expect(merge()).rejects.toThrow()
      }
      routes.set(route, { merged: true, sha: 'merged' })
      await expect(merge()).resolves.toEqual({ commit: 'merged' })
      expect(seen.at(-1)?.body).toEqual({ merge_method: 'squash', sha: 'h1', commit_title: 'Title', commit_message: 'Body' })
    } finally {
      routes.set(route, 409)
    }
  })

  it('recognizes stable error codes across separate integration bundles', async () => {
    const denied = Object.assign(new Error('private'), { code: 'INTEGRATION_FAILED', problem: 'forbidden' })
    expect(asReviewError(denied)).toMatchObject({ code: 'CODE_REVIEW_FAILED', problem: 'forbidden' })
    await expect(optional(Promise.reject(denied), [])).resolves.toEqual([])
    const other = Object.assign(new Error('other'), { code: 'OTHER', problem: 'forbidden' })
    await expect(optional(Promise.reject(other), [])).rejects.toBe(other)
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

describe('an unreachable code server', () => {
  const failed = (cause: unknown): unknown => asReviewError(Object.assign(new Error('unreachable'), {
    code: 'INTEGRATION_FAILED', problem: 'unreachable', cause,
  }), 'https://api.github.com')

  it('names the host and the real reason', () => {
    const dns = new TypeError('fetch failed', { cause: Object.assign(new Error('dns'), { code: 'ENOTFOUND' }) })
    expect(failed(dns)).toMatchObject({ text: { en: expect.stringContaining('api.github.com could not be resolved') as never } })
    const slow = Object.assign(new Error('deadline'), { name: 'TimeoutError' })
    expect(failed(slow)).toMatchObject({ text: { en: expect.stringContaining('did not answer in time') as never } })
    const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) })
    expect(failed(refused)).toMatchObject({ text: { zh: expect.stringContaining('ECONNREFUSED') as never } })
  })

  it('names the proxy that broke the connection or is not running, and says that the sign-in is valid', async () => {
    const fetchError = (code: string): Error => new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code }) })
    expect(failed(fetchError('UND_ERR_SOCKET'))).toMatchObject({ text: { zh: expect.stringContaining('登录仍然有效') as never } })
    const dispose = await installProxyFromEnvironment({
      systemProxy: false, get: name => name === 'HTTPS_PROXY' ? { value: 'http://127.0.0.1:7890' } : undefined,
    }, () => {})
    try {
      expect(failed(fetchError('UND_ERR_SOCKET'))).toMatchObject({ text: { zh: expect.stringMatching(/代理 127\.0\.0\.1:7890 多次中断/u) as never } })
      expect(failed(fetchError('ECONNREFUSED'))).toMatchObject({ text: { zh: expect.stringContaining('没有运行') as never } })
    } finally {
      await dispose()
    }
  })
})
