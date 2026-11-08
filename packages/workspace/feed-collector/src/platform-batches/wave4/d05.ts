/** Public Chinese finance feeds and native search for wave 4 group d05. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseJisiluTopic } from '../wave3/c06.ts'
import { parseJiuyanDetail, parseJiuyanEditorDigests, parseJiuyanSearch, parseJiuyanTopic } from '../wave3/c07.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { wave4D05CommunityDetails } from './d05-communities.ts'

const GELONG_ORIGIN = 'https://www.gelonghui.com'
const JISILU_ORIGIN = 'https://www.jisilu.cn'
const JIUYAN_ORIGIN = 'https://www.jiuyangongshe.com'
const JIUYAN_EDITOR = new URL('/u/1', JIUYAN_ORIGIN)
const TENCENT_FINANCE = 'https://proxy.finance.qq.com'
const TENCENT_SECURITY_SEARCH = 'https://proxy.finance.qq.com/cgi/cgi-bin/smartbox/search'
const EASTMONEY_CALLBACK = 'jQuery351001_0'
const EASTMONEY_ARTICLE_HOSTS = new Set(['finance.eastmoney.com', 'stock.eastmoney.com', 'fund.eastmoney.com', 'bond.eastmoney.com'])
const CAIFUHAO_ORIGIN = 'https://caifuhao.eastmoney.com'
const CAIFUHAO_RECOMMEND = `${CAIFUHAO_ORIGIN}/v1/recommend?pagesize=10&condition=&isReload=true`
const EASTMONEY_PROFILE = 'https://i.eastmoney.com'
const EASTMONEY_TOPIC = 'https://gubatopic.eastmoney.com'
const GUBA_ORIGIN = 'https://guba.eastmoney.com'

function plain(markup: string): string {
  return markup.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos|#39);/g, (entity) => {
    switch (entity) {
      case '&amp;': return '&'
      case '&lt;': return '<'
      case '&gt;': return '>'
      case '&quot;': return '"'
      case '&apos;':
      case '&#39;': return "'"
      default: return entity
    }
  }).replace(/\s+/g, ' ').trim()
}

function parseHotColumns(body: string): readonly ParsedFeedItem[] {
  const section = /<section\b[^>]*\bid="hot-column"[^>]*>[\s\S]*?<ul\b[^>]*>([\s\S]*?)<\/ul>/.exec(body)?.[1]
  if (!section) throw new Error('Invalid Gelonghui hot columns')
  const items = new Map<string, ParsedFeedItem>()
  for (const card of section.matchAll(new RegExp(
    String.raw`<p\b[^>]*\bclass="user-nick"[^>]*>\s*<a\b[^>]*\bhref="\/user\/([1-9]\d{0,15})"[^>]*>([\s\S`
    + String.raw`]*?)<\/a>`,
    'g',
  ))) {
    const id = card[1]
    const title = plain(card[2] ?? '')
    if (id && title && !items.has(id)) items.set(id, { id, title, url: `${GELONG_ORIGIN}/user/${id}` })
  }
  if (items.size === 0) throw new Error('Invalid Gelonghui hot columns')
  return [...items.values()].slice(0, 30)
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function timestamp(stamp: unknown): string | undefined {
  return typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp >= 1_000_000_000 && stamp < 10_000_000_000
    ? new Date(stamp * 1000).toISOString() : undefined
}

function chinaSiteTime(value: unknown): string | undefined {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? Date.parse(`${value.replace(' ', 'T')}+08:00`) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

function parseSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.statusCode !== 200 || !Array.isArray(payload.result)) throw new Error('Invalid Gelonghui search')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of payload.result) {
    const article = record(row)
    const url = article?.link
    if (typeof url !== 'string') continue
    const id = /^https:\/\/www\.gelonghui\.com\/p\/([1-9]\d{0,15})$/.exec(url)?.[1]
    const title = typeof article?.title === 'string' ? plain(article.title) : ''
    if (!id || !title || items.has(id) || article?.isPay === true) continue
    const summary = typeof article?.summary === 'string' ? plain(article.summary) : ''
    const publishedAt = timestamp(article?.timestamp)
    items.set(id, { id, title, url, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  if (payload.result.length > 0 && items.size === 0) throw new Error('Invalid Gelonghui article search results')
  return [...items.values()].slice(0, 20)
}

function eastmoneyArticle(href: string): { url: URL; id: string } | undefined {
  if (!URL.canParse(href)) return undefined
  const url = new URL(href)
  if (url.username || url.password || url.port || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)
    || !EASTMONEY_ARTICLE_HOSTS.has(url.hostname)) return undefined
  const id = /^\/a\/([1-9]\d{15,23})\.html$/.exec(url.pathname)?.[1]
  if (!id) return undefined
  url.protocol = 'https:'
  return { url, id }
}

function parseEastmoneySearch(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Eastmoney news search'
  const wrapped = body.trim()
  const prefix = `${EASTMONEY_CALLBACK}(`
  const suffix = wrapped.endsWith(');') ? ');' : ')'
  if (!wrapped.startsWith(prefix) || !wrapped.endsWith(suffix)) throw new Error(message)
  const payload = record(JSON.parse(wrapped.slice(prefix.length, -suffix.length)))
  const rows = record(payload?.result)?.cmsArticleWebOld
  if (payload?.code !== 0 || !Array.isArray(rows)) throw new Error(message)
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const article = typeof row?.url === 'string' ? eastmoneyArticle(row.url) : undefined
    const title = typeof row?.title === 'string' ? plain(row.title).slice(0, 512) : ''
    if (!article || !title || items.has(article.id)) continue
    const publishedAt = chinaSiteTime(row?.date)
    const summary = typeof row?.content === 'string' ? plain(row.content).slice(0, 512) : ''
    items.set(article.id, { id: article.id, title, url: article.url.href,
      ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
  }
  if (rows.length > 0 && items.size === 0) throw new Error(message)
  return [...items.values()].slice(0, 20)
}

function parseTencentSecuritySearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!Array.isArray(payload?.stock) || !Array.isArray(payload.fund)) throw new Error('Invalid Tencent security search')
  const stock: readonly unknown[] = payload.stock
  const fund: readonly unknown[] = payload.fund
  const items = new Map<string, ParsedFeedItem>()
  for (const candidate of [...stock.slice(0, 10), ...fund.slice(0, 10)]) {
    const row = record(candidate)
    const code = row?.code
    const title = typeof row?.name === 'string' ? plain(row.name).slice(0, 300) : ''
    if (typeof code !== 'string' || !/^[a-z]{2}[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(code) || !title || items.has(code)) continue
    items.set(code, { id: code, title, url: `https://gu.qq.com/${code}` })
    if (items.size >= 10) break
  }
  if ((payload.stock.length || payload.fund.length) && items.size === 0) throw new Error('Invalid Tencent security results')
  return [...items.values()]
}

function parseCaifuhaoRecommendations(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const entries = record(payload?.result)?.items
  if (payload?.re !== true || !Array.isArray(entries)) throw new Error('Invalid Caifuhao recommendation feed')
  const results = new Map<string, ParsedFeedItem>()
  for (const entry of entries.slice(0, 10)) {
    const row = record(entry)
    const article = record(row?.itemData)
    const id = article?.code
    const title = typeof article?.title === 'string' ? plain(article.title).slice(0, 512) : ''
    const stamp = article?.createTime
    if (!article || row?.infoType !== 2404 || typeof id !== 'string' || !/^\d{23}$/.test(id) || row.infoCode !== `CF${id}` || article.infoCode !== row.infoCode
      || !Array.isArray(article.showElements) || article.showElements[0] !== '全局推荐' || !title || results.has(id)) continue
    const time = (typeof stamp === 'number' || typeof stamp === 'string') && /^\d{13}$/.test(String(stamp)) ? Number(stamp) : NaN
    results.set(id, { id, title, url: `${CAIFUHAO_ORIGIN}/news/${id}`, ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }) })
  }
  if (entries.length && !results.size) throw new Error('No recognized Caifuhao recommendation entries')
  return [...results.values()]
}

async function collectJiuyanEditorial(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const digests = parseJiuyanEditorDigests(await readTopic(JIUYAN_EDITOR, fetcher))
  const latest = digests[0]
  if (!latest?.url) throw new Error('Missing latest Jiuyan editorial digest')
  const detail = parseJiuyanDetail(await readTopic(new URL(latest.url), fetcher), latest.id)
  if (!detail || detail.format !== 'html') throw new Error('Jiuyan editorial digest unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const match of detail.text.matchAll(new RegExp(
    String.raw`<a\b[^>]*?\shref="(?:https:\/\/www\.jiuyangongshe\.com)?\/a\/([A-Za-z0-9]{6,40})"[^>]*>([`
    + String.raw`\s\S]*?)<\/a>`,
    'g',
  ))) {
    const id = match[1]
    const title = plain(match[2] ?? '').slice(0, 512)
    if (id && title && !items.has(id) && id !== latest.id) items.set(id, { id, title, url: `${JIUYAN_ORIGIN}/a/${id}` })
    if (items.size >= 30) break
  }
  if (items.size === 0) throw new Error('Missing Jiuyan editorial article links')
  return [latest, ...items.values()]
}

/** Fixed platform-hosted flows in the Chinese finance group. */
export const wave4D05Routes: readonly FeedRoute[] = [
  { sourceName: '格隆汇', flow: 'F4', url: `${GELONG_ORIGIN}/column/`, userAgent: DEFAULT_USER_AGENT, parse: parseHotColumns },
  { sourceName: '韭研公社', flow: 'F1', url: JIUYAN_EDITOR.href, read: { origins: [JIUYAN_ORIGIN], maxRequests: 2, collect: collectJiuyanEditorial } },
  { sourceName: '东方财富', flow: 'F1', url: CAIFUHAO_RECOMMEND, userAgent: DEFAULT_USER_AGENT, parse: parseCaifuhaoRecommendations },
]

/** Finance publisher keyword search, separate from the scheduled collection flows. */
export const wave4D05NativeSearch: readonly NativeFeedSearchRoute[] = [
  {
    sourceName: '格隆汇', flow: 'F5', parse: parseSearch,
    resolve(input) {
      const query = input.trim()
      if (!query || query.length > 128 || /[\u0000-\u001f\u007f]/.test(query)) throw new Error('Invalid Gelonghui query')
      const url = new URL('/api/post/search/v4', GELONG_ORIGIN)
      url.search = new URLSearchParams({ keyword: query, isVipArticle: 'false', count: '20', page: '1', searchArea: 'all' }).toString()
      return url
    },
  },
  {
    sourceName: '韭研公社', flow: 'F3', userAgent: DEFAULT_USER_AGENT, parse: parseJiuyanSearch,
    resolve(input) {
      const query = input.trim()
      if (!query || query.length > 128 || /[\u0000-\u001f\u007f]/.test(query)) throw new Error('Invalid Jiuyan query')
      const url = new URL('/search/new', JIUYAN_ORIGIN)
      url.searchParams.set('k', query)
      return url
    },
  },
  {
    sourceName: '东方财富', flow: 'F5', userAgent: DEFAULT_USER_AGENT, parse: parseEastmoneySearch,
    resolve(input) {
      const keyword = input.trim()
      if (!keyword || keyword.length > 128 || /[\u0000-\u001f\u007f]/.test(keyword)) throw new Error('Invalid Eastmoney query')
      const url = new URL('https://search-api-web.eastmoney.com/search/jsonp')
      const param = JSON.stringify({
        uid: '', keyword, type: ['cmsArticleWebOld'], client: 'web', clientType: 'web', clientVersion: 'curr',
        params: { cmsArticleWebOld: { searchScope: 'default', sort: 'default', pageIndex: 1, pageSize: 20, preTag: '<em>', postTag: '</em>' } },
      })
      url.search = new URLSearchParams({ cb: EASTMONEY_CALLBACK, param }).toString()
      return url
    },
  },
  {
    sourceName: '腾讯自选股', flow: 'F2', userAgent: DEFAULT_USER_AGENT, parse: parseTencentSecuritySearch,
    resolve(input) {
      const query = input.trim()
      if (!query || query.length > 80 || /[\u0000-\u001f\u007f]/u.test(query)) throw new Error('Invalid Tencent security query')
      const url = new URL(TENCENT_SECURITY_SEARCH)
      url.search = new URLSearchParams({ stockFlag: '1', fundFlag: '1', app: 'official_website', query, t: 'all', format: 'json' }).toString()
      return url
    },
  },
]

function selectedTopic(input: string, origin: string, prefix: string, pattern: RegExp): string | undefined {
  const candidate = input.trim()
  if (pattern.test(candidate)) return candidate
  if (!URL.canParse(candidate) || /%(?![a-f0-9]{2})/i.test(candidate)) return undefined
  const url = new URL(candidate)
  if (url.origin !== origin || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(prefix)) return undefined
  try {
    const topic = decodeURIComponent(url.pathname.slice(prefix.length).replace(/\/$/, ''))
    return pattern.test(topic) ? topic : undefined
  } catch (error) {
    if (error instanceof URIError) return undefined
    throw error
  }
}

async function readTopic(url: URL, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Finance topic returned HTTP ${response.status}`)
  return response.text()
}

function tencentIssuer(input: string): URL | undefined {
  const symbol = selectedTopic(input, 'https://gu.qq.com', '/', /^(?:(?:sh|sz|bj)\d{6}|hk\d{5})$/)
  if (!symbol) return undefined
  const url = new URL('/ifzqgtimg/appstock/news/info/search', TENCENT_FINANCE)
  url.search = new URLSearchParams({ symbol, page: '1', n: '20', type: '0' }).toString()
  return url
}

async function readTencentIssuer(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const symbol = url.searchParams.get('symbol')
  if (!symbol) throw new Error('Missing Tencent issuer')
  const payload = record(JSON.parse(await readTopic(url, fetcher)))
  const data = record(payload?.data)
  if (payload?.code !== 0 || !Array.isArray(data?.data) || !Array.isArray(data.symbolsName)
    || !data.symbolsName.some(value => record(value)?.symbol === symbol)) throw new Error('Invalid Tencent issuer response')
  const results = new Map<string, ParsedFeedItem>()
  for (const value of data.data.slice(0, 20)) {
    const row = record(value)
    const id = row?.id
    const title = typeof row?.title === 'string' ? plain(row.title).slice(0, 512) : ''
    if (row?.symbol !== symbol || String(row.type) !== '0' || typeof id !== 'string' || !/^no[A-Za-z0-9-]{8,78}$/.test(id)
      || !title || results.has(id)) continue
    const publishedAt = chinaSiteTime(row.time)
    results.set(id, { id, title, url: `https://gu.qq.com/${symbol}/gp/notice/${id}`, ...(publishedAt && { publishedAt }) })
  }
  if (data.data.length && !results.size) throw new Error('No recognized Tencent issuer updates')
  return [...results.values()]
}

function eastmoneyTopic(input: string): URL | undefined {
  const value = input.trim()
  const pattern = /^[1-9]\d{0,9}$/
  if (pattern.test(value)) return new URL(`/topic_v3.html?htid=${value}`, EASTMONEY_TOPIC)
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  const id = url.searchParams.get('htid')
  if (url.origin !== EASTMONEY_TOPIC || url.username || url.password || url.hash || url.pathname !== '/topic_v3.html'
    || !id || !pattern.test(id) || url.searchParams.getAll('htid').length !== 1) return undefined
  return new URL(`/topic_v3.html?htid=${id}`, EASTMONEY_TOPIC)
}

async function readEastmoneyTopic(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const id = url.searchParams.get('htid')
  if (!id) throw new Error('Missing Eastmoney topic')
  async function read(path: 'TopicDetailsRead' | 'NewTopicPostListRead', params: string): Promise<unknown> {
    const endpoint = `newtopic/api/Topic/${path}`
    const request = new URL(`/interface/GetData.aspx?path=${endpoint}`, EASTMONEY_TOPIC)
    const response = await fetcher(request, {
      method: 'POST',
      headers: { 'user-agent': DEFAULT_USER_AGENT, referer: url.href },
      body: new URLSearchParams({ path: endpoint, env: '2', param: `plat=web&version=300&product=guba&htid=${id}${params}` }),
    })
    if (!response.ok) throw new Error(`Eastmoney topic returned HTTP ${response.status}`)
    const payload = record(await response.json())
    if (payload?.rc !== 1 || payload.error_code !== 0) throw new Error('Invalid Eastmoney topic response')
    return payload.re
  }
  const topic = record(await read('TopicDetailsRead', ''))
  if (String(topic?.htid) !== id) throw new Error('Unexpected Eastmoney topic')
  const rows = await read('NewTopicPostListRead', '&p=1&sort=1&type=0&ps=20')
  if (!Array.isArray(rows)) throw new Error('Invalid Eastmoney topic posts')
  const result = new Map<string, ParsedFeedItem>()
  for (const value of rows.slice(0, 20)) {
    const row = record(value)
    const post = row?.postid
    const board = row?.stockcode
    const title = typeof row?.title === 'string' ? plain(row.title).slice(0, 512) : ''
    if (typeof post !== 'string' || !/^[1-9]\d{0,19}$/.test(post) || typeof board !== 'string' || !/^[a-zA-Z0-9_-]{1,24}$/.test(board)
      || !title || row?.PostState !== 0 || result.has(post)) continue
    const publishedAt = chinaSiteTime(row.create_time)
    result.set(post, { id: post, title, url: `${GUBA_ORIGIN}/news,${board},${post}.html`, ...(publishedAt && { publishedAt }) })
  }
  if (rows.length && !result.size) throw new Error('No recognized Eastmoney topic posts')
  return [...result.values()]
}

function eastmoneyAuthor(input: string): URL | undefined {
  const uid = selectedTopic(input, EASTMONEY_PROFILE, '/', /^[1-9]\d{0,23}$/)
  if (!uid) return undefined
  const url = new URL('/api/guba/userdynamiclistv2', EASTMONEY_PROFILE)
  url.search = new URLSearchParams({ uid, pagenum: '1', pagesize: '10', type: '0' }).toString()
  return url
}

function readEastmoneyAuthor(kind: 'article' | 'post'): NonNullable<FeedInputAdapter['readFixed']> {
  return async (url, fetcher) => {
    const author = url.searchParams.get('uid')
    if (!author) throw new Error('Missing Eastmoney author')
    const payload = record(JSON.parse(await readTopic(url, fetcher)))
    if (payload?.re !== true || !Array.isArray(payload.result)) throw new Error('Invalid Eastmoney author updates')
    const result = new Map<string, ParsedFeedItem>()
    const rows = payload.result.slice(0, 10).map(record).filter(row => row && record(row.post_user)?.user_id === author)
    if (payload.result.length && !rows.length) throw new Error('Unexpected Eastmoney author')
    for (const row of rows) {
      if (!row || row.post_state !== 0 || row.post_status !== 0 || row.post_checkState !== 0) continue
      const title = typeof row.post_title === 'string' ? plain(row.post_title).slice(0, 512) : ''
      if (!title) continue
      const publishedAt = chinaSiteTime(row.post_publish_time)
      if (kind === 'article' && row.post_type === 20) {
        const id = record(row.extend)?.ArtCode
        if (typeof id !== 'string' || !/^\d{23}$/.test(id) || row.post_source_id !== id || result.has(id)) continue
        result.set(id, { id, title, url: `${CAIFUHAO_ORIGIN}/news/${id}`, ...(publishedAt && { publishedAt }) })
      }
      if (kind === 'post' && row.post_type === 0) {
        const id = Number.isSafeInteger(row.post_id) ? String(row.post_id) : row.post_id
        const board = record(row.post_guba)?.stockbar_code
        if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || typeof board !== 'string' || !/^[a-zA-Z0-9_-]{1,24}$/.test(board) || result.has(id)) continue
        result.set(id, { id, title, url: `${GUBA_ORIGIN}/news,${board},${id}.html`, ...(publishedAt && { publishedAt }) })
      }
    }
    return [...result.values()]
  }
}

function parseGelongAuthor(body: string, author: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.statusCode !== 200 || !Array.isArray(payload.result)) throw new Error('Invalid Gelonghui author response')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of payload.result) {
    const article = record(value)
    if (article?.type !== 2 || String(record(article.user)?.id) !== author || record(article.statistic)?.isPay !== false) continue
    const link = article.route
    const id = String(article.id)
    const title = typeof article.title === 'string' ? plain(article.title) : ''
    if (!/^[1-9]\d{0,15}$/.test(id) || link !== `${GELONG_ORIGIN}/p/${id}` || !title || items.has(id)) continue
    const summary = typeof article.content === 'string' ? plain(article.content).slice(0, 512) : ''
    const publishedAt = timestamp(article.createTimestamp)
    items.set(id, { id, title, url: link, ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
  }
  if (payload.result.length > 0 && items.size === 0) throw new Error('Invalid Gelonghui author articles')
  return [...items.values()].slice(0, 20)
}

async function readGelongTheme(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const theme = /^\/api\/theme\/([1-9]\d{0,15})\/discussion\/list$/.exec(url.pathname)?.[1]
  if (!theme) throw new Error('Missing Gelonghui theme')
  const payload = record(JSON.parse(await readTopic(url, fetcher)))
  const rows = record(payload?.result)?.list
  if (payload?.statusCode !== 200 || !Array.isArray(rows)) throw new Error('Invalid Gelonghui theme response')
  const result = new Map<string, ParsedFeedItem>()
  for (const value of rows.slice(0, 20)) {
    const row = record(value)
    if (row?.type !== 1 || String(record(row.themeInfo)?.id) !== theme || row.reviewStatus !== 'approved' || row.status !== 1
      || record(row.statistic)?.isPay === true) continue
    const id = String(row.id)
    if (!/^[1-9]\d{0,15}$/.test(id) || result.has(id)) continue
    const path = `/community/post/${id}`
    if (row.route !== GELONG_ORIGIN + path && row.route !== 'https://m.gelonghui.com' + path) continue
    const title = (typeof row.title === 'string' && plain(row.title).slice(0, 512))
      || (typeof row.content === 'string' && plain(row.content).slice(0, 160))
    if (!title) continue
    const publishedAt = timestamp(row.createTimestamp)
    result.set(id, { id, title, url: GELONG_ORIGIN + path, ...(publishedAt && { publishedAt }) })
  }
  if (rows.length && !result.size) throw new Error('No recognized Gelonghui theme posts')
  return [...result.values()]
}

/** Selected native finance topics and authors. */
export const wave4D05Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['东方财富', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: EASTMONEY_PROFILE,
    resolve(input, flow) { return flow === 'F5' ? eastmoneyAuthor(input) : undefined },
    readFixed: readEastmoneyAuthor('article'),
  }],
  ['东方财富股吧', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: EASTMONEY_PROFILE,
    resolve(input, flow) { return flow === 'F5' ? eastmoneyAuthor(input) : undefined },
    readFixed: readEastmoneyAuthor('post'),
  }],
  ['腾讯自选股', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: TENCENT_FINANCE,
    resolve(input, flow) { return flow === 'F5' ? tencentIssuer(input) : undefined },
    readFixed: readTencentIssuer,
  }],
  ['格隆汇', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: GELONG_ORIGIN,
    resolve(input, flow) {
      const userId = flow === 'F5' ? selectedTopic(input, GELONG_ORIGIN, '/user/', /^[1-9]\d{0,15}$/) : undefined
      if (!userId) return undefined
      const url = new URL('/api/community/dynamic/my-dynamics/v2', GELONG_ORIGIN)
      url.search = new URLSearchParams({ article: 'true', userId, count: '20' }).toString()
      return url
    },
    async readFixed(url, fetcher) {
      const author = url.searchParams.get('userId')
      if (!author) throw new Error('Missing Gelonghui author')
      const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json' } })
      if (!response.ok) throw new Error(`Gelonghui author returned HTTP ${response.status}`)
      return parseGelongAuthor(await response.text(), author)
    },
  }],
  ['集思录', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: JISILU_ORIGIN,
    resolve(input, flow) {
      const topic = flow === 'F3' ? selectedTopic(input, JISILU_ORIGIN, '/topic/', /^[\p{L}\p{N}_ -]{1,64}$/u) : undefined
      return topic ? new URL(`/topic/${encodeURIComponent(topic)}`, JISILU_ORIGIN) : undefined
    },
    async readFixed(url, fetcher) { return parseJisiluTopic(await readTopic(url, fetcher)) },
  }],
  ['韭研公社', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: JIUYAN_ORIGIN,
    resolve(input, flow) {
      const topic = flow === 'F3' ? selectedTopic(input, JIUYAN_ORIGIN, '/study_hot/0_', /^[1-9]\d{0,9}$/) : undefined
      return topic ? new URL(`/study_hot/0_${topic}`, JIUYAN_ORIGIN) : undefined
    },
    async readFixed(url, fetcher) { return parseJiuyanTopic(await readTopic(url, fetcher), url.pathname.slice('/study_hot/0_'.length)) },
  }],
])

/** Community topics with dedicated selectors and provider endpoints. */
export const wave4D05TopicInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['东方财富', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: EASTMONEY_TOPIC, maxRequests: 2,
    resolve(input, flow) { return flow === 'F3' ? eastmoneyTopic(input) : undefined },
    readFixed: readEastmoneyTopic,
  }],
  ['格隆汇', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: GELONG_ORIGIN,
    resolve(input, flow) {
      const theme = flow === 'F3' ? selectedTopic(input, GELONG_ORIGIN, '/theme/', /^[1-9]\d{0,15}$/) : undefined
      if (!theme) return undefined
      return new URL(`/api/theme/${theme}/discussion/list?page=1&pageSize=20`, GELONG_ORIGIN)
    },
    readFixed: readGelongTheme,
  }],
]

/** Public finance posts whose requested identifier and unlocked body can be validated. */
export const wave4D05NativeDetails: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: '格隆汇',
    resolve(item) {
      if (!/^[1-9]\d{0,15}$/.test(item.id) || item.url !== `${GELONG_ORIGIN}/p/${item.id}`) return undefined
      return new URL(item.url)
    },
    parse(body) {
      if (!/<h1\b[^>]*\bclass="article-title"/.test(body) || /<[^>]*\bclass="[^"]*\b(?:memberTip|lock-btn)\b/.test(body)) return undefined
      const article = /<article\b[^>]*\bclass="article-with-html"[^>]*>([\s\S]*?)<\/article>/.exec(body)?.[1]?.trim()
      return article && plain(article) ? { text: article, format: 'html' } : undefined
    },
  },
  {
    sourceName: '韭研公社', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      if (!/^[A-Za-z0-9]{6,40}$/.test(item.id) || item.url !== `${JIUYAN_ORIGIN}/a/${item.id}`) return undefined
      return new URL(item.url)
    },
    parse(body, item) { return parseJiuyanDetail(body, item.id) },
  },
  {
    sourceName: '集思录', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      if (!item.url || !URL.canParse(item.url)) return undefined
      const url = new URL(item.url)
      if (url.origin !== JISILU_ORIGIN || url.username || url.password || url.search || url.hash
        || !/^\/question\/[1-9]\d{0,15}$/.test(url.pathname)) return undefined
      return url
    },
    parse(body, item) {
      const question = /\bQUESTION_ID\s*=\s*([1-9]\d{0,15})\s*;/.exec(body)?.[1]
      if (!question || item.url !== `${JISILU_ORIGIN}/question/${question}`) return undefined
      const post = new RegExp(
        String.raw`<div\b[^>]*\bclass="aw-question-detail-txt markitup-box"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^`
    + String.raw`>]*\bclass="aw-question-detail-meta"`,
        '',
      ).exec(body)?.[1]?.trim()
      return post && plain(post) ? { text: post, format: 'html' } : undefined
    },
  },
  {
    sourceName: '东方财富', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      if (!item.url) return undefined
      const article = eastmoneyArticle(item.url)
      if (article?.id === item.id) return article.url
      return /^[1-9]\d{22}$/.test(item.id) && item.url === `${CAIFUHAO_ORIGIN}/news/${item.id}` ? new URL(item.url) : undefined
    },
    parse(body, item) {
      if (!item.url) return undefined
      const article = eastmoneyArticle(item.url)
      if (article?.id === item.id) {
        if (/\b_NewsId\s*=\s*['"]([1-9]\d{15,23})['"]\s*;/.exec(body)?.[1] !== item.id) return undefined
        const content = /<div\b[^>]*\bid="ContentBody"[^>]*>([\s\S]*?)<div\b[^>]*\bid="ad_context3"/.exec(body)?.[1]?.trim()
        return content && plain(content) ? { text: content, format: 'html' } : undefined
      }
      if (item.url !== `${CAIFUHAO_ORIGIN}/news/${item.id}`
        || /"ArtCode"\s*:\s*"([1-9]\d{22})"/.exec(body)?.[1] !== item.id
        || !/"TipState"\s*:\s*0\b/.test(body)) return undefined
      const content = /<div\b[^>]*\bclass="article-body"[^>]*>([\s\S]*?)<!-- 额外图片 -->/.exec(body)?.[1]?.trim()
      return content && plain(content) ? { text: content, format: 'html' } : undefined
    },
  },
  ...wave4D05CommunityDetails,
]
