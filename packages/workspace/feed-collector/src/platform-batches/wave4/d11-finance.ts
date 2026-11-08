/** Public topics, research authors, and project rankings on finance platforms. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { coinGeckoPriceUpdates } from '../../routes/market-api.ts'

const INTEL_ORIGIN = 'https://app.blockworks.com'
const INTEL_SCREENER = 'https://api.messari.io/screener/v2/asset/results'
const SQUARE_ORIGIN = 'https://www.binance.com'
const authorSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const reportSlugPattern = /^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/
const reportPathPattern = /^\/report\/([a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*)$/
const reportIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const pageSize = 10
const pageLimit = 2

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const rankingSize = 20
const minimumMarketCap = 1_000_000

function blockworksRankingUrl(): string {
  const url = new URL(INTEL_SCREENER)
  url.search = new URLSearchParams({
    columns: JSON.stringify([
      { id: 'Circulating Marketcap', label: 'circulatingMarketcap', time: 'latest()' },
      { id: 'Project ID', label: 'projectId' },
    ]),
    selections: 'circulatingMarketcap',
    filterExpression: JSON.stringify({
      id: 'asset-explorer-has-project', joiner: 'and',
      clauses: [
        { id: 'asset-explorer-has-project-id', label: 'projectId', op: 'is not null' },
        { id: 'asset-explorer-filter-expression', joiner: 'and', clauses: [
          { id: 'marketcap-min', label: 'circulatingMarketcap', op: '>=', value: minimumMarketCap },
        ] },
      ],
    }),
    sort: JSON.stringify({ label: 'circulatingMarketcap', order: 'desc' }),
    page: '1',
    pageSize: String(rankingSize),
  }).toString()
  return url.href
}

/** First page of the publisher's public Largest Projects by Market Cap board. */
export const blockworksMarketCapRanking: FeedRoute = {
  sourceName: 'Messari', flow: 'F4', url: blockworksRankingUrl(),
  parse(body) {
    const payload = object(JSON.parse(body))
    const metadata = object(payload?.metadata)
    if (!Array.isArray(payload?.rows) || !payload.rows.length || payload.rows.length > rankingSize
      || metadata?.page !== 1 || metadata.page_size !== rankingSize) {
      throw new Error('Invalid Blockworks Intel project ranking')
    }
    const ids = new Set<string>()
    let previous = Infinity
    return payload.rows.map((value, index) => {
      const row = object(value)
      const asset = object(row?.ENTITY)
      const { id, symbol, primary_project_slug: slug, primary_project_id: project } = asset ?? {}
      const title = typeof asset?.name === 'string' ? asset.name.trim().slice(0, 512) : ''
      const cap = row?.circulatingMarketcap
      if (typeof id !== 'string' || !reportIdPattern.test(id) || ids.has(id) || !title
        || typeof project !== 'string' || !reportIdPattern.test(project) || typeof slug !== 'string'
        || slug.length > 160 || !authorSlugPattern.test(slug)
        || typeof symbol !== 'string' || !symbol.trim() || symbol.length > 64 || /[\r\n]/.test(symbol)
        || typeof cap !== 'number' || !Number.isFinite(cap) || cap < minimumMarketCap || cap > previous) {
        throw new Error('Invalid Blockworks Intel ranked project')
      }
      ids.add(id)
      previous = cap
      const summary = `#${index + 1} · ${symbol} · Circulating market cap ${cap} USD`
      return { id, title, url: `${INTEL_ORIGIN}/projects/${slug}`, summary,
        content: { format: 'text', text: `${title}\n${summary}` } }
    })
  },
}

function squareHashtag(input: string): string | undefined {
  const value = input.trim()
  let tag = value.replace(/^#/, '')
  if (URL.canParse(value)) {
    const url = new URL(value)
    const segment = /^\/en\/square\/hashtag\/([^/]+)\/?$/.exec(url.pathname)?.[1]
    if (url.origin !== SQUARE_ORIGIN || url.username || url.password || url.search || url.hash || !segment) return undefined
    try {
      tag = decodeURIComponent(segment)
    } catch (error) {
      if (error instanceof URIError) return undefined
      throw error
    }
  }
  return /^[\p{L}\p{N}_$,-]{1,100}$/u.test(tag) ? `#${tag.toLowerCase()}` : undefined
}

async function readSquareHashtag(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const selected = url.searchParams.get('hashtag')
  if (!selected) throw new Error('Missing Binance Square hashtag')
  const response = await fetcher(url, { headers: { accept: 'application/json', lang: 'en', 'user-agent': DEFAULT_USER_AGENT } })
  if (response.status !== 200) throw new Error(`Binance Square hashtag returned HTTP ${response.status}`)
  const payload = object(await response.json())
  const data = object(payload?.data)
  if (payload?.success !== true || payload.code !== '000000' || !data || !Array.isArray(data.feedData)) throw new Error('Invalid Binance Square hashtag response')
  if (data.hashtag === null && data.existInAnyLanguage === false && data.feedData.length === 0) return []
  if (object(data.hashtag)?.hashtag !== selected) throw new Error('Unexpected Binance Square hashtag')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of data.feedData.slice(0, 20)) {
    const row = object(value)
    if (!row || row.contentStatus !== 2 || !['BUZZ_SHORT', 'BUZZ_LONG', 'BUZZ_VIDEO', 'POLL'].some(type => type === row.cardType)
      || !Array.isArray(row.hashtagList) || !row.hashtagList.some(tag => typeof tag === 'string' && tag.trim().toLowerCase() === selected)) continue
    const { id, date } = row
    const title = (typeof row.title === 'string' && row.title.trim())
      || (typeof row.content === 'string' && row.content.trim().split('\n', 1)[0]?.trim())
    if (typeof id !== 'string' || !/^[1-9]\d{0,23}$/.test(id) || !title || typeof date !== 'number' || !Number.isSafeInteger(date)
      || date < 1_000_000_000 || date >= 10_000_000_000 || items.has(id)) continue
    const link = `${SQUARE_ORIGIN}/en/square/post/${id}`
    if (row.webLink !== link) continue
    items.set(id, { id, title: title.slice(0, 256), url: link, publishedAt: new Date(date * 1000).toISOString() })
  }
  if (data.feedData.length && !items.size) throw new Error('No matching Binance Square hashtag posts')
  return [...items.values()]
}

async function readAuthorReports(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const author = url.searchParams.get('authorSlug')
  if (!author) throw new Error('Missing Blockworks Intel author')
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 0; page < pageLimit; page++) {
    const request = new URL(url)
    request.searchParams.set('from', String(page * pageSize))
    const response = await fetcher(request, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Blockworks Intel author reports returned HTTP ${response.status}`)
    const payload = object(await response.json())
    if (!Array.isArray(payload?.articles) || typeof payload.hasNextPage !== 'boolean') throw new Error('Invalid Blockworks Intel author page')
    let matched = false
    for (const value of payload.articles.slice(0, pageSize)) {
      const row = object(value)
      if (!Array.isArray(row?.authors) || !row.authors.some(value => object(value)?.slug === author)) continue
      const { id, slug } = row
      const title = typeof row.title === 'string' ? row.title.trim().slice(0, 512) : ''
      const date = typeof row.publishDate === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(row.publishDate)
        ? Date.parse(row.publishDate) : NaN
      if (typeof id !== 'string' || !reportIdPattern.test(id) || typeof slug !== 'string' || slug.length > 220 || !reportSlugPattern.test(slug)
        || !title || !Number.isFinite(date)) continue
      matched = true
      if (!items.has(id)) items.set(id, { id, title, url: `${INTEL_ORIGIN}/report/${slug}`, publishedAt: new Date(date).toISOString() })
    }
    if ((payload.articles.length > 0 || payload.hasNextPage) && !matched) throw new Error('No matching Blockworks Intel report metadata')
    if (!payload.hasNextPage) break
  }
  return [...items.values()]
}

/** Read the publisher's public report text when the report explicitly has no subscription tier. */
export const blockworksPublicReportDetails: NativeFeedDetailRoute = {
  sourceName: 'Messari',
  accept: 'application/json',
  userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const url = item.url && URL.parse(item.url)
    const slug = url && reportPathPattern.exec(url.pathname)?.[1]
    if (flow !== 'F5' || !url || url.origin !== INTEL_ORIGIN || url.username || url.password || url.search || url.hash
      || !slug || slug.length > 220 || !reportIdPattern.test(item.id)) return undefined
    return new URL(`/api/research/articles/${slug}`, INTEL_ORIGIN)
  },
  parse(body, item) {
    const article = object(JSON.parse(body))
    if (article?.id !== item.id || article.canonicalUrl !== item.url || article.type !== 'strapi_article'
      || article.subscriptionTier !== 'NONE' || !Array.isArray(article.content)) return undefined
    const paragraphs: string[] = []
    for (const value of article.content) {
      const block = object(value)
      if (block?._type !== 'block' || !Array.isArray(block.children)) continue
      const text = block.children.map((value) => {
        const span = object(value)
        return span?._type === 'span' && typeof span.text === 'string' ? span.text : ''
      }).join('').trim()
      if (text) paragraphs.push(text)
    }
    const text = paragraphs.join('\n\n')
    return text ? { text, format: 'text' } : undefined
  },
}

/** Select a Binance Square hashtag, Blockworks Intel analyst, or a CoinGecko coin. */
export const wave4D11FinanceInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['CoinGecko', coinGeckoPriceUpdates],
  ['Binance Square', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: SQUARE_ORIGIN,
    resolve(input, flow) {
      const hashtag = flow === 'F3' ? squareHashtag(input) : undefined
      if (!hashtag) return undefined
      const url = new URL('/bapi/composite/v4/friendly/pgc/content/queryByHashtag', SQUARE_ORIGIN)
      url.search = new URLSearchParams({ hashtag, pageIndex: '1', pageSize: '20', orderBy: 'LATEST' }).toString()
      return url
    },
    readFixed: readSquareHashtag,
  }],
  ['Messari', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: INTEL_ORIGIN, maxRequests: pageLimit,
    resolve(input, flow) {
      const authorSlug = input.trim()
      if (flow !== 'F5' || authorSlug.length > 120 || !authorSlugPattern.test(authorSlug)) return undefined
      const url = new URL('/api/research/author-articles', INTEL_ORIGIN)
      url.search = new URLSearchParams({ authorSlug, from: '0', pageSize: String(pageSize) }).toString()
      return url
    },
    readFixed: readAuthorReports,
  }],
]
