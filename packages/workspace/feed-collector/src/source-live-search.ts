/** Keyless per-source live search adapters and universal site-scoped live search fallback for catalog sources. */
import type { WebRuntime } from '@moonweaveai/cantilune-web'
import { resolveCatalogSearchSpecByName, type CatalogSourceSearchSpec } from './catalog-search-registry.ts'
import { buildExcerpt, decodeHtmlEntities, enrichFeedItem, formatDuration, looksLikeHtml, safeMediaUrl, stripHtmlToText } from './media-extract.ts'
import { parseFeed } from './parse.ts'
import {
  queryAppleMusic, queryApplePodcasts, queryBangumi, queryCratesIo, queryCrossref, queryDblp,
  queryDockerHub, queryHuggingFace, queryJuejin, queryMastodonPublic, queryMyAnimeList, queryNpm,
  queryOpenAlex, queryOpenReview, queryPackagist, queryPyPiExact, queryRubyGems, querySteam,
  queryToutiao, queryWeRead, queryWeibo, queryYouTube, resolveCatalogId,
} from './platform-live-search.ts'
import type { FeedSourceId, ParsedFeedItem } from './types.ts'

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const COLLECTOR_USER_AGENT = 'Cantilune-Feed-Collector/1.0'
const SEARCH_360_COOKIE_TTL_MS = 60 * 60 * 1000
const YAHOO_MAX_REDIRECTS = 5
const YAHOO_INITIAL_COOKIE = 'sB=v%3D1%26vm%3Dp%26fl%3D1%26vl%3Dlang_zh_chs%26pn%3D10%26rw%3Dnew%26userset%3D1'
const WECHAT_SEARXNG_ENGINES = ['yahoo', '360search', 'bing', 'brave'] as const
const DEFAULT_BLOCKED_HOST_PREFIXES = ['job.', 'hr.', 'zhaopin.', 'campus.'] as const
const BLOCKED_BOT_TITLE_RE = /^(?:微信公众平台|Weixin Official Accounts Platform)$/u
const BLOCKED_BOT_TEXT_RE = /环境异常|完成验证|安全验证|验证码|Just a moment|Access Denied|403 Forbidden|请先登录|扫码登录/i
const search360CookieCache = new WeakMap<typeof fetch, { cookie: string; expiresAt: number }>()

/** Normalized discovery batch returned by a live source search adapter. */
export interface LiveSourceRecord {
  /** Catalog or synthetic source identifier. */
  readonly source: FeedSourceId
  /** Human-readable source display name. */
  readonly sourceName: string
  /** Enriched feed items with media metadata. */
  readonly items: ParsedFeedItem[]
}

/**
 * Resolve a catalog source ID for live discovery results.
 * @param sourceName - Source display name.
 * @param explicitId - Optional explicit catalog source identifier.
 * @returns Branded source identifier.
 */
export const resolveDiscoverySourceId = resolveCatalogId

/**
 * Resolve the primary public web hostname for a catalog source name.
 * @param sourceName - Catalog source name.
 * @returns Public hostname (without protocol or leading `www.`), or undefined for private-account or instance-url sources.
 */
export function resolveSourceDomain(sourceName: string): string | undefined {
  const spec = resolveCatalogSearchSpecByName(sourceName)
  if (spec.strategy === 'private-account' || spec.strategy === 'instance-url') return undefined
  const primary = spec.domains[0]
  return primary ? primary.replace(/^www\./i, '') : undefined
}

async function fetchJsonSafe(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchImpl(url, { headers, signal, redirect: 'follow' })
  if (!response.ok) return undefined
  return response.json()
}

function formatCountLabel(count: number): string {
  if (count >= 10000) return `${(count / 10000).toFixed(1).replace(/\.0$/, '')}万`
  return count.toLocaleString('en-US')
}

async function resolveBilibiliCookie(fetchImpl: typeof fetch, signal: AbortSignal): Promise<string | undefined> {
  try {
    const spi = await fetchJsonSafe(fetchImpl, 'https://api.bilibili.com/x/frontend/finger/spi', {
      accept: 'application/json',
      'user-agent': BROWSER_USER_AGENT,
      referer: 'https://www.bilibili.com/',
    }, signal)
    if (spi && typeof spi === 'object' && 'data' in spi && spi.data && typeof spi.data === 'object') {
      const data = spi.data as Record<string, unknown>
      const parts: string[] = []
      if (typeof data.b_3 === 'string' && data.b_3.trim()) parts.push(`buvid3=${data.b_3.trim()}`)
      if (typeof data.b_4 === 'string' && data.b_4.trim()) parts.push(`buvid4=${data.b_4.trim()}`)
      if (parts.length > 0) return parts.join('; ')
    }
  } catch (error) {
    // Fall back to homepage cookie probe when finger/spi is unreachable.
    void error
  }
  try {
    const home = await fetchImpl('https://www.bilibili.com', {
      headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'text/html' },
      signal,
      redirect: 'follow',
    })
    const cookie = home.headers.get('set-cookie') ?? ''
    const match = /\bbuvid3=([^;\s]+)/i.exec(cookie)
    return match?.[1] ? `buvid3=${match[1]}` : undefined
  } catch (error) {
    // Missing buvid3 cookie is handled by caller fallback.
    void error
    return undefined
  }
}

/**
 * Search Bilibili videos through the keyless public web-interface search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Bilibili video search hits, or null when rate-limited, risk-challenged (`v_voucher`), or empty.
 */
export async function queryBilibili(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&page_size=${Math.max(1, Math.min(limit, 20))}`
  const baseHeaders: Record<string, string> = {
    accept: 'application/json, text/plain, */*',
    'user-agent': BROWSER_USER_AGENT,
    referer: 'https://search.bilibili.com/',
    origin: 'https://search.bilibili.com',
  }
  const readPayload = async (cookie?: string): Promise<unknown> => {
    const headers = cookie ? { ...baseHeaders, cookie } : baseHeaders
    return fetchJsonSafe(fetchImpl, endpoint, headers, signal)
  }

  let payload = await readPayload()
  const extractRows = (value: unknown): unknown[] | undefined => {
    if (!value || typeof value !== 'object') return undefined
    const record = value as Record<string, unknown>
    if (typeof record.code === 'number' && record.code !== 0) return undefined
    if (!record.data || typeof record.data !== 'object') return undefined
    const data = record.data as Record<string, unknown>
    if (typeof data.v_voucher === 'string' && data.v_voucher.trim() !== '') return undefined
    return Array.isArray(data.result) && data.result.length > 0 ? data.result : undefined
  }

  let rows = extractRows(payload)
  if (!rows) {
    const cookie = await resolveBilibiliCookie(fetchImpl, signal)
    if (cookie) {
      payload = await readPayload(cookie)
      rows = extractRows(payload)
    }
  }
  if (!rows || rows.length === 0) return null

  const items: ParsedFeedItem[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const rawTitle = typeof row.title === 'string' ? stripHtmlToText(row.title) : undefined
    if (!rawTitle) continue
    const bvid = typeof row.bvid === 'string' && row.bvid.trim() ? row.bvid.trim() : undefined
    const arcurl = safeMediaUrl(typeof row.arcurl === 'string' ? row.arcurl : undefined)
    const url = bvid ? `https://www.bilibili.com/video/${bvid}` : arcurl
    if (!url) continue
    const coverUrl = safeMediaUrl(typeof row.pic === 'string' ? row.pic : undefined)
    const author = typeof row.author === 'string' && row.author.trim() ? row.author.trim() : undefined
    const duration = formatDuration(typeof row.duration === 'string' || typeof row.duration === 'number' ? row.duration : undefined)
    const pubdate = typeof row.pubdate === 'number' && Number.isFinite(row.pubdate) && row.pubdate > 0
      ? new Date(row.pubdate * 1000).toISOString() : undefined
    const rawDesc = typeof row.description === 'string' ? buildExcerpt(row.description) : undefined
    const playCount = typeof row.play === 'number' && Number.isFinite(row.play) && row.play > 0 ? row.play : undefined
    const stats = playCount !== undefined ? `${formatCountLabel(playCount)} 播放` : undefined
    const excerpt = rawDesc ?? stats
    const tagList = typeof row.tag === 'string'
      ? row.tag.split(',').map(part => part.trim()).filter(Boolean).slice(0, 6)
      : undefined
    items.push(enrichFeedItem({
      id: `bili:${bvid ?? url}`,
      title: rawTitle,
      url,
      videoUrl: url,
      mediaType: 'video',
      ...(coverUrl && { coverUrl }),
      ...(author && { author }),
      ...(pubdate && { publishedAt: pubdate }),
      ...(duration.seconds !== undefined && { durationSeconds: duration.seconds }),
      ...(duration.text && { durationText: duration.text }),
      ...(excerpt && { summary: excerpt, excerpt }),
      ...(tagList && tagList.length > 0 && { tags: tagList }),
      sourceName: 'Bilibili',
    }, { sourceName: 'Bilibili' }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Bilibili', sourceId), sourceName: 'Bilibili', items } : null
}

/**
 * Search Hacker News stories via Algolia's keyless public API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Hacker News story hits, or null when empty.
 */
export async function queryHackerNews(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${limit}`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, { accept: 'application/json' }, signal)
  if (!payload || typeof payload !== 'object' || !('hits' in payload) || !Array.isArray(payload.hits)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload.hits) {
    if (!raw || typeof raw !== 'object') continue
    const hit = raw as Record<string, unknown>
    const objectId = typeof hit.objectID === 'string' ? hit.objectID : undefined
    const title = typeof hit.title === 'string' && hit.title.trim() ? hit.title.trim() : undefined
    if (!objectId || !title) continue
    const url = safeMediaUrl(typeof hit.url === 'string' ? hit.url : undefined)
      ?? `https://news.ycombinator.com/item?id=${objectId}`
    const author = typeof hit.author === 'string' ? hit.author.trim() : undefined
    const publishedAt = typeof hit.created_at === 'string' ? hit.created_at : undefined
    const points = typeof hit.points === 'number' ? hit.points : undefined
    const comments = typeof hit.num_comments === 'number' ? hit.num_comments : undefined
    const storyText = typeof hit.story_text === 'string' ? hit.story_text : undefined
    const statsSummary = [points !== undefined ? `${points} points` : undefined, comments !== undefined ? `${comments} comments` : undefined]
      .filter(Boolean).join(' · ')
    const summary = storyText ? buildExcerpt(storyText) : statsSummary || undefined
    items.push(enrichFeedItem({
      id: `hn:${objectId}`,
      title,
      url,
      ...(publishedAt && { publishedAt }),
      ...(author && { author }),
      ...(summary && { summary, excerpt: summary }),
      ...(storyText && { content: { text: storyText, format: 'html' } }),
      sourceName: 'Hacker News',
    }, { sourceName: 'Hacker News' }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Hacker News', sourceId), sourceName: 'Hacker News', items } : null
}

/**
 * Search GitHub repositories via the keyless public REST search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns GitHub repository hits, or null when empty.
 */
export async function queryGitHub(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=${limit}`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, {
    accept: 'application/vnd.github+json',
    'user-agent': COLLECTOR_USER_AGENT,
  }, signal)
  if (!payload || typeof payload !== 'object' || !('items' in payload) || !Array.isArray(payload.items)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload.items) {
    if (!raw || typeof raw !== 'object') continue
    const repo = raw as Record<string, unknown>
    const fullName = typeof repo.full_name === 'string' ? repo.full_name : undefined
    const url = safeMediaUrl(typeof repo.html_url === 'string' ? repo.html_url : undefined)
    if (!fullName || !url) continue
    const description = typeof repo.description === 'string' ? repo.description.trim() : undefined
    const owner = repo.owner && typeof repo.owner === 'object' ? repo.owner as Record<string, unknown> : undefined
    const author = typeof owner?.login === 'string' ? owner.login : undefined
    const avatar = safeMediaUrl(typeof owner?.avatar_url === 'string' ? owner.avatar_url : undefined)
    const publishedAt = typeof repo.updated_at === 'string' ? repo.updated_at : undefined
    const language = typeof repo.language === 'string' ? repo.language : undefined
    const topics = Array.isArray(repo.topics) ? repo.topics.filter((value): value is string => typeof value === 'string') : []
    const tags = [...new Set([language, ...topics].filter((value): value is string => Boolean(value)))].slice(0, 6)
    const stars = typeof repo.stargazers_count === 'number' ? `★ ${repo.stargazers_count.toLocaleString('en-US')}` : undefined
    const summary = [description, stars].filter(Boolean).join(' — ') || undefined
    const excerpt = buildExcerpt(summary)
    items.push(enrichFeedItem({
      id: `gh:${fullName}`,
      title: fullName,
      url,
      ...(publishedAt && { publishedAt }),
      ...(author && { author }),
      ...(avatar && { sourceIcon: avatar }),
      ...(summary && { summary }),
      ...(excerpt && { excerpt }),
      ...(tags.length > 0 && { tags }),
      sourceName: 'GitHub',
      mediaType: 'article',
    }, { sourceName: 'GitHub' }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('GitHub', sourceId), sourceName: 'GitHub', items } : null
}

/**
 * Search arXiv papers via the keyless Atom query API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns arXiv paper hits, or null when empty.
 */
export async function queryArxiv(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}`
  const response = await fetchImpl(endpoint, { headers: { accept: 'application/atom+xml, application/xml' }, signal, redirect: 'follow' })
  if (!response.ok) return null
  const xml = await response.text()
  const parsed = parseFeed(xml, endpoint)
  if (parsed.length === 0) return null
  const items = parsed.map(item => enrichFeedItem({
    ...item,
    sourceName: 'arXiv',
    mediaType: 'article',
  }, { sourceName: 'arXiv' }))
  return { source: resolveDiscoverySourceId('arXiv', sourceId), sourceName: 'arXiv', items }
}

/**
 * Search Reddit posts via the keyless public JSON search endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Reddit search hits, or null when empty.
 */
export async function queryReddit(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 25))}&raw_json=1`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, {
    accept: 'application/json',
    'user-agent': COLLECTOR_USER_AGENT,
  }, signal)
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !payload.data || typeof payload.data !== 'object') return null
  const data = payload.data as Record<string, unknown>
  if (!Array.isArray(data.children)) return null
  const items: ParsedFeedItem[] = []
  for (const child of data.children) {
    if (!child || typeof child !== 'object') continue
    const childRecord = child as Record<string, unknown>
    if (!childRecord.data || typeof childRecord.data !== 'object') continue
    const post = childRecord.data as Record<string, unknown>
    const id = typeof post.id === 'string' ? post.id : undefined
    const title = typeof post.title === 'string' && post.title.trim() ? post.title.trim() : undefined
    const permalink = typeof post.permalink === 'string' ? post.permalink : undefined
    if (!id || !title || !permalink) continue
    const url = `https://www.reddit.com${permalink}`
    const author = typeof post.author === 'string' && post.author !== '[deleted]' ? post.author : undefined
    const subreddit = typeof post.subreddit_name_prefixed === 'string' ? post.subreddit_name_prefixed : undefined
    const createdUtc = typeof post.created_utc === 'number' && Number.isFinite(post.created_utc)
      ? new Date(post.created_utc * 1000).toISOString() : undefined
    const selftext = typeof post.selftext === 'string' ? buildExcerpt(post.selftext) : undefined
    const preview = post.preview && typeof post.preview === 'object' ? post.preview as Record<string, unknown> : undefined
    const previewImages = Array.isArray(preview?.images) ? preview.images : []
    const firstPreview = previewImages[0] && typeof previewImages[0] === 'object'
      ? (previewImages[0] as Record<string, unknown>).source as Record<string, unknown> | undefined : undefined
    const previewUrl = safeMediaUrl(typeof firstPreview?.url === 'string' ? firstPreview.url : undefined)
    const thumbUrl = typeof post.thumbnail === 'string' && post.thumbnail.startsWith('http') ? safeMediaUrl(post.thumbnail) : undefined
    const coverUrl = previewUrl ?? thumbUrl
    const isVideo = post.is_video === true
    items.push(enrichFeedItem({
      id: `reddit:${id}`,
      title,
      url,
      ...(author && { author }),
      ...(createdUtc && { publishedAt: createdUtc }),
      ...(selftext && { summary: selftext, excerpt: selftext }),
      ...(coverUrl && { coverUrl }),
      ...(isVideo && { mediaType: 'video', videoUrl: url }),
      ...(subreddit && { tags: [subreddit] }),
      sourceName: 'Reddit',
    }, { sourceName: 'Reddit' }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Reddit', sourceId), sourceName: 'Reddit', items } : null
}

/**
 * Search Dev.to articles via the keyless public articles API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Dev.to articles, or null when empty.
 */
export async function queryDevTo(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  const tagCandidate = tokens[0]?.replace(/[^a-z0-9]/g, '')
  const perPage = Math.max(10, Math.min(30, limit * 3))
  const endpoint = tagCandidate
    ? `https://dev.to/api/articles?per_page=${perPage}&tag=${encodeURIComponent(tagCandidate)}`
    : `https://dev.to/api/articles?per_page=${perPage}`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, { accept: 'application/json' }, signal)
  if (!Array.isArray(payload)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object') continue
    const article = raw as Record<string, unknown>
    const title = typeof article.title === 'string' && article.title.trim() ? article.title.trim() : undefined
    const url = safeMediaUrl(typeof article.url === 'string' ? article.url : undefined)
    if (!title || !url) continue
    const description = typeof article.description === 'string' ? article.description.trim() : undefined
    const tags = Array.isArray(article.tag_list) ? article.tag_list.filter((value): value is string => typeof value === 'string') : []
    const haystack = [title, description, ...tags].filter(Boolean).join(' ').toLowerCase()
    if (tokens.length > 0 && !tokens.some(token => haystack.includes(token))) continue
    const user = article.user && typeof article.user === 'object' ? article.user as Record<string, unknown> : undefined
    const author = typeof user?.name === 'string' ? user.name.trim() : undefined
    const coverUrl = safeMediaUrl(typeof article.cover_image === 'string' ? article.cover_image : undefined)
      ?? safeMediaUrl(typeof article.social_image === 'string' ? article.social_image : undefined)
    const publishedAt = typeof article.published_at === 'string' ? article.published_at : undefined
    const excerpt = buildExcerpt(description)
    items.push(enrichFeedItem({
      id: `devto:${typeof article.id === 'number' ? String(article.id) : url}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(coverUrl && { coverUrl }),
      ...(excerpt && { summary: excerpt, excerpt }),
      ...(tags.length > 0 && { tags: tags.slice(0, 6) }),
      sourceName: 'Dev.to',
      mediaType: 'article',
    }, { sourceName: 'Dev.to' }))
    if (items.length >= limit) break
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Dev.to', sourceId), sourceName: 'Dev.to', items } : null
}

/**
 * Search Stack Overflow questions via the keyless Stack Exchange 2.3 API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Stack Overflow hits, or null when empty.
 */
export async function queryStackOverflow(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<LiveSourceRecord | null> {
  const endpoint = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=${Math.max(1, Math.min(limit, 25))}`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, { accept: 'application/json' }, signal)
  if (!payload || typeof payload !== 'object' || !('items' in payload) || !Array.isArray(payload.items)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload.items) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const rawTitle = typeof row.title === 'string' ? decodeHtmlEntities(row.title).trim() : undefined
    const url = safeMediaUrl(typeof row.link === 'string' ? row.link : undefined)
    if (!rawTitle || !url) continue
    const owner = row.owner && typeof row.owner === 'object' ? row.owner as Record<string, unknown> : undefined
    const author = typeof owner?.display_name === 'string' ? decodeHtmlEntities(owner.display_name).trim() : undefined
    const publishedAt = typeof row.creation_date === 'number' && Number.isFinite(row.creation_date)
      ? new Date(row.creation_date * 1000).toISOString() : undefined
    const score = typeof row.score === 'number' ? `${row.score} votes` : undefined
    const answers = typeof row.answer_count === 'number' ? `${row.answer_count} answers` : undefined
    const summary = [score, answers].filter(Boolean).join(' · ') || undefined
    const tags = Array.isArray(row.tags) ? row.tags.filter((value): value is string => typeof value === 'string').slice(0, 6) : []
    items.push(enrichFeedItem({
      id: `so:${typeof row.question_id === 'number' ? String(row.question_id) : url}`,
      title: rawTitle,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      ...(tags.length > 0 && { tags }),
      sourceName: 'Stack Overflow',
      mediaType: 'article',
    }, { sourceName: 'Stack Overflow' }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Stack Overflow', sourceId), sourceName: 'Stack Overflow', items } : null
}

/**
 * Search Wikipedia (ZH or EN) via the keyless MediaWiki generator API with page thumbnails and lead extracts.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param language - Optional explicit language override (`'zh'` or `'en'`).
 * @returns Wikipedia article hits, or null when empty.
 */
export async function queryWikipedia(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  language?: 'zh' | 'en',
): Promise<LiveSourceRecord | null> {
  const lang = language ?? (/[\u4e00-\u9fff]/.test(query) ? 'zh' : 'en')
  const endpoint = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${Math.max(1, Math.min(limit, 15))}&prop=pageimages|extracts|info&inprop=url&pithumbsize=600&exintro=1&explaintext=1&exsentences=3&format=json`
  const payload = await fetchJsonSafe(fetchImpl, endpoint, {
    accept: 'application/json',
    'user-agent': COLLECTOR_USER_AGENT,
  }, signal)
  if (!payload || typeof payload !== 'object' || !('query' in payload) || !payload.query || typeof payload.query !== 'object') return null
  const queryObj = payload.query as Record<string, unknown>
  if (!queryObj.pages || typeof queryObj.pages !== 'object') return null
  const pages = Object.values(queryObj.pages as Record<string, unknown>)
  const sourceName = lang === 'zh' ? '维基百科' : 'Wikipedia'
  const items: ParsedFeedItem[] = []
  for (const raw of pages) {
    if (!raw || typeof raw !== 'object') continue
    const page = raw as Record<string, unknown>
    const title = typeof page.title === 'string' && page.title.trim() ? page.title.trim() : undefined
    const url = safeMediaUrl(typeof page.fullurl === 'string' ? page.fullurl : undefined)
      ?? (title ? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}` : undefined)
    if (!title || !url) continue
    const thumb = page.thumbnail && typeof page.thumbnail === 'object' ? page.thumbnail as Record<string, unknown> : undefined
    const coverUrl = safeMediaUrl(typeof thumb?.source === 'string' ? thumb.source : undefined)
    const excerpt = buildExcerpt(typeof page.extract === 'string' ? page.extract : undefined)
    items.push(enrichFeedItem({
      id: `wiki:${lang}:${typeof page.pageid === 'number' ? String(page.pageid) : title}`,
      title,
      url,
      ...(coverUrl && { coverUrl }),
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
      mediaType: 'article',
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId(sourceName, sourceId), sourceName, items } : null
}

/**
 * Decode JavaScript/C-style `\xNN` and `\uNNNN` escape sequences before HTML entity decoding.
 * @param text - Raw search snippet or title string.
 * @returns Text with hex and unicode escapes decoded into characters.
 */
export function decodeHexAndUnicodeEscapes(text: string): string {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

function cleanSearchTitle(raw: string | undefined): string {
  if (!raw) return ''
  const decoded = decodeHexAndUnicodeEscapes(raw)
  const stripped = stripHtmlToText(decoded)
  const finalText = looksLikeHtml(stripped) ? stripHtmlToText(stripped) : stripped
  return finalText.replace(/\s+/g, ' ').trim()
}

function cleanSearchExcerpt(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const decoded = decodeHexAndUnicodeEscapes(raw)
  const stripped = stripHtmlToText(decoded)
  const finalText = looksLikeHtml(stripped) ? stripHtmlToText(stripped) : stripped
  return buildExcerpt(finalText)
}

function urlMatchesDomain(rawUrl: string | undefined, domain: string): boolean {
  if (!rawUrl) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch (error) {
    // Reject malformed URLs from third-party RSS or web-search feeds.
    void error
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const targetHost = (domain.split('/', 1)[0] ?? domain).toLowerCase().replace(/^www\./, '')
  return host === targetHost || host.endsWith(`.${targetHost}`)
}

function urlMatchesAnyDomain(rawUrl: string | undefined, domains: readonly string[]): boolean {
  if (domains.length === 0) return true
  return domains.some(domain => urlMatchesDomain(rawUrl, domain))
}

function isBareHomepageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  const path = parsed.pathname.replace(/\/+$/u, '')
  return path.length === 0 && parsed.search.length === 0
}

/**
 * Check whether a search candidate should be rejected as an anti-bot challenge, login wall,
 * recruitment/admin subdomain, bare homepage, or non-content search/category index page.
 * @param item - Candidate item metadata.
 * @param spec - Optional catalog source search spec with host and path rules.
 * @returns True when the candidate must be filtered out.
 */
export function isBlockedSearchResult(
  item: Pick<ParsedFeedItem, 'title' | 'summary' | 'excerpt' | 'url'>,
  spec?: Pick<CatalogSourceSearchSpec, 'domains' | 'blockedHostPrefixes' | 'blockedPathPatterns' | 'requiredPathPatterns'>,
): boolean {
  const title = item.title.trim()
  if (!title || BLOCKED_BOT_TITLE_RE.test(title) || BLOCKED_BOT_TEXT_RE.test(title)) return true
  const snippet = [item.summary, item.excerpt].filter(Boolean).join(' ')
  if (snippet && BLOCKED_BOT_TEXT_RE.test(snippet)) return true
  if (!item.url) return false

  const parsed = URL.parse(item.url)
  if (!parsed) return true
  const host = parsed.hostname.toLowerCase()
  const canonicalDomains = new Set((spec?.domains ?? []).map(domain => domain.toLowerCase()))
  const blockedPrefixes = new Set<string>([
    ...DEFAULT_BLOCKED_HOST_PREFIXES,
    ...(spec?.blockedHostPrefixes ?? []),
  ])
  if (!canonicalDomains.has(host)) {
    for (const prefix of blockedPrefixes) {
      if (host.startsWith(prefix.toLowerCase())) return true
    }
  }

  if (isBareHomepageUrl(item.url)) return true
  const pathWithQuery = `${parsed.pathname}${parsed.search}`
  if (spec?.blockedPathPatterns?.some(pattern => pattern.test(parsed.pathname))) return true
  if (spec?.requiredPathPatterns && spec.requiredPathPatterns.length > 0) {
    if (!spec.requiredPathPatterns.some(pattern => pattern.test(pathWithQuery))) return true
  }
  return false
}

function extractQueryTerms(query: string): string[] {
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  if (!normalized) return []
  const terms = new Set<string>()
  for (const match of normalized.matchAll(/[a-z0-9]{2,}/g)) {
    terms.add(match[0])
  }
  const cjkRuns = [...normalized.matchAll(/[\u4e00-\u9fff]+/g)].map(match => match[0])
  const hasMultiCharCjk = cjkRuns.some(run => run.length >= 2)
  for (const run of cjkRuns) {
    if (run.length === 1) {
      if (!hasMultiCharCjk) terms.add(run)
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        terms.add(run.slice(i, i + 2))
      }
    }
  }
  return [...terms]
}

/**
 * Evaluate whether a search candidate has meaningful token or CJK bigram overlap with the user query.
 * Requires at least 35% recall for multi-term queries (3+ terms) or at least 1 match for short queries.
 * @param query - Original user search query.
 * @param item - Candidate feed item metadata.
 * @returns True when the candidate matches the query terms.
 */
export function matchesQueryRelevance(
  query: string,
  item: Pick<ParsedFeedItem, 'title' | 'summary' | 'excerpt' | 'author' | 'tags' | 'url'>,
): boolean {
  const terms = extractQueryTerms(query)
  if (terms.length === 0) return true
  let decodedUrl = item.url ?? ''
  if (decodedUrl) {
    try {
      decodedUrl = decodeURIComponent(decodedUrl)
    } catch (error) {
      // Retain raw URL text when percent-encoding is malformed.
      void error
    }
  }
  const haystack = [
    item.title,
    item.summary,
    item.excerpt,
    item.author,
    ...(item.tags ?? []),
    decodedUrl,
  ]
    .filter(Boolean)
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()

  let matched = 0
  for (const term of terms) {
    if (haystack.includes(term)) matched++
  }
  if (terms.length <= 2) return matched >= 1
  return matched / terms.length >= 0.35
}

function filterGoogleNewsRssByDomain(xml: string, targetDomain: string): string {
  return xml.replace(/<item\b[\s\S]*?<\/item>/gi, (block) => {
    const sourceUrl = /<source\b[^>]*\burl=['"]([^'"]+)['"]/i.exec(block)?.[1]
    if (sourceUrl) return urlMatchesDomain(sourceUrl, targetDomain) ? block : ''
    const linkUrl = /<link\b[^>]*>([^<]+)<\/link>/i.exec(block)?.[1]?.trim()
    return urlMatchesDomain(linkUrl, targetDomain) ? block : ''
  })
}

function extractSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  if (typeof getSetCookie === 'function') {
    const list = getSetCookie.call(headers)
    if (list.length > 0) return list
  }
  const combined = headers.get('set-cookie')
  if (!combined) return []
  return combined.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/)
}

function absorbCookiesIntoJar(headers: Headers, jar: Map<string, string>): void {
  for (const raw of extractSetCookies(headers)) {
    const pair = raw.split(';', 1)[0]?.trim() ?? ''
    const eqIndex = pair.indexOf('=')
    if (eqIndex <= 0) continue
    const name = pair.slice(0, eqIndex).trim()
    const value = pair.slice(eqIndex + 1).trim()
    if (name) jar.set(name, value)
  }
}

function serializeCookieJar(jar: ReadonlyMap<string, string>): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

function extractCookieHeader(headers: Headers): string | undefined {
  const jar = new Map<string, string>()
  absorbCookiesIntoJar(headers, jar)
  const serialized = serializeCookieJar(jar)
  return serialized || undefined
}

function parse360SearchHtml(html: string, sourceName: string, limit: number, targetDomain?: string): ParsedFeedItem[] {
  const blocks = html.split(/<li\b[^>]*class="[^"]*\bres-list\b[^"]*"[^>]*>/i).slice(1)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    if (items.length >= limit) break
    const endIdx = block.indexOf('</li>')
    const chunk = endIdx >= 0 ? block.slice(0, endIdx) : block
    const h3Match = /<h3\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(chunk)
    if (!h3Match) continue
    const attrs = h3Match[1] ?? ''
    const title = cleanSearchTitle(h3Match[2] ?? '')
    if (!title) continue
    const mdurl = /\bdata-mdurl=["']([^"']+)["']/i.exec(attrs)?.[1]
    const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1]
    const rawTarget = decodeHtmlEntities(decodeHexAndUnicodeEscapes(mdurl ?? href ?? '')).trim()
    const url = safeMediaUrl(rawTarget)
    if (!url || seen.has(url)) continue
    if (targetDomain && !urlMatchesDomain(url, targetDomain)) continue
    seen.add(url)
    const descMatch = /<(?:p|div|span)\b[^>]*class="[^"]*\bres-desc\b[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div|span)>/i.exec(chunk)
      ?? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(chunk)
    const excerpt = cleanSearchExcerpt(descMatch?.[1])
    items.push(enrichFeedItem({
      id: url,
      title,
      url,
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
  }
  return items
}

/**
 * Search public web pages via 360 Search (`www.so.com`) with 1-hour cookie warm-up and strict domain filtering.
 * @param fetchImpl - Fetch implementation.
 * @param searchQuery - Site-scoped or general query string.
 * @param sourceName - Source display name.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param targetDomain - Optional domain constraint enforced on parsed target URLs.
 * @returns Parsed and domain-filtered feed items.
 */
export async function query360Search(
  fetchImpl: typeof fetch,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
): Promise<ParsedFeedItem[]> {
  const endpoint = `https://www.so.com/s?pn=1&q=${encodeURIComponent(searchQuery)}`
  const cached = search360CookieCache.get(fetchImpl)
  let cookie = cached && cached.expiresAt > Date.now() ? cached.cookie : undefined
  if (!cookie) {
    const first = await fetchImpl(endpoint, {
      redirect: 'manual',
      headers: {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'user-agent': BROWSER_USER_AGENT,
      },
      signal,
    })
    cookie = extractCookieHeader(first.headers)
    if (cookie) search360CookieCache.set(fetchImpl, { cookie, expiresAt: Date.now() + SEARCH_360_COOKIE_TTL_MS })
    if (first.ok) {
      const html = await first.text()
      const parsed = parse360SearchHtml(html, sourceName, limit, targetDomain)
      if (parsed.length > 0 || !cookie) return parsed
    }
  }
  const second = await fetchImpl(endpoint, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
      ...(cookie && { cookie }),
    },
    signal,
    redirect: 'follow',
  })
  if (!second.ok) return []
  const html = await second.text()
  return parse360SearchHtml(html, sourceName, limit, targetDomain)
}

/** Alias for `query360Search` used by direct multi-engine search pipelines. */
export const querySo360Web = query360Search

function unwrapYahooUrl(rawHref: string): string | undefined {
  const decoded = decodeHtmlEntities(decodeHexAndUnicodeEscapes(rawHref)).trim()
  const ruMatch = /\/RU=([^/]+)/i.exec(decoded)
  if (ruMatch?.[1]) {
    try {
      return safeMediaUrl(decodeURIComponent(ruMatch[1]))
    } catch (error) {
      // Malformed percent-encoding in redirect URL is discarded.
      void error
      return undefined
    }
  }
  return safeMediaUrl(decoded)
}

/**
 * Search public web pages via Yahoo Search HTML using a manual 5-hop cookie jar (SearXNG `yahoo.py` flow),
 * unwrapping `/RU=` redirect URLs, decoding hex/unicode escapes, and enforcing strict domain filtering.
 * @param fetchImpl - Fetch implementation.
 * @param searchQuery - Site-scoped or general query string.
 * @param sourceName - Source display name.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param targetDomain - Optional domain constraint enforced on unwrapped target URLs.
 * @returns Parsed and domain-filtered feed items.
 */
export async function queryYahooWeb(
  fetchImpl: typeof fetch,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
): Promise<ParsedFeedItem[]> {
  let currentUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(searchQuery)}&iscqry=`
  const jar = new Map<string, string>()
  const initEq = YAHOO_INITIAL_COOKIE.indexOf('=')
  jar.set(YAHOO_INITIAL_COOKIE.slice(0, initEq), YAHOO_INITIAL_COOKIE.slice(initEq + 1))

  let response: Response | undefined
  for (let hop = 0; hop <= YAHOO_MAX_REDIRECTS; hop++) {
    response = await fetchImpl(currentUrl, {
      headers: {
        'user-agent': BROWSER_USER_AGENT,
        'accept-encoding': 'gzip, deflate',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        cookie: serializeCookieJar(jar),
      },
      signal,
      redirect: 'manual',
    })
    absorbCookiesIntoJar(response.headers, jar)
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location && hop < YAHOO_MAX_REDIRECTS) {
      const next = URL.parse(location, currentUrl)
      if (!next || (next.protocol !== 'https:' && next.protocol !== 'http:')) return []
      currentUrl = next.href
      continue
    }
    break
  }

  if (!response?.ok) return []
  const html = await response.text()
  const blocks = html.split(/<div\b[^>]*class="[^"]*\b(?:dd\s+algo|algo-sr)\b[^"]*"[^>]*>/i).slice(1)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const parseBlock = (block: string) => {
    const anchor = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block)
    if (!anchor) return
    const url = unwrapYahooUrl(anchor[1] ?? '')
    if (!url || seen.has(url)) return
    if (targetDomain && !urlMatchesDomain(url, targetDomain)) return
    const h3Text = /<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(block)?.[1]
    const rawTitle = cleanSearchTitle(h3Text ?? anchor[2] ?? '')
    if (!rawTitle) return
    seen.add(url)
    const snippetMatch = /<div\b[^>]*class="[^"]*\bcompText\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block)
      ?? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    const excerpt = cleanSearchExcerpt(snippetMatch?.[1])
    items.push(enrichFeedItem({
      id: url,
      title: rawTitle,
      url,
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
  }
  if (blocks.length > 0) {
    for (const block of blocks) {
      if (items.length >= limit) break
      parseBlock(block)
    }
  } else {
    for (const match of html.matchAll(/<a\b[^>]*\bhref=["']([^"']*\/RU=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      if (items.length >= limit) break
      const url = unwrapYahooUrl(match[1] ?? '')
      if (!url || seen.has(url)) continue
      if (targetDomain && !urlMatchesDomain(url, targetDomain)) continue
      const title = cleanSearchTitle(match[2] ?? '')
      if (!title) continue
      seen.add(url)
      items.push(enrichFeedItem({ id: url, title, url, sourceName }, { sourceName }))
    }
  }
  return items
}

/**
 * Search public web pages via Bing RSS (`www.bing.com/search?format=rss`), decoding escapes and enforcing domain scope.
 * @param fetchImpl - Fetch implementation.
 * @param searchQuery - Site-scoped or general query string.
 * @param sourceName - Source display name.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param targetDomain - Optional domain constraint enforced on parsed item URLs.
 * @returns Parsed and domain-filtered feed items.
 */
export async function queryBingRss(
  fetchImpl: typeof fetch,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
): Promise<ParsedFeedItem[]> {
  const endpoint = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(searchQuery)}`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return []
  const xml = await response.text()
  const parsed = parseFeed(xml, endpoint)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const entry of parsed) {
    if (items.length >= limit) break
    const url = safeMediaUrl(entry.url)
    if (!url || seen.has(url)) continue
    if (targetDomain && !urlMatchesDomain(url, targetDomain)) continue
    const title = cleanSearchTitle(entry.title)
    if (!title) continue
    seen.add(url)
    const excerpt = cleanSearchExcerpt(entry.summary ?? entry.excerpt)
    const { summary: _ignoredSummary, excerpt: _ignoredExcerpt, ...baseEntry } = entry
    items.push(enrichFeedItem({
      ...baseEntry,
      id: url,
      title,
      url,
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
  }
  return items
}

function unwrapDuckDuckGoUrl(rawHref: string): string | undefined {
  const decoded = decodeHtmlEntities(decodeHexAndUnicodeEscapes(rawHref)).trim()
  const resolved = decoded.startsWith('//') ? `https:${decoded}` : decoded
  const parsed = URL.parse(resolved)
  const uddg = parsed?.searchParams.get('uddg')
  if (uddg) return safeMediaUrl(uddg)
  return safeMediaUrl(resolved)
}

/**
 * Search public web pages via DuckDuckGo Lite HTML, unwrapping redirect links and enforcing domain scope.
 * @param fetchImpl - Fetch implementation.
 * @param searchQuery - Site-scoped or general query string.
 * @param sourceName - Source display name.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param targetDomain - Optional domain constraint enforced on unwrapped target URLs.
 * @returns Parsed and domain-filtered feed items.
 */
export async function queryDuckDuckGoLite(
  fetchImpl: typeof fetch,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
): Promise<ParsedFeedItem[]> {
  const endpoint = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(searchQuery)}`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return []
  const html = await response.text()
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const linkRe = /<a\b[^>]*class=["'][^"']*\bresult-link\b[^"']*["'][^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  const matches = [...html.matchAll(linkRe)]
  for (let i = 0; i < matches.length && items.length < limit; i++) {
    const match = matches[i]
    if (match === undefined) continue
    const url = unwrapDuckDuckGoUrl(match[1] ?? '')
    if (!url || seen.has(url)) continue
    if (targetDomain && !urlMatchesDomain(url, targetDomain)) continue
    const title = cleanSearchTitle(match[2] ?? '')
    if (!title) continue
    seen.add(url)
    const startIdx = match.index + match[0].length
    const nextIdx = matches[i + 1]?.index ?? Math.min(html.length, startIdx + 2000)
    const slice = html.slice(startIdx, nextIdx)
    const snippetMatch = /<td\b[^>]*class=["'][^"']*\bresult-snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i.exec(slice)
    const excerpt = cleanSearchExcerpt(snippetMatch?.[1])
    items.push(enrichFeedItem({
      id: url,
      title,
      url,
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
  }
  return items
}

async function queryGoogleNewsRss(
  fetchImpl: typeof fetch,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
): Promise<ParsedFeedItem[]> {
  const isCjk = /[\u4e00-\u9fff]/.test(searchQuery) || /[\u4e00-\u9fff]/.test(sourceName)
  const localeParams = isCjk ? 'hl=zh-CN&gl=CN&ceid=CN:zh-Hans' : 'hl=en-US&gl=US&ceid=US:en'
  const endpoint = `https://news.google.com/rss/search?q=${encodeURIComponent(searchQuery)}&${localeParams}`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return []
  const xml = await response.text()
  const scopedXml = targetDomain ? filterGoogleNewsRssByDomain(xml, targetDomain) : xml
  const parsed = parseFeed(scopedXml, endpoint)
  return parsed.slice(0, limit).map((item) => {
    const title = cleanSearchTitle(item.title) || item.title
    const excerpt = cleanSearchExcerpt(item.summary ?? item.excerpt)
    return enrichFeedItem({
      ...item,
      title,
      ...(excerpt ? { summary: excerpt, excerpt } : {}),
      sourceName,
    }, { sourceName })
  })
}

async function queryMountedWebSearch(
  web: Pick<WebRuntime, 'search'> | undefined,
  searchQuery: string,
  sourceName: string,
  limit: number,
  signal: AbortSignal,
  targetDomain?: string,
  engines?: readonly string[],
): Promise<ParsedFeedItem[]> {
  if (!web) return []
  const answer = await web.search({
    query: searchQuery,
    queryOnly: true,
    maxResults: limit,
    ...(engines && { engines }),
  }, signal)
  const items: ParsedFeedItem[] = []
  for (const row of answer.sources) {
    const url = safeMediaUrl(row.url)
    if (!url) continue
    if (targetDomain && !urlMatchesDomain(url, targetDomain)) continue
    const title = cleanSearchTitle(row.title) || url
    const excerpt = cleanSearchExcerpt(row.snippet)
    items.push(enrichFeedItem({
      id: url,
      title: title.slice(0, 512),
      url,
      ...(row.publishedAt && { publishedAt: row.publishedAt.slice(0, 64) }),
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
    if (items.length >= limit) break
  }
  return items
}

/**
 * Universal keyless site-scoped live search combining mounted web search, Yahoo Web, 360 Search, Bing RSS,
 * DuckDuckGo Lite, and Google News RSS, with anti-bot/subdomain/path and query-relevance gates.
 * @param options - Source display name, optional domain or spec, query, limit, abort signal, timeout, optional web runtime, and fetch impl.
 * @returns Deduplicated, filtered, enriched items and whether any upstream source degraded.
 */
export async function searchSiteLive(options: {
  sourceName: string
  domain?: string | undefined
  spec?: CatalogSourceSearchSpec | undefined
  query: string
  limit: number
  signal: AbortSignal
  timeoutMs: number
  web?: Pick<WebRuntime, 'search'> | undefined
  fetchImpl?: typeof fetch | undefined
}): Promise<{ items: ParsedFeedItem[]; partial: boolean }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const perSourceTimeout = Math.min(options.timeoutMs, 6500)
  const resolvedSpec = options.spec ?? resolveCatalogSearchSpecByName(options.sourceName)
  const effectiveDomains = options.domain
    ? [options.domain]
    : resolvedSpec.domains
  const primaryDomain = effectiveDomains[0]
  const targetDomain = primaryDomain && primaryDomain.toLowerCase() !== 'news.google.com' ? primaryDomain : undefined
  const filterSpec: CatalogSourceSearchSpec = {
    ...resolvedSpec,
    domains: targetDomain ? effectiveDomains : [],
  }
  const isWechatArticle = effectiveDomains.some(domain => domain.toLowerCase() === 'mp.weixin.qq.com')
  const quotedQuery = options.query.replace(/"/g, ' ').trim()

  const run = async (task: (signal: AbortSignal) => Promise<ParsedFeedItem[]>): Promise<{ ok: boolean; items: ParsedFeedItem[] }> => {
    try {
      const taskSignal = AbortSignal.any([options.signal, AbortSignal.timeout(perSourceTimeout)])
      return { ok: true, items: await task(taskSignal) }
    } catch (error) {
      // Upstream search feeds degrade independently so other fallbacks still produce hits.
      void error
      return { ok: false, items: [] }
    }
  }

  const tasks: Promise<{ ok: boolean; items: ParsedFeedItem[] }>[] = []
  if (isWechatArticle) {
    const wechatQueries = [
      `site:mp.weixin.qq.com/s "${quotedQuery}"`,
      `"${quotedQuery}" "mp.weixin.qq.com"`,
    ]
    for (const wechatQuery of wechatQueries) {
      if (options.web) {
        tasks.push(run(sig => queryMountedWebSearch(
          options.web,
          wechatQuery,
          options.sourceName,
          options.limit,
          sig,
          'mp.weixin.qq.com',
          WECHAT_SEARXNG_ENGINES,
        )))
      }
      tasks.push(
        run(sig => queryYahooWeb(fetchImpl, wechatQuery, options.sourceName, options.limit, sig, 'mp.weixin.qq.com')),
        run(sig => querySo360Web(fetchImpl, wechatQuery, options.sourceName, options.limit, sig, 'mp.weixin.qq.com')),
        run(sig => queryBingRss(fetchImpl, wechatQuery, options.sourceName, options.limit, sig, 'mp.weixin.qq.com')),
        run(sig => queryDuckDuckGoLite(fetchImpl, wechatQuery, options.sourceName, options.limit, sig, 'mp.weixin.qq.com')),
      )
    }
  } else {
    const searchQuery = primaryDomain
      ? `site:${primaryDomain} ${options.query}`
      : `${options.sourceName} ${options.query}`
    if (options.web) {
      tasks.push(run(sig => queryMountedWebSearch(options.web, searchQuery, options.sourceName, options.limit, sig, targetDomain)))
    }
    tasks.push(
      run(sig => queryYahooWeb(fetchImpl, searchQuery, options.sourceName, options.limit, sig, targetDomain)),
      run(sig => querySo360Web(fetchImpl, searchQuery, options.sourceName, options.limit, sig, targetDomain)),
      run(sig => queryBingRss(fetchImpl, searchQuery, options.sourceName, options.limit, sig, targetDomain)),
      run(sig => queryDuckDuckGoLite(fetchImpl, searchQuery, options.sourceName, options.limit, sig, targetDomain)),
      run(sig => queryGoogleNewsRss(fetchImpl, searchQuery, options.sourceName, options.limit, sig, targetDomain)),
    )
  }

  const settled = await Promise.all(tasks)
  const seen = new Set<string>()
  const filtered: ParsedFeedItem[] = []
  for (const entry of settled) {
    for (const item of entry.items) {
      const key = item.url ?? item.id
      if (seen.has(key)) continue
      if (filterSpec.domains.length > 0 && !urlMatchesAnyDomain(item.url, filterSpec.domains)) continue
      if (isBlockedSearchResult(item, filterSpec)) continue
      if (!matchesQueryRelevance(options.query, item)) continue
      seen.add(key)
      filtered.push(item)
      if (filtered.length >= options.limit) break
    }
    if (filtered.length >= options.limit) break
  }
  const partial = settled.some(entry => !entry.ok) && filtered.length === 0
  return { items: filtered, partial }
}

/**
 * Search a single named catalog source using its classified strategy: keyless direct API,
 * site-scoped live search, or clean empty guard for private-account and unconfigured instance-url sources.
 * @param options - Source ID, source display name, query, limit, cancellation signal, timeout,
 *   optional domain override, web runtime, and fetch impl.
 * @returns Source search record and partial degradation indicator.
 */
export async function searchSourceLive(options: {
  sourceId: FeedSourceId
  sourceName: string
  query: string
  limit: number
  signal: AbortSignal
  timeoutMs: number
  domainOverride?: string | undefined
  web?: Pick<WebRuntime, 'search'> | undefined
  fetchImpl?: typeof fetch | undefined
}): Promise<{ record: LiveSourceRecord | null; partial: boolean }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const perSourceTimeout = Math.min(options.timeoutMs, 6500)
  const { sourceId, sourceName, query, limit } = options
  const spec = resolveCatalogSearchSpecByName(sourceName)

  if (spec.strategy === 'private-account') {
    return { record: null, partial: false }
  }
  if (spec.strategy === 'instance-url' && !options.domainOverride) {
    return { record: null, partial: false }
  }

  const runDirect = async (
    task: (signal: AbortSignal) => Promise<LiveSourceRecord | null>,
  ): Promise<{ ok: boolean; record: LiveSourceRecord | null }> => {
    try {
      const taskSignal = AbortSignal.any([options.signal, AbortSignal.timeout(perSourceTimeout)])
      return { ok: true, record: await task(taskSignal) }
    } catch (error) {
      void error
      return { ok: false, record: null }
    }
  }

  let directResult: { ok: boolean; record: LiveSourceRecord | null } | undefined
  if (!options.domainOverride) {
    if (sourceName === 'Bilibili' || sourceName === '哔哩哔哩') {
      directResult = await runDirect(sig => queryBilibili(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'YouTube' || sourceName === 'YouTube Shorts' || sourceName === 'YouTube频道Atom') {
      directResult = await runDirect(sig => queryYouTube(fetchImpl, query, limit, sig, sourceId, sourceName))
    } else if (sourceName === '稀土掘金' || sourceName === '掘金') {
      directResult = await runDirect(sig => queryJuejin(fetchImpl, query, limit, sig, sourceId, sourceName))
    } else if (sourceName === '微博') {
      directResult = await runDirect(sig => queryWeibo(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === '微信读书') {
      directResult = await runDirect(sig => queryWeRead(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === '今日头条') {
      directResult = await runDirect(sig => queryToutiao(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'npm') {
      directResult = await runDirect(sig => queryNpm(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'RubyGems') {
      directResult = await runDirect(sig => queryRubyGems(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Packagist') {
      directResult = await runDirect(sig => queryPackagist(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Hugging Face' || sourceName === 'HuggingFace中文社区') {
      directResult = await runDirect(sig => queryHuggingFace(fetchImpl, query, limit, sig, sourceId, sourceName))
    } else if (sourceName === 'Crossref') {
      directResult = await runDirect(sig => queryCrossref(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Apple Podcasts' || sourceName === 'Apple Podcasts中文内容') {
      directResult = await runDirect(sig => queryApplePodcasts(fetchImpl, query, limit, sig, sourceId, sourceName))
    } else if (sourceName === 'Bangumi番组计划') {
      directResult = await runDirect(sig => queryBangumi(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'MyAnimeList') {
      directResult = await runDirect(sig => queryMyAnimeList(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Crates.io') {
      directResult = await runDirect(sig => queryCratesIo(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'OpenReview') {
      directResult = await runDirect(sig => queryOpenReview(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'OpenAlex' || sourceName === 'Semantic Scholar') {
      directResult = await runDirect(sig => queryOpenAlex(fetchImpl, query, limit, sig, sourceId, sourceName))
    } else if (sourceName === 'DBLP') {
      directResult = await runDirect(sig => queryDblp(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Docker Hub') {
      directResult = await runDirect(sig => queryDockerHub(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Steam') {
      directResult = await runDirect(sig => querySteam(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Apple Music') {
      directResult = await runDirect(sig => queryAppleMusic(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Mastodon') {
      directResult = await runDirect(sig => queryMastodonPublic(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'PyPI') {
      directResult = await runDirect(sig => queryPyPiExact(fetchImpl, query, sig, sourceId))
    } else if (sourceName === 'Hacker News') {
      directResult = await runDirect(sig => queryHackerNews(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'GitHub' || sourceName === 'GitHub中国开发者关注' || sourceName === 'GitHub Trending' || sourceName === 'GitHub Releases') {
      directResult = await runDirect(sig => queryGitHub(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'arXiv') {
      directResult = await runDirect(sig => queryArxiv(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Reddit') {
      directResult = await runDirect(sig => queryReddit(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Dev.to') {
      directResult = await runDirect(sig => queryDevTo(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Stack Overflow') {
      directResult = await runDirect(sig => queryStackOverflow(fetchImpl, query, limit, sig, sourceId))
    } else if (sourceName === 'Wikipedia' || sourceName === '维基百科') {
      directResult = await runDirect(sig => queryWikipedia(fetchImpl, query, limit, sig, sourceId, sourceName === '维基百科' ? 'zh' : undefined))
    }
  }

  if (directResult?.record && directResult.record.items.length > 0) {
    const cleanItems = directResult.record.items.filter(item => !isBlockedSearchResult(item))
    if (cleanItems.length > 0) {
      return { record: { ...directResult.record, items: cleanItems }, partial: false }
    }
  }

  const domain = options.domainOverride
    ?? (sourceName === 'PyPI'
      ? 'pypi.org/project'
      : (sourceName === 'Bilibili' || sourceName === '哔哩哔哩')
        ? 'bilibili.com'
        : spec.domains[0])
  if (!domain) {
    return { record: null, partial: Boolean(directResult && !directResult.ok) }
  }
  const fallback = await searchSiteLive({
    sourceName,
    domain,
    spec,
    query,
    limit,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    web: options.web,
    fetchImpl,
  })
  if (fallback.items.length > 0) {
    return {
      record: { source: sourceId, sourceName, items: fallback.items },
      partial: false,
    }
  }
  return { record: null, partial: Boolean(directResult && !directResult.ok) || fallback.partial }
}
