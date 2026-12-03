/**
 * Direct keyless platform search adapters for YouTube, Juejin, Weibo, Crates.io, OpenReview,
 * OpenAlex, DBLP, Docker Hub, Steam, Apple Music, Mastodon, PyPI, WeRead, Toutiao, npm,
 * RubyGems, Packagist, Hugging Face, Crossref, Apple Podcasts, Bangumi, and MyAnimeList.
 */
import { createHash } from 'node:crypto'
import { brandString } from '@moonweaveai/dsh-brand'
import { feedCatalog } from './catalog.ts'
import { buildExcerpt, decodeHtmlEntities, enrichFeedItem, formatDuration, safeMediaUrl, stripHtmlToText } from './media-extract.ts'
import type { FeedSourceId, ParsedFeedItem } from './types.ts'

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const COLLECTOR_USER_AGENT = 'Cantilune-Feed-Collector/1.0'
const WEIBO_VISITOR_TTL_MS = 60 * 60 * 1000
const PYPI_SLUG_RE = /^[a-z0-9](?:[a-z0-9_.-]{0,198}[a-z0-9])?$/i

const weiboVisitorCache = new WeakMap<typeof fetch, { sub: string; expiresAt: number }>()

/** Normalized discovery batch returned by a direct platform live search adapter. */
export interface PlatformLiveRecord {
  /** Catalog or synthetic source identifier. */
  readonly source: FeedSourceId
  /** Human-readable source display name. */
  readonly sourceName: string
  /** Enriched feed items with media metadata. */
  readonly items: ParsedFeedItem[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function resolveCatalogId(sourceName: string, explicitId?: FeedSourceId): FeedSourceId {
  if (explicitId) return explicitId
  const catalogMatch = feedCatalog.find(entry => entry.name === sourceName)
  if (catalogMatch) return brandString<FeedSourceId>(catalogMatch.id)
  return brandString<FeedSourceId>(`feed-discovery-${createHash('sha256').update(sourceName).digest('hex').slice(0, 12)}`)
}

function runsText(value: unknown): string | undefined {
  const obj = asRecord(value)
  if (!obj) return undefined
  if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) return obj.simpleText.trim()
  if (Array.isArray(obj.runs)) {
    const joined = obj.runs
      .map((part) => {
        const record = asRecord(part)
        return typeof record?.text === 'string' ? record.text : ''
      })
      .join('')
      .trim()
    return joined || undefined
  }
  return undefined
}

function collectYouTubeVideos(node: unknown, out: Record<string, unknown>[], max: number): void {
  if (out.length >= max || node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const entry of node) {
      if (out.length >= max) break
      collectYouTubeVideos(entry, out, max)
    }
    return
  }
  const obj = node as Record<string, unknown>
  const video = asRecord(obj.videoRenderer)
  if (video && typeof video.videoId === 'string') {
    out.push(video)
    return
  }
  for (const value of Object.values(obj)) {
    if (out.length >= max) break
    if (value !== null && typeof value === 'object') collectYouTubeVideos(value, out, max)
  }
}

/**
 * Search YouTube videos via the keyless InnerTube `youtubei/v1/search` endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param sourceName - Optional source label override (`YouTube`, `YouTube Shorts`, etc.).
 * @returns Video hits with thumbnails, durations, authors, and snippets, or null when empty.
 */
export async function queryYouTube(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  sourceName = 'YouTube',
): Promise<PlatformLiveRecord | null> {
  const response = await fetchImpl('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': BROWSER_USER_AGENT,
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/',
    },
    body: JSON.stringify({
      query,
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00',
          hl: 'zh-CN',
        },
      },
    }),
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload: unknown = await response.json()
  const renderers: Record<string, unknown>[] = []
  collectYouTubeVideos(payload, renderers, Math.max(1, Math.min(limit, 25)))
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const renderer of renderers) {
    const videoId = typeof renderer.videoId === 'string' && /^[a-zA-Z0-9_-]{6,20}$/.test(renderer.videoId)
      ? renderer.videoId : undefined
    const title = runsText(renderer.title)
    if (!videoId || !title || seen.has(videoId)) continue
    seen.add(videoId)
    const url = `https://www.youtube.com/watch?v=${videoId}`
    const coverUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
    const duration = formatDuration(runsText(renderer.lengthText))
    const author = runsText(renderer.ownerText) ?? runsText(renderer.longBylineText)
    const viewCount = runsText(renderer.viewCountText) ?? runsText(renderer.shortViewCountText)
    const snippets = Array.isArray(renderer.detailedMetadataSnippets) ? renderer.detailedMetadataSnippets : []
    const firstSnippet = asRecord(snippets[0])
    const snippetText = runsText(firstSnippet?.snippetText) ?? runsText(renderer.descriptionSnippet)
    const summaryParts = [viewCount, snippetText].filter((part): part is string => Boolean(part))
    const excerpt = buildExcerpt(summaryParts.join(' · '))
    items.push(enrichFeedItem({
      id: `yt:${videoId}`,
      title,
      url,
      videoUrl: url,
      mediaType: 'video',
      coverUrl,
      ...(author && { author }),
      ...(duration.seconds !== undefined && { durationSeconds: duration.seconds }),
      ...(duration.text && { durationText: duration.text }),
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveCatalogId(sourceName, sourceId), sourceName, items } : null
}

/**
 * Search Juejin articles via the keyless public `api.juejin.cn/search_api/v1/search` endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param sourceName - Optional source label override.
 * @returns Matching Juejin articles, or null when empty.
 */
export async function queryJuejin(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  sourceName = '稀土掘金',
): Promise<PlatformLiveRecord | null> {
  const response = await fetchImpl('https://api.juejin.cn/search_api/v1/search', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': BROWSER_USER_AGENT,
      origin: 'https://juejin.cn',
      referer: 'https://juejin.cn/',
    },
    body: JSON.stringify({
      key_word: query,
      id_type: 2,
      cursor: '0',
      limit: Math.max(1, Math.min(limit, 20)),
      search_type: 0,
      sort_type: 0,
    }),
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const items: ParsedFeedItem[] = []
  for (const entry of rows) {
    const wrapper = asRecord(entry)
    const model = asRecord(wrapper?.result_model) ?? wrapper
    const info = asRecord(model?.article_info)
    const articleId = typeof info?.article_id === 'string' ? info.article_id.trim() : undefined
    const rawTitle = typeof info?.title === 'string' ? stripHtmlToText(info.title) : undefined
    if (!articleId || !rawTitle) continue
    const url = `https://juejin.cn/post/${encodeURIComponent(articleId)}`
    const brief = typeof info?.brief_content === 'string' ? buildExcerpt(info.brief_content) : undefined
    const coverUrl = safeMediaUrl(typeof info?.cover_image === 'string' ? info.cover_image : undefined)
    const ctimeNum = typeof info?.ctime === 'string' ? Number(info.ctime) : typeof info?.ctime === 'number' ? info.ctime : NaN
    const publishedAt = Number.isFinite(ctimeNum) && ctimeNum > 0
      ? new Date(ctimeNum * 1000).toISOString() : undefined
    const authorInfo = asRecord(model?.author_user_info)
    const author = typeof authorInfo?.user_name === 'string' && authorInfo.user_name.trim()
      ? authorInfo.user_name.trim() : undefined
    const rawTags = Array.isArray(model?.tags) ? model.tags : []
    const tags = rawTags
      .map((tag) => {
        const tagObj = asRecord(tag)
        return typeof tagObj?.tag_name === 'string' ? tagObj.tag_name.trim() : ''
      })
      .filter(Boolean)
      .slice(0, 6)
    items.push(enrichFeedItem({
      id: `juejin:${articleId}`,
      title: rawTitle,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(coverUrl && { coverUrl }),
      ...(brief && { summary: brief, excerpt: brief }),
      ...(tags.length > 0 && { tags }),
      sourceName,
      mediaType: 'article',
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveCatalogId(sourceName, sourceId), sourceName, items } : null
}

async function resolveWeiboVisitorSub(fetchImpl: typeof fetch, signal: AbortSignal): Promise<string | undefined> {
  const cached = weiboVisitorCache.get(fetchImpl)
  if (cached && cached.expiresAt > Date.now()) return cached.sub
  const response = await fetchImpl('https://passport.weibo.com/visitor/genvisitor2', {
    method: 'POST',
    headers: {
      accept: '*/*',
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': BROWSER_USER_AGENT,
      origin: 'https://passport.weibo.com',
      referer: 'https://passport.weibo.com/visitor/visitor',
    },
    body: 'cb=visitor_gray_callback&tid=&from=weibo',
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return undefined
  const body = await response.text()
  const jsonStart = body.indexOf('{')
  const jsonEnd = body.lastIndexOf('}')
  if (jsonStart < 0 || jsonEnd <= jsonStart) return undefined
  const parsed = asRecord(JSON.parse(body.slice(jsonStart, jsonEnd + 1)))
  const data = asRecord(parsed?.data)
  const sub = typeof data?.sub === 'string' && data.sub.trim() ? data.sub.trim() : undefined
  if (sub) weiboVisitorCache.set(fetchImpl, { sub, expiresAt: Date.now() + WEIBO_VISITOR_TTL_MS })
  return sub
}

/**
 * Search Weibo posts via anonymous visitor cookie (`genvisitor2`) and `s.weibo.com/weibo`.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Parsed Weibo post hits with text, authors, links, and images, or null when empty.
 */
export async function queryWeibo(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const sub = await resolveWeiboVisitorSub(fetchImpl, signal)
  if (!sub) return null
  const endpoint = `https://s.weibo.com/weibo?q=${encodeURIComponent(query)}`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
      cookie: `SUB=${sub}`,
      referer: 'https://s.weibo.com/',
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const html = await response.text()
  const cards = html.split(/<div\b[^>]*class="[^"]*\bcard-wrap\b[^"]*"[^>]*action-type="feed_list_item"[^>]*>/i).slice(1)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const card of cards) {
    if (items.length >= limit) break
    const txtMatch = /<p\b[^>]*class="[^"]*\btxt\b[^"]*"[^>]*node-type="feed_list_content(?:_full)?"[^>]*>([\s\S]*?)<\/p>/i.exec(card)
      ?? /<p\b[^>]*node-type="feed_list_content"[^>]*>([\s\S]*?)<\/p>/i.exec(card)
    const rawText = txtMatch?.[1] ? stripHtmlToText(txtMatch[1]) : undefined
    if (!rawText) continue
    const authorAttr = /\bnick-name="([^"]+)"/i.exec(card)?.[1]
    const authorAnchor = /<a\b[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(card)?.[1]
    const author = (authorAttr ? decodeHtmlEntities(authorAttr) : authorAnchor ? stripHtmlToText(authorAnchor) : undefined)?.trim()
    const linkMatch = /href="((?:https?:)?\/\/weibo\.com\/[^"?#]+(?:\?[^"]*)?)"/i.exec(card)
    const url = safeMediaUrl(linkMatch?.[1])
    if (!url || seen.has(url)) continue
    seen.add(url)
    const images: string[] = []
    for (const imgMatch of card.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
      const imgUrl = safeMediaUrl(imgMatch[1])
      if (!imgUrl || /\/face\/|avatar|tvax\d\.sinaimg\.cn\/crop/i.test(imgUrl)) continue
      if (!images.includes(imgUrl)) images.push(imgUrl)
      if (images.length >= 6) break
    }
    const title = rawText.length > 90 ? `${rawText.slice(0, 88)}…` : rawText
    const excerpt = buildExcerpt(rawText)
    items.push(enrichFeedItem({
      id: `weibo:${url}`,
      title,
      url,
      ...(author && { author }),
      ...(excerpt && { summary: excerpt, excerpt }),
      ...(images.length > 0 && { coverUrl: images[0], images, mediaType: 'image' }),
      sourceName: '微博',
    }, { sourceName: '微博' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('微博', sourceId), sourceName: '微博', items } : null
}

/**
 * Search Rust packages on Crates.io via the keyless public v1 crates API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching crates, or null when empty.
 */
export async function queryCratesIo(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://crates.io/api/v1/crates?q=${encodeURIComponent(query)}&per_page=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const crates = Array.isArray(payload?.crates) ? payload.crates : []
  const items: ParsedFeedItem[] = []
  for (const raw of crates) {
    const crate = asRecord(raw)
    const id = typeof crate?.id === 'string' ? crate.id.trim() : undefined
    const name = typeof crate?.name === 'string' && crate.name.trim() ? crate.name.trim() : id
    if (!id || !name) continue
    const desc = typeof crate?.description === 'string' ? crate.description.trim() : undefined
    const version = typeof crate?.max_version === 'string' ? crate.max_version.trim() : undefined
    const downloads = typeof crate?.downloads === 'number' ? `${crate.downloads.toLocaleString('en-US')} downloads` : undefined
    const summary = buildExcerpt([desc, version && `v${version}`, downloads].filter(Boolean).join(' · '))
    const publishedAt = typeof crate?.updated_at === 'string' ? crate.updated_at : undefined
    items.push(enrichFeedItem({
      id: `crate:${id}`,
      title: name,
      url: `https://crates.io/crates/${encodeURIComponent(id)}`,
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Crates.io',
      mediaType: 'article',
    }, { sourceName: 'Crates.io' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Crates.io', sourceId), sourceName: 'Crates.io', items } : null
}

function openReviewField(value: unknown): unknown {
  const obj = asRecord(value)
  return obj && 'value' in obj ? obj.value : value
}

/**
 * Search OpenReview papers via the keyless public `api2.openreview.net/notes/search` API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching OpenReview notes, or null when empty.
 */
export async function queryOpenReview(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://api2.openreview.net/notes/search?query=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const notes = Array.isArray(payload?.notes) ? payload.notes : []
  const items: ParsedFeedItem[] = []
  for (const raw of notes) {
    const note = asRecord(raw)
    const id = typeof note?.id === 'string' && note.id.trim() ? note.id.trim() : undefined
    const content = asRecord(note?.content)
    const rawTitle = openReviewField(content?.title)
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined
    if (!id || !title) continue
    const rawAbstract = openReviewField(content?.abstract) ?? openReviewField(content?.TLDR) ?? openReviewField(content?.tldr)
    const excerpt = typeof rawAbstract === 'string' ? buildExcerpt(rawAbstract) : undefined
    const rawAuthors = openReviewField(content?.authors)
    const author = Array.isArray(rawAuthors)
      ? rawAuthors.filter((entry): entry is string => typeof entry === 'string').slice(0, 3).join(', ') || undefined
      : undefined
    const ts = typeof note?.tcdate === 'number' ? note.tcdate : typeof note?.cdate === 'number' ? note.cdate : NaN
    const publishedAt = Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : undefined
    items.push(enrichFeedItem({
      id: `openreview:${id}`,
      title,
      url: `https://openreview.net/forum?id=${encodeURIComponent(id)}`,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName: 'OpenReview',
      mediaType: 'article',
    }, { sourceName: 'OpenReview' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('OpenReview', sourceId), sourceName: 'OpenReview', items } : null
}

function reconstructOpenAlexAbstract(index: unknown): string | undefined {
  const map = asRecord(index)
  if (!map) return undefined
  const words: string[] = []
  for (const [token, positions] of Object.entries(map)) {
    if (!Array.isArray(positions)) continue
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos < 120) {
        words[pos] = token
      }
    }
  }
  const joined = words.filter(Boolean).join(' ').trim()
  return joined ? buildExcerpt(joined) : undefined
}

/**
 * Search scholarly works via the keyless OpenAlex API (also used as Semantic Scholar fallback).
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param sourceName - Display source name (`OpenAlex` or `Semantic Scholar`).
 * @returns Matching scholarly works, or null when empty.
 */
export async function queryOpenAlex(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  sourceName = 'OpenAlex',
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const works = Array.isArray(payload?.results) ? payload.results : []
  const items: ParsedFeedItem[] = []
  for (const raw of works) {
    const work = asRecord(raw)
    const id = typeof work?.id === 'string' && work.id.trim() ? work.id.trim() : undefined
    const title = typeof work?.display_name === 'string' && work.display_name.trim()
      ? work.display_name.trim()
      : typeof work?.title === 'string' && work.title.trim() ? work.title.trim() : undefined
    if (!id || !title) continue
    const primary = asRecord(work?.primary_location)
    const url = safeMediaUrl(typeof primary?.landing_page_url === 'string' ? primary.landing_page_url : undefined)
      ?? safeMediaUrl(typeof work?.doi === 'string' ? work.doi : undefined)
      ?? safeMediaUrl(id)
    if (!url) continue
    const authorships = Array.isArray(work?.authorships) ? work.authorships : []
    const author = authorships
      .map((entry) => {
        const authorObj = asRecord(asRecord(entry)?.author)
        return typeof authorObj?.display_name === 'string' ? authorObj.display_name.trim() : ''
      })
      .filter(Boolean)
      .slice(0, 3)
      .join(', ') || undefined
    const publishedAt = typeof work?.publication_date === 'string' ? work.publication_date : undefined
    const citations = typeof work?.cited_by_count === 'number' ? `${work.cited_by_count} citations` : undefined
    const abstractText = reconstructOpenAlexAbstract(work?.abstract_inverted_index)
    const excerpt = abstractText ?? citations
    items.push(enrichFeedItem({
      id: `openalex:${id}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(excerpt && { summary: excerpt, excerpt }),
      sourceName,
      mediaType: 'article',
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveCatalogId(sourceName, sourceId), sourceName, items } : null
}

/**
 * Search computer science publications via the keyless DBLP JSON API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching DBLP publication entries, or null when empty.
 */
export async function queryDblp(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://dblp.org/search/publ/api?format=json&h=${Math.max(1, Math.min(limit, 20))}&q=${encodeURIComponent(query)}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const hitsObj = asRecord(asRecord(payload?.result)?.hits)
  const hits = Array.isArray(hitsObj?.hit) ? hitsObj.hit : []
  const items: ParsedFeedItem[] = []
  for (const raw of hits) {
    const info = asRecord(asRecord(raw)?.info)
    const title = typeof info?.title === 'string' && info.title.trim() ? decodeHtmlEntities(info.title.trim()) : undefined
    const url = safeMediaUrl(typeof info?.ee === 'string' ? info.ee : undefined)
      ?? safeMediaUrl(typeof info?.url === 'string' ? info.url : undefined)
    if (!title || !url) continue
    const authorsField = asRecord(info?.authors)?.author
    const authorList = Array.isArray(authorsField) ? authorsField : authorsField ? [authorsField] : []
    const author = authorList
      .map((entry) => {
        if (typeof entry === 'string') return entry
        const record = asRecord(entry)
        return typeof record?.text === 'string' ? record.text : ''
      })
      .filter(Boolean)
      .slice(0, 3)
      .join(', ') || undefined
    const venue = typeof info?.venue === 'string' ? info.venue : undefined
    const year = typeof info?.year === 'string' ? info.year : undefined
    const summary = [venue, year].filter(Boolean).join(' · ') || undefined
    items.push(enrichFeedItem({
      id: `dblp:${typeof info?.key === 'string' ? info.key : url}`,
      title,
      url,
      ...(author && { author }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'DBLP',
      mediaType: 'article',
    }, { sourceName: 'DBLP' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('DBLP', sourceId), sourceName: 'DBLP', items } : null
}

/**
 * Search Docker Hub repositories via the keyless public v2 search endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Docker Hub images, or null when empty.
 */
export async function queryDockerHub(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://hub.docker.com/v2/search/repositories/?query=${encodeURIComponent(query)}&page_size=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const results = Array.isArray(payload?.results) ? payload.results : []
  const items: ParsedFeedItem[] = []
  for (const raw of results) {
    const repo = asRecord(raw)
    const repoName = typeof repo?.repo_name === 'string' && repo.repo_name.trim() ? repo.repo_name.trim() : undefined
    if (!repoName) continue
    const url = repoName.includes('/')
      ? `https://hub.docker.com/r/${repoName}`
      : `https://hub.docker.com/_/${encodeURIComponent(repoName)}`
    const desc = typeof repo?.short_description === 'string' ? repo.short_description.trim() : undefined
    const stars = typeof repo?.star_count === 'number' ? `★ ${repo.star_count.toLocaleString('en-US')}` : undefined
    const summary = buildExcerpt([desc, stars].filter(Boolean).join(' · '))
    items.push(enrichFeedItem({
      id: `docker:${repoName}`,
      title: repoName,
      url,
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Docker Hub',
      mediaType: 'article',
    }, { sourceName: 'Docker Hub' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Docker Hub', sourceId), sourceName: 'Docker Hub', items } : null
}

/**
 * Search Steam store listings via the keyless public `storesearch` API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Steam store apps, or null when empty.
 */
export async function querySteam(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&cc=us&l=english`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.items) ? payload.items : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows.slice(0, limit)) {
    const app = asRecord(raw)
    const id = typeof app?.id === 'number' ? String(app.id) : typeof app?.id === 'string' ? app.id : undefined
    const name = typeof app?.name === 'string' && app.name.trim() ? app.name.trim() : undefined
    if (!id || !name) continue
    const coverUrl = safeMediaUrl(typeof app?.tiny_image === 'string' ? app.tiny_image : undefined)
    const price = asRecord(app?.price)
    const priceLabel = typeof price?.final_formatted === 'string'
      ? price.final_formatted
      : typeof price?.final === 'number' ? `$${(price.final / 100).toFixed(2)}` : undefined
    items.push(enrichFeedItem({
      id: `steam:${id}`,
      title: name,
      url: `https://store.steampowered.com/app/${encodeURIComponent(id)}/`,
      ...(coverUrl && { coverUrl }),
      ...(priceLabel && { summary: priceLabel, excerpt: priceLabel }),
      sourceName: 'Steam',
      mediaType: 'article',
    }, { sourceName: 'Steam' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Steam', sourceId), sourceName: 'Steam', items } : null
}

/**
 * Search Apple Music tracks and albums via the keyless public iTunes Search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Apple Music items, or null when empty.
 */
export async function queryAppleMusic(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://itunes.apple.com/search?media=music&limit=${Math.max(1, Math.min(limit, 20))}&term=${encodeURIComponent(query)}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.results) ? payload.results : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows) {
    const entry = asRecord(raw)
    const trackId = typeof entry?.trackId === 'number' ? String(entry.trackId)
      : typeof entry?.collectionId === 'number' ? String(entry.collectionId) : undefined
    const title = typeof entry?.trackName === 'string' && entry.trackName.trim()
      ? entry.trackName.trim()
      : typeof entry?.collectionName === 'string' && entry.collectionName.trim() ? entry.collectionName.trim() : undefined
    const url = safeMediaUrl(typeof entry?.trackViewUrl === 'string' ? entry.trackViewUrl : undefined)
      ?? safeMediaUrl(typeof entry?.collectionViewUrl === 'string' ? entry.collectionViewUrl : undefined)
    if (!trackId || !title || !url) continue
    const author = typeof entry?.artistName === 'string' ? entry.artistName.trim() : undefined
    const album = typeof entry?.collectionName === 'string' && entry.collectionName !== title ? entry.collectionName.trim() : undefined
    const genre = typeof entry?.primaryGenreName === 'string' ? entry.primaryGenreName.trim() : undefined
    const artwork = typeof entry?.artworkUrl100 === 'string'
      ? safeMediaUrl(entry.artworkUrl100.replace('100x100bb', '600x600bb')) : undefined
    const publishedAt = typeof entry?.releaseDate === 'string' ? entry.releaseDate : undefined
    const summary = [album, genre].filter(Boolean).join(' · ') || undefined
    items.push(enrichFeedItem({
      id: `applemusic:${trackId}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(artwork && { coverUrl: artwork }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Apple Music',
      mediaType: 'article',
    }, { sourceName: 'Apple Music' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Apple Music', sourceId), sourceName: 'Apple Music', items } : null
}

/**
 * Search public Mastodon statuses on `mastodon.social` via the keyless v2 search endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching public Mastodon statuses, or null when empty.
 */
export async function queryMastodonPublic(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://mastodon.social/api/v2/search?q=${encodeURIComponent(query)}&type=statuses&limit=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const statuses = Array.isArray(payload?.statuses) ? payload.statuses : []
  const items: ParsedFeedItem[] = []
  for (const raw of statuses) {
    const status = asRecord(raw)
    const id = typeof status?.id === 'string' ? status.id : undefined
    const url = safeMediaUrl(typeof status?.url === 'string' ? status.url : undefined)
    const textContent = typeof status?.content === 'string' ? stripHtmlToText(status.content) : undefined
    if (!id || !url || !textContent) continue
    const account = asRecord(status?.account)
    const author = (typeof account?.display_name === 'string' && account.display_name.trim())
      || (typeof account?.acct === 'string' && account.acct.trim()) || undefined
    const publishedAt = typeof status?.created_at === 'string' ? status.created_at : undefined
    const attachments = Array.isArray(status?.media_attachments) ? status.media_attachments : []
    const images = attachments
      .map((att) => {
        const media = asRecord(att)
        return safeMediaUrl(typeof media?.preview_url === 'string' ? media.preview_url : typeof media?.url === 'string' ? media.url : undefined)
      })
      .filter((entry): entry is string => entry !== undefined)
      .slice(0, 4)
    const title = textContent.length > 90 ? `${textContent.slice(0, 88)}…` : textContent
    const excerpt = buildExcerpt(textContent)
    items.push(enrichFeedItem({
      id: `mastodon:${id}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(excerpt && { summary: excerpt, excerpt }),
      ...(images.length > 0 && { coverUrl: images[0], images, mediaType: 'image' }),
      sourceName: 'Mastodon',
    }, { sourceName: 'Mastodon' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Mastodon', sourceId), sourceName: 'Mastodon', items } : null
}

/**
 * Look up an exact PyPI package via `/pypi/<slug>/json` when the query is a single package slug.
 * Returns null on 404 or multi-word queries so callers fall back to `site:pypi.org/project` search.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Single exact package hit when found, or null to trigger multi-word site search.
 */
export async function queryPyPiExact(
  fetchImpl: typeof fetch,
  query: string,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const trimmed = query.trim()
  if (!PYPI_SLUG_RE.test(trimmed)) return null
  const slug = trimmed.toLowerCase().replace(/[._-]+/g, '-')
  const response = await fetchImpl(`https://pypi.org/pypi/${encodeURIComponent(slug)}/json`, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const info = asRecord(payload?.info)
  const name = typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : slug
  const version = typeof info?.version === 'string' ? info.version.trim() : undefined
  const summaryText = typeof info?.summary === 'string' ? buildExcerpt(info.summary) : undefined
  const author = typeof info?.author === 'string' && info.author.trim() ? info.author.trim() : undefined
  const url = safeMediaUrl(typeof info?.project_url === 'string' ? info.project_url : undefined)
    ?? `https://pypi.org/project/${encodeURIComponent(slug)}/`
  const item = enrichFeedItem({
    id: `pypi:${slug}`,
    title: version ? `${name} ${version}` : name,
    url,
    ...(author && { author }),
    ...(summaryText && { summary: summaryText, excerpt: summaryText }),
    sourceName: 'PyPI',
    mediaType: 'article',
  }, { sourceName: 'PyPI' })
  return { source: resolveCatalogId('PyPI', sourceId), sourceName: 'PyPI', items: [item] }
}

/**
 * Search WeRead books via the keyless public store search endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching WeRead book entries, or null when empty.
 */
export async function queryWeRead(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://weread.qq.com/api/store/search?keyword=${encodeURIComponent(query)}`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'application/json',
      'user-agent': BROWSER_USER_AGENT,
      referer: 'https://weread.qq.com/',
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const directBooks: unknown[] = Array.isArray(payload?.books) ? payload.books : []
  const groupedBooks: unknown[] = Array.isArray(payload?.results)
    ? payload.results.flatMap((group): unknown[] => {
      const record = asRecord(group)
      return Array.isArray(record?.books) ? record.books : []
    })
    : []
  const books = [...directBooks, ...groupedBooks]
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const raw of books) {
    if (items.length >= limit) break
    const wrapper = asRecord(raw)
    const info = asRecord(wrapper?.bookInfo) ?? wrapper
    const bookId = typeof info?.bookId === 'string' && info.bookId.trim() ? info.bookId.trim() : undefined
    const title = typeof info?.title === 'string' && info.title.trim() ? stripHtmlToText(info.title) : undefined
    if (!bookId || !title || seen.has(bookId)) continue
    seen.add(bookId)
    const author = typeof info?.author === 'string' && info.author.trim() ? info.author.trim() : undefined
    const ratingDetail = asRecord(info?.newRatingDetail)
    const ratingTitle = typeof ratingDetail?.title === 'string' && ratingDetail.title.trim() ? ratingDetail.title.trim() : undefined
    const readingCount = typeof wrapper?.readingCount === 'number' && wrapper.readingCount > 0
      ? `${wrapper.readingCount.toLocaleString('en-US')} 人在读` : undefined
    const intro = (typeof info?.intro === 'string' ? buildExcerpt(info.intro) : undefined)
      ?? ([ratingTitle, readingCount].filter(Boolean).join(' · ') || undefined)
    const coverUrl = safeMediaUrl(typeof info?.cover === 'string' ? info.cover : undefined)
    const category = typeof info?.category === 'string' && info.category.trim() ? info.category.trim() : undefined
    const url = safeMediaUrl(typeof info?.readerLink === 'string' ? info.readerLink : undefined)
      ?? safeMediaUrl(typeof info?.deepLink === 'string' ? info.deepLink : undefined)
      ?? `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent(title)}`
    items.push(enrichFeedItem({
      id: `weread:${bookId}`,
      title,
      url,
      ...(author && { author }),
      ...(coverUrl && { coverUrl }),
      ...(intro && { summary: intro, excerpt: intro }),
      ...(category && { tags: [category] }),
      sourceName: '微信读书',
      mediaType: 'article',
    }, { sourceName: '微信读书' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('微信读书', sourceId), sourceName: '微信读书', items } : null
}

function parseToutiaoRecords(
  rows: readonly unknown[],
  limit: number,
  seen: Set<string>,
  items: ParsedFeedItem[],
): void {
  for (const raw of rows) {
    if (items.length >= limit) break
    const wrapper = asRecord(raw)
    const display = asRecord(wrapper?.display) ?? wrapper
    const rawTitleField = typeof display?.title === 'string' && display.title.trim()
      ? display.title
      : typeof wrapper?.title === 'string' && wrapper.title.trim()
        ? wrapper.title
        : undefined
    const title = rawTitleField ? stripHtmlToText(rawTitleField.replace(/<\/?em\b[^>]*>/gi, '')) : undefined
    const rawUrl = typeof display?.article_url === 'string'
      ? display.article_url
      : typeof display?.url === 'string'
        ? display.url
        : typeof wrapper?.article_url === 'string'
          ? wrapper.article_url
          : typeof wrapper?.url === 'string'
            ? wrapper.url
            : typeof display?.group_id === 'string' || typeof wrapper?.group_id === 'string'
              ? `https://www.toutiao.com/article/${encodeURIComponent(String(display?.group_id ?? wrapper?.group_id))}/`
              : undefined
    const url = safeMediaUrl(rawUrl)
    if (!title || !url || seen.has(url)) continue
    seen.add(url)
    const abstractText = typeof display?.abstract === 'string'
      ? buildExcerpt(display.abstract)
      : typeof display?.summary === 'string'
        ? buildExcerpt(display.summary)
        : typeof wrapper?.abstract === 'string'
          ? buildExcerpt(wrapper.abstract)
          : undefined
    const author = typeof display?.source === 'string' && display.source.trim()
      ? display.source.trim()
      : typeof wrapper?.media_name === 'string' && wrapper.media_name.trim()
        ? wrapper.media_name.trim()
        : undefined
    const coverUrl = safeMediaUrl(typeof display?.image_url === 'string'
      ? display.image_url
      : typeof wrapper?.image_url === 'string' ? wrapper.image_url : undefined)
    const rawTime = typeof display?.publish_time === 'number'
      ? display.publish_time
      : typeof wrapper?.publish_time === 'number'
        ? wrapper.publish_time
        : typeof display?.behot_time === 'number' ? display.behot_time : NaN
    const publishedAt = Number.isFinite(rawTime) && rawTime > 0
      ? new Date(rawTime * 1000).toISOString() : undefined
    items.push(enrichFeedItem({
      id: `toutiao:${url}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(coverUrl && { coverUrl }),
      ...(abstractText && { summary: abstractText, excerpt: abstractText }),
      sourceName: '今日头条',
      mediaType: 'article',
    }, { sourceName: '今日头条' }))
  }
}

/**
 * Search Toutiao public articles via `so.toutiao.com/search`, parsing JSON or SSR payloads and returning null on bot challenges.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Toutiao articles, or null to allow graceful site-search fallback.
 */
export async function queryToutiao(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://so.toutiao.com/search?keyword=${encodeURIComponent(query)}&pd=information&source=input&enable_qc=1&page_num=0`
  const response = await fetchImpl(endpoint, {
    headers: {
      accept: 'application/json, text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'user-agent': BROWSER_USER_AGENT,
      referer: 'https://so.toutiao.com/',
    },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  const body = await response.text()
  if (!body.trim() || /验证|captcha|waf|ttwid.*challenge/i.test(body.slice(0, 2000))) return null

  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const trimmed = body.trim()
  if (contentType.includes('application/json') || trimmed.startsWith('{')) {
    try {
      const payload = asRecord(JSON.parse(trimmed))
      const dataObj = asRecord(payload?.data)
      const data = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(dataObj?.list)
          ? dataObj.list
          : []
      parseToutiaoRecords(data, limit, seen, items)
    } catch (error) {
      // Malformed JSON triggers HTML/SSR parsing or graceful site-search fallback.
      void error
    }
  }
  if (items.length === 0) {
    for (const scriptMatch of body.matchAll(/<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      if (items.length >= limit) break
      const rawJson = scriptMatch[1]?.trim()
      if (!rawJson) continue
      try {
        const parsed = asRecord(JSON.parse(rawJson))
        const rawDataObj = asRecord(parsed?.rawData)
        const rows = Array.isArray(parsed?.data)
          ? parsed.data
          : Array.isArray(rawDataObj?.data)
            ? rawDataObj.data
            : parsed?.display ? [parsed] : []
        parseToutiaoRecords(rows, limit, seen, items)
      } catch (error) {
        // Ignore non-result script payloads.
        void error
      }
    }
  }
  return items.length > 0 ? { source: resolveCatalogId('今日头条', sourceId), sourceName: '今日头条', items } : null
}

/**
 * Search JavaScript/TypeScript packages on npm via the keyless public registry search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching npm packages, or null when empty.
 */
export async function queryNpm(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const objects = Array.isArray(payload?.objects) ? payload.objects : []
  const items: ParsedFeedItem[] = []
  for (const raw of objects) {
    if (items.length >= limit) break
    const pkg = asRecord(asRecord(raw)?.package)
    const name = typeof pkg?.name === 'string' && pkg.name.trim() ? pkg.name.trim() : undefined
    if (!name) continue
    const version = typeof pkg?.version === 'string' ? pkg.version.trim() : undefined
    const desc = typeof pkg?.description === 'string' ? pkg.description.trim() : undefined
    const links = asRecord(pkg?.links)
    const url = safeMediaUrl(typeof links?.npm === 'string' ? links.npm : undefined)
      ?? `https://www.npmjs.com/package/${encodeURIComponent(name)}`
    const publisher = asRecord(pkg?.publisher)
    const author = typeof publisher?.username === 'string' && publisher.username.trim()
      ? publisher.username.trim() : undefined
    const publishedAt = typeof pkg?.date === 'string' ? pkg.date : undefined
    const tags = Array.isArray(pkg?.keywords)
      ? pkg.keywords.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 6)
      : []
    const summary = buildExcerpt([desc, version && `v${version}`].filter(Boolean).join(' · '))
    items.push(enrichFeedItem({
      id: `npm:${name}`,
      title: version ? `${name} ${version}` : name,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      ...(tags.length > 0 && { tags }),
      sourceName: 'npm',
      mediaType: 'article',
    }, { sourceName: 'npm' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('npm', sourceId), sourceName: 'npm', items } : null
}

/**
 * Search Ruby packages on RubyGems via the keyless public v1 search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching RubyGems packages, or null when empty.
 */
export async function queryRubyGems(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://rubygems.org/api/v1/search.json?query=${encodeURIComponent(query)}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload.slice(0, limit)) {
    const gem = asRecord(raw)
    const name = typeof gem?.name === 'string' && gem.name.trim() ? gem.name.trim() : undefined
    if (!name) continue
    const version = typeof gem?.version === 'string' ? gem.version.trim() : undefined
    const info = typeof gem?.info === 'string' ? gem.info.trim() : undefined
    const downloads = typeof gem?.downloads === 'number' ? `${gem.downloads.toLocaleString('en-US')} downloads` : undefined
    const author = typeof gem?.authors === 'string' && gem.authors.trim() ? gem.authors.trim() : undefined
    const url = safeMediaUrl(typeof gem?.project_uri === 'string' ? gem.project_uri : undefined)
      ?? `https://rubygems.org/gems/${encodeURIComponent(name)}`
    const publishedAt = typeof gem?.version_created_at === 'string' ? gem.version_created_at : undefined
    const summary = buildExcerpt([info, version && `v${version}`, downloads].filter(Boolean).join(' · '))
    items.push(enrichFeedItem({
      id: `rubygems:${name}`,
      title: version ? `${name} ${version}` : name,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'RubyGems',
      mediaType: 'article',
    }, { sourceName: 'RubyGems' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('RubyGems', sourceId), sourceName: 'RubyGems', items } : null
}

/**
 * Search PHP Composer packages on Packagist via the keyless public search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Packagist packages, or null when empty.
 */
export async function queryPackagist(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://packagist.org/search.json?q=${encodeURIComponent(query)}&per_page=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const results = Array.isArray(payload?.results) ? payload.results : []
  const items: ParsedFeedItem[] = []
  for (const raw of results.slice(0, limit)) {
    const pkg = asRecord(raw)
    const name = typeof pkg?.name === 'string' && pkg.name.trim() ? pkg.name.trim() : undefined
    if (!name) continue
    const url = safeMediaUrl(typeof pkg?.url === 'string' ? pkg.url : undefined)
      ?? `https://packagist.org/packages/${name}`
    const desc = typeof pkg?.description === 'string' ? pkg.description.trim() : undefined
    const downloads = typeof pkg?.downloads === 'number' ? `${pkg.downloads.toLocaleString('en-US')} downloads` : undefined
    const favers = typeof pkg?.favers === 'number' ? `★ ${pkg.favers.toLocaleString('en-US')}` : undefined
    const summary = buildExcerpt([desc, downloads, favers].filter(Boolean).join(' · '))
    const vendor = name.includes('/') ? name.split('/', 1)[0] : undefined
    items.push(enrichFeedItem({
      id: `packagist:${name}`,
      title: name,
      url,
      ...(vendor && { author: vendor }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Packagist',
      mediaType: 'article',
    }, { sourceName: 'Packagist' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Packagist', sourceId), sourceName: 'Packagist', items } : null
}

/**
 * Search ML models on Hugging Face via the keyless public `/api/models` endpoint.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param sourceName - Display source label override (`Hugging Face` or `HuggingFace中文社区`).
 * @returns Matching Hugging Face models, or null when empty.
 */
export async function queryHuggingFace(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  sourceName = 'Hugging Face',
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://huggingface.co/api/models?search=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 15))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) return null
  const items: ParsedFeedItem[] = []
  for (const raw of payload.slice(0, limit)) {
    const model = asRecord(raw)
    const id = typeof model?.id === 'string' && model.id.trim()
      ? model.id.trim()
      : typeof model?.modelId === 'string' && model.modelId.trim() ? model.modelId.trim() : undefined
    if (!id) continue
    const author = typeof model?.author === 'string' && model.author.trim()
      ? model.author.trim()
      : id.includes('/') ? id.split('/', 1)[0] : undefined
    const pipeline = typeof model?.pipeline_tag === 'string' ? model.pipeline_tag.trim() : undefined
    const likes = typeof model?.likes === 'number' ? `♥ ${model.likes.toLocaleString('en-US')}` : undefined
    const downloads = typeof model?.downloads === 'number' ? `${model.downloads.toLocaleString('en-US')} downloads` : undefined
    const publishedAt = typeof model?.lastModified === 'string'
      ? model.lastModified
      : typeof model?.createdAt === 'string' ? model.createdAt : undefined
    const tags = Array.isArray(model?.tags)
      ? model.tags.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 6)
      : []
    const summary = buildExcerpt([pipeline, likes, downloads].filter(Boolean).join(' · '))
    items.push(enrichFeedItem({
      id: `hf:${id}`,
      title: id,
      url: `https://huggingface.co/${id}`,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      ...(tags.length > 0 && { tags }),
      sourceName,
      mediaType: 'article',
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveCatalogId(sourceName, sourceId), sourceName, items } : null
}

/**
 * Search scholarly DOI works via the keyless Crossref REST API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Crossref works, or null when empty.
 */
export async function queryCrossref(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${Math.max(1, Math.min(limit, 15))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const message = asRecord(payload?.message)
  const rows = Array.isArray(message?.items) ? message.items : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows.slice(0, limit)) {
    const work = asRecord(raw)
    const doi = typeof work?.DOI === 'string' && work.DOI.trim() ? work.DOI.trim() : undefined
    const titles = Array.isArray(work?.title) ? work.title : []
    const firstTitle = typeof titles[0] === 'string' && titles[0].trim() ? stripHtmlToText(titles[0]) : undefined
    const url = safeMediaUrl(typeof work?.URL === 'string' ? work.URL : undefined)
      ?? (doi ? `https://doi.org/${encodeURIComponent(doi)}` : undefined)
    if (!firstTitle || !url) continue
    const authors = Array.isArray(work?.author) ? work.author : []
    const author = authors
      .map((entry) => {
        const person = asRecord(entry)
        if (typeof person?.name === 'string' && person.name.trim()) return person.name.trim()
        return [person?.given, person?.family].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join(' ')
      })
      .filter(Boolean)
      .slice(0, 3)
      .join(', ') || undefined
    const containers = Array.isArray(work?.['container-title']) ? work['container-title'] : []
    const venue = typeof containers[0] === 'string' && containers[0].trim() ? containers[0].trim() : undefined
    const abstractText = typeof work?.abstract === 'string' ? buildExcerpt(work.abstract) : undefined
    const created = asRecord(work?.created)
    const publishedAt = typeof created?.['date-time'] === 'string' ? created['date-time'] : undefined
    const summary = abstractText ?? [venue, doi && `DOI: ${doi}`].filter(Boolean).join(' · ')
    items.push(enrichFeedItem({
      id: `crossref:${doi ?? url}`,
      title: firstTitle,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Crossref',
      mediaType: 'article',
    }, { sourceName: 'Crossref' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Crossref', sourceId), sourceName: 'Crossref', items } : null
}

/**
 * Search Apple Podcasts shows via the keyless iTunes Search API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @param sourceName - Display source label override (`Apple Podcasts` or `Apple Podcasts中文内容`).
 * @returns Matching podcast shows, or null when empty.
 */
export async function queryApplePodcasts(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
  sourceName = 'Apple Podcasts',
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://itunes.apple.com/search?media=podcast&term=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.results) ? payload.results : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows.slice(0, limit)) {
    const show = asRecord(raw)
    const id = typeof show?.collectionId === 'number'
      ? String(show.collectionId)
      : typeof show?.trackId === 'number' ? String(show.trackId) : undefined
    const title = typeof show?.collectionName === 'string' && show.collectionName.trim()
      ? show.collectionName.trim()
      : typeof show?.trackName === 'string' && show.trackName.trim() ? show.trackName.trim() : undefined
    const url = safeMediaUrl(typeof show?.collectionViewUrl === 'string' ? show.collectionViewUrl : undefined)
      ?? safeMediaUrl(typeof show?.trackViewUrl === 'string' ? show.trackViewUrl : undefined)
    if (!id || !title || !url) continue
    const author = typeof show?.artistName === 'string' && show.artistName.trim() ? show.artistName.trim() : undefined
    const coverUrl = safeMediaUrl(typeof show?.artworkUrl600 === 'string' ? show.artworkUrl600 : undefined)
      ?? (typeof show?.artworkUrl100 === 'string'
        ? safeMediaUrl(show.artworkUrl100.replace('100x100bb', '600x600bb')) : undefined)
    const genre = typeof show?.primaryGenreName === 'string' ? show.primaryGenreName.trim() : undefined
    const count = typeof show?.trackCount === 'number' ? `${show.trackCount} episodes` : undefined
    const publishedAt = typeof show?.releaseDate === 'string' ? show.releaseDate : undefined
    const tags = Array.isArray(show?.genres)
      ? show.genres.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 6)
      : genre ? [genre] : []
    const summary = [genre, count].filter(Boolean).join(' · ') || undefined
    items.push(enrichFeedItem({
      id: `applepodcasts:${id}`,
      title,
      url,
      ...(author && { author }),
      ...(publishedAt && { publishedAt }),
      ...(coverUrl && { coverUrl }),
      ...(summary && { summary, excerpt: summary }),
      ...(tags.length > 0 && { tags }),
      sourceName,
      mediaType: 'article',
    }, { sourceName }))
  }
  return items.length > 0 ? { source: resolveCatalogId(sourceName, sourceId), sourceName, items } : null
}

/**
 * Search anime, books, games, and music subjects on Bangumi (`bgm.tv`) via its keyless public API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching Bangumi subjects, or null when empty.
 */
export async function queryBangumi(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://api.bgm.tv/search/subject/${encodeURIComponent(query)}?responseGroup=small&max_results=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.list) ? payload.list : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows.slice(0, limit)) {
    const subject = asRecord(raw)
    const id = typeof subject?.id === 'number' ? String(subject.id) : typeof subject?.id === 'string' ? subject.id : undefined
    const nameCn = typeof subject?.name_cn === 'string' && subject.name_cn.trim() ? subject.name_cn.trim() : undefined
    const nameOrig = typeof subject?.name === 'string' && subject.name.trim() ? subject.name.trim() : undefined
    const title = nameCn ?? nameOrig
    if (!id || !title) continue
    const url = safeMediaUrl(typeof subject?.url === 'string' ? subject.url : undefined)
      ?? `https://bgm.tv/subject/${encodeURIComponent(id)}`
    const images = asRecord(subject?.images)
    const coverUrl = safeMediaUrl(typeof images?.common === 'string'
      ? images.common
      : typeof images?.large === 'string'
        ? images.large
        : typeof images?.medium === 'string' ? images.medium : undefined)
    const rawSummary = typeof subject?.summary === 'string' ? buildExcerpt(subject.summary) : undefined
    const rating = asRecord(subject?.rating)
    const score = typeof rating?.score === 'number' && rating.score > 0 ? `★ ${rating.score.toFixed(1)}` : undefined
    const airDate = typeof subject?.air_date === 'string' && subject.air_date.trim() ? subject.air_date.trim() : undefined
    const fallbackMeta = [nameCn && nameOrig && nameOrig !== nameCn ? nameOrig : undefined, score, airDate].filter(Boolean).join(' · ')
    const summary = rawSummary ?? (fallbackMeta || undefined)
    items.push(enrichFeedItem({
      id: `bgm:${id}`,
      title,
      url,
      ...(coverUrl && { coverUrl }),
      ...(airDate && /^\d{4}-\d{2}-\d{2}$/.test(airDate) && { publishedAt: `${airDate}T00:00:00.000Z` }),
      ...(summary && { summary, excerpt: summary }),
      sourceName: 'Bangumi番组计划',
      mediaType: 'article',
    }, { sourceName: 'Bangumi番组计划' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('Bangumi番组计划', sourceId), sourceName: 'Bangumi番组计划', items } : null
}

/**
 * Search anime entries on MyAnimeList via the keyless Jikan v4 public API.
 * @param fetchImpl - Fetch implementation.
 * @param query - User search terms.
 * @param limit - Maximum results to return.
 * @param signal - Cancellation signal.
 * @param sourceId - Optional explicit catalog source ID.
 * @returns Matching MyAnimeList anime entries, or null when empty.
 */
export async function queryMyAnimeList(
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
  sourceId?: FeedSourceId,
): Promise<PlatformLiveRecord | null> {
  const endpoint = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 20))}`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json', 'user-agent': COLLECTOR_USER_AGENT },
    signal,
    redirect: 'follow',
  })
  if (!response.ok) return null
  const payload = asRecord(await response.json())
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const items: ParsedFeedItem[] = []
  for (const raw of rows.slice(0, limit)) {
    const anime = asRecord(raw)
    const id = typeof anime?.mal_id === 'number' ? String(anime.mal_id) : undefined
    const title = typeof anime?.title === 'string' && anime.title.trim() ? anime.title.trim() : undefined
    if (!id || !title) continue
    const url = safeMediaUrl(typeof anime?.url === 'string' ? anime.url : undefined)
      ?? `https://myanimelist.net/anime/${encodeURIComponent(id)}`
    const images = asRecord(anime?.images)
    const jpg = asRecord(images?.jpg)
    const webp = asRecord(images?.webp)
    const coverUrl = safeMediaUrl(
      (typeof webp?.large_image_url === 'string' ? webp.large_image_url : undefined)
      ?? (typeof jpg?.large_image_url === 'string' ? jpg.large_image_url : undefined)
      ?? (typeof jpg?.image_url === 'string' ? jpg.image_url : undefined),
    )
    const synopsis = typeof anime?.synopsis === 'string' ? buildExcerpt(anime.synopsis) : undefined
    const score = typeof anime?.score === 'number' && anime.score > 0 ? `★ ${anime.score.toFixed(2)}` : undefined
    const episodes = typeof anime?.episodes === 'number' && anime.episodes > 0 ? `${anime.episodes} eps` : undefined
    const summary = synopsis ?? ([score, episodes].filter(Boolean).join(' · ') || undefined)
    const aired = asRecord(anime?.aired)
    const publishedAt = typeof aired?.from === 'string' ? aired.from : undefined
    const genres = Array.isArray(anime?.genres)
      ? anime.genres
        .map((entry) => {
          const record = asRecord(entry)
          return typeof record?.name === 'string' ? record.name.trim() : ''
        })
        .filter(Boolean)
        .slice(0, 6)
      : []
    items.push(enrichFeedItem({
      id: `mal:${id}`,
      title,
      url,
      ...(coverUrl && { coverUrl }),
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary, excerpt: summary }),
      ...(genres.length > 0 && { tags: genres }),
      sourceName: 'MyAnimeList',
      mediaType: 'article',
    }, { sourceName: 'MyAnimeList' }))
  }
  return items.length > 0 ? { source: resolveCatalogId('MyAnimeList', sourceId), sourceName: 'MyAnimeList', items } : null
}
