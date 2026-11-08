/** Public feeds for wave 1 group a15. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function zenodoHits(body: string): readonly unknown[] {
  const hits = record(record(JSON.parse(body)).hits).hits
  if (!Array.isArray(hits)) throw new Error('Invalid Zenodo records')
  return hits
}

function zenodoItems(hits: readonly unknown[]): readonly ParsedFeedItem[] {
  return hits.flatMap((value): ParsedFeedItem[] => {
    const hit = record(value)
    const title = record(hit.metadata).title
    if (typeof hit.id !== 'number' || !Number.isSafeInteger(hit.id) || hit.id < 1 || typeof title !== 'string' || !title.trim()) return []
    return [{
      id: String(hit.id), title: title.trim(), url: `https://zenodo.org/records/${hit.id}`,
      ...(typeof hit.created === 'string' && { publishedAt: hit.created }),
    }]
  })
}

/**
 * Normalize public Zenodo record-list and search results.
 * @param body - Records API response.
 * @returns Retained records in the provider's order.
 */
export function parseZenodo(body: string): readonly ParsedFeedItem[] {
  return zenodoItems(zenodoHits(body))
}

function parseZenodoMostViewed(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Zenodo Most viewed records'
  const hits = zenodoHits(body)
  const items = zenodoItems(hits)
  if (items.length !== hits.length || !items.length) throw new Error(invalid)
  let previous = Infinity
  const seen = new Set<string>()
  return items.map((item, index) => {
    const hit = record(hits[index])
    const views = record(hit.stats).unique_views
    if (record(hit.links).self_html !== item.url || seen.has(item.id)
      || typeof views !== 'number' || !Number.isSafeInteger(views) || views < 0 || views > previous) throw new Error(invalid)
    previous = views
    seen.add(item.id)
    return { ...item, summary: `#${index + 1} · ${views} unique views across record versions · Zenodo Most viewed` }
  })
}

function parseCoinGeckoRecent(body: string): readonly ParsedFeedItem[] {
  const coins: unknown = JSON.parse(body)
  if (!Array.isArray(coins)) throw new Error('Invalid CoinGecko markets response')
  return coins.flatMap((value): ParsedFeedItem[] => {
    const coin = record(value)
    if (typeof coin.id !== 'string' || !/^[a-z0-9-]+$/.test(coin.id) || typeof coin.name !== 'string' || !coin.name.trim()) return []
    return [{ id: coin.id, title: coin.name.trim(), url: `https://www.coingecko.com/en/coins/${coin.id}` }]
  })
}

function parseCoinMarketCap(body: string): readonly ParsedFeedItem[] {
  const list = record(record(JSON.parse(body)).data).cryptoCurrencyList
  if (!Array.isArray(list)) throw new Error('Invalid CoinMarketCap listings')
  return list.flatMap((value): ParsedFeedItem[] => {
    const coin = record(value)
    if (typeof coin.id !== 'number' || !Number.isSafeInteger(coin.id) || coin.id < 1 || typeof coin.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(coin.slug) || typeof coin.name !== 'string' || !coin.name.trim()) return []
    return [{ id: String(coin.id), title: coin.name.trim(), url: `https://coinmarketcap.com/currencies/${coin.slug}` }]
  })
}

function parseStocktwitsMessages(body: string): readonly ParsedFeedItem[] {
  const messages = record(JSON.parse(body)).messages
  if (!Array.isArray(messages)) throw new Error('Invalid Stocktwits messages')
  return messages.flatMap((value): ParsedFeedItem[] => {
    const message = record(value)
    const username = record(message.user).username
    if (typeof message.id !== 'number' || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.body !== 'string' || !message.body.trim()) return []
    if (typeof username !== 'string' || !/^[A-Za-z0-9_]{1,30}$/.test(username)) return []
    return [{
      id: String(message.id), title: message.body.trim(), url: `https://stocktwits.com/${username}/message/${message.id}`,
      ...(typeof message.created_at === 'string' && { publishedAt: message.created_at }),
    }]
  })
}

function parseStocktwitsSymbols(body: string): readonly ParsedFeedItem[] {
  const symbols = record(JSON.parse(body)).symbols
  if (!Array.isArray(symbols)) throw new Error('Invalid Stocktwits symbols')
  return symbols.flatMap((value): ParsedFeedItem[] => {
    const symbol = record(value)
    if (typeof symbol.symbol !== 'string' || !/^[A-Za-z][A-Za-z0-9.]{0,14}$/.test(symbol.symbol) || typeof symbol.title !== 'string' || !symbol.title.trim()) return []
    return [{ id: symbol.symbol, title: symbol.title.trim(), url: `https://stocktwits.com/symbol/${symbol.symbol}` }]
  })
}

function parseStocktwitsFollowing(body: string): readonly ParsedFeedItem[] {
  const users = record(JSON.parse(body)).users
  if (!Array.isArray(users)) throw new Error('Invalid Stocktwits following')
  return users.flatMap((value): ParsedFeedItem[] => {
    const user = record(value)
    if (typeof user.username !== 'string' || !/^[A-Za-z0-9_]{1,30}$/.test(user.username)) return []
    const title = typeof user.name === 'string' && user.name.trim() ? user.name.trim() : user.username
    return [{ id: user.username, title, url: `https://stocktwits.com/${user.username}` }]
  })
}

const stocktwitsUser = /^[A-Za-z][A-Za-z0-9_]{0,29}$/
const stocktwitsSymbol = /^[A-Za-z][A-Za-z0-9.]{0,14}$/

function parseTradingViewIdeas(body: string): readonly ParsedFeedItem[] {
  const items = record(record(record(record(JSON.parse(body)).data).ideas).data).items
  if (!Array.isArray(items)) throw new Error('Invalid TradingView ideas')
  return items.flatMap((value): ParsedFeedItem[] => {
    const idea = record(value)
    if (typeof idea.id !== 'number' || !Number.isSafeInteger(idea.id) || idea.id < 1 || typeof idea.name !== 'string' || !idea.name.trim()) return []
    if (typeof idea.chart_url !== 'string' || !/^https:\/\/www\.tradingview\.com\/chart\/\S+$/.test(idea.chart_url)) return []
    return [{
      id: String(idea.id), title: idea.name.trim(), url: idea.chart_url,
      ...(typeof idea.created_at === 'string' && { publishedAt: idea.created_at }),
    }]
  })
}

function parseTradingViewScan(body: string): readonly ParsedFeedItem[] {
  const rows = record(JSON.parse(body)).data
  if (!Array.isArray(rows)) throw new Error('Invalid TradingView scan')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const cells = row.d
    if (typeof row.s !== 'string' || !/^[A-Z0-9][A-Z0-9._]*:[A-Z0-9][A-Z0-9.!]{0,24}$/.test(row.s) || !Array.isArray(cells) || typeof cells[1] !== 'string' || !cells[1].trim()) return []
    const volume: unknown = cells[3]
    return [{
      id: row.s, title: cells[1].trim(), url: `https://www.tradingview.com/symbols/${row.s.replaceAll(':', '-')}`,
      ...(typeof volume === 'number' && Number.isFinite(volume) && { summary: `volume ${volume}` }),
    }]
  })
}

function anilistPage(body: string, key: string): unknown[] {
  const response = record(JSON.parse(body))
  const rows = record(record(response.data).Page)[key]
  if (response.errors !== undefined || !Array.isArray(rows)) throw new Error(`Invalid AniList ${key}`)
  return rows
}

function parseAniListMedia(body: string): readonly ParsedFeedItem[] {
  return anilistPage(body, 'media').flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const title = record(item.title).romaji
    if (typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id < 1 || typeof title !== 'string'
      || !title.trim() || item.isAdult === true) return []
    return [{ id: String(item.id), title: title.trim(), url: `https://anilist.co/anime/${item.id}` }]
  })
}

function anilistLink(id: number, siteUrl: unknown): string | undefined {
  const anime = `https://anilist.co/anime/${id}`
  const manga = `https://anilist.co/manga/${id}`
  if (siteUrl === anime) return anime
  if (siteUrl === manga) return manga
  return undefined
}

function parseAniListRecommendations(body: string): readonly ParsedFeedItem[] {
  return anilistPage(body, 'recommendations').flatMap((value): ParsedFeedItem[] => {
    const recommendation = record(value)
    const media = record(recommendation.mediaRecommendation)
    const title = record(media.title).romaji
    if (typeof media.id !== 'number' || !Number.isSafeInteger(media.id) || media.id < 1 || typeof title !== 'string' || !title.trim()) return []
    const url = anilistLink(media.id, media.siteUrl)
    if (!url) return []
    const rating = recommendation.rating
    return [{
      id: String(media.id), title: title.trim(), url,
      ...(typeof rating === 'number' && Number.isFinite(rating) && { summary: `rating ${rating}` }),
    }]
  })
}

function parseAniListActivities(body: string): readonly ParsedFeedItem[] {
  return anilistPage(body, 'activities').flatMap((value): ParsedFeedItem[] => {
    const activity = record(value)
    const user = record(activity.user).name
    const media = record(activity.media)
    const title = record(media.title).romaji
    if (typeof activity.id !== 'number' || !Number.isSafeInteger(activity.id) || activity.id < 1) return []
    if (typeof user !== 'string' || !user.trim() || typeof activity.status !== 'string' || !activity.status.trim() || typeof title !== 'string' || !title.trim()) return []
    if (typeof media.id !== 'number' || !Number.isSafeInteger(media.id) || media.id < 1) return []
    const url = anilistLink(media.id, media.siteUrl)
    if (!url) return []
    const progress = typeof activity.progress === 'string' && activity.progress.trim() ? ` ${activity.progress.trim()}` : ''
    return [{
      id: String(activity.id), title: `${user.trim()} ${activity.status.trim()}${progress} ${title.trim()}`, url,
      ...(typeof activity.createdAt === 'number' && Number.isFinite(activity.createdAt) && { publishedAt: new Date(activity.createdAt * 1000).toISOString() }),
    }]
  })
}

function parseAniListList(body: string): readonly ParsedFeedItem[] {
  return anilistPage(body, 'mediaList').flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const media = record(entry.media)
    const title = record(media.title).romaji
    if (typeof entry.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id < 1 || typeof media.id !== 'number' || !Number.isSafeInteger(media.id) || media.id < 1) return []
    if (typeof title !== 'string' || !title.trim()) return []
    return [{
      id: String(entry.id), title: title.trim(), url: `https://anilist.co/anime/${media.id}`,
      ...(typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) && { publishedAt: new Date(entry.updatedAt * 1000).toISOString() }),
    }]
  })
}

const anilistUser = /^[A-Za-z0-9_]{2,20}$/
const anilistMedia = 'query { Page(page: 1, perPage: 20) { media(type: ANIME, sort: TRENDING_DESC) { id title { romaji } } } }'
const anilistMovies = 'query { Page(page: 1, perPage: 20) { media(type: ANIME, format: MOVIE, sort: TRENDING_DESC) { id title { romaji } } } }'
const anilistRecommendations = 'query { Page(page: 1, perPage: 20) { recommendations(sort: RATING_DESC) { rating mediaRecommendation { id title { romaji } siteUrl } } } }'
const anilistActivities = 'query { Page(page: 1, perPage: 20) { activities(sort: ID_DESC, type: MEDIA_LIST) { ... on ListActivity { id status progress createdAt user { name } media { id title { romaji } siteUrl } } } } }'

const anilistGraphql = 'https://graphql.anilist.co'
const anilistSearch = 'query ($term: String!) { Page(page: 1, perPage: 20) { media(search: $term, type: ANIME, isAdult: false) { id title { romaji } isAdult } } }'
const anilistDetail = 'query ($id: Int!) { Media(id: $id, type: ANIME, isAdult: false) { id siteUrl isAdult description(asHtml: false) } }'

/** Query AniList's public anime catalog by title. */
export const anilistNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'AniList', flow: 'F4', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve: () => new URL(anilistGraphql),
  postJson: term => JSON.stringify({ query: anilistSearch, variables: { term } }),
  parse: parseAniListMedia,
}

/** Read the provider's synopsis for a retained anime identity. */
export const anilistNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'AniList', coverage: 'summary', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item) {
    if (/^[1-9][0-9]{0,8}$/.test(item.id) && item.url === `https://anilist.co/anime/${item.id}`) return new URL(anilistGraphql)
  },
  postJson: item => JSON.stringify({ query: anilistDetail, variables: { id: Number(item.id) } }),
  parse(body, item) {
    const response = record(JSON.parse(body))
    const media = record(record(response.data).Media)
    if (response.errors !== undefined || media.id !== Number(item.id) || media.siteUrl !== item.url
      || media.isAdult !== false || typeof media.description !== 'string') return undefined
    const text = media.description.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    return text ? { text, format: 'text' } : undefined
  },
}

async function postAnilist(fetcher: typeof fetch, query: string, variables: Record<string, string | number>): Promise<string> {
  const response = await fetcher('https://graphql.anilist.co', {
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: JSON.stringify({ query, variables }),
  })
  if (!response.ok) throw new Error(`AniList returned HTTP ${response.status}`)
  return response.text()
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Zenodo', flow: 'F4', url: 'https://zenodo.org/api/records?sort=mostviewed&size=20', userAgent: DEFAULT_USER_AGENT, parse: parseZenodoMostViewed },
  { sourceName: 'Zenodo', flow: 'F5', url: 'https://zenodo.org/api/records?sort=mostrecent&size=20', userAgent: DEFAULT_USER_AGENT, parse: parseZenodo },
  { sourceName: 'CoinGecko', flow: 'F5', url: 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=id_desc&per_page=20&page=1', userAgent: DEFAULT_USER_AGENT, parse: parseCoinGeckoRecent },
  { sourceName: 'CoinMarketCap', flow: 'F4', url: 'https://api.coinmarketcap.com/data-api/v3/cryptocurrency/listing?start=1&limit=20&sortBy=market_cap&sortType=desc&convert=USD&cryptoType=all&tagType=all&audited=false', userAgent: DEFAULT_USER_AGENT, parse: parseCoinMarketCap },
  { sourceName: 'CoinMarketCap', flow: 'F5', url: 'https://api.coinmarketcap.com/data-api/v3/cryptocurrency/listing?start=1&limit=20&sortBy=date_added&sortType=asc&convert=USD&cryptoType=all&tagType=all&audited=false', userAgent: DEFAULT_USER_AGENT, parse: parseCoinMarketCap },
  { sourceName: 'Stocktwits', flow: 'F1', url: 'https://api.stocktwits.com/api/2/streams/suggested.json', userAgent: DEFAULT_USER_AGENT, parse: parseStocktwitsMessages },
  { sourceName: 'Stocktwits', flow: 'F4', url: 'https://api.stocktwits.com/api/2/trending/symbols.json', userAgent: DEFAULT_USER_AGENT, parse: parseStocktwitsSymbols },
  { sourceName: 'TradingView', flow: 'F1', url: 'https://www.tradingview.com/ideas/editors-picks/?component-data-only=1', userAgent: DEFAULT_USER_AGENT, parse: parseTradingViewIdeas },
  { sourceName: 'TradingView', flow: 'F3', url: 'https://www.tradingview.com/markets/cryptocurrencies/ideas/?component-data-only=1', userAgent: DEFAULT_USER_AGENT, parse: parseTradingViewIdeas },
  {
    sourceName: 'TradingView', flow: 'F4', url: 'https://scanner.tradingview.com/america/scan', userAgent: DEFAULT_USER_AGENT,
    postJson: JSON.stringify({ columns: ['name', 'description', 'close', 'volume'], range: [0, 20], sort: { sortBy: 'volume', sortOrder: 'desc' } }),
    parse: parseTradingViewScan,
  },
  { sourceName: 'TradingView', flow: 'F5', url: 'https://www.tradingview.com/ideas/?sort=recent_extended&component-data-only=1', userAgent: DEFAULT_USER_AGENT, parse: parseTradingViewIdeas },
  { sourceName: 'AniList', flow: 'F1', url: 'https://graphql.anilist.co', userAgent: DEFAULT_USER_AGENT, postJson: JSON.stringify({ query: anilistRecommendations }), parse: parseAniListRecommendations },
  { sourceName: 'AniList', flow: 'F3', url: 'https://graphql.anilist.co', userAgent: DEFAULT_USER_AGENT, postJson: JSON.stringify({ query: anilistMovies }), parse: parseAniListMedia },
  { sourceName: 'AniList', flow: 'F4', url: 'https://graphql.anilist.co', userAgent: DEFAULT_USER_AGENT, postJson: JSON.stringify({ query: anilistMedia }), parse: parseAniListMedia },
  { sourceName: 'AniList', flow: 'F5', url: 'https://graphql.anilist.co', userAgent: DEFAULT_USER_AGENT, postJson: JSON.stringify({ query: anilistActivities }), parse: parseAniListActivities },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Zenodo', {
    input: 'community', flows: ['F2'], format: 'json', fixedOrigin: 'https://zenodo.org', parse: parseZenodo,
    resolve: (input, flow) => flow === 'F2' && /^[a-z0-9](?:[a-z0-9_-]{0,98}[a-z0-9])?$/.test(input)
      ? new URL(`https://zenodo.org/api/records?communities=${input}&sort=mostrecent&size=20`) : undefined,
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Zenodo returned HTTP ${response.status}`)
      return parseZenodo(await response.text())
    },
  }],
  ['Stocktwits', {
    input: 'query', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://api.stocktwits.com', maxRequests: 2,
    resolve: (input, flow) => {
      const kind = flow === 'F3' ? 'symbol' : flow === 'F2' || flow === 'F5' ? 'user' : ''
      const pattern = flow === 'F3' ? stocktwitsSymbol : flow === 'F2' || flow === 'F5' ? stocktwitsUser : /$^/
      if (!kind || !pattern.test(input)) return undefined
      const url = new URL('https://api.stocktwits.com/feed')
      url.searchParams.set('kind', kind === 'symbol' ? 'symbol' : flow === 'F2' ? 'following' : 'user')
      url.searchParams.set('id', input)
      return url
    },
    async readFixed(url, fetcher) {
      const kind = url.searchParams.get('kind')
      const id = url.searchParams.get('id') ?? ''
      if (kind === 'symbol' && stocktwitsSymbol.test(id)) {
        const response = await fetcher(`https://api.stocktwits.com/api/2/streams/symbol/${encodeURIComponent(id)}.json`)
        if (!response.ok) throw new Error(`Stocktwits returned HTTP ${response.status}`)
        return parseStocktwitsMessages(await response.text())
      }
      if ((kind === 'user' || kind === 'following') && stocktwitsUser.test(id)) {
        const profile = await fetcher(`https://api.stocktwits.com/api/2/streams/user/${encodeURIComponent(id)}.json`)
        if (!profile.ok) throw new Error(`Stocktwits returned HTTP ${profile.status}`)
        if (kind === 'user') return parseStocktwitsMessages(await profile.text())
        const userId = record(record(JSON.parse(await profile.text())).user).id
        if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId < 1) throw new Error('Invalid Stocktwits profile')
        const following = await fetcher(`https://api.stocktwits.com/api/2/graph/following/${userId}.json`)
        if (!following.ok) throw new Error(`Stocktwits returned HTTP ${following.status}`)
        return parseStocktwitsFollowing(await following.text())
      }
      throw new Error('Invalid Stocktwits feed')
    },
  }],
  ['TradingView', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://www.tradingview.com', parse: parseTradingViewIdeas,
    resolve: (input, flow) => flow === 'F2' && /^[A-Za-z0-9_]{2,30}$/.test(input)
      ? new URL(`https://www.tradingview.com/ideas/search/${input}/?component-data-only=1`) : undefined,
  }],
  ['AniList', {
    input: 'account', flows: ['F2', 'F6'], format: 'json', fixedOrigin: 'https://graphql.anilist.co', maxRequests: 2,
    resolve: (input, flow) => {
      if ((flow !== 'F2' && flow !== 'F6') || !anilistUser.test(input)) return undefined
      const url = new URL('https://graphql.anilist.co/feed')
      url.searchParams.set('flow', flow)
      url.searchParams.set('user', input)
      return url
    },
    async readFixed(url, fetcher) {
      const flow = url.searchParams.get('flow')
      const user = url.searchParams.get('user') ?? ''
      if (!anilistUser.test(user) || (flow !== 'F2' && flow !== 'F6')) throw new Error('Invalid AniList feed')
      if (flow === 'F6') {
        return parseAniListList(await postAnilist(fetcher, 'query ($name: String) { Page(page: 1, perPage: 20) { mediaList(userName: $name, type: ANIME, sort: UPDATED_TIME_DESC) { id updatedAt media { id title { romaji } } } } }', { name: user }))
      }
      const profile: unknown = JSON.parse(await postAnilist(fetcher, 'query ($name: String) { User(name: $name) { id } }', { name: user }))
      const id = record(record(record(profile).data).User).id
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid AniList user')
      return parseAniListActivities(await postAnilist(fetcher, 'query ($userId: Int) { Page(page: 1, perPage: 20) { activities(userId: $userId, sort: ID_DESC, type: MEDIA_LIST) { ... on ListActivity { id status progress createdAt user { name } media { id title { romaji } siteUrl } } } } }', { userId: id }))
    },
  }],
])
