import { webcrypto } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { wave4Feeds } from '../src/feed-sources/wave4/registry.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://pocketcasts.com'
const PODCAST = '0afa1ea0-d304-013a-d98f-0acc26574db2'
const EPISODE = '46002fcb-8a68-4ce9-8240-43d25fdd3ec5'
const TOKEN = 'test-web-session'
const article = {
  uuid: EPISODE, podcastUuid: PODCAST, podcastTitle: 'Followed show', title: 'Episode', starred: true,
  published: '2025-01-16T01:31:00Z', url: 'https://example.test/private.mp3?token=private-audio-key',
}

function selected(flow: 'F2' | 'F5' | 'F6') {
  const source = wave4Feeds.find(value => value.sourceName === 'Pocket Casts')
  const reader = source?.commands[flow]
  if (reader?.driver !== 'local') throw new Error('Missing Pocket Casts reader')
  return reader
}

function pageOf(fetch: typeof globalThis.fetch, url = ORIGIN + '/play') {
  const dom = new JSDOM('', { url, runScripts: 'outside-only' })
  const setToken = (accessToken: string) => {
    dom.window.document.cookie = 'auth=' + encodeURIComponent(JSON.stringify({ accessToken, tokenType: 'Bearer', refreshToken: 'fixture-refresh' }))
  }
  setToken(TOKEN)
  Object.assign(dom.window, { fetch, TextEncoder, TextDecoder })
  Object.defineProperty(dom.window.crypto, 'subtle', { value: webcrypto.subtle })
  const page = feedPageFixture({
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { dom, page, setToken }
}

function reply(path: string) {
  switch (path) {
    case '/subscription/status': return { paid: 0 }
    case '/user/podcast/list': return { podcasts: [{ uuid: PODCAST, title: 'Followed show', author: 'Publisher' }] }
    case '/user/starred':
    case '/user/history':
    case '/user/new_releases': return { episodes: [article, article, { ...article, uuid: 'wrong-format' }] }
    default: throw new Error('Unexpected request')
  }
}

it('registers the account collections and refuses to read without a Web Player session', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { dom, page } = pageOf(fetch)
  try {
    dom.window.document.cookie = 'auth=; Max-Age=0'
    for (const flow of ['F2', 'F5', 'F6'] as const) {
      const reader = selected(flow)
      expect(reader.authentication).toBe('required')
      expect(reader.authPage?.url).toBe(`${ORIGIN}/play`)
      await expect(reader.authPage?.verifyActor(page)).resolves.toBeNull()
      await expect(reader.read({ page, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    }
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    dom.window.close()
  }
})

it('reads exact followed podcasts, new releases, stars and history through the saved Web Player account', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe('https://api.pocketcasts.com')
    expect(init?.credentials).toBe('omit')
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeTruthy()
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + TOKEN)
    expect(init?.method).toBe(url.pathname === '/subscription/status' ? 'GET' : 'POST')
    expect(init?.body).toBe(url.pathname === '/user/podcast/list' ? '{"v":1}' : undefined)
    return Response.json(reply(url.pathname))
  })
  const { dom, page } = pageOf(fetch)
  try {
    const followed = selected('F2')
    const context = { page, args: {}, fetch: vi.fn() }
    const actor = await followed.authPage?.verifyActor(page)
    expect(actor).toMatch(/^[a-f0-9]{64}$/)
    expect(actor).not.toContain(TOKEN)
    expect(await followed.read(context)).toEqual([
      { id: 'followed:' + PODCAST, title: 'Followed show', summary: 'Followed podcast · Publisher', url: `${ORIGIN}/podcasts/${PODCAST}` },
      { id: 'new:' + EPISODE, title: 'Episode', summary: 'New release · Followed show',
        url: `${ORIGIN}/podcasts/${PODCAST}/${EPISODE}`, publishedAt: article.published },
    ])
    expect(await selected('F5').read(context)).toEqual([{
      id: 'new:' + EPISODE, title: 'Episode', summary: 'New release · Followed show',
      url: `${ORIGIN}/podcasts/${PODCAST}/${EPISODE}`, publishedAt: article.published,
    }])
    const f6 = await selected('F6').read(context)
    expect(f6).toEqual([
      { id: 'starred:' + EPISODE, title: 'Episode', summary: 'Starred episode · Followed show',
        url: `${ORIGIN}/podcasts/${PODCAST}/${EPISODE}`, publishedAt: article.published },
      { id: 'history:' + EPISODE, title: 'Episode', summary: 'Listening history · Followed show',
        url: `${ORIGIN}/podcasts/${PODCAST}/${EPISODE}`, publishedAt: article.published },
    ])
    expect(JSON.stringify(f6)).not.toMatch(/private-audio-key|fixture-refresh/)
    expect(fetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/subscription/status',
      '/subscription/status', '/user/podcast/list', '/user/new_releases', '/subscription/status',
      '/subscription/status', '/user/new_releases', '/subscription/status',
      '/subscription/status', '/user/starred', '/user/history', '/subscription/status',
    ])
  } finally {
    dom.window.close()
  }
})

it('rejects a changed account, a revoked session, provider denials and foreign documents', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { dom, page, setToken } = pageOf(fetch)
  const foreign = pageOf(fetch, 'https://other.example/play')
  const reader = selected('F6')
  const read = (pageToRead = page) => reader.read({ page: pageToRead, args: {}, fetch: vi.fn() })
  try {
    await expect(read(foreign.page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(reader.authPage?.verifyActor(page)).resolves.toBeNull()
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(read()).rejects.toThrow('Pocket Casts request rejected')
    fetch.mockImplementation(async (target) => {
      const path = new URL(requestUrl(target)).pathname
      return path === '/user/history' ? new Response(null, { status: 403 }) : Response.json(reply(path))
    })
    await expect(read()).rejects.toThrow('Pocket Casts request rejected')
    fetch.mockImplementation(async (target) => {
      const path = new URL(requestUrl(target)).pathname
      if (path === '/user/history') setToken('different-owner-token')
      return Response.json(reply(path))
    })
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockImplementation(async (target) => {
      const path = new URL(requestUrl(target)).pathname
      return Response.json(path === '/user/history' ? { unrelated: [] } : reply(path))
    })
    await expect(read()).rejects.toThrow('Invalid Pocket Casts collection')
  } finally {
    dom.window.close()
    foreign.dom.window.close()
  }
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
