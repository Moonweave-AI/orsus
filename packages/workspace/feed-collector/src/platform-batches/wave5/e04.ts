/** Wave 5 batch e04 public routes, resource inputs, native search, and native detail readers. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const MAX_ITEMS = 30
const MICROBLOG = 'https://micro.blog'
const INSTRUCTABLES = 'https://www.instructables.com'
const INSTRUCTABLES_SEARCH = `${INSTRUCTABLES}/api_proxy/search/collections/projects/documents/search`
const IEEE = 'https://ieeexplore.ieee.org'
const IEEE_SEARCH = `${IEEE}/rest/search`
const PRODUCT_HUNT = 'https://www.producthunt.com'
const FOURCHAN_WEB = ['https://boards.4chan.org', 'https://boards.4channel.org']
const WRITEAS = 'https://write.as'
const SEARCH_KEY = /^[A-Za-z0-9+/=_-]{20,300}$/
const PROJECT_ID = /^[A-Za-z0-9]{8,32}$/
const PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,160}$/
const ARTICLE_NUMBER = /^[0-9]{1,12}$/
const WRITEAS_ALIAS = /^[a-z0-9](?:-?[a-z0-9]){0,31}$/
const WRITEAS_SLUG = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,80}$/
const BOARD = /^[a-z0-9]{1,8}$/
const POST_NUMBER = /^[1-9][0-9]{0,15}$/
const PRODUCT_HUNT_CATEGORIES = new Set([
  'artificial-intelligence', 'books', 'design', 'developer-tools', 'fintech', 'games', 'health',
  'marketing', 'productivity', 'tech', 'web3',
])

const JSON_HEADERS = { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT }
const HTML_HEADERS = { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function decodeText(value: string): string {
  const decoded = value
    .replace(/&#x([0-9a-f]+);/gi, (_mark, hex: string) => character(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_mark, digits: string) => character(Number(digits)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  return decoded.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function character(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

function httpsUrl(raw: string): URL | undefined {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return url
}

function readJson(body: string, label: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Invalid ${label} JSON response`)
    throw error
  }
}

async function responseText(response: Response, label: string): Promise<string> {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`)
  const body = await response.text()
  if (!body.trim()) throw new Error(`${label} returned an empty response`)
  return body
}

function take(items: Map<string, ParsedFeedItem>, label: string, allowEmpty: boolean): readonly ParsedFeedItem[] {
  if (!items.size && !allowEmpty) throw new Error(`Invalid ${label}`)
  return [...items.values()]
}

function isoTimestamp(value: string): string | undefined {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function parseMicroblogSearch(body: string): readonly ParsedFeedItem[] {
  const items = record(readJson(body, 'Micro.blog search'))?.items
  if (!Array.isArray(items)) throw new Error('Invalid Micro.blog search')
  const parsed = new Map<string, ParsedFeedItem>()
  for (const entry of items) {
    const row = record(entry)
    const id = text(row?.id)
    const url = httpsUrl(text(row?.url))
    const html = text(row?.content_html)
    const title = decodeText(text(row?.title)) || decodeText(text(row?.summary)) || decodeText(html)
    if (!id || !title || !url || url.pathname.length <= 1 || parsed.has(id)) continue
    const publishedAt = isoTimestamp(text(row?.date_published))
    parsed.set(id, { id, title: title.slice(0, 512), url: url.href, ...(publishedAt && { publishedAt }) })
    if (parsed.size >= MAX_ITEMS) break
  }
  return take(parsed, 'Micro.blog search', items.length === 0)
}

function instructablesKey(html: string): string {
  const match = /"typesenseProxy":"([^"]+)","typesenseApiKey":"([^"]+)"/.exec(html)
  if (!match || match[1] !== '/api_proxy/search' || !match[2] || !SEARCH_KEY.test(match[2])) {
    throw new Error('Invalid Instructables search configuration')
  }
  return match[2]
}

function searchQuery(query: string, label: string): string {
  const cleaned = query.trim()
  if (!cleaned || cleaned.length > 80 || /[\u0000-\u001f\u007f]/.test(cleaned)) throw new Error(`Invalid ${label} query`)
  return cleaned
}

function parseInstructablesSearch(body: string): readonly ParsedFeedItem[] {
  const hits = record(readJson(body, 'Instructables search'))?.hits
  if (!Array.isArray(hits)) throw new Error('Invalid Instructables search')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of hits) {
    const project = record(record(entry)?.document)
    const id = text(project?.id)
    const title = decodeText(text(project?.title))
    const slug = text(project?.urlString)
    if (!PROJECT_ID.test(id) || !title || !PROJECT_SLUG.test(slug) || project?.status !== 'PUBLISHED' || items.has(id)) continue
    const publishedAt = typeof project.publishDate === 'number' && Number.isSafeInteger(project.publishDate)
      && project.publishDate >= 1_000_000_000_000 && project.publishDate <= 10_000_000_000_000
      ? new Date(project.publishDate).toISOString() : undefined
    items.set(id, {
      id, title: title.slice(0, 512), url: `${INSTRUCTABLES}/${slug}/`, ...(publishedAt && { publishedAt }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Instructables search', hits.length === 0)
}

function ieeeArticleNumber(value: unknown): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  return ARTICLE_NUMBER.test(raw) ? raw : undefined
}

function parseIeeeSearch(body: string, query: string): readonly ParsedFeedItem[] {
  const root = record(readJson(body, 'IEEE Xplore search'))
  const crumbs = root?.breadCrumbs
  const matched = Array.isArray(crumbs) && crumbs.some((entry) => {
    const children = record(entry)?.children
    return record(entry)?.type === 'search' && Array.isArray(children) && children.some((child) => {
      const crumb = record(child)
      return text(crumb?.display) === query || text(crumb?.reference) === query
    })
  })
  if (!matched) throw new Error('Invalid IEEE Xplore search')
  const records = root?.records
  if (!Array.isArray(records)) throw new Error('Invalid IEEE Xplore search')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of records) {
    const article = record(entry)
    const id = ieeeArticleNumber(article?.articleNumber)
    const title = decodeText(text(article?.articleTitle))
    const link = text(article?.documentLink)
    if (!id || !title || (link !== `/document/${id}/` && link !== `/document/${id}`) || items.has(id)) continue
    const summary = decodeText(text(article?.abstract)).slice(0, 512)
    items.set(id, {
      id, title: title.slice(0, 512), url: `${IEEE}/document/${id}/`, ...(summary && { summary }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'IEEE Xplore search', records.length === 0)
}

function productHuntCategory(value: string): boolean {
  return PRODUCT_HUNT_CATEGORIES.has(value)
}

function parseProductHuntCategory(body: string, category: string): readonly ParsedFeedItem[] {
  const splitAt = body.indexOf('<entry>')
  const header = splitAt === -1 ? body : body.slice(0, splitAt)
  const declared = /[?&]category=([a-z0-9-]+)/.exec(header)?.[1]
  if (declared !== category) throw new Error('Product Hunt returned a different category')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of body.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const block = entry[1] ?? ''
    const id = /<id>tag:www\.producthunt\.com,2005:Post\/([1-9][0-9]{0,15})<\/id>/.exec(block)?.[1]
    const title = decodeText(/<title>([^<]+)<\/title>/.exec(block)?.[1] ?? '')
    const href = httpsUrl(/<link\s+rel="alternate"[^>]*\shref="([^"]+)"/.exec(block)?.[1] ?? '')
    const slug = href && /^\/products\/([a-z0-9][a-z0-9-]{0,119})(?:\/launches\/([a-z0-9][a-z0-9-]{0,80}))?\/?$/.exec(href.pathname)
    if (!id || !title || !href || href.origin !== PRODUCT_HUNT || !slug || items.has(id)) continue
    const publishedAt = isoTimestamp(/<published>([^<]+)<\/published>/.exec(block)?.[1]?.trim() ?? '')
    items.set(id, {
      id, title: title.slice(0, 512), url: href.origin + href.pathname, ...(publishedAt && { publishedAt }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Product Hunt category', false)
}

function parse4chanDetail(body: string, itemId: string): FeedItemBody | undefined {
  const posts = record(readJson(body, '4chan thread'))?.posts
  if (!Array.isArray(posts)) return undefined
  const post = posts.map(record).find(entry => String(entry?.no) === itemId)
  const comment = text(post?.com)
  return comment ? { text: comment, format: 'html' } : undefined
}

function writeAsSlug(itemUrl: string | undefined): { alias: string; slug: string } | undefined {
  const url = itemUrl ? httpsUrl(itemUrl) : undefined
  const parts = url?.pathname.split('/').filter(Boolean)
  const alias = parts?.[0]
  const slug = parts?.[1]
  if (!url || url.origin !== WRITEAS || parts?.length !== 2 || !alias || !slug
    || !WRITEAS_ALIAS.test(alias) || !WRITEAS_SLUG.test(slug)) return undefined
  return { alias, slug }
}

function parseWriteAsDetail(body: string, item: { id: string; url?: string }): FeedItemBody | undefined {
  const expected = writeAsSlug(item.url)
  if (!expected) return undefined
  const root = record(readJson(body, 'Write.as post'))
  const data = record(root?.data)
  const bodyText = text(data?.body)
  const canonical = `${WRITEAS}/${expected.alias}/${expected.slug}`
  if (root?.code !== 200 || data?.slug !== expected.slug || !bodyText
    || (item.id !== expected.slug && item.id !== data.id && item.id !== canonical)) return undefined
  return { text: bodyText, format: 'text' }
}

function parseMicroblogDetail(body: string, item: { id: string; url?: string }): FeedItemBody | undefined {
  const entries = record(readJson(body, 'Micro.blog conversation'))?.items
  if (!Array.isArray(entries) || !item.url) return undefined
  const expected = httpsUrl(item.url)
  if (!expected) return undefined
  const post = entries.map(record).find(row => text(row?.id) === item.id && httpsUrl(text(row?.url))?.href === expected.href)
  const html = text(post?.content_html)
  if (html) return { text: html, format: 'html' }
  const plain = text(post?.content_text)
  return plain ? { text: plain, format: 'text' } : undefined
}

/** Fixed public endpoints for batch e04. Fantia F5 stays on the existing fanclub reader. */
export const wave5E04Routes: readonly FeedRoute[] = []

/** Resource readers for batch e04. */
export const wave5E04Inputs: readonly (readonly [string, FeedInputAdapter])[] = [[
  'Product Hunt', {
    input: 'community',
    flows: ['F3'],
    format: 'xml',
    fixedOrigin: PRODUCT_HUNT,
    maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F3' || !productHuntCategory(input)) return undefined
      const url = new URL('/feed', PRODUCT_HUNT)
      url.searchParams.set('category', input)
      return url
    },
    async readFixed(url, fetcher) {
      const category = url.searchParams.get('category') ?? ''
      if (url.origin !== PRODUCT_HUNT || !productHuntCategory(category)) throw new Error('Invalid Product Hunt category')
      const response = await fetcher(url, { headers: { accept: 'application/atom+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
      return parseProductHuntCategory(await responseText(response, 'Product Hunt'), category)
    },
  },
]]

/** Native search for batch e04. */
export const wave5E04SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'Micro.blog',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(query) {
    const url = new URL('/posts/search', MICROBLOG)
    url.searchParams.set('q', searchQuery(query, 'Micro.blog'))
    return url
  },
  parse: parseMicroblogSearch,
}, {
  sourceName: 'Instructables',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(query) {
    const url = new URL(INSTRUCTABLES_SEARCH)
    url.searchParams.set('q', searchQuery(query, 'Instructables'))
    url.searchParams.set('query_by', 'title')
    url.searchParams.set('filter_by', 'status:=PUBLISHED')
    url.searchParams.set('per_page', '30')
    return url
  },
  read: {
    maxRequests: 2,
    async get(url, fetcher) {
      if (url.origin !== INSTRUCTABLES) throw new Error('Unexpected Instructables search address')
      const home = await fetcher(`${INSTRUCTABLES}/`, { headers: HTML_HEADERS })
      const key = instructablesKey(await responseText(home, 'Instructables'))
      const response = await fetcher(url, { headers: { ...JSON_HEADERS, 'x-typesense-api-key': key } })
      return responseText(response, 'Instructables search')
    },
  },
  parse: parseInstructablesSearch,
}, {
  sourceName: 'IEEE Xplore',
  flow: 'F5',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(query) {
    searchQuery(query, 'IEEE Xplore')
    return new URL(IEEE_SEARCH)
  },
  read: {
    maxRequests: 1,
    async get(url, fetcher, query) {
      if (url.href !== IEEE_SEARCH) throw new Error('Unexpected IEEE Xplore search address')
      const cleaned = searchQuery(query, 'IEEE Xplore')
      const response = await fetcher(url, {
        method: 'POST',
        headers: { ...JSON_HEADERS, 'content-type': 'application/json', referer: `${IEEE}/search/searchresult.jsp` },
        body: JSON.stringify({
          newsearch: true, queryText: cleaned, highlight: true, returnFacets: ['ALL'], returnType: 'SEARCH',
          matchPubs: true, rowsPerPage: 20, pageNumber: 1,
        }),
      })
      return responseText(response, 'IEEE Xplore search')
    },
  },
  parse(body, query = '') {
    return parseIeeeSearch(body, searchQuery(query, 'IEEE Xplore'))
  },
}]

/** Native item reads for batch e04. */
export const wave5E04DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Micro.blog',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(item) {
    return /^[1-9][0-9]{0,19}$/.test(item.id) && item.url && httpsUrl(item.url)
      ? new URL(`/posts/conversation?id=${item.id}`, MICROBLOG) : undefined
  },
  parse: parseMicroblogDetail,
}, {
  sourceName: '4chan',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(item) {
    const url = item.url ? httpsUrl(item.url) : undefined
    const board = url && /^\/([a-z0-9]{1,8})\/thread\/([1-9][0-9]{0,15})\/?$/.exec(url.pathname)
    const boardName = board?.[1]
    const thread = board?.[2]
    const hashed = url && /^#p([1-9][0-9]{0,15})$/.exec(url.hash)?.[1]
    const post = hashed ?? thread
    if (!url || !boardName || !thread || !FOURCHAN_WEB.includes(url.origin) || !BOARD.test(boardName)
      || !post || !POST_NUMBER.test(post) || !POST_NUMBER.test(thread) || item.id !== post) return undefined
    return new URL(`https://a.4cdn.org/${boardName}/thread/${thread}.json`)
  },
  parse(body, item) {
    return parse4chanDetail(body, item.id)
  },
}, {
  sourceName: 'Write.as',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json',
  resolve(item) {
    const selected = writeAsSlug(item.url)
    return selected ? new URL(`/api/collections/${selected.alias}/posts/${selected.slug}`, WRITEAS) : undefined
  },
  parse(body, item) {
    return parseWriteAsDetail(body, item)
  },
}]
