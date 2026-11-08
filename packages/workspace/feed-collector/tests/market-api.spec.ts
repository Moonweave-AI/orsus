import { expect, it } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import { coinGeckoNativeDetail, coinGeckoNativeSearch, marketApiRoutes } from '../src/routes/market-api.ts'

it('registers catalog market rankings', () => {
  expect(marketApiRoutes.map(route => [route.sourceName, route.flow])).toEqual([
    ['CoinGecko', 'F4'], ['Binance行情', 'F4'], ['DefiLlama', 'F4'],
  ])
  for (const route of marketApiRoutes) {
    expect(feedCatalog.find(source => source.name === route.sourceName)?.flows).toContain(route.flow)
    expect(new URL(route.url).protocol).toBe('https:')
    expect(() => route.parse!('{}')).toThrow()
  }
})

it('preserves the publisher’s 24-hour search ranks and rejects non-ranked coin listings', () => {
  const parse = marketApiRoutes[0]!.parse!
  const bitcoin = { id: 'bitcoin', name: 'Bitcoin', score: 0 }
  const sui = { id: 'sui', name: 'Sui', score: 1 }
  expect(parse(JSON.stringify({ coins: [{ item: bitcoin }, { item: sui }] }))).toEqual([
    { id: 'bitcoin', title: 'Bitcoin', url: 'https://www.coingecko.com/en/coins/bitcoin', summary: 'Trending searches · 24h · #1' },
    { id: 'sui', title: 'Sui', url: 'https://www.coingecko.com/en/coins/sui', summary: 'Trending searches · 24h · #2' },
  ])
  expect(() => parse(JSON.stringify([bitcoin, sui]))).toThrow('trending response')
  expect(() => parse(JSON.stringify({ coins: [{ item: sui }, { item: bitcoin }] }))).toThrow('trending rank')
  expect(() => parse(JSON.stringify({ coins: [{ item: { ...bitcoin, id: '../bad' } }] }))).toThrow('trending rank')
})

it('searches coin names and opens only the selected asset description', () => {
  const [item] = coinGeckoNativeSearch.parse(JSON.stringify({
    coins: [{ id: 'bitcoin', name: 'Bitcoin' }], categories: [{ id: 'bitcoin', name: 'Bitcoin ecosystem' }],
  }))
  if (!item) throw new Error('Expected Bitcoin result')
  expect(coinGeckoNativeSearch.resolve(' Bitcoin ').href).toBe('https://api.coingecko.com/api/v3/search?query=Bitcoin')
  const detail = coinGeckoNativeDetail.resolve(item, 'F4')
  expect(detail?.pathname).toBe('/api/v3/coins/bitcoin')
  expect(detail?.searchParams.get('market_data')).toBe('false')
  expect(coinGeckoNativeDetail.resolve({ ...item, url: 'https://example.org/bitcoin' }, 'F4')).toBeUndefined()
  expect(coinGeckoNativeDetail.parse(JSON.stringify({
    id: 'bitcoin', description: { en: 'Bitcoin is a <a href="https://example.org">digital asset</a>.<script>hidden</script>' },
  }), item)).toEqual({ text: 'Bitcoin is a digital asset.', format: 'text' })
  expect(coinGeckoNativeDetail.parse(JSON.stringify({ id: 'bitcoin-cash', description: { en: 'Another coin' } }), item)).toBeUndefined()
})

it('ranks USDT tickers by quote volume', () => {
  expect(marketApiRoutes[1]!.parse!(JSON.stringify([
    { symbol: 'BTCUSDT', quoteVolume: '12.5' }, { symbol: 'ETHUSDT', quoteVolume: '20' },
    { symbol: 'ETHBTC', quoteVolume: '100' }, { symbol: 'BADUSDT', quoteVolume: 'NaN' },
  ])).map(item => item.id)).toEqual(['ETHUSDT', 'BTCUSDT'])
})

it('ranks chains by TVL and rejects invalid entries', () => {
  expect(marketApiRoutes[2]!.parse!(JSON.stringify([
    { name: 'A', tvl: 1 }, { name: 'B', tvl: 2 }, { name: 'C', tvl: -1 },
  ])).map(item => item.id)).toEqual(['B', 'A'])
})
