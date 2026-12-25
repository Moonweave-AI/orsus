import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { freshrss } from '../src/apps/freshrss.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const AUTH_TOKEN = 'alice/6f9e8d7c6b5a4321'
const ACTION_TOKEN = 'write-token-abc123'
const CREDS = { user: 'alice', apiPassword: 'api-secret-password' }
const TEXT_PLAIN = { 'content-type': 'text/plain; charset=UTF-8' } as const

const article = (index: number, published = 1_766_570_400 + index * 60): object => ({
  id: `tag:google.com,2005:reader/item/00000000000000${String(index).padStart(2, '0')}`,
  title: `Article ${index}`,
  published,
  crawlTimeMsec: String(published * 1000),
  timestampUsec: String(published * 1_000_000),
  author: 'sam',
  categories: ['user/-/state/com.google/reading-list'],
  canonical: [{ href: `https://blog.example.com/posts/${index}` }],
  summary: { content: `<p>Summary ${index}</p>` },
  origin: { streamId: 'feed/42', title: 'Example Blog', htmlUrl: 'https://blog.example.com' },
})

const emptyStream = (): Answer => ({
  json: { id: 'user/-/state/com.google/reading-list', updated: 1_766_570_400, items: [] },
})

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    if (request.method === 'POST' && request.path === '/api/greader.php/accounts/ClientLogin') {
      const form = new URLSearchParams(request.body.toString())
      if (form.get('Email') === CREDS.user && form.get('Passwd') === CREDS.apiPassword) {
        return { headers: TEXT_PLAIN, body: `SID=${AUTH_TOKEN}\nLSID=null\nAuth=${AUTH_TOKEN}\n` }
      }
      return { status: 401, headers: TEXT_PLAIN, body: 'Unauthorized!' }
    }
    if (!request.path.startsWith('/api/greader.php/')) return undefined
    if (request.headers['authorization'] !== `GoogleLogin auth=${AUTH_TOKEN}`) {
      return { status: 401, headers: TEXT_PLAIN, body: 'Unauthorized!' }
    }
    if (request.method === 'GET' && request.path === '/api/greader.php/reader/api/0/token') {
      return { headers: TEXT_PLAIN, body: `${ACTION_TOKEN}\n` }
    }
    if (
      (request.path === '/api/greader.php/reader/api/0/subscription/list'
        || request.path === '/api/greader.php/reader/api/0/unread-count')
      && request.query.get('output') !== 'json'
    ) {
      return { status: 501, headers: TEXT_PLAIN, body: 'Not Implemented!' }
    }
    return routes(request)
  }
}

describe('FreshRSS', () => {
  it('passes definition metadata and JSON Schema checks', () => {
    expect(freshrss.id).toBe('freshrss')
    expect(freshrss.examples.length).toBeGreaterThanOrEqual(2)
    for (const op of freshrss.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in via ClientLogin and rejects bad credentials with 401', async () => {
    const server = await appServer(product(({ path }) => path === '/api/greader.php/reader/api/0/user-info'
      ? {
        headers: { 'content-type': 'text/html; charset=UTF-8' },
        body: JSON.stringify({
          userId: 'alice',
          userName: 'alice',
          userProfileId: 'alice',
          userEmail: 'alice@example.invalid',
        }),
      }
      : undefined))
    await expect(freshrss.check(appContext(freshrss, { baseUrl: server.url, values: CREDS }))).resolves.toEqual({ account: 'alice' })
    await expect(freshrss.check(appContext(freshrss, { baseUrl: server.url, values: { user: 'alice', apiPassword: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    const logins = server.received.filter(request => request.path === '/api/greader.php/accounts/ClientLogin')
    expect(logins).toHaveLength(2)
  })

  it('pages stream contents across two continuation pages with more and reuses ClientLogin once per context', async () => {
    const pageOne = Array.from({ length: 3 }, (_, index) => article(index + 1))
    const pageTwo = Array.from({ length: 3 }, (_, index) => article(index + 4))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/greader.php/reader/api/0/stream/contents/user/-/state/com.google/reading-list') return undefined
      if (query.get('c') === 'next-2') {
        return { json: { id: 'user/-/state/com.google/reading-list', updated: 1_766_570_700, items: pageTwo, continuation: 'next-3' } }
      }
      return { json: { id: 'user/-/state/com.google/reading-list', updated: 1_766_570_700, items: pageOne, continuation: 'next-2' } }
    }))
    const context = appContext(freshrss, { baseUrl: server.url, values: CREDS, maxItems: 5 })
    const result = await run(freshrss, 'entries.list', { unreadOnly: true }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(5)
    expect(server.received.filter(request => request.path === '/api/greader.php/accounts/ClientLogin')).toHaveLength(1)
    const streamCalls = server.received.filter(request => request.path.includes('/stream/contents/'))
    expect(streamCalls.map(request => [request.query.get('c'), request.query.get('xt')])).toEqual([
      [null, 'user/-/state/com.google/read'],
      ['next-2', 'user/-/state/com.google/read'],
    ])
  })

  it('runs every read operation, mirrors FreshRSS empty/400 stream semantics, and reports 404 on unknown paths', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/greader.php/reader/api/0/subscription/list') {
        return {
          json: {
            subscriptions: [{
              id: 'feed/42',
              title: 'Example Blog',
              url: 'https://blog.example.com/rss.xml',
              htmlUrl: 'https://blog.example.com',
              categories: [{ id: 'user/-/label/Tech', label: 'Tech' }],
            }],
          },
        }
      }
      if (path === '/api/greader.php/reader/api/0/unread-count') {
        return {
          json: {
            max: 7,
            unreadcounts: [
              { id: 'feed/42', count: 7, newestItemTimestampUsec: '1766570460000000' },
              { id: 'user/-/label/Uncategorized', count: 0, newestItemTimestampUsec: '0' },
              { id: 'user/-/state/com.google/reading-list', count: 7, newestItemTimestampUsec: '1766570460000000' },
            ],
          },
        }
      }
      if (path === '/api/greader.php/reader/api/0/stream/contents/feed/42') {
        return { json: { id: 'user/-/state/com.google/reading-list', updated: 1_766_570_460, items: [article(1)] } }
      }
      if (path.startsWith('/api/greader.php/reader/api/0/stream/contents/feed/')) {
        return emptyStream()
      }
      if (path.startsWith('/api/greader.php/reader/api/0/stream/contents/')) {
        return { status: 400, headers: TEXT_PLAIN, body: 'Bad Request!' }
      }
      return undefined
    }))
    const context = appContext(freshrss, { baseUrl: server.url, values: CREDS })
    await expect(run(freshrss, 'subscriptions.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 'feed/42', title: 'Example Blog', categories: ['Tech'] }],
    })
    await expect(run(freshrss, 'unread.counts', {}, context)).resolves.toMatchObject({
      more: false,
      data: [
        { id: 'feed/42', count: 7 },
        { id: 'user/-/label/Uncategorized', count: 0 },
        { id: 'user/-/state/com.google/reading-list', count: 7 },
      ],
    })
    await expect(run(freshrss, 'entries.list', { stream: 'feed/42' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ title: 'Article 1', feedId: 'feed/42', read: false, starred: false }],
    })
    await expect(run(freshrss, 'entries.list', { stream: 'feed/999' }, context)).resolves.toEqual({ more: false, data: [] })
    await expect(run(freshrss, 'entries.list', { stream: 'invalid/999' }, context))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    const missingBase = appContext(freshrss, { baseUrl: `${server.url}/missing`, values: CREDS })
    await expect(run(freshrss, 'entries.list', { stream: 'feed/42' }, missingBase))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('runs every write operation with exact preview and exact server request', async () => {
    const server = await appServer(product((request) => {
      if (request.method !== 'POST') return undefined
      const form = new URLSearchParams(request.body.toString())
      if (request.path === '/api/greader.php/reader/api/0/edit-tag') {
        if (form.get('T') !== ACTION_TOKEN) return { status: 401, headers: TEXT_PLAIN, body: 'Unauthorized!' }
        return { headers: TEXT_PLAIN, body: 'OK' }
      }
      if (request.path === '/api/greader.php/reader/api/0/mark-all-as-read') {
        if (form.get('T') !== ACTION_TOKEN) return { status: 401, headers: TEXT_PLAIN, body: 'Unauthorized!' }
        const stream = form.get('s') ?? ''
        if (stream === 'user/-/label/DoesNotExist' || stream.startsWith('invalid/')) {
          return { status: 400, headers: TEXT_PLAIN, body: 'Bad Request!' }
        }
        return { headers: TEXT_PLAIN, body: 'OK' }
      }
      if (request.path === '/api/greader.php/reader/api/0/subscription/edit') {
        if (form.get('T') !== ACTION_TOKEN) return { status: 400, headers: TEXT_PLAIN, body: 'Bad Request!' }
        if (form.get('ac') === 'unsubscribe' && form.get('s') === 'feed/999') {
          return { status: 400, headers: TEXT_PLAIN, body: 'Bad Request!' }
        }
        return { headers: TEXT_PLAIN, body: 'OK' }
      }
      return undefined
    }))

    const stateResult = await run(
      freshrss,
      'entries.set-state',
      { itemId: 'item-1', action: 'star' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )
    expect(stateResult.preview).toBe('Star article: item-1')

    const markResult = await run(
      freshrss,
      'stream.mark-read',
      { stream: 'feed/42', before: '2026-12-24T10:00:00Z' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )
    expect(markResult.preview).toBe('Mark articles up to 2026-12-24T10:00:00Z as read in feed/42')

    const addResult = await run(
      freshrss,
      'subscriptions.add',
      { feedUrl: 'https://news.example.com/feed.xml', title: 'News', category: 'Daily' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )
    expect(addResult.preview).toBe('Subscribe to feed: https://news.example.com/feed.xml\nTitle: News\nCategory: Daily')

    const removeResult = await run(
      freshrss,
      'subscriptions.remove',
      { streamId: 'feed/42' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )
    expect(removeResult.preview).toBe('Unsubscribe from FreshRSS feed feed/42')

    const posts = server.received
      .filter(request => request.method === 'POST' && !request.path.endsWith('/ClientLogin'))
      .map(request => [request.path, Object.fromEntries(new URLSearchParams(request.body.toString()))])

    expect(posts).toEqual([
      ['/api/greader.php/reader/api/0/edit-tag', { T: ACTION_TOKEN, i: 'item-1', a: 'user/-/state/com.google/starred' }],
      ['/api/greader.php/reader/api/0/mark-all-as-read', {
        T: ACTION_TOKEN, s: 'feed/42', ts: String(BigInt(Date.parse('2026-12-24T10:00:00Z')) * 1_000_000n),
      }],
      ['/api/greader.php/reader/api/0/subscription/edit', {
        T: ACTION_TOKEN, ac: 'subscribe', s: 'feed/https://news.example.com/feed.xml', t: 'News', a: 'user/-/label/Daily',
      }],
      ['/api/greader.php/reader/api/0/subscription/edit', { T: ACTION_TOKEN, ac: 'unsubscribe', s: 'feed/42' }],
    ])

    await expect(run(
      freshrss,
      'subscriptions.remove',
      { streamId: 'feed/999' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(
      freshrss,
      'stream.mark-read',
      { stream: 'user/-/label/DoesNotExist' },
      appContext(freshrss, { baseUrl: server.url, values: CREDS }),
    )).rejects.toMatchObject({ problem: 'rejected', status: 400 })
  })

  it('reports INTEGRATION_BAD_ANSWER on an unknown response format', async () => {
    const server = await appServer(product(({ path }) => path === '/api/greader.php/reader/api/0/subscription/list'
      ? { json: { subscriptions: 'not-an-array' } }
      : undefined))
    const context = appContext(freshrss, { baseUrl: server.url, values: CREDS })
    await expect(run(freshrss, 'subscriptions.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls with an empty first run and returns only new articles on the next run', async () => {
    const oldTs = Math.floor(Date.parse('2026-12-24T09:00:00Z') / 1000)
    const newTs = Math.floor(Date.parse('2026-12-24T11:30:00Z') / 1000)
    const server = await appServer(product(({ path }) => path === '/api/greader.php/reader/api/0/stream/contents/user/-/state/com.google/reading-list'
      ? { json: { id: 'user/-/state/com.google/reading-list', updated: newTs, items: [article(2, newTs), article(1, oldTs)] } }
      : undefined))
    const first = await freshrss.events?.poll?.(appContext(freshrss, { baseUrl: server.url, values: CREDS }), undefined)
    expect(first?.events).toEqual([])
    const next = await freshrss.events?.poll?.(appContext(freshrss, { baseUrl: server.url, values: CREDS }), '2026-12-24T10:00:00.000Z')
    expect(next?.events.map(event => [event.trigger, event.title, event.actor])).toEqual([['entry.published', 'Article 2', 'sam']])
    expect(next?.cursor).toBe('2026-12-24T11:30:00.000Z')
    const quiet = await freshrss.events?.poll?.(appContext(freshrss, { baseUrl: server.url, values: CREDS }), next?.cursor)
    expect(quiet?.events).toEqual([])
    expect(quiet?.cursor).toBe('2026-12-24T11:30:00.000Z')
  })

  it('matches presentation views, result fields, and feed subscription draft against real answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/greader.php/reader/api/0/subscription/list') {
        return {
          json: {
            subscriptions: [{
              id: 'feed/42',
              title: 'Example Blog',
              url: 'https://blog.example.com/rss.xml',
              htmlUrl: 'https://blog.example.com',
              categories: [{ id: 'user/-/label/Tech', label: 'Tech' }],
            }],
          },
        }
      }
      if (path === '/api/greader.php/reader/api/0/unread-count') {
        return {
          json: {
            max: 7,
            unreadcounts: [{ id: 'feed/42', count: 7, newestItemTimestampUsec: '1766570460000000' }],
          },
        }
      }
      if (path.startsWith('/api/greader.php/reader/api/0/stream/contents/')) {
        return { json: { id: 'user/-/state/com.google/reading-list', updated: 1_766_570_460, items: [article(1)] } }
      }
      return undefined
    }))
    const context = appContext(freshrss, { baseUrl: server.url, values: CREDS })
    const presentation = freshrss.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#0062be')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        case 'figures':
          return [view.name, view.value]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry':
          return [draft.title, ...(draft.place === undefined ? [] : [draft.place]), ...(draft.details ?? [])]
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(freshrss, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'subscriptions.list': {},
      'unread.counts': {},
      'entries.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(freshrss, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {})).toEqual(['subscriptions.add'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = freshrss.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
