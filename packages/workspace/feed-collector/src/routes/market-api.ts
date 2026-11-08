/** Anonymous market rankings from first-party public APIs. */
import { parseFragment } from 'parse5'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'
import { text } from '../platform-batches/wave4/d11-html.ts'

const coinGeckoApi = 'https://api.coingecko.com'
const coinGeckoSite = 'https://www.coingecko.com'
const coinId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const coinPagePath = /^\/en\/coins\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/historical_data)?\/?$/
const coinChartPath = /^\/api\/v3\/coins\/([a-z0-9]+(?:-[a-z0-9]+)*)\/market_chart$/
const chartDays = 14
const dayMs = 86_400_000

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function coin(value: unknown): ParsedFeedItem | undefined {
  const item = object(value)
  if (typeof item.id !== 'string' || !coinId.test(item.id) || item.id.length > 180
    || typeof item.name !== 'string' || !item.name.trim()) return undefined
  return { id: item.id, title: item.name.trim().slice(0, 512), url: `${coinGeckoSite}/en/coins/${item.id}` }
}

function chartUrl(id: string): URL {
  const url = new URL(`/api/v3/coins/${id}/market_chart`, coinGeckoApi)
  url.search = new URLSearchParams({ vs_currency: 'usd', days: String(chartDays), interval: 'daily' }).toString()
  return url
}

function chartValues(value: unknown): Map<number, number> {
  if (!Array.isArray(value) || value.length > chartDays + 2) throw new Error('Invalid CoinGecko daily market chart')
  const points = new Map<number, number>()
  const now = Date.now()
  const entries: readonly unknown[] = value
  for (const point of entries) {
    if (!Array.isArray(point) || point.length !== 2) throw new Error('Invalid CoinGecko chart point')
    const pair: readonly unknown[] = point
    const [time, amount] = pair
    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0 || time > now
      || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || points.has(time)) throw new Error('Invalid CoinGecko chart point')
    points.set(time, amount)
  }
  return points
}

/** Read a selected asset’s daily USD price, market cap and volume at the provider’s UTC sample time. */
export const coinGeckoPriceUpdates: FeedInputAdapter = {
  input: 'query', flows: ['F5'], format: 'json', fixedOrigin: coinGeckoApi,
  resolve(input, flow) {
    if (flow !== 'F5') return undefined
    const selector = input.trim()
    const link = URL.parse(selector)
    const id = link
      ? link.origin === coinGeckoSite && !link.username && !link.password && !link.search && !link.hash
        ? coinPagePath.exec(link.pathname)?.[1] : undefined
      : selector
    return id && id.length <= 180 && coinId.test(id) ? chartUrl(id) : undefined
  },
  async readFixed(url, fetcher) {
    const id = coinChartPath.exec(url.pathname)?.[1]
    if (!id || id.length > 180 || url.href !== chartUrl(id).href) throw new Error('Invalid CoinGecko daily market chart selection')
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`CoinGecko daily market chart returned HTTP ${response.status}`)
    const payload = object(await response.json())
    const prices = chartValues(payload.prices)
    const caps = chartValues(payload.market_caps)
    const volumes = chartValues(payload.total_volumes)
    if (prices.size !== caps.size || prices.size !== volumes.size) throw new Error('Incomplete CoinGecko daily market chart')
    const items: ParsedFeedItem[] = []
    let previous = 0
    for (const [time, price] of prices) {
      const cap = caps.get(time)
      const volume = volumes.get(time)
      if (cap === undefined || volume === undefined || time <= previous) throw new Error('Unaligned CoinGecko daily market chart')
      if (time % dayMs !== 0) {
        // A daily response may append a current quote after the completed UTC samples.
        if (items.length === prices.size - 1 && (previous === 0 || time - previous < dayMs)) break
        throw new Error('Unexpected intraday point in CoinGecko daily market chart')
      }
      previous = time
      const publishedAt = new Date(time).toISOString()
      const date = publishedAt.slice(0, 10)
      const summary = `Price ${price} USD · market cap ${cap} USD · 24h volume ${volume} USD`
      items.push({
        id: `${id}:${date}`, title: `${id} · USD daily price · ${date}`,
        url: `${coinGeckoSite}/en/coins/${id}/historical_data`, publishedAt, summary,
        content: { format: 'text', text: `CoinGecko · ${id} · ${date} 00:00 UTC\n${summary}` },
      })
    }
    return items.reverse()
  },
}

function trending(body: string): readonly ParsedFeedItem[] {
  const coins = object(JSON.parse(body)).coins
  if (!Array.isArray(coins)) throw new Error('Invalid CoinGecko trending response')
  const seen = new Set<string>()
  return coins.slice(0, 15).map((value, index) => {
    const entry = object(object(value).item)
    const item = coin(entry)
    if (!item || entry.score !== index || seen.has(item.id)) throw new Error('Invalid CoinGecko trending rank')
    seen.add(item.id)
    return { ...item, summary: `Trending searches · 24h · #${index + 1}` }
  })
}

/** Search CoinGecko's public coin catalog in the provider's result order. */
export const coinGeckoNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'CoinGecko', flow: 'F4', accept: 'application/json',
  resolve(query) {
    const normalized = query.trim()
    if (!normalized || normalized.length > 100) throw new Error('Invalid CoinGecko search query')
    const url = new URL('/api/v3/search', coinGeckoApi)
    url.searchParams.set('query', normalized)
    return url
  },
  parse(body) {
    const coins = object(JSON.parse(body)).coins
    if (!Array.isArray(coins)) throw new Error('Invalid CoinGecko search response')
    const items = new Map<string, ParsedFeedItem>()
    for (const row of coins.slice(0, 20)) {
      const item = coin(row)
      if (item && !items.has(item.id)) items.set(item.id, item)
    }
    if (coins.length && !items.size) throw new Error('Invalid CoinGecko coin results')
    return [...items.values()]
  },
}

/** Open a public English asset description from the matching CoinGecko coin. */
export const coinGeckoNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'CoinGecko', accept: 'application/json',
  resolve(item, flow) {
    if (flow !== 'F4' || !coinId.test(item.id) || item.id.length > 180 || item.url !== `${coinGeckoSite}/en/coins/${item.id}`) return undefined
    const url = new URL(`/api/v3/coins/${item.id}`, coinGeckoApi)
    url.search = new URLSearchParams({
      localization: 'false', tickers: 'false', market_data: 'false', community_data: 'false', developer_data: 'false', sparkline: 'false',
    }).toString()
    return url
  },
  parse(body, item) {
    const record = object(JSON.parse(body))
    const description = object(record.description).en
    if (record.id !== item.id || typeof description !== 'string') return undefined
    const value = text(parseFragment(description))
    return value ? { text: value, format: 'text' } : undefined
  },
}

function binance(body: string): readonly ParsedFeedItem[] {
  const tickers: unknown = JSON.parse(body)
  if (!Array.isArray(tickers)) throw new Error('Invalid Binance ticker response')
  return tickers.flatMap((value) => {
    const ticker = object(value)
    if (typeof ticker.symbol !== 'string' || !/^[A-Z0-9]+USDT$/.test(ticker.symbol) || typeof ticker.quoteVolume !== 'string' || !/^\d+(?:\.\d+)?$/.test(ticker.quoteVolume)) return []
    const volume = Number(ticker.quoteVolume)
    if (!Number.isFinite(volume)) return []
    return [{ symbol: ticker.symbol, volume }]
  }).sort((a, b) => b.volume - a.volume).map(({ symbol, volume }) => ({
    id: symbol, title: symbol, summary: `24 h · ${volume} USDT`,
    url: `https://www.binance.com/en/trade/${symbol.slice(0, -4)}_USDT`,
  }))
}

function chains(body: string): readonly ParsedFeedItem[] {
  const values: unknown = JSON.parse(body)
  if (!Array.isArray(values)) throw new Error('Invalid DefiLlama chains response')
  return values.flatMap((value) => {
    const chain = object(value)
    if (typeof chain.name !== 'string' || !chain.name.trim() || typeof chain.tvl !== 'number' || !Number.isFinite(chain.tvl) || chain.tvl < 0) return []
    return [{ name: chain.name.trim(), tvl: chain.tvl }]
  }).sort((a, b) => b.tvl - a.tvl).map(({ name, tvl }) => ({
    id: name, title: name, summary: `TVL · ${tvl} USD`,
    url: `https://defillama.com/chain/${encodeURIComponent(name)}`,
  }))
}

/** CoinGecko trending coins, Binance USDT pairs by 24-hour volume, and DefiLlama chains by TVL. */
export const marketApiRoutes: readonly FeedRoute[] = [
  { sourceName: 'CoinGecko', flow: 'F4', url: `${coinGeckoApi}/api/v3/search/trending`, parse: trending },
  { sourceName: 'Binance行情', flow: 'F4', url: 'https://data-api.binance.vision/api/v3/ticker/24hr?type=MINI', parse: binance },
  { sourceName: 'DefiLlama', flow: 'F4', url: 'https://api.llama.fi/v2/chains', parse: chains },
]
