/** Public feeds for wave 2 group b06. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const ELEDUCK_ID = /^[A-Za-z0-9]{6,8}$/
const JIANSHU_SLUG = /^[A-Za-z0-9]{6,12}$/
const NOTE_SLUG = /^[0-9a-f]{12}$/
const YUQUE_ID = /^[1-9][0-9]{0,11}$/
const YUQUE_SLUG = /^[A-Za-z0-9_-]{1,80}$/
const HUAWEI_TAG = /^[A-Za-z0-9\u4e00-\u9fff._+-]{1,24}$/
const PPH_ID = /^[1-9][0-9]{0,11}$/
const IFENG_URL = /^https:\/\/(?:[a-z0-9-]+\.)?ifeng\.com\/.+/
const GUANCHA_PATH = /^\/[A-Za-z0-9][A-Za-z0-9/_-]{0,160}\.shtml$/
const DOUBAN_PATH = /^\/(?:column|ebook)\/[1-9][0-9]{0,11}\/?$/
const PAPER_CHANNEL = 'https://api.thepaper.cn/contentapi/nodeCont/getByChannelId'
const PAPER_USER = 'https://api.thepaper.cn/contentapi/cont/pph/user'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function jsonp(body: string, message: string): unknown {
  const text = body.trim()
  const start = text.indexOf('(')
  const end = text.lastIndexOf(')')
  if (!/^[A-Za-z_][A-Za-z0-9_]*\(/.test(text) || end <= start) throw new Error(message)
  return readJson(text.slice(start + 1, end), message)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)) return value
  return undefined
}

function stamp(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const date = new Date(value > 1e12 ? value : value * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function parseEleduck(body: string): readonly ParsedFeedItem[] {
  const posts = record(readJson(body, 'Invalid Eleduck posts'))?.posts
  if (!Array.isArray(posts)) throw new Error('Invalid Eleduck posts')
  return posts.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = text(post?.id)
    const title = text(post?.title)
    const publishedAt = text(post?.published_at)
    if (!id || !ELEDUCK_ID.test(id) || !title) return []
    return [{ id, title, url: `https://eleduck.com/posts/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseJianshu(body: string): readonly ParsedFeedItem[] {
  const notes: unknown = readJson(body, 'Invalid Jianshu notes')
  if (!Array.isArray(notes)) throw new Error('Invalid Jianshu notes')
  return notes.flatMap((value): ParsedFeedItem[] => {
    const note = record(record(record(value)?.object)?.data)
    const id = digits(note?.id)
    const slug = text(note?.slug)
    const title = text(note?.title)
    if (!id || !slug || !NOTE_SLUG.test(slug) || !title) return []
    const publishedAt = text(note?.first_shared_at)
    const summary = text(note?.public_abbr)
    return [{ id, title, url: `https://www.jianshu.com/p/${slug}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseYuque(body: string): readonly ParsedFeedItem[] {
  const rows = record(readJson(body, 'Invalid Yuque feed'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid Yuque feed')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const slug = text(item?.slug)
    const title = text(item?.name) ?? text(item?.title)
    if (!item || item.public !== 1 || !id || !slug || !YUQUE_SLUG.test(slug) || !title) return []
    if (item.type === 'Book') {
      const login = text(record(item.user)?.login)
      if (!login || !YUQUE_SLUG.test(login)) return []
      const publishedAt = text(item.content_updated_at)
      return [{ id, title, url: `https://www.yuque.com/${login}/${slug}`, ...(publishedAt && { publishedAt }) }]
    }
    if (item.type === 'Doc') {
      const publishedAt = text(item.published_at)
      return [{ id, title, url: `https://www.yuque.com/go/doc/${id}`, ...(publishedAt && { publishedAt }) }]
    }
    return []
  })
}

function parseIfeng(body: string): readonly ParsedFeedItem[] {
  const rows = record(jsonp(body, 'Invalid Ifeng list'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid Ifeng list')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = text(item?.id)
    const title = text(item?.title)
    const url = text(item?.url)
    if (!id || !/^[A-Za-z0-9_-]{4,40}$/.test(id) || !title || !url || !IFENG_URL.test(url)) return []
    const publishedAt = text(item?.newsTime)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseCctv(body: string): readonly ParsedFeedItem[] {
  const list = record(record(jsonp(body, 'Invalid CCTV news'))?.data)?.list
  if (!Array.isArray(list)) throw new Error('Invalid CCTV news')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = text(item?.id)
    const title = text(item?.title)
    const url = text(item?.url)
    if (!id || !/^ART[A-Za-z0-9]+$/.test(id) || !title || !url
      || !/^https:\/\/news\.cctv\.com\/\d{4}\/\d{2}\/\d{2}\/ART[A-Za-z0-9]+\.shtml$/.test(url)) return []
    const publishedAt = text(item?.focus_date)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseSohu(body: string): readonly ParsedFeedItem[] {
  const rows: unknown = readJson(body, 'Invalid Sohu news')
  if (!Array.isArray(rows)) throw new Error('Invalid Sohu news')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const authorId = digits(item?.authorId)
    const title = text(item?.title)
    if (!id || !authorId || !title) return []
    const publishedAt = text(item?.publicTime)
    return [{ id, title, url: `https://www.sohu.com/a/${id}_${authorId}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGuancha(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Guancha news'))
  if (!payload || payload.code !== 0 || !Array.isArray(payload.items)) throw new Error('Invalid Guancha news')
  return payload.items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const title = text(item?.title)
    const path = text(item?.httpUrl)
    if (!id || !title || !path || !GUANCHA_PATH.test(path)) return []
    return [{ id, title, url: `https://www.guancha.cn${path}` }]
  })
}

function parseHuaweiHot(body: string): readonly ParsedFeedItem[] {
  const rows: unknown = readJson(body, 'Invalid Huawei hot blogs')
  if (!Array.isArray(rows)) throw new Error('Invalid Huawei hot blogs')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.url_id)
    const title = text(item?.title)
    if (!id || !title) return []
    return [{ id, title, url: `https://bbs.huaweicloud.com/blogs/${id}` }]
  })
}

function parseHuaweiBlogs(body: string): readonly ParsedFeedItem[] {
  const rows = record(readJson(body, 'Invalid Huawei blogs'))?.blog_list
  if (!Array.isArray(rows)) throw new Error('Invalid Huawei blogs')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.url_id)
    const title = text(item?.title)
    if (!id || !title) return []
    const publishedAt = stamp(item?.created_at)
    return [{ id, title, url: `https://bbs.huaweicloud.com/blogs/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseDoubanChart(body: string): readonly ParsedFeedItem[] {
  const list = record(readJson(body, 'Invalid Douban Read chart'))?.list
  if (!Array.isArray(list)) throw new Error('Invalid Douban Read chart')
  return list.flatMap((value): ParsedFeedItem[] => {
    const works = record(record(value)?.works)
    const id = digits(works?.id)
    const title = text(works?.title)
    const path = text(works?.url)
    if (!id || !title || !path || !DOUBAN_PATH.test(path)) return []
    return [{ id, title, url: `https://read.douban.com${path.replace(/\/$/, '')}/` }]
  })
}

function parseThePaper(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid The Paper list'))
  const data = record(payload?.data)
  if (!payload || payload.code !== 200 || !data || !Array.isArray(data.list)) throw new Error('Invalid The Paper list')
  return data.list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.contId)
    const title = text(item?.name)
    if (!id || !title) return []
    const publishedAt = stamp(item?.pubTimeLong)
    return [{ id, title, url: `https://www.thepaper.cn/newsDetail_forward_${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function jianshu(input: string, flow: FeedFlow): URL | undefined {
  if (!JIANSHU_SLUG.test(input)) return undefined
  if (flow === 'F3') return new URL(`https://www.jianshu.com/asimov/collections/slug/${input}/public_notes?page=1&count=20&order_by=added_at`)
  if (flow === 'F5') return new URL(`https://www.jianshu.com/asimov/users/slug/${input}/public_notes?page=1&count=20&order_by=shared_at`)
  return undefined
}

function yuque(input: string, flow: FeedFlow): URL | undefined {
  if (!YUQUE_ID.test(input)) return undefined
  if (flow === 'F2') return new URL(`https://www.yuque.com/api/groups/${input}/books?limit=20&offset=0`)
  if (flow === 'F5') return new URL(`https://www.yuque.com/api/docs?book_id=${input}&limit=20`)
  return undefined
}

function huaweiTag(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !HUAWEI_TAG.test(input)) return undefined
  const url = new URL('https://devdata.huaweicloud.com/rest/developer/fwdo/rest/developer/servlet/hdblogservice/v1/blog/get-blogs-by-param')
  url.searchParams.set('page_no', '1')
  url.searchParams.set('page_size', '20')
  url.searchParams.set('home_query_type', '1')
  url.searchParams.set('tag_names', input)
  return url
}

async function readPaike(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const pphId = url.searchParams.get('pphId')
  if (url.pathname !== '/contentapi/cont/pph/user' || !pphId || !PPH_ID.test(pphId)) throw new Error('Invalid Paike user')
  const response = await fetcher(PAPER_USER, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': userAgent },
    body: JSON.stringify({ pageSize: 20, pageNum: 1, contType: 0, excludeContIds: [], pphId, startTime: 0 }),
  })
  if (!response.ok) throw new Error(`Paike posts returned HTTP ${response.status}`)
  return parseThePaper(await response.text())
}

const ELEDUCK_REMOTE = 'https://svc.eleduck.com/api/v1/posts?category=33&sort=-published_at&page=1'
const ELEDUCK_HOT = 'https://svc.eleduck.com/api/v1/posts?sort=hot&page=1'
const IFENG_HOT = 'https://shankapi.ifeng.com/api/tech/hotEvents/callback'
const IFENG_NEWS = 'https://shankapi.ifeng.com/season/tech/selectedPoolData/20002/20/getSelectedPoolDataCb20002'
const CCTV_NEWS = 'https://news.cctv.com/2019/07/gaiban/cmsdatainterface/page/news_1.jsonp'
const HUAWEI_HOT = 'https://devdata.huaweicloud.com/rest/developer/fwdo/rest/developer/servlet/hdblogservice/v1/blog/get-hot-blogs?limit=20&time_period=7'
const HUAWEI_LATEST = 'https://devdata.huaweicloud.com/rest/developer/fwdo/rest/developer/servlet/hdblogservice/v1/blog/get-blogs-by-param?page_no=1&page_size=20&home_query_type=1&isRecommend=false'
const DOUBAN_NEW = 'https://read.douban.com/j/index/charts/?type=newbie_column&index=featured&limit=15&verbose=1'
const DOUBAN_SELL = 'https://read.douban.com/j/index/charts/?type=bestseller_column&index=featured&period=w&limit=15&verbose=1'
const DOUBAN_SERIAL = 'https://read.douban.com/j/index/charts/?type=unfinished_column&index=featured&limit=15&verbose=1'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '电鸭社区', flow: 'F3', url: ELEDUCK_REMOTE, userAgent, parse: parseEleduck },
  { sourceName: '电鸭社区', flow: 'F4', url: ELEDUCK_HOT, userAgent, parse: parseEleduck },
  { sourceName: '简书', flow: 'F4', url: 'https://www.jianshu.com/asimov/trending/now?count=20&page=1', userAgent, parse: parseJianshu },
  { sourceName: '凤凰科技', flow: 'F4', url: IFENG_HOT, userAgent, parse: parseIfeng },
  { sourceName: '凤凰科技', flow: 'F5', url: IFENG_NEWS, userAgent, parse: parseIfeng },
  { sourceName: '央视新闻', flow: 'F4', url: CCTV_NEWS, userAgent, parse: parseCctv },
  { sourceName: '央视新闻', flow: 'F5', url: CCTV_NEWS, userAgent, parse: parseCctv },
  { sourceName: '搜狐新闻', flow: 'F5', url: 'https://v2.sohu.com/public-api/feed?scene=CATEGORY&sceneId=1460&page=1&size=20', userAgent, parse: parseSohu },
  { sourceName: '观察者网', flow: 'F4', url: 'https://www.guancha.cn/api/redian.htm', userAgent, parse: parseGuancha },
  { sourceName: '观察者网', flow: 'F5', url: 'https://www.guancha.cn/api/gundong', userAgent, parse: parseGuancha },
  { sourceName: '华为云开发者联盟', flow: 'F4', url: HUAWEI_HOT, userAgent, parse: parseHuaweiHot },
  { sourceName: '华为云开发者联盟', flow: 'F5', url: HUAWEI_LATEST, userAgent, parse: parseHuaweiBlogs },
  { sourceName: '豆瓣阅读', flow: 'F1', url: DOUBAN_NEW, userAgent, parse: parseDoubanChart },
  { sourceName: '豆瓣阅读', flow: 'F4', url: DOUBAN_SELL, userAgent, parse: parseDoubanChart },
  { sourceName: '豆瓣阅读', flow: 'F5', url: DOUBAN_SERIAL, userAgent, parse: parseDoubanChart },
  { sourceName: '澎湃湃客', flow: 'F3', url: PAPER_CHANNEL, userAgent, postJson: JSON.stringify({ channelId: '36079', pageNum: 1, pageSize: 20 }), parse: parseThePaper },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['电鸭社区', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://svc.eleduck.com', parse: parseEleduck,
    resolve(input, flow) {
      if (flow !== 'F5' || !ELEDUCK_ID.test(input)) return undefined
      return new URL(`https://svc.eleduck.com/api/v1/users/${input}/posts?page=1`)
    },
  }],
  ['简书', {
    input: 'account', flows: ['F3', 'F5'], format: 'json', fixedOrigin: 'https://www.jianshu.com', parse: parseJianshu,
    resolve: jianshu,
  }],
  ['语雀公开知识库', {
    input: 'community', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://www.yuque.com', parse: parseYuque,
    resolve: yuque,
  }],
  ['华为云开发者联盟', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://devdata.huaweicloud.com', parse: parseHuaweiBlogs,
    resolve: huaweiTag,
  }],
  ['澎湃湃客', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://api.thepaper.cn', maxRequests: 1, readFixed: readPaike,
    resolve(input, flow) {
      if (flow !== 'F5' || !PPH_ID.test(input)) return undefined
      return new URL(`${PAPER_USER}?pphId=${input}`)
    },
  }],
])
