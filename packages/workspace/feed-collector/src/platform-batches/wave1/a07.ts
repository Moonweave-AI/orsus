/** Public feeds for wave 1 group a07. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { JSDOM } from 'jsdom'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const YAHOO_SYMBOL = /^[A-Z0-9.^=-]{1,16}$/
const YAHOO_MOST_ACTIVE = 'https://finance.yahoo.com/research-hub/screener/most_actives'
const SHOPIFY_PRODUCT = /^gid:\/\/shopify\/Product\/[0-9]+$/
const SHOPIFY_ARTICLE = /^gid:\/\/shopify\/Article\/[0-9]+$/
const POCKET_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const POCKET_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const BANDCAMP_ID = /^[1-9][0-9]{0,11}$/
const TICKER = /^[A-Za-z][A-Za-z0-9]{0,8}(?:[.-][A-Za-z]{1,2})?$/
const LETTERBOXD_NAME = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/
const HATENA_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const HATENA_BLOG = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const SHOPIFY_BEST_SELLERS = JSON.stringify({ query: '{ products(first: 20, sortKey: BEST_SELLING) { nodes { id title handle } } }' })
const SHOPIFY_BLOG = JSON.stringify({ query: '{ blogs(first: 5) { nodes { handle articles(first: 20) { nodes { id title handle publishedAt } } } } }' })

function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function document(value: unknown, message: string): Record<string, unknown> {
  const entry = fields(value)
  if (!entry) throw new Error(message)
  return entry
}

function text(entry: Record<string, unknown>, key: string): string | undefined {
  const value = entry[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseYahooQuotes(body: string): readonly ParsedFeedItem[] {
  const finance = document(document(JSON.parse(body), 'Invalid Yahoo Finance list').finance, 'Invalid Yahoo Finance list')
  if (!Array.isArray(finance.result)) throw new Error('Invalid Yahoo Finance list')
  const lists = finance.result.filter((entry): entry is Record<string, unknown> => {
    const row = fields(entry)
    return !!row && Array.isArray(row.quotes)
  })
  if (lists.length === 0) throw new Error('Invalid Yahoo Finance list')
  return lists.flatMap((list) => {
    const quotes = list.quotes
    if (!Array.isArray(quotes)) return []
    return quotes.flatMap((quote): ParsedFeedItem[] => {
      const entry = fields(quote)
      const symbol = entry ? text(entry, 'symbol') : undefined
      if (!entry || !symbol || !YAHOO_SYMBOL.test(symbol)) return []
      const title = text(entry, 'shortName') ?? text(entry, 'longName') ?? symbol
      return [{ id: symbol, title, url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}` }]
    })
  })
}

function parseYahooMostActive(body: string): readonly ParsedFeedItem[] {
  const { window } = new JSDOM(body, { url: YAHOO_MOST_ACTIVE })
  try {
    const { document } = window
    if (document.querySelector('[data-testid="screener-header"] h2')?.textContent.trim() !== 'Most Active Stocks') {
      throw new Error('Invalid Yahoo Finance most active screen')
    }
    const table = document.querySelector('table:has(th[data-testid-header="dayvolume"])')
    const items = new Map<string, ParsedFeedItem>()
    for (const row of table?.querySelectorAll('tbody tr[data-testid="data-table-v2-row"]') ?? []) {
      if (items.size >= 5) break
      const link = row.querySelector<HTMLAnchorElement>('td[data-testid-cell="ticker"] a[data-testid="table-cell-ticker"]')
      const href = link?.getAttribute('href')
      const symbol = link?.querySelector('.symbol')?.textContent.trim()
      const title = link?.getAttribute('aria-label')?.trim()
      if (!symbol || !YAHOO_SYMBOL.test(symbol) || !title || !href) continue
      const expectedPath = `/quote/${encodeURIComponent(symbol)}/`
      if (href !== expectedPath || items.has(symbol)) continue
      items.set(symbol, { id: symbol, title, url: `https://finance.yahoo.com${expectedPath}` })
    }
    if (!items.size) throw new Error('No Yahoo Finance most active rows')
    return [...items.values()]
  } finally {
    window.close()
  }
}

function shopifyProduct(value: unknown): ParsedFeedItem[] {
  const entry = fields(value)
  const id = entry ? text(entry, 'id') : undefined
  const title = entry ? text(entry, 'title') : undefined
  if (!entry || !id || !title || !SHOPIFY_PRODUCT.test(id)) return []
  return [{ id, title }]
}

function parseShopifyBestSellers(body: string): readonly ParsedFeedItem[] {
  const data = document(document(JSON.parse(body), 'Invalid Shopify best sellers').data, 'Invalid Shopify best sellers')
  const products = document(data.products, 'Invalid Shopify best sellers')
  if (!Array.isArray(products.nodes)) throw new Error('Invalid Shopify best sellers')
  return products.nodes.flatMap(shopifyProduct)
}

function parseShopifyBlog(body: string): readonly ParsedFeedItem[] {
  const data = document(document(JSON.parse(body), 'Invalid Shopify blog').data, 'Invalid Shopify blog')
  const blogs = document(data.blogs, 'Invalid Shopify blog')
  if (!Array.isArray(blogs.nodes)) throw new Error('Invalid Shopify blog')
  return blogs.nodes.flatMap((blog): ParsedFeedItem[] => {
    const entry = fields(blog)
    const articles = entry ? fields(entry.articles) : undefined
    if (!articles || !Array.isArray(articles.nodes)) return []
    return articles.nodes.flatMap((article): ParsedFeedItem[] => {
      const row = fields(article)
      const id = row ? text(row, 'id') : undefined
      const title = row ? text(row, 'title') : undefined
      if (!row || !id || !title || !SHOPIFY_ARTICLE.test(id)) return []
      const publishedAt = text(row, 'publishedAt')
      return [{ id, title, ...(publishedAt && { publishedAt }) }]
    })
  })
}

function pocketShow(entry: Record<string, unknown>): ParsedFeedItem | undefined {
  const id = text(entry, 'uuid')
  const title = text(entry, 'title')
  if (!id || !title || !POCKET_UUID.test(id)) return undefined
  const website = text(entry, 'website') ?? text(entry, 'url')
  const slug = text(entry, 'slug')
  const url = website && /^https:\/\//.test(website) ? website : slug && POCKET_SLUG.test(slug) ? `https://pocketcasts.com/podcast/${slug}/${id}` : undefined
  return { id, title, ...(url && { url }) }
}

function parsePocketPopular(body: string): readonly ParsedFeedItem[] {
  const payload = document(JSON.parse(body), 'Invalid Pocket Casts chart')
  if (!Array.isArray(payload.podcasts)) throw new Error('Invalid Pocket Casts chart')
  return payload.podcasts.flatMap((podcast): ParsedFeedItem[] => {
    const entry = fields(podcast)
    const show = entry ? pocketShow(entry) : undefined
    return show ? [show] : []
  })
}

function parsePocketFeatured(body: string): readonly ParsedFeedItem[] {
  const payload = document(JSON.parse(body), 'Invalid Pocket Casts featured list')
  if (payload.status !== 'ok') throw new Error('Invalid Pocket Casts featured list')
  const result = document(payload.result, 'Invalid Pocket Casts featured list')
  if (!Array.isArray(result.podcasts)) throw new Error('Invalid Pocket Casts featured list')
  return result.podcasts.flatMap((podcast): ParsedFeedItem[] => {
    const entry = fields(podcast)
    const show = entry ? pocketShow(entry) : undefined
    return show ? [show] : []
  })
}

function parseBandcampBestSellers(body: string): readonly ParsedFeedItem[] {
  const payload = document(JSON.parse(body), 'Invalid Bandcamp best sellers')
  if (!Array.isArray(payload.results)) throw new Error('Invalid Bandcamp best sellers')
  return payload.results.flatMap((release): ParsedFeedItem[] => {
    const entry = fields(release)
    const title = entry ? text(entry, 'title') : undefined
    const itemUrl = entry ? text(entry, 'itemUrl') : undefined
    const id = entry?.itemId
    const type = entry?.itemType
    const url = itemUrl ? URL.parse(itemUrl) : null
    if (!entry || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !title || (type !== 'a' && type !== 's') || !url || url.protocol !== 'https:' || url.username || url.password || !url.hostname.endsWith('.bandcamp.com')) return []
    url.search = ''
    url.hash = ''
    const publishedAt = text(entry, 'releaseDate')
    return [{ id: `${type}:${id}`, title, url: url.href, ...(publishedAt && { publishedAt }) }]
  })
}

function parseBandcampDiscography(body: unknown): readonly ParsedFeedItem[] {
  const payload = document(body, 'Invalid Bandcamp discography')
  if (!Array.isArray(payload.discography)) throw new Error('Invalid Bandcamp discography')
  return payload.discography.flatMap((release): ParsedFeedItem[] => {
    const entry = fields(release)
    const title = entry ? text(entry, 'title') : undefined
    const id = entry?.item_id
    if (!entry || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !title) return []
    const publishedAt = text(entry, 'release_date')
    return [{ id: String(id), title, ...(publishedAt && { publishedAt }) }]
  })
}

function parseHatenaRecommendations(body: string): readonly ParsedFeedItem[] {
  const { window } = new JSDOM(body, { url: 'https://b.hatena.ne.jp/' })
  try {
    const section = window.document.querySelector('#btop-recommended-issue-1')
    if (!section?.querySelector('h2 .entrylist-title')?.textContent.includes('おすすめ特集')) throw new Error('Invalid Hatena recommendations')
    const items: ParsedFeedItem[] = []
    for (const link of section.querySelectorAll<HTMLAnchorElement>('.entrylist-contents-title a[data-entry-id]')) {
      const id = link.dataset.entryId
      const title = link.textContent.trim()
      const url = URL.parse(link.href)
      if (!id || !/^[0-9]+$/.test(id) || !title || !url || (url.protocol !== 'https:' && url.protocol !== 'http:')) continue
      items.push({ id, title, url: url.href })
    }
    if (!items.length) throw new Error('No Hatena recommendations')
    return items
  } finally {
    window.close()
  }
}

function boundedName(input: string, flow: FeedFlow, expected: FeedFlow, pattern: RegExp): string | undefined {
  return flow === expected && pattern.test(input) ? input : undefined
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Wired', flow: 'F4', url: 'https://www.wired.com/feed/rss' },
  { sourceName: 'CoinDesk', flow: 'F4', url: 'https://www.coindesk.com/arc/outboundfeeds/rss' },
  { sourceName: 'Cointelegraph', flow: 'F4', url: 'https://cointelegraph.com/rss' },
  { sourceName: 'Seeking Alpha', flow: 'F1', url: 'https://seekingalpha.com/stock-ideas.xml' },
  { sourceName: 'Seeking Alpha', flow: 'F3', url: 'https://seekingalpha.com/market_currents.xml' },
  { sourceName: 'Seeking Alpha', flow: 'F4', url: 'https://seekingalpha.com/listing/most-popular-articles.xml' },
  { sourceName: 'Seeking Alpha', flow: 'F5', url: 'https://seekingalpha.com/feed.xml' },
  { sourceName: 'Yahoo Finance', flow: 'F1', url: 'https://query1.finance.yahoo.com/v1/finance/trending/US', parse: parseYahooQuotes },
  { sourceName: 'Yahoo Finance', flow: 'F4', url: YAHOO_MOST_ACTIVE, userAgent: DEFAULT_USER_AGENT, parse: parseYahooMostActive },
  {
    sourceName: 'Shopify商店生态', flow: 'F4', url: 'https://demostore.mock.shop/api', userAgent: DEFAULT_USER_AGENT,
    postJson: SHOPIFY_BEST_SELLERS, parse: parseShopifyBestSellers,
  },
  {
    sourceName: 'Shopify商店生态', flow: 'F5', url: 'https://demostore.mock.shop/api', userAgent: DEFAULT_USER_AGENT,
    postJson: SHOPIFY_BLOG, parse: parseShopifyBlog,
  },
  { sourceName: 'Bandcamp', flow: 'F4', url: 'https://bandcamp.com/api/discover/1/discover_web', postJson: JSON.stringify({ tag_norm_names: [], category_id: 0, geoname_id: 0, slice: 'top', time_facet_id: null, cursor: '*', size: 20, include_result_types: ['a', 's'] }), parse: parseBandcampBestSellers },
  { sourceName: 'Letterboxd', flow: 'F1', url: 'https://letterboxd.com/journal/rss/' },
  { sourceName: 'Pocket Casts', flow: 'F1', url: 'https://static.pocketcasts.com/discover/json/featured.json', parse: parsePocketFeatured },
  { sourceName: 'Pocket Casts', flow: 'F4', url: 'https://lists.pocketcasts.com/popular.json', parse: parsePocketPopular },
  { sourceName: 'itch.io', flow: 'F3', url: 'https://itch.io/games/genre-action.xml' },
  { sourceName: 'itch.io', flow: 'F4', url: 'https://itch.io/games.xml' },
  { sourceName: 'itch.io', flow: 'F5', url: 'https://itch.io/devlogs.xml' },
  { sourceName: 'Hatena Bookmark', flow: 'F1', url: 'https://b.hatena.ne.jp/', parse: parseHatenaRecommendations },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Seeking Alpha', {
    input: 'query', flows: ['F2'], format: 'xml', fixedOrigin: 'https://seekingalpha.com',
    resolve: (input, flow) => {
      const symbol = boundedName(input, flow, 'F2', TICKER)
      return symbol ? new URL(`/api/sa/combined/${symbol}.xml`, 'https://seekingalpha.com') : undefined
    },
  }],
  ['Yahoo Finance', {
    input: 'query', flows: ['F5'], format: 'xml', fixedOrigin: 'https://feeds.finance.yahoo.com',
    resolve: (input, flow) => {
      const symbol = boundedName(input, flow, 'F5', TICKER)
      return symbol ? new URL(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${symbol}&region=US&lang=en-US`) : undefined
    },
  }],
  ['Bandcamp', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://bandcamp.com',
    resolve: (input, flow) => flow === 'F5' && BANDCAMP_ID.test(input) ? new URL(`https://bandcamp.com/api/mobile/22/band_details?band_id=${input}`) : undefined,
    readFixed: async (url, fetcher) => {
      const id = url.searchParams.get('band_id') ?? ''
      if (!BANDCAMP_ID.test(id)) throw new Error('Invalid Bandcamp band')
      const response = await fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
        body: JSON.stringify({ band_id: Number(id) }),
      })
      if (!response.ok) throw new Error(`Bandcamp returned HTTP ${response.status}`)
      return parseBandcampDiscography(await response.json())
    },
  }],
  ['Letterboxd', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://letterboxd.com',
    resolve: (input, flow) => {
      const name = boundedName(input, flow, 'F5', LETTERBOXD_NAME)
      return name ? new URL(`https://letterboxd.com/${name}/rss/`) : undefined
    },
  }],
  ['Hatena Bookmark', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://b.hatena.ne.jp',
    resolve: (input, flow) => {
      const name = boundedName(input, flow, 'F5', HATENA_NAME)
      return name ? new URL(`https://b.hatena.ne.jp/${name}/bookmark.rss`) : undefined
    },
  }],
  ['Hatena Blog', {
    input: 'account', flows: ['F5'], format: 'xml',
    resolve: (input, flow) => {
      const name = boundedName(input, flow, 'F5', HATENA_BLOG)
      return name ? new URL(`https://${name}.hatenablog.com/feed`) : undefined
    },
  }],
])
