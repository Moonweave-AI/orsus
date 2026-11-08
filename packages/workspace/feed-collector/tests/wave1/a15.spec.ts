import { describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '../../src/catalog.ts'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a15.ts'
import type { FeedFlow } from '../../src/types.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function parse(sourceName: string, flow: FeedFlow): (body: string) => readonly unknown[] {
  const route = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  if (!route?.parse) throw new Error(`Missing ${sourceName} ${flow}`)
  return route.parse
}

describe('wave 1 group a15 public feeds', () => {
  it('registers https routes for catalog flows', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['Zenodo', 'F4'], ['Zenodo', 'F5'], ['CoinGecko', 'F5'], ['CoinMarketCap', 'F4'], ['CoinMarketCap', 'F5'],
      ['Stocktwits', 'F1'], ['Stocktwits', 'F4'], ['TradingView', 'F1'], ['TradingView', 'F3'], ['TradingView', 'F4'],
      ['TradingView', 'F5'], ['AniList', 'F1'], ['AniList', 'F3'], ['AniList', 'F4'], ['AniList', 'F5'],
    ])
    for (const route of publicRoutes) {
      expect(feedCatalog.find(source => source.name === route.sourceName)?.flows).toContain(route.flow)
      const url = new URL(route.url)
      expect(url.protocol).toBe('https:')
      expect(url.username).toBe('')
      expect(url.password).toBe('')
      expect(() => route.parse!('{}')).toThrow()
    }
    expect(publicRoutes.find(route => route.sourceName === 'TradingView' && route.flow === 'F4')?.postJson).toContain('"sortBy":"volume"')
    expect(publicRoutes.find(route => route.sourceName === 'CoinMarketCap' && route.flow === 'F5')?.url).toContain('sortBy=date_added')
  })

  it('parses Zenodo records and a selected community', () => {
    const zenodo = parse('Zenodo', 'F5')
    expect(zenodo(JSON.stringify({ hits: { hits: [
      { id: 12, created: '2026-11-05T00:00:00Z', metadata: { title: ' Paper ' } },
      { id: 1.5, metadata: { title: 'Fraction' } }, { id: 0, metadata: { title: 'Zero' } },
      { id: '12', metadata: { title: 'Text' } }, { id: 13, metadata: { title: ' ' } },
      { id: 14, created: 1, metadata: { title: 'No date' } },
    ] } }))).toEqual([
      { id: '12', title: 'Paper', url: 'https://zenodo.org/records/12', publishedAt: '2026-11-05T00:00:00Z' },
      { id: '14', title: 'No date', url: 'https://zenodo.org/records/14' },
    ])
    const input = inputSources.get('Zenodo')!
    expect(input.resolve('covid-19', 'F2')?.href).toBe('https://zenodo.org/api/records?communities=covid-19&sort=mostrecent&size=20')
    expect(input.resolve('eurosdr_op_test', 'F2')?.searchParams.get('communities')).toBe('eurosdr_op_test')
    expect(input.resolve('-bad', 'F2')).toBeUndefined()
    expect(input.resolve('bad-', 'F2')).toBeUndefined()
    expect(input.resolve('covid-19', 'F4')).toBeUndefined()
    expect(input.parse).toBe(publicRoutes.find(route => route.sourceName === 'Zenodo' && route.flow === 'F5')?.parse)
  })

  it('parses recent CoinGecko and CoinMarketCap rows', () => {
    expect(parse('CoinGecko', 'F5')(JSON.stringify([
      { id: 'zzz-2', name: ' ZZZ ' }, { id: '../bad', name: 'Bad' }, { id: 1, name: 'Number' }, { id: 'ok', name: ' ' },
    ]))).toEqual([{ id: 'zzz-2', title: 'ZZZ', url: 'https://www.coingecko.com/en/coins/zzz-2' }])
    expect(parse('CoinMarketCap', 'F4')(JSON.stringify({ data: { cryptoCurrencyList: [
      { id: 42779, slug: 'anthropic-antcoin-fun', name: ' Anthropic ' },
      { id: 1.5, slug: 'fraction', name: 'Fraction' }, { id: 0, slug: 'zero', name: 'Zero' },
      { id: '1', slug: 'text', name: 'Text' }, { id: 2, slug: '../bad', name: 'Bad' }, { id: 3, slug: 'ok', name: ' ' },
    ] } }))).toEqual([{ id: '42779', title: 'Anthropic', url: 'https://coinmarketcap.com/currencies/anthropic-antcoin-fun' }])
  })

  it('parses Stocktwits messages, symbols, and a selected following list', async () => {
    expect(parse('Stocktwits', 'F1')(JSON.stringify({ messages: [
      { id: 9, body: ' Hello ', created_at: '2026-11-05T00:00:00Z', user: { username: 'Ada' } },
      { id: 1.5, body: 'Fraction', user: { username: 'Ada' } }, { id: 0, body: 'Zero', user: { username: 'Ada' } },
      { id: 10, body: ' ', user: { username: 'Ada' } }, { id: 11, body: 'No user', user: {} },
      { id: 12, body: 'Bad user', user: { username: 'a/b' } }, { id: 13, body: 'Undated', user: { username: 'Ada' } },
    ] }))).toEqual([
      { id: '9', title: 'Hello', url: 'https://stocktwits.com/Ada/message/9', publishedAt: '2026-11-05T00:00:00Z' },
      { id: '13', title: 'Undated', url: 'https://stocktwits.com/Ada/message/13' },
    ])
    expect(parse('Stocktwits', 'F4')(JSON.stringify({ symbols: [
      { symbol: 'BRK.B', title: ' Berkshire ' }, { symbol: 'bad_symbol', title: 'Bad' }, { symbol: 'NVDA', title: ' ' },
    ] }))).toEqual([{ id: 'BRK.B', title: 'Berkshire', url: 'https://stocktwits.com/symbol/BRK.B' }])
    const input = inputSources.get('Stocktwits')!
    expect(input.resolve('BRK.B', 'F3')?.searchParams.get('kind')).toBe('symbol')
    expect(input.resolve('bad_symbol', 'F3')).toBeUndefined()
    expect(input.resolve('Ada', 'F5')?.searchParams.get('kind')).toBe('user')
    expect(input.resolve('Ada', 'F2')?.searchParams.get('kind')).toBe('following')
    expect(input.resolve('BRK.B', 'F5')).toBeUndefined()
    expect(input.resolve('Ada', 'F4')).toBeUndefined()
    const symbol = input.resolve('BRK.B', 'F3')!
    const user = input.resolve('Ada', 'F5')!
    const following = input.resolve('Ada', 'F2')!
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 1, body: 'Symbol', user: { username: 'Ada' } }] }))
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 2, body: 'User', user: { username: 'Ada' } }] }))
      .mockResolvedValueOnce(Response.json({ user: { id: 170 }, messages: [] }))
      .mockResolvedValueOnce(Response.json({ users: [{ username: 'Ada', name: ' Ada ' }, { username: 'NoName' }, { username: 'Blank', name: ' ' }, { username: 'bad/name', name: 'Bad' }] }))
    expect(await input.readFixed!(symbol, fetch)).toEqual([{ id: '1', title: 'Symbol', url: 'https://stocktwits.com/Ada/message/1' }])
    expect(await input.readFixed!(user, fetch)).toEqual([{ id: '2', title: 'User', url: 'https://stocktwits.com/Ada/message/2' }])
    expect(await input.readFixed!(following, fetch)).toEqual([
      { id: 'Ada', title: 'Ada', url: 'https://stocktwits.com/Ada' },
      { id: 'NoName', title: 'NoName', url: 'https://stocktwits.com/NoName' },
      { id: 'Blank', title: 'Blank', url: 'https://stocktwits.com/Blank' },
    ])
    expect(requestUrl(fetch.mock.calls[2]?.[0])).toBe('https://api.stocktwits.com/api/2/streams/user/Ada.json')
    expect(requestUrl(fetch.mock.calls[3]?.[0])).toBe('https://api.stocktwits.com/api/2/graph/following/170.json')
    fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }))
    await expect(input.readFixed!(symbol, fetch)).rejects.toThrow('Stocktwits returned HTTP 503')
    fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }))
    await expect(input.readFixed!(user, fetch)).rejects.toThrow('Stocktwits returned HTTP 503')
    fetch.mockResolvedValueOnce(Response.json({ user: { id: '170' } }))
    await expect(input.readFixed!(following, fetch)).rejects.toThrow('Invalid Stocktwits profile')
    fetch.mockResolvedValueOnce(Response.json({ user: { id: 0 } }))
    await expect(input.readFixed!(following, fetch)).rejects.toThrow('Invalid Stocktwits profile')
    fetch.mockResolvedValueOnce(Response.json({ user: { id: 170 } }))
    fetch.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    await expect(input.readFixed!(following, fetch)).rejects.toThrow('Stocktwits returned HTTP 404')
    fetch.mockResolvedValueOnce(Response.json({ user: { id: 170 } }))
    fetch.mockResolvedValueOnce(Response.json({}))
    await expect(input.readFixed!(following, fetch)).rejects.toThrow('Invalid Stocktwits following')
    await expect(input.readFixed!(new URL('https://api.stocktwits.com/feed?kind=symbol'), fetch)).rejects.toThrow('Invalid Stocktwits feed')
    await expect(input.readFixed!(new URL('https://api.stocktwits.com/feed?kind=no&id=Ada'), fetch)).rejects.toThrow('Invalid Stocktwits feed')
    expect(() => parse('Stocktwits', 'F4')('{"users":[]}')).toThrow('Invalid Stocktwits symbols')
    expect(() => parse('Stocktwits', 'F1')('{"symbols":[]}')).toThrow('Invalid Stocktwits messages')
  })

  it('parses TradingView ideas, scans, and a selected author', () => {
    const ideas = JSON.stringify({ data: { ideas: { data: { items: [
      { id: 7, name: ' Setup ', chart_url: 'https://www.tradingview.com/chart/ES1!/abc', created_at: '2026-11-05T00:00:00Z' },
      { id: 1.5, name: 'Fraction', chart_url: 'https://www.tradingview.com/chart/ES1!/abc' },
      { id: 0, name: 'Zero', chart_url: 'https://www.tradingview.com/chart/ES1!/abc' },
      { id: 8, name: ' ', chart_url: 'https://www.tradingview.com/chart/ES1!/abc' },
      { id: 9, name: 'Offsite', chart_url: 'https://example.com/chart/ES1!/abc' },
      { id: 10, name: 'Undated', chart_url: 'https://www.tradingview.com/chart/SPY/def' },
    ] } } } })
    expect(parse('TradingView', 'F1')(ideas)).toEqual([
      { id: '7', title: 'Setup', url: 'https://www.tradingview.com/chart/ES1!/abc', publishedAt: '2026-11-05T00:00:00Z' },
      { id: '10', title: 'Undated', url: 'https://www.tradingview.com/chart/SPY/def' },
    ])
    expect(parse('TradingView', 'F4')(JSON.stringify({ data: [
      { s: 'OTC:SEII', d: ['SEII', ' Sharing ', 0.2, 12] },
      { s: 'bad', d: ['X', 'Bad', 1, 2] }, { s: 'NASDAQ:AAPL', d: ['AAPL', ' ', 1, 2] },
      { s: 'NASDAQ:MSFT', d: ['MSFT', 'Microsoft'] }, { s: 'NASDAQ:NVDA', d: ['NVDA', 'NVIDIA', 1, Number.POSITIVE_INFINITY] },
    ] }))).toEqual([
      { id: 'OTC:SEII', title: 'Sharing', url: 'https://www.tradingview.com/symbols/OTC-SEII', summary: 'volume 12' },
      { id: 'NASDAQ:MSFT', title: 'Microsoft', url: 'https://www.tradingview.com/symbols/NASDAQ-MSFT' },
      { id: 'NASDAQ:NVDA', title: 'NVIDIA', url: 'https://www.tradingview.com/symbols/NASDAQ-NVDA' },
    ])
    const input = inputSources.get('TradingView')!
    expect(input.resolve('traddictiv', 'F2')?.href).toBe('https://www.tradingview.com/ideas/search/traddictiv/?component-data-only=1')
    expect(input.resolve('a/b', 'F2')).toBeUndefined()
    expect(input.resolve('traddictiv', 'F4')).toBeUndefined()
    expect(input.parse).toBe(publicRoutes.find(route => route.sourceName === 'TradingView' && route.flow === 'F1')?.parse)
  })

  it('parses AniList charts, lists, and a selected account', async () => {
    expect(parse('AniList', 'F4')(JSON.stringify({ data: { Page: { media: [
      { id: 21, title: { romaji: ' ONE PIECE ' } }, { id: 1.5, title: { romaji: 'Fraction' } },
      { id: 0, title: { romaji: 'Zero' } }, { id: 22, title: { romaji: ' ' } },
    ] } } }))).toEqual([{ id: '21', title: 'ONE PIECE', url: 'https://anilist.co/anime/21' }])
    expect(parse('AniList', 'F1')(JSON.stringify({ data: { Page: { recommendations: [
      { rating: 10, mediaRecommendation: { id: 21, title: { romaji: ' Anime ' }, siteUrl: 'https://anilist.co/anime/21' } },
      { rating: Number.POSITIVE_INFINITY, mediaRecommendation: { id: 22, title: { romaji: 'Manga' }, siteUrl: 'https://anilist.co/manga/22' } },
      { rating: 1, mediaRecommendation: { id: 23, title: { romaji: 'Elsewhere' }, siteUrl: 'https://example.com/anime/23' } },
      { mediaRecommendation: { id: 1.5, title: { romaji: 'Fraction' }, siteUrl: 'https://anilist.co/anime/1.5' } },
    ] } } }))).toEqual([
      { id: '21', title: 'Anime', url: 'https://anilist.co/anime/21', summary: 'rating 10' },
      { id: '22', title: 'Manga', url: 'https://anilist.co/manga/22' },
    ])
    const publishedAt = new Date(1_700_000_000 * 1000).toISOString()
    expect(parse('AniList', 'F5')(JSON.stringify({ data: { Page: { activities: [
      { id: 5, status: ' watched ', progress: ' 6 ', createdAt: 1_700_000_000, user: { name: ' Ada ' }, media: { id: 21, title: { romaji: ' Show ' }, siteUrl: 'https://anilist.co/anime/21' } },
      { id: 6, status: 'read', progress: ' ', createdAt: Number.POSITIVE_INFINITY, user: { name: 'Bea' }, media: { id: 22, title: { romaji: 'Book' }, siteUrl: 'https://anilist.co/manga/22' } },
      { id: 1.5, status: 'watched', user: { name: 'Ada' }, media: { id: 21, title: { romaji: 'Show' }, siteUrl: 'https://anilist.co/anime/21' } },
      { id: 7, status: ' ', user: { name: 'Ada' }, media: { id: 21, title: { romaji: 'Show' }, siteUrl: 'https://anilist.co/anime/21' } },
      { id: 8, status: 'watched', user: { name: 'Ada' }, media: { id: 21, title: { romaji: 'Show' }, siteUrl: 'https://example.com/anime/21' } },
      { id: 15, status: 'watched', user: { name: 'Ada' }, media: { id: 0, title: { romaji: 'Show' }, siteUrl: 'https://anilist.co/anime/0' } },
    ] } } }))).toEqual([
      { id: '5', title: 'Ada watched 6 Show', url: 'https://anilist.co/anime/21', publishedAt },
      { id: '6', title: 'Bea read Book', url: 'https://anilist.co/manga/22' },
    ])
    const input = inputSources.get('AniList')!
    expect(input.resolve('Quellten', 'F6')?.searchParams.get('flow')).toBe('F6')
    expect(input.resolve('Quellten', 'F2')?.searchParams.get('user')).toBe('Quellten')
    expect(input.resolve('a', 'F6')).toBeUndefined()
    expect(input.resolve('Quellten', 'F4')).toBeUndefined()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: { Page: { mediaList: [
        { id: 3, updatedAt: 1_700_000_000, media: { id: 21, title: { romaji: ' Show ' } } },
        { id: 4, updatedAt: Number.POSITIVE_INFINITY, media: { id: 22, title: { romaji: 'Film' } } },
        { id: 1.5, media: { id: 21, title: { romaji: 'Show' } } }, { id: 5, media: { id: 23, title: { romaji: ' ' } } },
      ] } } }))
      .mockResolvedValueOnce(Response.json({ data: { User: { id: 8 } } }))
      .mockResolvedValueOnce(Response.json({ data: { Page: { activities: [
        { id: 9, status: 'watched', user: { name: 'Ada' }, media: { id: 21, title: { romaji: 'Show' }, siteUrl: 'https://anilist.co/anime/21' } },
      ] } } }))
    expect(await input.readFixed!(input.resolve('Quellten', 'F6')!, fetch)).toEqual([
      { id: '3', title: 'Show', url: 'https://anilist.co/anime/21', publishedAt },
      { id: '4', title: 'Film', url: 'https://anilist.co/anime/22' },
    ])
    expect(await input.readFixed!(input.resolve('Quellten', 'F2')!, fetch)).toEqual([
      { id: '9', title: 'Ada watched Show', url: 'https://anilist.co/anime/21' },
    ])
    const second = fetch.mock.calls[1]?.[1]
    expect(second?.body).toContain('"name":"Quellten"')
    fetch.mockResolvedValueOnce(Response.json({}, { status: 502 }))
    await expect(input.readFixed!(input.resolve('Quellten', 'F6')!, fetch)).rejects.toThrow('AniList returned HTTP 502')
    fetch.mockResolvedValueOnce(Response.json({ data: { User: null } }))
    await expect(input.readFixed!(input.resolve('Quellten', 'F2')!, fetch)).rejects.toThrow('Invalid AniList user')
    await expect(input.readFixed!(new URL('https://graphql.anilist.co/feed?flow=F4&user=Quellten'), fetch)).rejects.toThrow('Invalid AniList feed')
    await expect(input.readFixed!(new URL('https://graphql.anilist.co/feed?flow=F6'), fetch)).rejects.toThrow('Invalid AniList feed')
    expect(() => parse('AniList', 'F3')('{"data":{}}')).toThrow('Invalid AniList media')
  })
})
