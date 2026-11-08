/** Verified public search for disclosed HackerOne reports and Stocktwits symbols. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedSearchRoute, RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const HACKERONE_API = 'https://api.hackerone.com'
const STOCKTWITS = 'https://stocktwits.com'
const STOCKTWITS_API = 'https://api.stocktwits.com'
const REPORT = /^https:\/\/hackerone\.com\/reports\/([1-9]\d{0,15})$/
const SYMBOL = /^[A-Za-z][A-Za-z0-9.]{0,14}$/
const EXCHANGE = /^[A-Z0-9][A-Z0-9 ._-]{0,24}$/
const SEARCH_WORDS = /^[\p{L}\p{N}][\p{L}\p{N}+-]{0,40}(?: [\p{L}\p{N}+-]{1,40}){0,5}$/u

function plainText(value: string): string {
  return value.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos|#39|#x27);/gi, (entity) => {
    switch (entity.toLowerCase()) {
      case '&amp;': return '&'
      case '&lt;': return '<'
      case '&gt;': return '>'
      case '&quot;': return '"'
      case '&apos;':
      case '&#39;':
      case '&#x27;': return '\''
      default: return entity
    }
  }).replace(/\s+/g, ' ').trim()
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function parseJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function searchQuery(input: string, sourceName: string): string {
  const query = input.trim().replace(/\s+/g, ' ')
  if (!SEARCH_WORDS.test(query) || /\b(?:and|or|not)\b/i.test(query)) throw new Error(`Invalid ${sourceName} search query`)
  return query
}

function reportBody(value: unknown): FeedItemBody | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  const bounded = text.length > 4000 ? text.slice(0, 4000) : text
  return { text: bounded, format: 'text', ...(text.length > 4000 && { truncated: true }) }
}

/** Disclosed reports matching a keyword, in HackerOne's vote order. */
function parseHackerOneSearch(body: string): readonly ParsedFeedItem[] {
  const data = record(parseJson(body, 'Invalid HackerOne search response'))?.data
  if (!Array.isArray(data)) throw new Error('Invalid HackerOne search response')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of data) {
    const item = record(entry)
    const attributes = record(item?.attributes)
    const id = typeof item?.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0
      ? String(item.id)
      : typeof item?.id === 'string' && /^[1-9]\d{0,15}$/.test(item.id) ? item.id : ''
    const title = typeof attributes?.title === 'string' ? plainText(attributes.title).slice(0, 300) : ''
    const url = typeof attributes?.url === 'string' ? attributes.url : ''
    const reportId = REPORT.exec(url)?.[1]
    if (item?.type !== 'hacktivity_item' || attributes?.disclosed !== true || !id || reportId !== id || !title) continue
    if (items.has(id)) throw new Error('Duplicate HackerOne search result')
    const votes = attributes.votes
    const summary = typeof votes === 'number' && Number.isSafeInteger(votes) && votes >= 0 ? `Votes · ${votes}` : ''
    const content = reportBody(attributes.vulnerability_information)
    items.set(id, { id, title, url, ...(summary && { summary }), ...(content && { content }) })
    if (items.size >= 20) break
  }
  if (data.length > 0 && items.size === 0) throw new Error('Invalid HackerOne search results')
  return [...items.values()]
}

/** Symbol matches from Stocktwits public symbol search. */
function parseStocktwitsSearch(body: string): readonly ParsedFeedItem[] {
  const results = record(parseJson(body, 'Invalid Stocktwits symbol search'))?.results
  if (!Array.isArray(results)) throw new Error('Invalid Stocktwits symbol search')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of results) {
    const row = record(entry)
    if (row?.type !== 'symbol') continue
    const symbol = typeof row.symbol === 'string' ? row.symbol : ''
    const title = typeof row.title === 'string' ? plainText(row.title).slice(0, 300) : ''
    if (!SYMBOL.test(symbol) || !title) continue
    if (items.has(symbol)) throw new Error('Duplicate Stocktwits symbol')
    const exchange = typeof row.exchange === 'string' && EXCHANGE.test(row.exchange) ? row.exchange : ''
    items.set(symbol, {
      id: symbol,
      title,
      url: `${STOCKTWITS}/symbol/${symbol}`,
      ...(exchange && { summary: exchange }),
    })
    if (items.size >= 20) break
  }
  if (results.length > 0 && items.size === 0) throw new Error('Invalid Stocktwits symbol search results')
  return [...items.values()]
}

const hackerOneSearch: NativeFeedSearchRoute = {
  sourceName: 'HackerOne公开披露',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(input: string): URL {
    const url = new URL('/v1/hackers/hacktivity', HACKERONE_API)
    url.searchParams.set('page[size]', '20')
    url.searchParams.set('queryString', `disclosed:true AND ${searchQuery(input, 'HackerOne')}`)
    url.searchParams.set('sort', '-votes')
    return url
  },
  parse: parseHackerOneSearch,
}

const stocktwitsSearch: NativeFeedSearchRoute = {
  sourceName: 'Stocktwits',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(input: string): URL {
    const url = new URL('/api/2/search/symbols.json', STOCKTWITS_API)
    url.searchParams.set('q', searchQuery(input, 'Stocktwits'))
    return url
  },
  parse: parseStocktwitsSearch,
}

/** No fixed public collection in this batch returned a readable item list. */
export const wave5E05Routes: readonly FeedRoute[] = []

/** Selected-resource adapters for wave 5 batch e05. */
export const wave5E05Inputs: readonly (readonly [string, FeedInputAdapter])[] = []

/** Native search routes for wave 5 batch e05. */
export const wave5E05SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [
  hackerOneSearch, stocktwitsSearch,
]

/** Native detail routes for wave 5 batch e05. */
export const wave5E05DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = []
