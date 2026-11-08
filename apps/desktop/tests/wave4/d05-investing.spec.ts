import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { investingChinaWatchlists, investingEnglishAuthorNotifications } from '../../src/feed-sources/wave4/d05-investing.ts'

const home = 'https://cn.investing.com/'
const command = investingChinaWatchlists.commands.F2
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Investing.com watchlist reader')
const { read, authPage } = command
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Investing.com request') }
const englishHome = 'https://www.investing.com/'
const authorCommand = investingEnglishAuthorNotifications.commands.F2
if (authorCommand?.driver !== 'local' || !authorCommand.authPage) throw new Error('Expected the Investing.com author reader')

function pageFor(state?: object, url = home, accessToken?: string) {
  const content = state
    ? `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ page: '/', props: { pageProps: { state, accessToken } } })}</script>`
    : '<title>Just a moment...</title>'
  const dom = new JSDOM(content, { url })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected Investing.com document evaluator')
    return await fn(...args)
  }
  return feedPageFixture({ evaluate })
}

afterEach(() => vi.unstubAllGlobals())

describe('Chinese Investing.com native watchlists', () => {
  it('reads native owner watchlists and resolves the requested instruments in the publisher browser', async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json([
      {
        id: 6408, short_name: '苹果', display_symbol: 'AAPL', link: '/equities/apple-computer-inc', currency_code: 'USD',
        price: { last: 344.17, change_percent: -1.53, last_price_timestamp: '2026-11-05T20:59:59Z' },
      },
      { id: 166, short_name: '标普500指数', display_symbol: 'US500', link: '/indices/us-spx-500' },
    ]))
    vi.stubGlobal('fetch', provider)
    const page = pageFor({
      authStore: { isLoggedIn: true, user: { userId: 369 } },
      portfolioStore: {
        watchlists: [{ id: 52, name: '观察名单', portfolio_type: 'watchlist', pair_ids: [6408, 166, 6408] }],
        holdings: [{ id: 53, name: '持仓', portfolio_type: 'position', pair_ids: [9999] }],
      },
      guestsHpWatchlistStore: { instruments: [999] },
    })
    expect(investingChinaWatchlists.loginUrl).toBe(`${home}portfolio/`)
    await expect(authPage.verifyActor(page)).resolves.toBe('369')
    await expect(read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: 'watchlist:52', title: '观察名单', url: `${home}portfolio/` },
      {
        id: 'watchlist:52:6408', title: '观察名单 · 苹果 (AAPL)', url: `${home}equities/apple-computer-inc`,
        summary: '344.17 USD · -1.53%', publishedAt: '2026-11-05T20:59:59.000Z',
      },
      { id: 'watchlist:52:166', title: '观察名单 · 标普500指数 (US500)', url: `${home}indices/us-spx-500` },
    ])
    expect(provider).toHaveBeenCalledOnce()
    const input = provider.mock.calls[0]?.[0]
    if (input === undefined) throw new Error('Expected the native provider request')
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toBe(
      'https://endpoints.investing.com/pd-instruments/v1/instruments?instrument_ids=6408&instrument_ids=166&domain_id=6&strict=false',
    )
    expect(provider.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error' })
  })

  it('preserves known memberships when public instrument data is missing or does not match', async () => {
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([{ id: 6408, short_name: '苹果', display_symbol: 'AAPL', link: '//unrelated.example/aapl' }]))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
    vi.stubGlobal('fetch', provider)
    const page = pageFor({
      authStore: { isLoggedIn: true, user: { userId: 369 } },
      portfolioStore: { watchlists: [{ id: 52, name: '观察名单', portfolio_type: 'watchlist', pair_ids: [6408] }] },
    })
    for (const _ of [0, 1]) {
      await expect(read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
        { id: 'watchlist:52', title: '观察名单', url: `${home}portfolio/` },
        { id: 'watchlist:52:6408', title: '观察名单 · 标的编号 6408' },
      ])
    }
  })

  it('distinguishes a signed-out guest and blocked page from an empty watchlist', async () => {
    const args = { args: {}, fetch: noFetch }
    await expect(read({ ...args, page: pageFor({ authStore: { isLoggedIn: false }, portfolioStore: { watchlists: [] } }) }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read({ ...args, page: pageFor() })).rejects.toThrow('account page unavailable')
    await expect(read({ ...args, page: pageFor({ authStore: { isLoggedIn: true, user: { userId: 369 } },
      portfolioStore: { watchlists: [] } }) }))
      .resolves.toEqual([])
  })
})

describe('English Investing.com author alerts', () => {
  function token(userId: number) {
    const claims = { user_id: userId, exp: Math.floor(Date.now() / 1000) + 1000 }
    return `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`
  }

  it('keeps article notifications whose verified publisher author is actively followed', async () => {
    const bearer = token(369)
    const page = pageFor({ authStore: { isLoggedIn: true, user: { userId: 369 } } }, englishHome, bearer)
    const news = '/analysis/a-democratic-midterm-win-could-leave-america-with-a-40-trillion-hangover-200690760'
    const unrelated = '/news/economy-news/ai-wipeout-in-focus-5006806'
    const published = '2026-11-03T17:54:53Z'
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([
        { id: 'a1', domain_id: 1, author_id: 17, is_active: true },
        { id: 'a2', domain_id: 1, author_id: 18, is_active: false },
        { id: 'a3', domain_id: 6, author_id: 18, is_active: true },
      ]))
      .mockResolvedValueOnce(Response.json({ items: [
        { site_url: `${englishHome.slice(0, -1)}${news}?alert=author` },
        { site_url: news }, { site_url: unrelated }, { site_url: '/equities/apple-computer-inc' },
        { site_url: 'https://unrelated.example' + news },
      ] }))
      .mockResolvedValueOnce(Response.json({
        id: 200690760, article_type: 'analysis', domain_id: 1, created_by: 17, link: news,
        title: 'A Democratic Midterm Win Could Leave America With a $40 Trillion Hangover', published_at: published,
      }))
      .mockResolvedValueOnce(Response.json({
        id: 5006806, article_type: 'news', domain_id: 1, created_by: 18, link: unrelated, title: 'Unfollowed author', published_at: published,
      }))
    vi.stubGlobal('fetch', provider)
    await expect(authorCommand.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([{
      id: 'analysis:200690760', title: 'A Democratic Midterm Win Could Leave America With a $40 Trillion Hangover',
      url: englishHome.slice(0, -1) + news, publishedAt: '2026-11-03T17:54:53.000Z',
    }])
    expect(provider.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      'https://endpoints.investing.com/alerts/v1/personal-alerts/authors',
      'https://endpoints.investing.com/alerts/v1/personal-alerts/feed?limit=100',
      'https://endpoints.investing.com/news-delivery/api/v2/articles/delivery/domains/1/analysis/200690760?body_format=link',
      'https://endpoints.investing.com/news-delivery/api/v2/articles/delivery/domains/1/news/5006806?body_format=link',
    ])
    expect(provider.mock.calls.every(([, options]) => options?.credentials === 'omit'
      && new Headers(options.headers).get('authorization') === 'Bearer ' + bearer)).toBe(true)
  })

  it('rejects an old account token before contacting native alerts and distinguishes provider sign-out', async () => {
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
    vi.stubGlobal('fetch', provider)
    const state = { authStore: { isLoggedIn: true, user: { userId: 369 } } }
    const context = { args: {}, fetch: noFetch }
    await expect(authorCommand.read({ ...context, page: pageFor(state, englishHome, token(20)) })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    expect(provider).not.toHaveBeenCalled()
    await expect(authorCommand.read({ ...context, page: pageFor(state, englishHome, token(369)) })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
  })
})
