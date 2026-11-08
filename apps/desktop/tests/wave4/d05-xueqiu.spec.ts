import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { xueqiuStockFeeds } from '../../src/feed-sources/wave4/d05-xueqiu.ts'

const origin = 'https://www.xueqiu.com'
const discussion = xueqiuStockFeeds.commands.F3!
const popularity = xueqiuStockFeeds.commands.F4!
const recommended = xueqiuStockFeeds.commands.F1!
const favorites = xueqiuStockFeeds.commands.F6!
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Snowball request') }

afterEach(() => vi.unstubAllGlobals())

function requestHref(input: RequestInfo | URL | undefined): string | undefined {
  return typeof input === 'string' || input === undefined ? input : input instanceof URL ? input.href : input.url
}

function evaluate<T>(fn: string): Promise<T>
function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
  if (typeof fn !== 'function') throw new Error('Expected actor check')
  return await fn(...args)
}

function login() {
  const dom = new JSDOM('', { url: origin })
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('location', dom.window.location)
  const network = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', network)
  return { dom, network, page: feedPageFixture({ evaluate }) }
}

describe('Snowball stock feeds', () => {
  it('separates the signed-in discussion path from the public popularity ranking', () => {
    expect(discussion).toMatchObject({ authentication: 'required', input: { kind: 'community' } })
    expect(popularity).toMatchObject({ authentication: 'anonymous' })
  })

  it('requires a fresh non-guest actor and rejects a replaced account', async () => {
    const { dom, network } = login()
    const verify = discussion.authPage!.verifyActor
    dom.window.document.cookie = 'u=123'
    dom.window.document.cookie = 'cookiesu=123'
    await expect(verify({ evaluate })).resolves.toBeNull()
    expect(network).not.toHaveBeenCalled()
    dom.window.document.cookie = 'u=456'
    network.mockResolvedValueOnce(Response.json({ error_code: 0, data: { stocks: [] } }))
      .mockImplementationOnce(async () => {
        dom.window.document.cookie = 'u=789'
        return Response.json({ error_code: 0, data: { stocks: [] } })
      })
    await expect(verify({ evaluate })).resolves.toBe('456')
    await expect(verify({ evaluate })).resolves.toBeNull()
  })

  it('uses exact stock-scoped discussions and does not classify a WAF page as empty', async () => {
    if (discussion.driver !== 'local') throw new Error('Expected local Snowball discussion')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ list: [
        { id: '410918273', description: '<p>个股讨论</p>', created_at: 1793953400000, user: { id: '9254321001' } },
        { id: 'invalid', description: 'ignored', user: { id: '9254321001' } },
      ] }))
      .mockResolvedValueOnce(new Response('<title>访问提示 - 雪球</title>', { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error_code: '400016' }))
    const context = { page: null, args: { symbol: 'sh600519' }, sessionFetch, fetch: noFetch }
    await expect(discussion.read(context)).resolves.toEqual([{
      id: '410918273', title: '个股讨论', url: `${origin}/9254321001/410918273`, publishedAt: new Date(1793953400000).toISOString(),
    }])
    expect(requestHref(sessionFetch.mock.calls[0]?.[0])).toBe(`${origin}/query/v1/symbol/search/status?symbol=SH600519&count=20&page=1&sort=time`)
    await expect(discussion.read(context)).rejects.toThrow('response unavailable')
    await expect(discussion.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('uses the native popularity list type and keeps rank, security identity and link', async () => {
    if (popularity.driver !== 'local') throw new Error('Expected local Snowball rank')
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error_code: 0, data: {
      items: [{ symbol: 'SZ300308', name: '中际旭创', current: 448, value: 8730 }],
    } }))
    await expect(popularity.read({ page: null, args: {}, sessionFetch, fetch: noFetch })).resolves.toEqual([{
      id: 'SZ300308', title: '中际旭创', summary: '人气榜第 1 名', url: `${origin}/S/SZ300308`,
    }])
    expect(requestHref(sessionFetch.mock.calls[0]?.[0])).toBe('https://stock.xueqiu.com/v5/stock/hot_stock/list.json?size=20&type=10')
  })

  it('reads the native recommendation category in publisher order', async () => {
    if (recommended.driver !== 'local') throw new Error('Expected local Snowball recommendations')
    expect(recommended.authPage).toBe(discussion.authPage)
    const first = { id: 410918273, title: '推荐讨论', user: { id: 9254321001 } }
    const second = { id: 410918274, description: '<p>话题文章</p>', user: { id: 9254321002 } }
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      list: [{ original_status: first }, { data: JSON.stringify(second) }], next_max_id: -1,
    }))
    await expect(recommended.read({ page: null, args: {}, sessionFetch, fetch: noFetch })).resolves.toEqual([
      { id: '410918273', title: '推荐讨论', url: `${origin}/9254321001/410918273` },
      { id: '410918274', title: '话题文章', url: `${origin}/9254321002/410918274` },
    ])
    expect(requestHref(sessionFetch.mock.calls[0]?.[0])).toBe(`${origin}/v4/statuses/public_timeline_by_category.json?since_id=-1&max_id=-1&count=20&category=200&required_status=1`)
  })

  it('uses the verified owner UID and native cursor for saved posts and discards a changed account', async () => {
    if (favorites.driver !== 'local') throw new Error('Expected local Snowball favorites')
    const { dom, network, page } = login()
    dom.window.document.cookie = 'u=456'
    network.mockImplementation(async () => Response.json({ error_code: 0, data: { stocks: [] } }))
    const post = { id: '410918273', title: '已收藏', user: { id: '9254321001' }, created_at: 1793953400000 }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [post], next_max_id: 1358912899000 }))
      .mockResolvedValueOnce(Response.json({ items: [post], next_max_id: -1 }))
    const context = { page, args: {}, sessionFetch, fetch: noFetch }
    await expect(favorites.read(context)).resolves.toEqual([
      { id: post.id, title: post.title, url: `${origin}/9254321001/${post.id}`, publishedAt: new Date(post.created_at).toISOString() },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestHref(url))).toEqual([
      `${origin}/statuses/favorites.json?since_id=-1&max_id=-1&size=20&user_id=456`,
      `${origin}/statuses/favorites.json?since_id=-1&max_id=1358912899000&size=20&user_id=456`,
    ])
    sessionFetch.mockImplementationOnce(async () => {
      dom.window.document.cookie = 'u=789'
      return Response.json({ items: [post], next_max_id: -1 })
    })
    await expect(favorites.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
