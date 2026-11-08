/** Verified public readers for wave 5 batch e02. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute, RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const WALL_API = 'https://api.wscn.net'
const WALL_SITE = 'https://wallstreetcn.com'
const WALL_SEARCH = `${WALL_API}/apiv1/search/article`
const CLS_SITE = 'https://www.cls.cn'
const GITHUB_API = 'https://api.github.com'
const GITHUB_SITE = 'https://github.com'
const JSON_ACCEPT = 'application/json'
const GITHUB_ACCEPT = 'application/vnd.github+json'
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
const ITEM_LIMIT = 30

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function plainText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
  return text || undefined
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && Number.isSafeInteger(Number(value))) return value
  return undefined
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000 || value > 4_000_000_000) return undefined
  return new Date(value * 1000).toISOString()
}

function isoTime(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const parsed = Date.parse(value.trim())
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function httpsUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return url
}

function limited(items: readonly ParsedFeedItem[]): readonly ParsedFeedItem[] {
  return items.slice(0, ITEM_LIMIT)
}

function searchQuery(sourceName: string, input: string): string {
  const query = input.trim()
  if (!query || query.length > 160 || /[\u0000-\u001f\u007f]/.test(query)) throw new Error(`Invalid ${sourceName} search query`)
  return query
}

function wallArticle(id: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const url = httpsUrl(raw)
  if (!url || (url.origin !== WALL_SITE && url.origin !== 'https://www.wallstreetcn.com')) return undefined
  if (url.pathname !== `/articles/${id}`) return undefined
  return `${WALL_SITE}/articles/${id}`
}

function wallPaid(row: Record<string, unknown>): boolean {
  return row.is_paid === true || row.is_priced === true || row.is_need_pay === true
}

function wallItems(rows: readonly unknown[], label: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  let paid = 0
  for (const value of rows) {
    const row = record(value)
    if (!row) continue
    if (wallPaid(row)) {
      paid += 1
      continue
    }
    const id = positiveId(row.id)
    const title = plainText(row.title)?.slice(0, 300)
    const url = id ? wallArticle(id, row.uri) : undefined
    if (!id || !title || !url || items.has(id)) continue
    const summary = plainText(row.content_short ?? row.content)?.slice(0, 500)
    const publishedAt = unixTime(row.display_time)
    items.set(id, {
      id,
      title,
      url,
      ...(summary && summary !== title && { summary }),
      ...(publishedAt && { publishedAt }),
    })
  }
  if (rows.length > 0 && items.size === 0 && paid === 0) throw new Error(`Invalid ${label}`)
  return limited([...items.values()])
}

function parseWallSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const data = record(payload?.data)
  const rows = data?.items
  if (payload?.code !== 20000 || !data) throw new Error('Invalid 华尔街见闻 search')
  if (data.count === 0 && (rows === null || (Array.isArray(rows) && rows.length === 0))) return []
  if (!Array.isArray(rows)) throw new Error('Invalid 华尔街见闻 search')
  return wallItems(rows, '华尔街见闻 search')
}

function parseWallDetail(body: string, itemId: string): FeedItemBody | undefined {
  const payload = record(JSON.parse(body))
  const detail = record(payload?.data)
  if (payload?.code !== 20000 || !detail || positiveId(detail.id) !== itemId || wallPaid(detail)) return undefined
  const text = typeof detail.content === 'string' ? detail.content.trim() : ''
  if (!text || !plainText(text)) return undefined
  return { text, format: /<[a-z][\s\S]*>/i.test(text) ? 'html' : 'text' }
}

function clsPage(body: string): Record<string, unknown> | undefined {
  const match = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(body)
  if (!match?.[1]) return undefined
  return record(record(record(JSON.parse(match[1]))?.props)?.pageProps)
}

function parseClsDetail(body: string, itemId: string): FeedItemBody | undefined {
  const page = clsPage(body)
  const detail = record(page?.articleDetail)
  const declared = positiveId(detail?.id)
  const requested = positiveId(page?.query && record(page.query)?.id)
  if (!detail || detail.isFree !== true || declared !== itemId || (requested !== undefined && requested !== itemId)) return undefined
  const text = typeof detail.content === 'string' ? detail.content.trim() : ''
  if (!text || !plainText(text)) return undefined
  return { text, format: /<[a-z][\s\S]*>/i.test(text) ? 'html' : 'text' }
}

function githubRepo(value: unknown, exact: boolean): { owner: string; repo: string; url: string } | undefined {
  if (typeof value !== 'string') return undefined
  const url = httpsUrl(value)
  if (!url || url.origin !== GITHUB_SITE) return undefined
  if (exact && (url.search || url.hash)) return undefined
  const [owner, repo, extra] = url.pathname.split('/').filter(Boolean)
  if (!owner || !repo || (exact && extra !== undefined) || !OWNER.test(owner) || !REPO.test(repo) || repo.includes('..')) return undefined
  return { owner, repo, url: `${GITHUB_SITE}/${owner}/${repo}` }
}

function parseGitHubSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = payload?.items
  if (!payload || !Array.isArray(rows) || rows.length > ITEM_LIMIT) throw new Error('Invalid GitHub中国开发者关注 search')
  if (payload.total_count === 0 && rows.length === 0) return []
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const repo = githubRepo(row?.html_url, true)
    const id = positiveId(row?.id)
    const title = plainText(row?.full_name)
    if (!row || row.private === true || !repo || !id || title !== `${repo.owner}/${repo.repo}` || items.has(id)) continue
    const summary = plainText(row.description)?.slice(0, 500)
    const publishedAt = isoTime(row.updated_at)
    items.set(id, {
      id,
      title,
      url: repo.url,
      ...(summary && { summary }),
      ...(publishedAt && { publishedAt }),
    })
  }
  if (rows.length > 0 && items.size === 0) throw new Error('Invalid GitHub中国开发者关注 search')
  return [...items.values()]
}

function parseGitHubReadme(body: string, itemUrl: string | undefined): FeedItemBody | undefined {
  const payload = record(JSON.parse(body))
  const repo = githubRepo(itemUrl, true)
  const file = githubRepo(payload?.html_url, false)
  const path = plainText(payload?.path)?.toLowerCase()
  if (!payload || !repo || !file || file.url !== repo.url || payload.type !== 'file' || payload.encoding !== 'base64'
    || !path || !/^readme(?:\.[a-z0-9]+)?$/.test(path) || typeof payload.content !== 'string') return undefined
  const encoded = payload.content.replace(/\s+/g, '')
  if (!encoded || !/^[A-Za-z0-9+/=]+$/.test(encoded)) return undefined
  const text = Buffer.from(encoded, 'base64').toString('utf8').trim()
  if (!text || text.includes('\u0000')) return undefined
  return { text, format: 'text' }
}

const wallstreetSearch: NativeFeedSearchRoute = {
  sourceName: '华尔街见闻',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: JSON_ACCEPT,
  resolve(input) {
    const url = new URL(WALL_SEARCH)
    url.searchParams.set('query', searchQuery('华尔街见闻', input))
    url.searchParams.set('limit', '20')
    return url
  },
  parse: parseWallSearch,
}

const githubSearch: NativeFeedSearchRoute = {
  sourceName: 'GitHub中国开发者关注',
  flow: 'F4',
  userAgent: DEFAULT_USER_AGENT,
  accept: GITHUB_ACCEPT,
  resolve(input) {
    const url = new URL('/search/repositories', GITHUB_API)
    url.searchParams.set('q', searchQuery('GitHub中国开发者关注', input))
    url.searchParams.set('sort', 'stars')
    url.searchParams.set('order', 'desc')
    url.searchParams.set('per_page', '20')
    return url
  },
  parse: parseGitHubSearch,
}

const wallstreetDetail: NativeFeedDetailRoute = {
  sourceName: '华尔街见闻',
  userAgent: DEFAULT_USER_AGENT,
  accept: JSON_ACCEPT,
  resolve(item) {
    const id = positiveId(item.id)
    return id && wallArticle(id, item.url) ? new URL(`${WALL_API}/apiv1/content/articles/${id}?extract=1`) : undefined
  },
  parse(body, item) {
    return parseWallDetail(body, item.id)
  },
}

const clsDetail: NativeFeedDetailRoute = {
  sourceName: '财联社',
  userAgent: DEFAULT_USER_AGENT,
  accept: 'text/html',
  resolve(item) {
    const id = positiveId(item.id)
    const url = id && item.url ? httpsUrl(item.url) : undefined
    return url?.href === `${CLS_SITE}/detail/${id}` ? new URL(`${CLS_SITE}/detail/${id}`) : undefined
  },
  parse(body, item) {
    return parseClsDetail(body, item.id)
  },
}

const githubDetail: NativeFeedDetailRoute = {
  sourceName: 'GitHub中国开发者关注',
  userAgent: DEFAULT_USER_AGENT,
  accept: GITHUB_ACCEPT,
  resolve(item) {
    const repo = githubRepo(item.url, true)
    return repo ? new URL(`${GITHUB_API}/repos/${repo.owner}/${repo.repo}/readme`) : undefined
  },
  parse(body, item) {
    return parseGitHubReadme(body, item.url)
  },
}

/** Fixed collections stay on the existing hot-article readers. */
export const wave5E02Routes: readonly FeedRoute[] = []

/** Resource readers for batch e02. */
export const wave5E02Inputs: readonly (readonly [string, FeedInputAdapter])[] = []

/** Verified article and repository search for batch e02. */
export const wave5E02SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [wallstreetSearch, githubSearch]

/** Article and repository bodies for items retained from batch e02. */
export const wave5E02DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [wallstreetDetail, clsDetail, githubDetail]
