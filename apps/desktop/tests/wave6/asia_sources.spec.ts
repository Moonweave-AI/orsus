/** Regional account isolation and exact saved-item reads for Investing.com. */
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { investingSavedInstrumentFeeds } from '../../src/feed-sources/wave6/asia_sources.ts'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function context(origin: string, transport: typeof fetch, actorIds = [369, 369]) {
  let calls = 0
  return {
    page: feedPageFixture({ evaluate: async (fn: string | ((...args: never[]) => unknown), ...args: unknown[]): Promise<unknown> => {
      if (typeof fn !== 'function') throw new Error('Expected browser evaluator')
      const userId = actorIds[Math.min(calls++, actorIds.length - 1)]
      const dom = new JSDOM(`<script id="__NEXT_DATA__">${JSON.stringify({ page: '/', props: { pageProps: { state: {
        authStore: { isLoggedIn: true, sessionId: 'fixture.session', user: { userId } },
      } } } })}</script>`, { url: origin + '/' })
      return runInNewContext(`(${fn.toString()})(...args)`, { location: dom.window.location, document: dom.window.document, args })
    } }),
    args: {}, fetch: () => { throw new Error('Unexpected direct request') }, sessionFetch: transport,
  } satisfies Parameters<LocalFeedReader>[0]
}

const portfolio = { id: 52, name: 'Tech', portfolio_type: 'watchlist', pair_ids: [6408] }
const instrument = { id: 6408, short_name: 'Apple', display_symbol: 'AAPL', link: '/equities/apple-computer-inc',
  price: { last: 200, change_percent: 1.5, last_price_timestamp: '2026-11-07T00:00:00Z' }, currency_code: 'USD' }
function command(sourceIndex: number, detail = false) {
  const source = investingSavedInstrumentFeeds[sourceIndex]!
  const operation = detail ? source.detail?.command : source.commands.F6
  if (operation?.driver !== 'local') throw new Error('Missing saved instrument reader')
  return operation
}

describe('Investing.com saved instruments', () => {
  it.each([[0, 'https://www.investing.com', '1'], [1, 'https://cn.investing.com', '6']] as const)(
    'reads the exact retained member using regional source %s', async (index, origin, domain) => {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ portfolios: [portfolio] }))
        .mockResolvedValueOnce(Response.json([instrument]))
      const result = await command(index, true).read({ ...context(origin, transport), args: { id: 'portfolio:52:6408' } })
      expect(result).toEqual([{ id: 'portfolio:52:6408', title: 'Tech · Apple (AAPL)', url: `${origin}/equities/apple-computer-inc`,
        summary: '200 USD · 1.5%', publishedAt: '2026-11-07T00:00:00.000Z',
        content: { text: 'Tech · Watchlist\nApple (AAPL)\nInstrument ID: 6408\n200 USD · 1.5%', format: 'text', truncated: true } }])
      expect(transport.mock.calls[0]?.[1]?.headers).toMatchObject({ 'domain-id': domain, 'ses-id': 'fixture.session' })
      expect(requestUrl(transport.mock.calls[1]?.[0])).toContain(`domain_id=${domain}`)
      expect(transport.mock.calls[1]?.[1]?.headers).not.toHaveProperty('ses-id')
    },
  )

  it('rejects removed membership, incomplete quotes and foreign instrument identities', async () => {
    const read = command(0, true).read
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ portfolios: [portfolio] }))
    await expect(read({ ...context('https://www.investing.com', transport), args: { id: 'portfolio:52:1' } })).rejects.toThrow('no longer saved')
    expect(transport).toHaveBeenCalledTimes(1)
    for (const rows of [[], [{ ...instrument, id: 1 }], [{ ...instrument, link: '//evil.test/stock' }]]) {
      transport.mockReset().mockResolvedValueOnce(Response.json({ portfolios: [portfolio] })).mockResolvedValueOnce(Response.json(rows))
      await expect(read({ ...context('https://www.investing.com', transport), args: { id: 'portfolio:52:6408' } })).rejects.toThrow(/Incomplete|identity/)
    }
  })

  it('reads every portfolio rather than stopping at the first thirty directories', async () => {
    const portfolios = Array.from({ length: 35 }, (_, index) => ({ ...portfolio, id: index + 1 }))
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ portfolios })).mockResolvedValueOnce(Response
      .json([instrument]))
    const result = await command(0).read(context('https://www.investing.com', transport))
    expect(result).toHaveLength(35)
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('rejects account switches and unknown list types without retaining a partial result', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ portfolios: [portfolio] }))
      .mockResolvedValueOnce(Response.json([instrument]))
    await expect(command(0).read(context('https://www.investing.com', transport, [369, 400]))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    transport.mockReset().mockResolvedValueOnce(Response.json({ portfolios: [{ ...portfolio, portfolio_type: 'directory' }] }))
    await expect(command(0).read(context('https://www.investing.com', transport))).rejects.toThrow('portfolio type')
  })
})
