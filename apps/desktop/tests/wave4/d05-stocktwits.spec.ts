import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { stocktwitsForYouFeed } from '../../src/feed-sources/wave4/d05-stocktwits.ts'

const origin = 'https://stocktwits.com'
const feedUrl = 'https://api.stocktwits.com/api/3/for_you/feed?limit=20&page=1'
const command = stocktwitsForYouFeed.commands.F1
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Stocktwits For You reader')
const { read, authPage } = command
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Stocktwits request') }

function pageFor(userData: { id?: number; isAuthenticated?: boolean }, session?: string) {
  const payload = JSON.stringify({ props: { pageProps: { userData } } })
  const dom = new JSDOM(`<script id="__NEXT_DATA__" type="application/json">${payload}</script>`, { url: origin })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  if (session) dom.window.document.cookie = `access_token=${session}`
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected Stocktwits page function')
    return await fn(...args)
  }
  return { page: feedPageFixture({ evaluate }), dom }
}

function response() {
  return Response.json({
    response: { status: 200 },
    references: { users: { 123: { id: 123, username: 'Dr_Stoxx' } }, stocks: {} },
    items: [
      { type: 'post', data: { id: 668303951, body: 'First line\nSecond line', user_id: 123, created_at: '2026-11-05T17:10:35Z' } },
      { type: 'ad', data: { id: 200, body: 'Sponsored' } },
      { type: 'post', data: { id: 668303949, body: 'Another post', user: { username: 'market_writer' }, created_at: '2026-11-04T17:10:35Z' } },
    ],
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('Stocktwits native For You', () => {
  it('keeps the publisher post order and resolves referenced authors', async () => {
    const { page } = pageFor({ id: 321 }, 'account%2Ftoken')
    const network = vi.fn<typeof fetch>().mockResolvedValue(response())
    vi.stubGlobal('fetch', network)
    await expect(authPage.verifyActor(page)).resolves.toBe('321')
    await expect(read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: '668303951', title: 'First line Second line', url: `${origin}/Dr_Stoxx/message/668303951`, publishedAt: '2026-11-05T17:10:35.000Z' },
      { id: '668303949', title: 'Another post', url: `${origin}/market_writer/message/668303949`, publishedAt: '2026-11-04T17:10:35.000Z' },
    ])
    expect(network).toHaveBeenCalledExactlyOnceWith(feedUrl, expect.objectContaining({
      credentials: 'omit', redirect: 'error', headers: { accept: 'application/json', authorization: 'OAuth account/token' },
    }))
  })

  it('requires the provider account before fetching and discards a replaced token', async () => {
    const network = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', network)
    const guest = pageFor({ isAuthenticated: false }, 'old-token')
    await expect(read({ ...guest, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(network).not.toHaveBeenCalled()
    const current = pageFor({ id: 321, isAuthenticated: true }, 'initial-token')
    network.mockImplementationOnce(async () => {
      current.dom.window.document.cookie = 'access_token=replacement-token'
      return response()
    })
    await expect(read({ ...current, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('separates a challenge response from an empty provider feed', async () => {
    const { page } = pageFor({ id: 321, isAuthenticated: true }, 'owner-token')
    const network = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<title>Just a moment...</title>', { status: 403 }))
      .mockResolvedValueOnce(Response.json({ response: { status: 200 }, items: [] }))
    vi.stubGlobal('fetch', network)
    await expect(read({ page, args: {}, fetch: noFetch })).rejects.toThrow('response unavailable')
    await expect(read({ page, args: {}, fetch: noFetch })).resolves.toEqual([])
  })

  it('reads the current account’s Following stream in native entry order', async () => {
    const command = stocktwitsForYouFeed.commands.F2
    if (command?.driver !== 'local') throw new Error('Expected the Stocktwits Following reader')
    const { page } = pageFor({ id: 321, isAuthenticated: true }, 'owner-token')
    const post = { id: 668303951, body: 'An update from a followed author', user: { username: 'Dr_Stoxx' }, created_at: '2026-11-05T17:10:35Z' }
    const network = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      entries: [
        { type: 'conversation-thread', entries: [
          { type: 'timeline-message', message_id: post.id },
          { type: 'conversation-message', message_id: 10 },
        ] },
        { type: 'timeline-message', message_id: 11 },
      ],
      messages: { [post.id]: post, 11: { ...post, id: 12 } },
    }))
    vi.stubGlobal('fetch', network)
    await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: String(post.id), title: post.body, url: `${origin}/Dr_Stoxx/message/${post.id}`, publishedAt: '2026-11-05T17:10:35.000Z' },
    ])
    expect(network.mock.calls[0]?.[0]).toBe('https://api.stocktwits.com/api/2/streams/v2/following')
  })
})
