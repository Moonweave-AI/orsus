/** Public feeds for wave 2 group b01. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const SSPAI_MATRIX = 'https://sspai.com/api/v1/articles?offset=0&limit=20&is_matrix=1&sort=matrix_at&include_total=false'
const SSPAI_HOT = 'https://sspai.com/api/v1/article/hot/page/get?limit=10&offset=0'
const WALLSTREET_HOT = 'https://api-one-wscn.awtmt.com/apiv1/content/articles/hot?period=all'
const WALLSTREET_LIVE = 'https://api-one.wallstcn.com/apiv1/content/lives?channel=global-channel&limit=20'
const CLS_QUERY = 'appName=CailianpressWeb&os=web&sv=8.7.9&sign=10bdc2da403ad7415bb639aa22dc6cd3'
const CLS_HOT = `https://www.cls.cn/v2/article/hot/list?${CLS_QUERY}`
const CLS_DEPTH = `https://www.cls.cn/v3/depth/home/assembled/1000?${CLS_QUERY}`
const ACFUN_ARTICLES = 'https://www.acfun.cn/rest/pc-direct/article/feed?cursor=first_page&onlyOriginal=false&limit=20&sortType=createTime&timeRange=all&realmId=5&realmId=22&realmId=28&realmId=3&realmId=4'
const ACFUN_RANK = 'https://www.acfun.cn/rest/pc-direct/rank/channel?channelId=0&rankLimit=20&rankPeriod=DAY'
const CHIPHELL_FORUM = 'https://www.chiphell.com/forum.php?mod=rss'
const CHIPHELL_HOT = 'https://www.chiphell.com/forum.php?mod=guide&view=hot&rss=1'
const CHIPHELL_PORTAL = 'https://www.chiphell.com/portal.php?mod=rss&catid=1'
const TAP_ORIGIN = 'https://www.taptap.cn'
const TAP_CLIENT = 'V=1&PN=WebApp&VN=0.1.0&LANG=zh_CN&PLT=PC'
const LOFTER_ORIGIN = 'https://api.lofter.com'
const TAP_APP = /^[1-9][0-9]{0,11}$/
const LOFTER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/
const LOFTER_COLLECTION = /^[1-9][0-9]{0,12}$/
const TAP_VERSION = /^[A-Za-z0-9][A-Za-z0-9 .()+_-]{0,40}$/

function route(sourceName: string, flow: FeedFlow, url: string, parse?: (body: string) => readonly ParsedFeedItem[]): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, ...(parse && { parse }) }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function plain(value: unknown): string | undefined {
  return typeof value === 'string' ? text(value.replace(/<[^>]*>/g, ' ')) : undefined
}

function idString(value: unknown, max = 16): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && value.length <= max) return value
  return undefined
}

function stamp(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const millis = value > 10_000_000_000 ? value : value * 1000
  const date = new Date(millis)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    return url
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function tapUrl(pathname: string, query: Readonly<Record<string, string>>): URL {
  const url = new URL(pathname, TAP_ORIGIN)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  url.searchParams.set('X-UA', TAP_CLIENT)
  return url
}

function sspaiArticles(body: string, listKey: 'list' | 'data', timeKey: 'released_at' | 'released_time', message: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, message))
  const list = payload?.[listKey]
  if (!payload || (listKey === 'data' && payload.error !== 0) || !Array.isArray(list)) throw new Error(message)
  return list.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const id = idString(article?.id)
    const title = text(article?.title)
    if (!id || !title) return []
    const publishedAt = stamp(article?.[timeKey])
    return [{ id, title, url: `https://sspai.com/post/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function wallstreetItems(body: string, key: 'day_items' | 'items', kind: 'articles' | 'livenews', message: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, message))
  const items = record(payload?.data)?.[key]
  if (!payload || payload.code !== 20000 || !Array.isArray(items)) throw new Error(message)
  return items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = idString(item?.id)
    const title = text(item?.title) ?? text(item?.content_text)
    const url = httpsUrl(item?.uri)
    if (!id || !title || !url || (url.hostname !== 'wallstreetcn.com' && url.hostname !== 'www.wallstreetcn.com') || url.pathname !== `/${kind}/${id}`) return []
    const publishedAt = stamp(item?.display_time)
    return [{ id, title, url: url.href, ...(publishedAt && { publishedAt }) }]
  })
}

function clsArticles(values: readonly unknown[]): ParsedFeedItem[] {
  const seen = new Set<string>()
  return values.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const id = idString(article?.id)
    const title = text(article?.title)
    if (!article || article.is_ad === true || !id || !title || seen.has(id)) return []
    seen.add(id)
    const publishedAt = stamp(article.ctime)
    return [{ id, title, url: `https://www.cls.cn/detail/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseClsHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid CLS hot articles'))
  if (!payload || payload.errno !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid CLS hot articles')
  return clsArticles(payload.data)
}

function parseClsDepth(body: string): readonly ParsedFeedItem[] {
  const data = record(record(jsonValue(body, 'Invalid CLS depth'))?.data)
  if (!data || (!Array.isArray(data.top_article) && !Array.isArray(data.depth_list))) throw new Error('Invalid CLS depth')
  const top: readonly unknown[] = Array.isArray(data.top_article) ? data.top_article : []
  const depth: readonly unknown[] = Array.isArray(data.depth_list) ? data.depth_list : []
  return clsArticles([...top, ...depth])
}

function parseTapChart(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid TapTap chart'))
  const list = record(payload?.data)?.list
  if (payload?.success !== true || !Array.isArray(list)) throw new Error('Invalid TapTap chart')
  return list.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const app = record(row?.app)
    const id = idString(app?.id, 12)
    const title = text(app?.title)
    if (!row || row.is_ad === true || row.type !== 'app' || !id || !title) return []
    const publishedAt = stamp(app?.released_time)
    return [{ id, title, url: `${TAP_ORIGIN}/app/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseAcfunRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid AcFun rank'))
  if (!payload || payload.result !== 0 || !Array.isArray(payload.rankList)) throw new Error('Invalid AcFun rank')
  return payload.rankList.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = idString(item?.contentId)
    const title = text(item?.title) ?? text(item?.contentTitle)
    if (!id || !title) return []
    const publishedAt = stamp(item?.contributeTime)
    return [{ id, title, url: `https://www.acfun.cn/v/ac${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseAcfunArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid AcFun articles'))
  if (!payload || payload.result !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid AcFun articles')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const id = idString(article?.articleId)
    const title = text(article?.title)
    if (!id || !title) return []
    const publishedAt = stamp(article?.createTime)
    return [{ id, title, url: `https://www.acfun.cn/a/ac${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function tapMoment(value: unknown): ParsedFeedItem[] {
  const moment = record(record(value)?.moment)
  const topic = record(moment?.topic)
  const id = idString(moment?.id_str, 24)
  const title = text(topic?.title) ?? text(topic?.summary)
  const url = httpsUrl(record(moment?.sharing)?.url)
  if (!id || !title || !url || url.hostname !== 'www.taptap.cn' || url.pathname !== `/moment/${id}`) return []
  const publishedAt = stamp(moment?.created_time)
  return [{ id, title, url: url.href, ...(publishedAt && { publishedAt }) }]
}

function tapUpdate(value: unknown, appId: string): ParsedFeedItem[] {
  const item = record(value)
  const label = text(item?.version_label)
  if (!label || !TAP_VERSION.test(label)) return []
  const title = plain(record(item?.whatsnew)?.text) ?? label
  const publishedAt = stamp(item?.update_date)
  return [{ id: `${appId}:${label}`, title, url: `${TAP_ORIGIN}/app/${appId}`, ...(publishedAt && { publishedAt }) }]
}

async function readJson(fetcher: typeof fetch, url: URL, message: string): Promise<unknown> {
  const response = await fetcher(url)
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return jsonValue(await response.text(), message)
}

async function readTapTap(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  if (url.pathname === '/webapiv2/apk/v1/list-by-app') {
    const appId = url.searchParams.get('app_id') ?? ''
    if (!TAP_APP.test(appId)) throw new Error('Invalid TapTap updates')
    const list = record(record(await readJson(fetcher, url, 'Invalid TapTap updates'))?.data)?.list
    if (!Array.isArray(list)) throw new Error('Invalid TapTap updates')
    return list.flatMap(value => tapUpdate(value, appId))
  }
  if (url.pathname !== '/webapiv2/group/v1/detail') throw new Error('Invalid TapTap resource')
  const groupId = idString(record(record(record(await readJson(fetcher, url, 'Invalid TapTap forum'))?.data)?.group)?.id, 12)
  if (!groupId) throw new Error('Invalid TapTap forum')
  const list = record(record(await readJson(fetcher, tapUrl('/webapiv2/feed/v7/by-group', { group_id: groupId, type: 'feed', sort: 'created' }), 'Invalid TapTap forum'))?.data)?.list
  if (!Array.isArray(list)) throw new Error('Invalid TapTap forum')
  return list.flatMap(tapMoment)
}

function lofterPost(value: unknown): ParsedFeedItem[] {
  const post = record(record(value)?.post) ?? record(value)
  const id = idString(post?.id)
  const title = text(post?.title) ?? plain(post?.digest)
  const url = httpsUrl(post?.blogPageUrl)
  if (!id || !title || !url || (url.hostname !== 'www.lofter.com' && !url.hostname.endsWith('.lofter.com'))) return []
  const publishedAt = stamp(post?.publishTime)
  return [{ id, title, url: url.href, ...(publishedAt && { publishedAt }) }]
}

async function readLofter(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const posts = url.pathname === '/v2.0/blogHomePage.api'
  const collection = url.pathname === '/v1.1/postCollection.api'
  if (!posts && !collection) throw new Error('Invalid Lofter resource')
  const message = posts ? 'Invalid Lofter posts' : 'Invalid Lofter collection'
  const name = url.searchParams.get('blogdomain') ?? ''
  const collectionId = url.searchParams.get('collectionid') ?? ''
  if (posts && !LOFTER_NAME.test(name.replace(/\.lofter\.com$/, ''))) throw new Error(message)
  if (collection && !LOFTER_COLLECTION.test(collectionId)) throw new Error(message)
  const body = new URLSearchParams(posts
    ? { blogdomain: name, checkpwd: '1', following: '0', limit: '20', method: 'getPostLists', needgetpoststat: '1', offset: '0', postdigestnew: '1', supportposttypes: '1,2,3,4,5,6' }
    : { collectionid: collectionId, limit: '20', method: 'getCollectionDetail', offset: '0', order: '0' })
  const response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body })
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  const payload = record(jsonValue(await response.text(), message))
  const meta = record(payload?.meta)
  const data = record(payload?.response)
  const list = posts ? data?.posts : data?.items
  if (!meta || meta.status !== 200 || !Array.isArray(list)) throw new Error(message)
  return list.flatMap(lofterPost)
}

/** Fixed public endpoints for wave 2 group b01. */
export const publicRoutes: readonly FeedRoute[] = [
  route('少数派', 'F3', SSPAI_MATRIX, body => sspaiArticles(body, 'list', 'released_at', 'Invalid SSPAI Matrix')),
  route('少数派', 'F4', SSPAI_HOT, body => sspaiArticles(body, 'data', 'released_time', 'Invalid SSPAI hot articles')),
  route('华尔街见闻', 'F4', WALLSTREET_HOT, body => wallstreetItems(body, 'day_items', 'articles', 'Invalid Wallstreetcn hot articles')),
  route('华尔街见闻', 'F5', WALLSTREET_LIVE, body => wallstreetItems(body, 'items', 'livenews', 'Invalid Wallstreetcn live')),
  route('财联社', 'F4', CLS_HOT, parseClsHot),
  route('财联社', 'F5', CLS_DEPTH, parseClsDepth),
  route('TapTap', 'F1', tapUrl('/webapiv2/app-top/v2/hits', { from: '0', limit: '20', platform: 'android', type_name: 'new' }).href, parseTapChart),
  route('TapTap', 'F4', tapUrl('/webapiv2/app-top/v2/hits', { from: '0', limit: '15', platform: 'android', type_name: 'hot' }).href, parseTapChart),
  route('AcFun', 'F3', ACFUN_ARTICLES, parseAcfunArticles),
  route('AcFun', 'F4', ACFUN_RANK, parseAcfunRank),
  route('Chiphell', 'F3', CHIPHELL_FORUM),
  route('Chiphell', 'F4', CHIPHELL_HOT),
  route('Chiphell', 'F5', CHIPHELL_PORTAL),
]

/** Resource-selected endpoints for wave 2 group b01. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['TapTap', {
    input: 'channel', flows: ['F3', 'F5'], format: 'json', fixedOrigin: TAP_ORIGIN, maxRequests: 2, readFixed: readTapTap,
    resolve(input, flow) {
      if (!TAP_APP.test(input)) return undefined
      if (flow === 'F3') return tapUrl('/webapiv2/group/v1/detail', { app_id: input })
      if (flow === 'F5') return tapUrl('/webapiv2/apk/v1/list-by-app', { app_id: input, from: '0', limit: '10' })
      return undefined
    },
  }],
  ['LOFTER', {
    input: 'channel', flows: ['F3', 'F5'], format: 'json', fixedOrigin: LOFTER_ORIGIN, maxRequests: 1, readFixed: readLofter,
    resolve(input, flow) {
      if (flow === 'F5' && LOFTER_NAME.test(input)) {
        const url = new URL('/v2.0/blogHomePage.api', LOFTER_ORIGIN)
        url.searchParams.set('product', 'lofter-iphone-10.0.0')
        url.searchParams.set('blogdomain', `${input}.lofter.com`)
        return url
      }
      if (flow === 'F3' && LOFTER_COLLECTION.test(input)) {
        const url = new URL('/v1.1/postCollection.api', LOFTER_ORIGIN)
        url.searchParams.set('product', 'lofter-android-7.6.12')
        url.searchParams.set('collectionid', input)
        return url
      }
      return undefined
    },
  }],
])
