import { createHmac } from 'node:crypto'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { miniflux } from '../src/apps/miniflux.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'miniflux-test-token'
const BASIC_HEADER = `Basic ${Buffer.from('alice:secret-pass').toString('base64')}`

interface MockEntry {
  readonly id: number
  readonly user_id: number
  readonly feed_id: number
  readonly title: string
  readonly url: string
  readonly comments_url: string
  readonly author: string
  readonly content: string
  readonly published_at: string
  readonly created_at: string
  readonly changed_at: string
  readonly status: 'unread' | 'read'
  readonly starred: boolean
  readonly reading_time: number
  readonly tags: readonly string[]
  readonly enclosures: readonly unknown[]
  readonly feed: { readonly id: number; readonly title: string }
}

const entry = (id: number, published = '2026-12-24T10:00:00Z', extra: Partial<MockEntry> = {}): MockEntry => ({
  id,
  user_id: 1,
  feed_id: 7,
  title: `Entry ${id}`,
  url: `https://blog.example.com/entry/${id}`,
  comments_url: '',
  author: 'claire',
  content: `<p>Body ${id}</p>`,
  published_at: published,
  created_at: published,
  changed_at: published,
  status: 'unread',
  starred: false,
  reading_time: 3,
  tags: [],
  enclosures: [],
  feed: { id: 7, title: 'Tech Feed' },
  ...extra,
})

const feedRecord = (id = 7, categoryId = 2, categoryTitle = 'Tech'): object => ({
  id,
  user_id: 1,
  title: 'Tech Feed',
  site_url: 'https://blog.example.com',
  feed_url: 'https://blog.example.com/rss.xml',
  checked_at: '2026-12-24T10:05:00Z',
  parsing_error_count: 0,
  category: { id: categoryId, title: categoryTitle, user_id: 1, hide_globally: false },
})

const VERSION_PAYLOAD = {
  version: '2.3.7',
  commit: '61f750bf',
  build_date: '2026-12-23T22:38:36Z',
  go_version: 'go1.27.5',
  compiler: 'gc',
  arch: 'arm64',
  os: 'linux',
}

const NOT_FOUND: Answer = { status: 404, json: { error_message: 'resource not found' } }

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    const authorized = request.headers['x-auth-token'] === TOKEN || request.headers['authorization'] === BASIC_HEADER
    if (!authorized) return { status: 401, json: { error_message: 'access unauthorized' } }
    return routes(request) ?? NOT_FOUND
  }
}

function validateEntriesQuery(
  query: URLSearchParams,
  knownFeedIds: ReadonlySet<number> = new Set([7]),
  knownCategoryIds: ReadonlySet<number> = new Set([2]),
): Answer | undefined {
  const status = query.get('status')
  if (status !== null && status !== 'read' && status !== 'unread') {
    return { status: 400, json: { error_message: 'invalid entry status, valid status values are: "read" and "unread"' } }
  }
  const feedId = query.get('feed_id')
  if (feedId !== null && !knownFeedIds.has(Number(feedId))) {
    return { status: 400, json: { error_message: 'invalid feed ID' } }
  }
  const categoryId = query.get('category_id')
  if (categoryId !== null && !knownCategoryIds.has(Number(categoryId))) {
    return { status: 400, json: { error_message: 'invalid category ID' } }
  }
  return undefined
}

const signed = (body: object, eventType: string, secret = 'shared-secret'): { headers: Record<string, string>; body: Buffer } => {
  const bytes = Buffer.from(JSON.stringify(body))
  return {
    headers: {
      'x-miniflux-signature': createHmac('sha256', secret).update(bytes).digest('hex'),
      'x-miniflux-event-type': eventType,
    },
    body: bytes,
  }
}

describe('Miniflux', () => {
  it('passes definition metadata and JSON Schema checks', () => {
    expect(miniflux.id).toBe('miniflux')
    expect(miniflux.tested).toBe('Miniflux 2.3.7')
    expect(miniflux.examples.length).toBeGreaterThanOrEqual(2)
    for (const op of miniflux.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks X-Auth-Token and Basic Auth sign-in and rejects 401', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/v1/me') return { json: { id: 1, username: 'alice' } }
      if (path === '/v1/version') return { json: VERSION_PAYLOAD }
      return undefined
    }))
    await expect(miniflux.check(appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })))
      .resolves.toEqual({ account: 'alice', version: '2.3.7' })
    await expect(miniflux.check(appContext(miniflux, { baseUrl: server.url, values: { token: 'bad' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
    await expect(miniflux.check(appContext(miniflux, { baseUrl: server.url, method: 'password', values: { user: 'alice', password: 'secret-pass' } })))
      .resolves.toEqual({ account: 'alice', version: '2.3.7' })
    await expect(miniflux.check(appContext(miniflux, { baseUrl: server.url, method: 'password', values: { user: 'alice', password: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('pages entries across two offset pages with more', async () => {
    const all = Array.from({ length: 120 }, (_, index) => entry(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/v1/entries') return undefined
      const invalid = validateEntriesQuery(query)
      if (invalid !== undefined) return invalid
      const offset = Number(query.get('offset') ?? '0')
      const limit = Number(query.get('limit') ?? '100')
      return { json: { total: all.length, entries: all.slice(offset, offset + limit) } }
    }))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 110 })
    const result = await run(miniflux, 'entries.list', { status: 'unread', search: 'release' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(110)
    expect(server.received.map(request => [request.query.get('offset'), request.query.get('limit'), request.query.get('search')])).toEqual([
      ['0', '100', 'release'],
      ['100', '100', 'release'],
    ])
  })

  it('runs every read operation, enforces real filter errors, and reports 404 for missing entries', async () => {
    const entries = [entry(11, '2026-12-24T10:00:00Z', { starred: true }), entry(12, '2026-12-24T11:00:00Z', { status: 'read', starred: false })]
    const server = await appServer(product(({ path, query }) => {
      if (path === '/v1/feeds') return { json: [feedRecord()] }
      if (path === '/v1/categories') return { json: [{ id: 2, title: 'Tech', user_id: 1, hide_globally: false }] }
      if (path === '/v1/entries') {
        const invalid = validateEntriesQuery(query)
        if (invalid !== undefined) return invalid
        const status = query.get('status')
        const starred = query.get('starred')
        const filtered = entries.filter((item) => {
          if (status !== null && item.status !== status) return false
          if (starred === 'true' && !item.starred) return false
          if (starred === 'false' && item.starred) return false
          return true
        })
        return { json: { total: filtered.length, entries: filtered } }
      }
      if (path === '/v1/entries/11') return { json: entries[0] }
      return undefined
    }))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(miniflux, 'feeds.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 7, title: 'Tech Feed', category: 'Tech', categoryId: 2, errors: 0 }],
    })
    await expect(run(miniflux, 'categories.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 2, title: 'Tech' }],
    })
    await expect(run(miniflux, 'entries.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [expect.objectContaining({ id: 11, starred: true }), expect.objectContaining({ id: 12, status: 'read', starred: false })],
    })
    await expect(run(miniflux, 'entries.list', { starred: true }, context)).resolves.toMatchObject({
      more: false,
      data: [expect.objectContaining({ id: 11, starred: true })],
    })
    await expect(run(miniflux, 'entries.list', { starred: false }, context)).resolves.toMatchObject({
      more: false,
      data: [expect.objectContaining({ id: 12, starred: false })],
    })
    await expect(run(miniflux, 'entries.list', { status: 'removed' }, context)).rejects.toThrow()
    await expect(run(miniflux, 'entries.list', { feedId: 999 }, context)).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(miniflux, 'entries.list', { categoryId: 999 }, context)).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(miniflux, 'entries.read', { entryId: 11 }, context)).resolves.toMatchObject({
      url: 'https://blog.example.com/entry/11',
      data: { id: 11, content: '<p>Body 11</p>' },
    })
    await expect(run(miniflux, 'entries.read', { entryId: 999 }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('runs every write operation with exact preview and exact server request', async () => {
    const subscribed = new Set<string>()
    const server = await appServer(product(({ method, path, body }) => {
      if (method === 'PUT' && path === '/v1/entries') {
        const parsed = JSON.parse(body.toString()) as { status?: string }
        if (parsed.status !== 'read' && parsed.status !== 'unread') {
          return { status: 400, json: { error_message: 'invalid entry status, valid status values are: "read" and "unread"' } }
        }
        return { status: 204 }
      }
      if (method === 'PUT' && path === '/v1/entries/11/bookmark') return { status: 204 }
      if (method === 'POST' && path === '/v1/feeds') {
        const parsed = JSON.parse(body.toString()) as { feed_url?: string; category_id?: number }
        if (parsed.feed_url !== undefined && subscribed.has(parsed.feed_url)) {
          return { status: 400, json: { error_message: 'This feed already exists.' } }
        }
        if (parsed.category_id !== undefined && parsed.category_id !== 2) {
          return { status: 400, json: { error_message: 'This category does not exist or does not belong to this user.' } }
        }
        if (parsed.feed_url !== undefined) subscribed.add(parsed.feed_url)
        return { status: 201, json: { feed_id: 19 } }
      }
      if (method === 'PUT' && path === '/v1/feeds/19/refresh') return { status: 204 }
      if (method === 'DELETE' && path === '/v1/feeds/19') return { status: 204 }
      return undefined
    }))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })

    const statusResult = await run(miniflux, 'entries.set-status', { entryIds: [11, 12], status: 'read' }, context)
    expect(statusResult.preview).toBe('Mark 2 Miniflux entries as read: 11, 12')

    const bookmarkResult = await run(miniflux, 'entries.toggle-bookmark', { entryId: 11 }, context)
    expect(bookmarkResult.preview).toBe('Toggle bookmark on Miniflux entry 11')

    const createResult = await run(miniflux, 'feeds.create', { feedUrl: 'https://news.example.com/atom.xml', categoryId: 2 }, context)
    expect(createResult.preview).toBe('Subscribe to Miniflux feed: https://news.example.com/atom.xml\nCategory: 2')
    expect(createResult.data).toEqual({ feedId: 19, feedUrl: 'https://news.example.com/atom.xml' })

    const refreshResult = await run(miniflux, 'feeds.refresh', { feedId: 19 }, context)
    expect(refreshResult.preview).toBe('Refresh Miniflux feed 19')

    const deleteResult = await run(miniflux, 'feeds.delete', { feedId: 19 }, context)
    expect(deleteResult.preview).toBe('Delete Miniflux feed 19')

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['PUT', '/v1/entries', '{"entry_ids":[11,12],"status":"read"}'],
      ['PUT', '/v1/entries/11/bookmark', ''],
      ['POST', '/v1/feeds', '{"feed_url":"https://news.example.com/atom.xml","category_id":2}'],
      ['PUT', '/v1/feeds/19/refresh', ''],
      ['DELETE', '/v1/feeds/19', ''],
    ])

    await expect(run(miniflux, 'feeds.create', { feedUrl: 'https://news.example.com/atom.xml' }, context))
      .rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(miniflux, 'entries.toggle-bookmark', { entryId: 999 }, context))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'feeds.refresh', { feedId: 999 }, context))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(miniflux, 'feeds.delete', { feedId: 999 }, context))
      .rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('reports INTEGRATION_BAD_ANSWER on an unknown format', async () => {
    const server = await appServer(product(() => ({ json: { total: 'wrong', entries: null } })))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(miniflux, 'entries.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls with an empty first run and finds only new entries next', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/v1/entries') return undefined
      if (query.get('after_entry_id') === null) return { json: { total: 1, entries: [entry(50)] } }
      return { json: { total: 2, entries: [entry(51), entry(52)] } }
    }))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await miniflux.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '50' })
    const next = await miniflux.events?.poll?.(context, '50')
    expect(next?.events.map(event => [event.id, event.trigger, event.actor])).toEqual([
      ['entry.created/51', 'entry.created', 'claire'],
      ['entry.created/52', 'entry.created', 'claire'],
    ])
    expect(next?.cursor).toBe('52')
  })

  it('verifies signed webhooks, rejects forged and unsigned deliveries, and aligns ids with polling', () => {
    const webhook = miniflux.events?.webhook
    const newDelivery = signed({ event_type: 'new_entries', feed: { id: 7, title: 'Tech Feed' }, entries: [entry(51)] }, 'new_entries')
    expect(webhook?.verify(newDelivery, 'shared-secret')).toBe(true)
    expect(webhook?.verify(newDelivery, 'wrong-secret')).toBe(false)
    expect(webhook?.verify({ ...newDelivery, headers: { 'x-miniflux-event-type': 'new_entries' } }, 'shared-secret')).toBe(false)
    expect(webhook?.read(newDelivery).map(event => [event.id, event.trigger, event.subject])).toEqual([
      ['entry.created/51', 'entry.created', 'Tech Feed'],
    ])

    const savedDelivery = signed({ event_type: 'save_entry', entry: entry(52) }, 'save_entry')
    expect(webhook?.read(savedDelivery).map(event => [event.id, event.trigger])).toEqual([['entry.saved/52', 'entry.saved']])
    expect(webhook?.read(signed({ event_type: 'unknown' }, 'unknown'))).toEqual([])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{bad') })).toThrow()
  })

  it('matches presentation views, result fields, feed draft, and feed scope against real answers', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/v1/feeds') return { json: [feedRecord()] }
      if (path === '/v1/categories') return { json: [{ id: 2, title: 'Tech', user_id: 1, hide_globally: false }] }
      if (path === '/v1/entries') return { json: { total: 1, entries: [entry(11, '2026-12-24T10:00:00Z', { starred: true })] } }
      if (path === '/v1/entries/11') return { json: entry(11) }
      return undefined
    }))
    const context = appContext(miniflux, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = miniflux.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#000000')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        case 'document':
          return [view.text, ...(view.title === undefined ? [] : [view.title]), ...(view.url === undefined ? [] : [view.url])]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title, ...(draft.place === undefined ? [] : [draft.place])]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(miniflux, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'feeds.list': {},
      'categories.list': {},
      'entries.list': {},
      'entries.read': { entryId: 11 },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(miniflux, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {})).toEqual(['feeds.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = miniflux.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'feeds.list', value: 'id', label: 'title', parameter: 'feedId' })
    const feeds = await run(miniflux, 'feeds.list', {}, context)
    expect((feeds.data as Array<Record<string, unknown>>)[0]?.['id']).toBe(7)
  })
})
