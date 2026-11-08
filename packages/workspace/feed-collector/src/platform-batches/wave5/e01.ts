/** Wave 5 batch e01: public feeds whose item titles and links were read from the provider. */
import { createDecipheriv } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const HUXIU_HOT = 'https://api-ms-article.huxiu.com/v1/index/hotArticleList'
const JINGJI_FLASHES = 'https://api.21jingji.com/timestream/getListweb?page=1'
const JINGJI_SEARCH = 'https://so.21jingji.com/elk/search/searchWeb/'
const JINGJI_SEARCH_KEY = 'https://so.21jingji.com/elk/search/getSearchKey'
const SMZDM_DAY = 'https://post.smzdm.com/hot_json_more/?unit=day'
const BAIJIA_CONTENT_RANK = 'https://baijiahao.baidu.com/activity/ranklist/Bjh_ranklistnew?list_name=bjh_baijiabang_content_sp&list_id=4218&page_no=1&page_size=30&need_user_rank=true'
const MAX_ITEMS = 30
const JINGJI_IV = '21jingji_search_'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function visibleText(value: string): string {
  return value
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ldquo;|&#8220;/g, '“')
    .replace(/&rdquo;|&#8221;/g, '”')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function chinaTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(?::(\d{2}))?)?$/.exec(value.trim())
  if (!match?.[1]) return undefined
  const date = new Date(`${match[1]}T${match[2] ?? '00:00'}:${match[3] ?? '00'}+08:00`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const date = new Date(value * 1000)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,12}$/.test(value)) return value
  return undefined
}

function httpsUrl(value: unknown, hosts: readonly string[]): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return hosts.includes(url.hostname) ? url : undefined
}

function innerHtml(html: string, open: RegExp): string | undefined {
  const start = open.exec(html)
  const tag = start && /^<([a-z0-9]+)/i.exec(start[0])?.[1]?.toLowerCase()
  if (!start || !tag) return undefined
  const closer = new RegExp(`</?${tag}\\b[^>]*>`, 'gi')
  closer.lastIndex = start.index + start[0].length
  let depth = 1
  let match: RegExpExecArray | null
  while ((match = closer.exec(html))) {
    depth += match[0].startsWith('</') ? -1 : 1
    if (depth === 0) return html.slice(start.index + start[0].length, match.index)
  }
  return undefined
}

function parseHuxiuHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Huxiu hot articles'))
  if (!payload || payload.success !== true || !Array.isArray(payload.data)) throw new Error('Invalid Huxiu hot articles')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of payload.data) {
    const row = record(value)
    const id = positiveId(row?.aid)
    const title = typeof row?.title === 'string' ? visibleText(row.title) : ''
    const url = `https://www.huxiu.com/article/${id}.html`
    if (!id || !title || row?.url !== url || items.has(id)) continue
    const publishedAt = unixTime(row.publish_time)
    items.set(id, { id, title, url, ...(publishedAt && { publishedAt }) })
    if (items.size >= MAX_ITEMS) break
  }
  if (!items.size) throw new Error('Invalid Huxiu hot articles')
  return [...items.values()]
}

async function readHuxiuHot(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(HUXIU_HOT, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': DEFAULT_USER_AGENT,
    },
    body: 'platform=www',
  })
  if (response.status === 401) throw new Error('虎嗅热门榜需要登录')
  if (!response.ok) throw new Error(`Huxiu hot articles returned HTTP ${response.status}`)
  return parseHuxiuHot(await response.text())
}

function jingjiArticle(value: unknown): URL | undefined {
  const url = httpsUrl(value, ['m.21jingji.com', 'www.21jingji.com'])
  return url && /^\/article\/\d{8}\/herald\/[0-9a-f]{32}\.html$/.test(url.pathname) ? url : undefined
}

function jingjiTimeline(value: unknown): URL | undefined {
  const url = httpsUrl(value, ['m.21jingji.com', 'www.21jingji.com'])
  return url && /^\/timeline\/[0-9a-f]{32}\.html$/.test(url.pathname) ? url : undefined
}

function parseJingjiFlashes(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid 21jingji flashes'))
  if (!payload || payload.catname !== '快报' || !Array.isArray(payload.list)) throw new Error('Invalid 21jingji flashes')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of payload.list) {
    const row = record(value)
    const id = positiveId(row?.id)
    const title = typeof row?.title === 'string' ? visibleText(row.title) : ''
    const url = jingjiTimeline(row?.url)
    if (!id || !title || !url || items.has(id)) continue
    const publishedAt = chinaTime(row?.inputtime)
    const summary = typeof row?.content === 'string' ? visibleText(row.content).slice(0, 512) : ''
    items.set(id, { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
    if (items.size >= MAX_ITEMS) break
  }
  if (!items.size) throw new Error('Invalid 21jingji flashes')
  return [...items.values()]
}

function searchKey(body: string): string {
  const trimmed = body.trim()
  const wrapped = /^[A-Za-z_][A-Za-z0-9_]*\((\{[\s\S]*\})\)\s*;?$/.exec(trimmed)?.[1] ?? trimmed
  const key = record(readJson(wrapped, 'Invalid 21jingji search key'))?.key
  if (typeof key !== 'string' || !/^[0-9a-f]{16}$/.test(key)) throw new Error('Invalid 21jingji search key')
  return key
}

function decryptSearchList(cipher: string, key: string): readonly Record<string, unknown>[] {
  let plain: string
  try {
    const decipher = createDecipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(JINGJI_IV))
    plain = Buffer.concat([decipher.update(cipher, 'base64'), decipher.final()]).toString('utf8')
  } catch (error) {
    if (error instanceof Error) throw new Error('Invalid 21jingji search payload')
    throw error
  }
  const parsed = readJson(plain, 'Invalid 21jingji search payload')
  if (!Array.isArray(parsed)) throw new Error('Invalid 21jingji search payload')
  return parsed.flatMap((entry) => {
    const row = record(entry)
    return row ? [row] : []
  })
}

function parseJingjiSearch(body: string): readonly ParsedFeedItem[] {
  const rows = readJson(body, 'Invalid 21jingji search results')
  if (!Array.isArray(rows)) throw new Error('Invalid 21jingji search results')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const id = positiveId(row?.id)
    const title = typeof row?.title === 'string' ? visibleText(row.title) : ''
    const url = jingjiArticle(row?.url)
    if (!id || !title || !url || items.has(id)) continue
    const publishedAt = chinaTime(row?.inputtime)
    const summary = typeof row?.description === 'string' ? visibleText(row.description).slice(0, 512) : ''
    items.set(id, { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
    if (items.size >= MAX_ITEMS) break
  }
  if (!items.size) throw new Error('Invalid 21jingji search results')
  return [...items.values()]
}

async function readJingjiSearch(url: URL, fetcher: typeof fetch, query: string): Promise<string> {
  if (url.searchParams.get('keywords') !== query) throw new Error('Invalid 21jingji search query')
  const keyResponse = await fetcher(JINGJI_SEARCH_KEY, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
  if (keyResponse.status === 401) throw new Error('21世纪经济报道搜索需要登录')
  if (!keyResponse.ok) throw new Error(`21jingji search key returned HTTP ${keyResponse.status}`)
  const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
  if (response.status === 401) throw new Error('21世纪经济报道搜索需要登录')
  if (!response.ok) throw new Error(`21jingji search returned HTTP ${response.status}`)
  const payload = record(readJson(await response.text(), 'Invalid 21jingji search response'))
  if (!payload || payload.status !== 1 || typeof payload.list !== 'string') throw new Error('Invalid 21jingji search response')
  return JSON.stringify(decryptSearchList(payload.list, searchKey(await keyResponse.text())))
}

function parseSmzdmDay(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid SMZDM daily rank'))
  if (!payload || payload.error_code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid SMZDM daily rank')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of payload.data) {
    const row = record(value)
    const id = typeof row?.article_hash_id === 'string' && /^[a-z0-9]{8}$/.test(row.article_hash_id) ? row.article_hash_id : ''
    const title = typeof row?.title === 'string' ? visibleText(row.title) : ''
    const url = httpsUrl(row?.article_url, ['post.smzdm.com'])
    const hash = url && /^\/(?:talk\/)?p\/([a-z0-9]{8})\/$/.exec(url.pathname)?.[1]
    const position = items.size + 1
    if (!row || !id || !title || !url || hash !== id || row.tab_name !== '日榜' || items.has(id)) continue
    if (typeof row.rank_index === 'number' && row.rank_index !== position) throw new Error('Invalid SMZDM daily rank order')
    items.set(id, { id, title, url: url.href, summary: `日榜 #${position}` })
    if (items.size >= MAX_ITEMS) break
  }
  if (!items.size) throw new Error('Invalid SMZDM daily rank')
  return [...items.values()]
}

function parseBaijiaContentRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Baijiahao content rank'))
  const data = record(payload?.data)
  const detail = record(data?.list_detail)
  const page = record(data?.page)
  const rows = data?.list
  if (!payload || payload.errno !== 0 || payload.errmsg !== 'success' || !Array.isArray(rows)
    || detail?.list_name !== 'bjh_baijiabang_content_sp' || detail.list_id !== 4218 || detail.chs_name !== '新星内容榜'
    || page?.page_no !== 1 || page.page_size !== 30 || rows.length === 0 || rows.length > MAX_ITEMS) {
    throw new Error('Invalid Baijiahao content rank')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const rank = items.size + 1
    const title = typeof row?.title === 'string' ? visibleText(row.title) : ''
    const url = httpsUrl(row?.url, ['mbd.baidu.com'])
    const nid = url?.searchParams.get('nid')
    const video = row?.type === 'video' || row?.type === 'ugc_video'
    if (!row || row.rank !== rank || !video || !title || !url || !nid || !/^sv_[1-9]\d{8,24}$/.test(nid)
      || url.pathname !== '/newspage/data/videolanding' || url.search !== `?nid=${nid}` || items.has(nid)) {
      throw new Error('Invalid Baijiahao content rank')
    }
    items.set(nid, {
      id: nid,
      title,
      url: `https://mbd.baidu.com/newspage/data/videolanding?nid=${nid}`,
      summary: `新星内容榜 #${rank}`,
    })
  }
  return [...items.values()]
}

async function readSmzdmDay(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(SMZDM_DAY, {
    headers: {
      accept: 'application/json',
      referer: 'https://post.smzdm.com/',
      'user-agent': DEFAULT_USER_AGENT,
      'x-requested-with': 'XMLHttpRequest',
    },
  })
  if (response.status === 401) throw new Error('什么值得买日榜需要登录')
  if (!response.ok) throw new Error(`SMZDM daily rank returned HTTP ${response.status}`)
  return parseSmzdmDay(await response.text())
}

function huxiuArticle(item: { id: string; url?: string }): URL | undefined {
  const url = httpsUrl(item.url, ['www.huxiu.com'])
  const id = url && /^\/article\/([1-9]\d{0,10})\.html$/.exec(url.pathname)?.[1]
  return url && id === item.id ? url : undefined
}

function parseHuxiuArticle(body: string, item: { id: string; url?: string }): FeedItemBody | undefined {
  const expected = huxiuArticle(item)
  if (!expected) return undefined
  let article: Record<string, unknown> | undefined
  for (const match of body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1] ?? '')
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
    const row = record(parsed)
    if (row?.['@type'] === 'NewsArticle') article = row
  }
  if (!article || article.url !== expected.href || article.isAccessibleForFree !== true) return undefined
  const content = innerHtml(body, /<div class="article__content"[^>]*>/g)
  const text = content ? visibleText(content) : ''
  return text ? { text, format: 'text' } : undefined
}

function parseJingjiArticle(body: string, item: { id: string; title: string; url?: string }): FeedItemBody | undefined {
  const timeline = jingjiTimeline(item.url)
  const article = jingjiArticle(item.url)
  const selected = timeline ?? article
  if (!selected) return undefined
  const heading = visibleText(/<h1>([\s\S]*?)<\/h1>/i.exec(body)?.[1] ?? '')
  const block = /<div class="txtContent"([^>]*)>/i.exec(body)
  const articleId = block && /articleid="([1-9]\d{0,12})"/.exec(block[1] ?? '')?.[1]
  const price = block && /price="([^"]*)"/.exec(block[1] ?? '')?.[1]
  const canonical = httpsUrl(/<link rel="canonical" href="([^"]+)"/i.exec(body)?.[1], ['m.21jingji.com', 'www.21jingji.com'])
  if (heading !== item.title || price) return undefined
  if (timeline && articleId !== item.id) return undefined
  if (article && canonical?.pathname !== selected.pathname) return undefined
  const text = visibleText(innerHtml(body, /<div class="txtContent"[^>]*>/g) ?? '')
  return text ? { text, format: 'text' } : undefined
}

function parseSmzdmArticle(body: string, item: { id: string; title: string; url?: string }): FeedItemBody | undefined {
  const expected = httpsUrl(item.url, ['post.smzdm.com'])
  const hash = expected && /^\/(?:talk\/)?p\/([a-z0-9]{8})\/$/.exec(expected.pathname)?.[1]
  const declared = httpsUrl(/<meta property="og:url" content="([^"]+)"/i.exec(body)?.[1], ['post.smzdm.com'])
  const article = innerHtml(body, /<article id="articleId"[^>]*>/g)
  const heading = article ? visibleText(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(article)?.[1] ?? '') : ''
  if (!hash || hash !== item.id || declared?.pathname !== expected.pathname || heading !== item.title) return undefined
  const text = visibleText(article ?? '')
  return text ? { text, format: 'text' } : undefined
}

/** Fixed public endpoints verified for this batch. */
export const wave5E01Routes: readonly FeedRoute[] = [
  {
    sourceName: '虎嗅',
    flow: 'F4',
    url: HUXIU_HOT,
    userAgent: DEFAULT_USER_AGENT,
    parse: parseHuxiuHot,
    read: { origins: ['https://api-ms-article.huxiu.com'], maxRequests: 1, collect: readHuxiuHot },
  },
  {
    sourceName: '21世纪经济报道',
    flow: 'F5',
    url: JINGJI_FLASHES,
    userAgent: DEFAULT_USER_AGENT,
    parse: parseJingjiFlashes,
  },
  {
    sourceName: '什么值得买社区',
    flow: 'F4',
    url: SMZDM_DAY,
    userAgent: DEFAULT_USER_AGENT,
    parse: parseSmzdmDay,
    read: { origins: ['https://post.smzdm.com'], maxRequests: 1, collect: readSmzdmDay },
  },
  {
    sourceName: '百度百家号',
    flow: 'F4',
    url: BAIJIA_CONTENT_RANK,
    userAgent: DEFAULT_USER_AGENT,
    parse: parseBaijiaContentRank,
  },
]

/** Resource readers for batch e01. No additional resource endpoint returned items. */
export const wave5E01Inputs: readonly (readonly [string, FeedInputAdapter])[] = []

/** Provider search verified for this batch. */
export const wave5E01SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [
  {
    sourceName: '21世纪经济报道',
    flow: 'F5',
    userAgent: DEFAULT_USER_AGENT,
    accept: 'application/json',
    resolve(query: string): URL {
      const keywords = query.trim()
      if (!keywords || keywords.length > 40 || /[\u0000-\u001f\\/'"]/u.test(keywords)) {
        throw new Error('Invalid 21jingji search query')
      }
      const url = new URL(JINGJI_SEARCH)
      url.searchParams.set('keywords', keywords)
      url.searchParams.set('page', '1')
      return url
    },
    read: { maxRequests: 2, get: readJingjiSearch },
    parse: parseJingjiSearch,
  },
]

/** Item bodies verified for this batch. */
export const wave5E01DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [
  {
    sourceName: '虎嗅',
    accept: 'text/html',
    userAgent: DEFAULT_USER_AGENT,
    resolve: item => huxiuArticle(item),
    parse: parseHuxiuArticle,
  },
  {
    sourceName: '21世纪经济报道',
    accept: 'text/html',
    userAgent: DEFAULT_USER_AGENT,
    resolve: item => jingjiTimeline(item.url) ?? jingjiArticle(item.url),
    parse: parseJingjiArticle,
  },
  {
    sourceName: '什么值得买社区',
    accept: 'text/html',
    userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      const url = httpsUrl(item.url, ['post.smzdm.com'])
      const hash = url && /^\/(?:talk\/)?p\/([a-z0-9]{8})\/$/.exec(url.pathname)?.[1]
      return hash === item.id ? url : undefined
    },
    parse: parseSmzdmArticle,
  },
]
