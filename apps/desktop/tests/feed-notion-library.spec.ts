import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { notionLibraryFeeds } from '../src/feed-sources/wave4/d13-notion.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://app.notion.com'
const owner = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const space = '33333333-3333-4333-8333-333333333333'
const view = '44444444-4444-4444-8444-444444444444'
const saved = '55555555-5555-4555-8555-555555555555'
const denied = '66666666-6666-4666-8666-666666666666'
const wrongSpace = '77777777-7777-4777-8777-777777777777'
const recent = '88888888-8888-4888-8888-888888888888'

function command() {
  const result = notionLibraryFeeds[0]?.commands.F6
  if (result?.driver !== 'local') throw new Error('Missing Notion Library reader')
  return result
}

function granted(value: object, role = 'reader') {
  return { role, value }
}

function account(userId: string, favorites: readonly string[] = [saved, denied]) {
  const wrap = (value: object) => ({ value: granted(value, 'editor') })
  return {
    __version__: 3,
    notion_user: { [userId]: wrap({ id: userId, email: 'private@example.test' }) },
    user_root: { [userId]: wrap({ id: userId, space_view_pointers: [{ id: view, spaceId: space }] }) },
    space_view: { [view]: wrap({ id: view, space_id: space, parent_id: userId, alive: true, bookmarked_pages: favorites }) },
  }
}

function documentAt(url = origin + '/robots.txt') {
  const dom = new JSDOM('', { url, runScripts: 'outside-only' })
  dom.window.document.cookie = `notion_user_id=${owner}`
  const page = feedPageFixture({
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { dom, page }
}

it('reads distinct Favorites and Recents under the active user and workspace', async () => {
  const { dom, page } = documentAt()
  const reader = command()
  const firstVisit = 1793948000000
  const latestVisit = firstVisit + 2000
  const payload = { users: { [owner]: account(owner), [other]: account(other, [wrongSpace]) } }
  const sessionFetch = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    const headers = new Headers(init?.headers)
    const body = jsonBody(init?.body)
    expect(url.origin).toBe(origin)
    expect(init?.method).toBe('POST')
    expect(headers.get('authorization')).toBeNull()
    if (url.pathname === '/api/v3/getSpaces') {
      expect(body).toEqual({})
      return Response.json(payload)
    }
    expect(headers.get('x-notion-active-user-header')).toBe(owner)
    expect(headers.get('x-notion-space-id')).toBe(space)
    if (url.pathname === '/api/v3/getRecentPageVisits') {
      const timestamp: unknown = expect.any(Number)
      expect(body).toEqual({ spaceId: space, limit: 20, beforeTimestamp: timestamp })
      return Response.json({ pages: [
        { id: saved, visitedAt: firstVisit }, { id: denied, visitedAt: firstVisit },
        { id: wrongSpace, visitedAt: latestVisit }, { id: recent, visitedAt: latestVisit },
      ] })
    }
    expect(url.pathname).toBe('/api/v3/getRecordValues')
    expect(body).toHaveProperty('requests', [saved, denied, wrongSpace, recent].map(id => ({ table: 'block', id, spaceId: space })))
    const block = (id: string, type: string, title: string, spaceId = space) => ({ id, type, alive: true, space_id: spaceId,
      properties: { title: [[title]] } })
    return Response.json({ results: [
      granted(block(saved, 'page', 'Saved page')), granted(block(denied, 'page', 'Revoked'), 'none'),
      granted(block(wrongSpace, 'page', 'Other space', other)), granted(block(recent, 'collection_view_page', 'Recent database')),
    ] })
  })
  try {
    const rowUrl = (id: string) => `${origin}/${id.replaceAll('-', '')}`
    expect(reader.origin).toBe(origin + '/robots.txt')
    expect(notionLibraryFeeds[0]?.loginUrl).toBe(origin + '/login')
    expect(await reader.read({ page, args: {}, fetch: vi.fn(), sessionFetch })).toEqual([
      { id: `favorite:${space}:${saved}`, title: 'Saved page', url: rowUrl(saved), summary: 'Notion Favorites' },
      { id: `recent:${space}:${recent}`, title: 'Recent database', url: rowUrl(recent), summary: 'Notion Recents', publishedAt: new Date(latestVisit).toISOString() },
      { id: `recent:${space}:${saved}`, title: 'Saved page', url: rowUrl(saved), summary: 'Notion Recents', publishedAt: new Date(firstVisit).toISOString() },
    ])
    expect(sessionFetch).toHaveBeenCalledTimes(4)
    const probe = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
    const actor = reader.authCookies?.verifyActor
    expect(await actor?.(probe, origin)).toMatch(/^[a-f0-9]{64}$/)
    expect(probe).toHaveBeenCalledWith(new URL('/api/v3/getSpaces', origin), { method: 'POST' })
  } finally {
    dom.window.close()
  }
})

it('fences an account switch or provider logout across a read', async () => {
  const { dom, page } = documentAt()
  const reader = command()
  const users = { [owner]: account(owner, []) }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(users))
    .mockImplementationOnce(async () => {
      dom.window.document.cookie = `notion_user_id=${other}`
      return Response.json({ pages: [] })
    })
    .mockResolvedValueOnce(Response.json(users))
    .mockResolvedValueOnce(Response.json({ pages: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const context = { page, args: {}, fetch: vi.fn(), sessionFetch: fetch }
  try {
    await expect(reader.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(2)
    dom.window.document.cookie = `notion_user_id=${owner}`
    await expect(reader.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(5)
  } finally {
    dom.window.close()
  }
})

it('requires server-confirmed user records and never converts an unknown dataset into an empty collection', async () => {
  const { dom, page } = documentAt()
  const reader = command()
  const users = { [owner]: account(owner, []) }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ [owner]: { user_root: {} } }))
    .mockResolvedValueOnce(Response.json(users))
    .mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(Response.json(users))
    .mockResolvedValueOnce(Response.json({ pages: [] }))
    .mockResolvedValueOnce(Response.json(users))
  const context = { page, args: {}, fetch: vi.fn(), sessionFetch: fetch }
  try {
    await expect(reader.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader.read(context)).rejects.toThrow('Invalid Notion Recents')
    await expect(reader.read(context)).resolves.toEqual([])
  } finally {
    dom.window.close()
  }
})

it('loads a missing workspace view through its own cell before resolving bookmarks', async () => {
  const { dom, page } = documentAt()
  const reader = command()
  const { notion_user } = account(owner)
  const users = { users: { [owner]: { __version__: 3, notion_user } } }
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(requestUrl(input))
    if (url.pathname === '/api/v3/getSpaces') return Response.json(users)
    if (url.pathname === '/api/v3/getRecentPageVisits') return Response.json({ pages: [] })
    expect(url.pathname).toBe('/api/v3/getRecordValues')
    const body = jsonBody(init?.body)
    if (!body || typeof body !== 'object' || !('requests' in body) || !Array.isArray(body.requests)) throw new Error('Missing record requests')
    const row: unknown = body.requests[0]
    if (!row || typeof row !== 'object' || !('table' in row)) throw new Error('Missing record request')
    if (row.table === 'user_root') {
      expect(row).toEqual({ table: 'user_root', id: owner })
      return Response.json({ results: [granted({ id: owner, space_view_pointers: [{ id: view, spaceId: space }] }, 'editor')] })
    }
    expect(new Headers(init?.headers).get('x-notion-space-id')).toBe(space)
    expect(row).toEqual({ table: 'space_view', id: view, spaceId: space })
    return Response.json({ results: [granted({ id: view, parent_id: owner, space_id: space, bookmarked_pages: [] }, 'editor')] })
  })
  try {
    await expect(reader.read({ page, args: {}, fetch: vi.fn(), sessionFetch: fetch })).resolves.toEqual([])
    expect(fetch).toHaveBeenCalledTimes(5)
  } finally {
    dom.window.close()
  }
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}

function jsonBody(body: RequestInit['body']): unknown {
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  return JSON.parse(body)
}
