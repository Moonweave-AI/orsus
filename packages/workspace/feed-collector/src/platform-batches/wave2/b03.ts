/** Public feeds for wave 2 group b03. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, serialize } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text as htmlText } from '../wave4/d11-html.ts'

const QQ_ID = /^\d{8}[A-Z][0-9A-Z]{4,16}$/
const QQ_GUEST = /^[A-Za-z0-9+/_-]{8,64}={0,2}$/
const CAIXIN_ARTICLE = /^https:\/\/[a-z0-9-]+\.caixin\.com\/\d{4}-\d{2}-\d{2}\/(\d+)\.html$/
const CSDN_USER = /^[A-Za-z0-9_]{1,40}$/
const CSDN_ORIGIN = 'https://blog.csdn.net'
const CSDN_HOT = `${CSDN_ORIGIN}/phoenix/web/blog/hot-rank?page=0&pageSize=25&type=`
const CTO_DAILY_RANK = 'https://blog.51cto.com/ranking/day'
const CTO_BLOG_ARTICLE = /^https:\/\/blog\.51cto\.com\/[a-z0-9_-]{1,80}\/([1-9]\d{0,13})$/i
const GUBA_CODE = /^[A-Za-z0-9]{2,12}$/
const OSCHINA_IDENT = /^[A-Za-z0-9_-]{1,80}$/
const GELONG_ARTICLE = /^https:\/\/www\.gelonghui\.com\/p\/(\d+)$/
const GELONG_LIVE = /^https:\/\/www\.gelonghui\.com\/live\/(\d+)$/
const QQ_RECOMMEND = JSON.stringify({
  base_req: { from: 'pc' }, forward: '2', qimei36: '0', device_id: '0', flush_num: 1,
  channel_id: 'news_news_recommend', item_count: 20, is_local_chlid: '0',
})
const TENCENT_CLOUD_ARTICLES = 'https://cloud.tencent.com/developer/api/home/article-list'
const TENCENT_CLOUD_LATEST = JSON.stringify({ classifyId: 0, page: 1, pagesize: 20, type: '' })
const TENCENT_CLOUD_AI = JSON.stringify({ classifyId: 2, page: 1, pagesize: 20, type: '' })

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown, min: number, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  if (!raw || raw.length < min || raw.length > max || !/^\d+$/.test(raw)) return undefined
  return raw
}

function stamp(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const time = value.trim()
    return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(time) ? time : undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : undefined
  if (ms === undefined) return undefined
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function qqUrl(id: string, value: unknown): string | undefined {
  const url = text(value)
  if (url === `https://new.qq.com/rain/a/${id}` || url === `https://view.inews.qq.com/a/${id}`) return url
  return undefined
}

function qqArticle(value: unknown): ParsedFeedItem[] {
  const item = record(value)
  const id = text(item?.id)
  const title = text(item?.title) ?? text(item?.longtitle)
  if (!item || (item.articletype !== '0' && item.articletype !== 0) || !id || !QQ_ID.test(id) || !title) return []
  const url = qqUrl(id, record(item.link_info)?.url ?? item.url)
  if (!url) return []
  const publishedAt = stamp(item.publish_time) ?? stamp(item.timestamp)
  return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
}

function parseQqRecommend(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.code !== undefined && payload.code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Tencent News recommendations')
  return payload.data.flatMap(qqArticle)
}

function parseQqHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const idlist = payload?.idlist
  const list = record(Array.isArray(idlist) ? idlist[0] : undefined)?.newslist
  if (payload?.ret !== 0 || !Array.isArray(list)) throw new Error('Invalid Tencent News hot list')
  return list.flatMap(qqArticle)
}

function parseQqAuthor(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.ret !== 0 || !Array.isArray(payload.newslist)) throw new Error('Invalid Tencent News author')
  return payload.newslist.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    if (!item) return []
    const title = text(item.longtitle) ?? text(item.title)
    return qqArticle({ ...item, title })
  })
}

function caixinItem(value: unknown, idValue: unknown, urlValue: unknown, timeValue: unknown): ParsedFeedItem[] {
  const item = record(value)
  const id = digits(idValue, 6, 12)
  const title = text(item?.title)
  const url = text(urlValue)
  const match = url ? CAIXIN_ARTICLE.exec(url) : undefined
  if (!item || !id || !title || !match || match[1] !== id) return []
  const publishedAt = stamp(timeValue)
  return [{ id, title, url: match[0], ...(publishedAt && { publishedAt }) }]
}

function parseCaixinHome(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.list
  if (payload?.code !== '0' || !Array.isArray(list)) throw new Error('Invalid Caixin homepage')
  return list.flatMap((value) => {
    const item = record(value)
    return caixinItem(item, item?.id, item?.web_url, item?.time)
  })
}

function parseCaixinLatest(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.articleList
  if (payload?.code !== 0 || !Array.isArray(list)) throw new Error('Invalid Caixin latest')
  return list.flatMap((value) => {
    const item = record(value)
    return caixinItem(item, item?.contentId, item?.url, item?.time)
  })
}

function parseCsdnHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.code !== 200 || !Array.isArray(payload.data)) throw new Error('Invalid CSDN hot rank')
  const seen = new Set<string>()
  const items = payload.data.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.productId, 4, 12)
    const user = text(item?.userName)
    const title = text(item?.articleTitle)
    if (!id || !user || !CSDN_USER.test(user) || !title) return []
    const url = `https://blog.csdn.net/${user}/article/details/${id}`
    if (item?.articleDetailUrl !== url || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url }]
  })
  if (!items.length) throw new Error('CSDN hot rank has no articles')
  return items
}

async function readCsdnHot(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(CSDN_HOT, {
    headers: { accept: 'application/json', referer: `${CSDN_ORIGIN}/rank/list`, 'user-agent': DEFAULT_USER_AGENT },
  })
  if (!response.ok) throw new Error(`CSDN hot rank returned HTTP ${response.status}`)
  return parseCsdnHot(await response.text())
}

function parseDatawhaleArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload?.data)?.rows
  if (payload?.code !== 0 || !Array.isArray(rows)) throw new Error('Invalid Datawhale articles')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id, 1, 10)
    const title = text(item?.title)
    if (!id || !title) return []
    const publishedAt = stamp(item?.createTime)
    return [{ id, title, url: `https://www.datawhale.cn/article/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseDatawhaleLessons(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload?.data)?.rows
  if (payload?.code !== 0 || !Array.isArray(rows)) throw new Error('Invalid Datawhale lessons')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const lesson = record(record(value)?.learn)
    const id = digits(lesson?.id, 1, 10)
    const title = text(lesson?.title)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.datawhale.cn/learn/summary/${id}` }]
  })
}

function parseDatawhaleActivities(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload?.data)?.rows
  if (payload?.code !== 0 || !Array.isArray(rows)) throw new Error('Invalid Datawhale activities')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id, 1, 10)
    const title = text(item?.name)
    if (!id || !title) return []
    const publishedAt = stamp(item?.beginAt)
    return [{ id, title, url: `https://www.datawhale.cn/activity/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseOschina(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.code !== 1 || !Array.isArray(payload.result)) throw new Error('Invalid OSChina community')
  return payload.result.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.obj_id, 1, 12)
    const title = text(item?.obj_title)
    if (!item || !id || !title || (item.obj_type !== 4 && item.obj_type !== 3)) return []
    const ident = text(item.ident)
    const userId = digits(record(item.userVo)?.id, 1, 12)
    const suffix = ident && OSCHINA_IDENT.test(ident) ? `/${ident}` : ''
    const url = item.obj_type === 4
      ? `https://www.oschina.net/news/${id}${suffix}`
      : userId ? `https://my.oschina.net/u/${userId}/blog/${id}` : undefined
    if (!url) return []
    const publishedAt = stamp(item.create_time)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseTencentCloud(body: string): readonly ParsedFeedItem[] {
  const list = record(JSON.parse(body))?.list
  if (!Array.isArray(list)) throw new Error('Invalid Tencent Cloud articles')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.articleId, 1, 12)
    const title = text(item?.title)
    if (!id || !title) return []
    const publishedAt = stamp(item?.createTime)
    return [{ id, title, url: `https://cloud.tencent.com/developer/article/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGelonghuiArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.statusCode !== 200 || !Array.isArray(payload.result)) throw new Error('Invalid Gelonghui articles')
  return payload.result.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    if (entry?.type !== 'contents') return []
    const data = record(entry.data)
    const title = text(data?.title)
    const match = text(data?.link)?.match(GELONG_ARTICLE)
    const id = match?.[1]
    if (!id || !title || digits(id, 1, 12) !== id) return []
    const publishedAt = stamp(data?.timestamp)
    return [{ id, title, url: match[0], ...(publishedAt && { publishedAt }) }]
  })
}

function parseGelonghuiLive(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload?.statusCode !== 200 || !Array.isArray(payload.result)) throw new Error('Invalid Gelonghui flashes')
  return payload.result.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id, 1, 12)
    const title = text(item?.title)
    const match = text(item?.route)?.match(GELONG_LIVE)
    if (!id || !title || !match || match[1] !== id) return []
    const publishedAt = stamp(item?.createTimestamp)
    return [{ id, title, url: match[0], ...(publishedAt && { publishedAt }) }]
  })
}

function parseGubaPosts(body: string): readonly ParsedFeedItem[] {
  const list = record(JSON.parse(body))?.re
  if (!Array.isArray(list)) throw new Error('Invalid Eastmoney guba posts')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.post_id, 6, 12)
    const code = text(record(item?.post_guba)?.stockbar_code)
    const title = text(item?.post_title)
    if (!id || !code || !GUBA_CODE.test(code) || !title) return []
    const publishedAt = stamp(item?.post_publish_time)
    return [{ id, title, url: `https://guba.eastmoney.com/news,${code},${id}.html`, ...(publishedAt && { publishedAt }) }]
  })
}

function qqAuthor(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !QQ_GUEST.test(input)) return undefined
  const url = new URL('https://i.news.qq.com/getSubNewsMixedList')
  url.searchParams.set('guestSuid', input)
  url.searchParams.set('tabId', 'om_index')
  return url
}

function gubaBar(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !GUBA_CODE.test(input)) return undefined
  const url = new URL('https://gbapi.eastmoney.com/apparticlelist/api/Article/Articlelist')
  url.searchParams.set('code', input)
  url.searchParams.set('ps', '20')
  url.searchParams.set('p', '1')
  url.searchParams.set('sorttype', '0')
  url.searchParams.set('version', '8008000')
  url.searchParams.set('product', 'Guba')
  url.searchParams.set('plat', 'Web')
  return url
}

function route(sourceName: string, flow: FeedRoute['flow'], url: string, parse?: FeedRoute['parse'], postJson?: string): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, ...(postJson && { postJson }), ...(parse && { parse }) }
}

function parseCtoDailyRank(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const section = element(page, node => hasClass(node, 'contentbank') && classText(node, 'ranking-title') === '24小时阅读排行')
  const list = section && element(section, node => node.tagName === 'ul' && hasClass(node, 'ranking-list'))
  if (!list) throw new Error('51CTO daily reading rank is unavailable')
  const items: ParsedFeedItem[] = []
  const ids = new Set<string>()
  for (const row of elements(list)) {
    if (row.tagName !== 'li' || row.parentNode !== list || !hasClass(row, 'follow-item')) continue
    const heading = element(row, node => node.tagName === 'strong' && hasClass(node, 'tit'))
    const link = heading && element(heading, node => node.tagName === 'a')
    const url = link && attribute(link, 'href')
    const id = url && CTO_BLOG_ARTICLE.exec(url)?.[1]
    const title = link && htmlText(link)
    const rank = classText(row, 'ranking-num')
    const heat = classText(row, 'hotnum')
    if (!id || !title || ids.has(id) || rank !== String(items.length + 1) || !/^\d+$/.test(heat)) {
      throw new Error('Invalid 51CTO daily reading rank item')
    }
    ids.add(id)
    items.push({ id, title, url, summary: `#${rank} · 热度 ${heat}` })
  }
  if (!items.length) throw new Error('51CTO daily reading rank is empty')
  return items
}

/** Exact public 51CTO blog article text and markup. */
export const ctoBlogDetail: NativeFeedDetailRoute = {
  sourceName: '51CTO', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    return item.url && CTO_BLOG_ARTICLE.exec(item.url)?.[1] === item.id ? new URL(item.url) : undefined
  },
  parse(body, item) {
    const page = parse(body)
    const identity = element(page, node => node.tagName === 'script' && node.childNodes.some(child =>
      defaultTreeAdapter.isTextNode(child)
      && /^var router="blog\/index";\r?$/m.test(child.value)
      && /^var blog_id=([1-9]\d{0,13});\r?$/m.exec(child.value)?.[1] === item.id
      && /^var cururl="([^"]+)";\r?$/m.exec(child.value)?.[1] === item.url))
    const article = identity && element(page, node => node.tagName === 'article' && hasClass(node, 'detail-content-left'))
    const detail = article && element(article, node => hasClass(node, 'article-detail'))
    const content = detail && element(detail, node => hasClass(node, 'artical-content'))
    return content && htmlText(content) ? { text: serialize(content), format: 'html' } : undefined
  },
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '51CTO', flow: 'F4', url: CTO_DAILY_RANK, userAgent: DEFAULT_USER_AGENT, parse: parseCtoDailyRank },
  route('腾讯新闻', 'F1', 'https://i.news.qq.com/web_feed/getPCList', parseQqRecommend, QQ_RECOMMEND),
  route('腾讯新闻', 'F4', 'https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=20', parseQqHot),
  route('财新', 'F4', 'https://mapiv5.caixin.com/m/api/getWapIndexListByPage', parseCaixinHome),
  route('财新', 'F5', 'https://gateway.caixin.com/api/dataplatform/scroll/index', parseCaixinLatest),
  {
    ...route('CSDN博客', 'F4', CSDN_HOT, parseCsdnHot),
    read: { origins: [CSDN_ORIGIN], maxRequests: 1, collect: readCsdnHot },
  },
  route('Datawhale社区', 'F3', 'https://backend.datawhale.cn/api/activity/v2/queryActivityPage?page=1&size=20&sort=createTime,desc', parseDatawhaleActivities),
  route('Datawhale社区', 'F4', 'https://backend.datawhale.cn/api/learn/v2/queryHotLearnPage?page=1&size=20', parseDatawhaleLessons),
  route('Datawhale社区', 'F5', 'https://backend.datawhale.cn/api/article/v2/list?page=1&size=20&sort=stickyPrior,createTime,desc&onShelve=true', parseDatawhaleArticles),
  route('开源中国OSChina', 'F3', 'https://www.oschina.net/ApiHomeNew/homeListByCategoryTime?page=1&pageSize=20&type=0', parseOschina),
  route('腾讯云开发者社区', 'F3', TENCENT_CLOUD_ARTICLES, parseTencentCloud, TENCENT_CLOUD_AI),
  route('腾讯云开发者社区', 'F5', TENCENT_CLOUD_ARTICLES, parseTencentCloud, TENCENT_CLOUD_LATEST),
  route('格隆汇', 'F3', 'https://www.gelonghui.com/api/live-channels/all/lives/v4', parseGelonghuiLive),
  route('格隆汇', 'F5', 'https://www.gelonghui.com/api/channels/web_home_page/articles/v8', parseGelonghuiArticles),
  route('英为财情Investing.com', 'F4', 'https://cn.investing.com/rss/286.rss'),
  route('英为财情Investing.com', 'F5', 'https://cn.investing.com/rss/news.rss'),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['腾讯新闻', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://i.news.qq.com', parse: parseQqAuthor, resolve: qqAuthor,
  }],
  ['东方财富股吧', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://gbapi.eastmoney.com', parse: parseGubaPosts, resolve: gubaBar,
  }],
])
