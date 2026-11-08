/** Public feeds for wave 2 group b02. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const GUOKR_SUBJECTS = new Set([
  'biology', 'aerospace', 'internet', 'forensic', 'psychology', 'others', 'food', 'engineering',
  'physics', 'atmosphere', 'electronics', 'agronomy', 'chemistry', 'earth', 'education', 'math',
  'environment', 'society', 'medicine', 'sci-fiction', 'diy', 'astronomy', 'sex', 'communication',
])
const SINA_RECOMMEND = 'https://cre.mix.sina.com.cn/api/v3/get?cateid=sina_all&cre=tianyi&mod=wnews&statics=1&length=20&up=0&down=0&merge=3'
const SINA_RANK = 'https://top.news.sina.com.cn/ws/GetTopDataList.php?top_type=day&top_cat=www_www_all_suda_suda&top_time=today&top_show_num=20&top_order=DESC'
const SINA_ROLL = 'https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2509&k=&num=20&page=1'
const PAPER_CHANNEL = 'https://api.thepaper.cn/contentapi/nodeCont/getByChannelId'
const NETEASE_FOCUS = 'https://gw.m.163.com/nc/api/v1/feed/static/normal-list?start=0&tid=T1573700340788&size=20'
const NETEASE_RANK = 'https://gw.m.163.com/nc-main/api/v1/hqc/no-repeat-hot-list?size=20'
const NETEASE_COLUMN = 'https://3g.163.com/touch/reconstruct/article/list/BD29LPUBwangning/0-20.html'
const XIMALAYA_DISCOVERY = 'https://www.ximalaya.com/revision/category/v2/albums?category=youshengshu&page=1&perPage=20&sort=1'
const XIMALAYA_RANK = 'https://www.ximalaya.com/revision/category/v2/albums?category=youshengshu&page=1&perPage=20&sort=3'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function digits(value: unknown, max = 16): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && value.length <= max) return value
  return undefined
}

function published(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const millis = value > 10_000_000_000 ? value : value * 1000
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (/^\d{10,13}$/.test(trimmed)) return published(Number(trimmed))
  if (!trimmed || trimmed.length > 64 || Number.isNaN(Date.parse(trimmed))) return undefined
  return trimmed
}

function httpsUrl(value: unknown, hosts: readonly string[]): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  if (!hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) return undefined
  url.search = ''
  url.hash = ''
  return url.href
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function item(id: string, title: string, url: string, publishedAt?: string): ParsedFeedItem {
  return { id, title, url, ...(publishedAt && { publishedAt }) }
}

function parseOschinaHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid OSChina hot list'))
  if (!payload || payload.code !== 1 || !Array.isArray(payload.result)) throw new Error('Invalid OSChina hot list')
  return payload.result.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = digits(row?.obj_id)
    const title = text(row?.obj_title)
    const author = digits(record(row?.userVo)?.id)
    if (!row || !id || !title || (row.obj_type !== 3 && row.obj_type !== 4)) return []
    const url = row.obj_type === 3 && author
      ? `https://my.oschina.net/u/${author}/blog/${id}`
      : row.obj_type === 4 ? `https://www.oschina.net/news/${id}` : undefined
    return url ? [item(id, title, url, published(row.create_time))] : []
  })
}

function parseOschinaBlogs(body: string): readonly ParsedFeedItem[] {
  const records = record(record(jsonValue(body, 'Invalid OSChina blogs'))?.result)?.records
  if (!Array.isArray(records)) throw new Error('Invalid OSChina blogs')
  return records.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = digits(row?.id)
    const author = digits(record(row?.userVo)?.id)
    const title = text(row?.title)
    if (!id || !author || !title) return []
    return [item(id, title, `https://my.oschina.net/u/${author}/blog/${id}`, published(row?.createTime))]
  })
}

function parseGuokrRecommendations(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid Guokr recommendations'))
  if (!payload || payload.ok !== true || !Array.isArray(payload.result)) throw new Error('Invalid Guokr recommendations')
  const seen = new Set<string>()
  return payload.result.flatMap((value): ParsedFeedItem[] => {
    const articles = record(value)?.articles
    if (!Array.isArray(articles)) return []
    return articles.flatMap((entry): ParsedFeedItem[] => {
      const article = record(entry)
      const id = digits(article?.id)
      const title = text(article?.title)
      if (!id || !title || seen.has(id)) return []
      seen.add(id)
      return [item(id, title, `https://www.guokr.com/article/${id}/`)]
    })
  })
}

function parseGuokrArticles(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = jsonValue(body, 'Invalid Guokr articles')
  if (!Array.isArray(payload)) throw new Error('Invalid Guokr articles')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const id = digits(article?.id)
    const title = text(article?.title)
    if (!id || !title) return []
    return [item(id, title, `https://www.guokr.com/article/${id}/`, published(article?.date_published))]
  })
}

function parseDoubanRank(body: string): readonly ParsedFeedItem[] {
  const feed = record(jsonValue(body, 'Invalid Douban group rank'))?.feed
  if (!Array.isArray(feed)) throw new Error('Invalid Douban group rank')
  const module = feed.map(record).find(entry => entry?.module === 'top20_groups')
  if (!module || !Array.isArray(module.groups)) throw new Error('Invalid Douban group rank')
  return module.groups.flatMap((value): ParsedFeedItem[] => {
    const group = record(value)
    const id = digits(group?.id)
    const title = text(group?.name)
    const url = httpsUrl(group?.url, ['douban.com'])
    if (!id || !title || url !== `https://www.douban.com/group/${id}/`) return []
    return [item(id, title, url)]
  })
}

function parseDoubanTopics(body: string): readonly ParsedFeedItem[] {
  const topics = record(jsonValue(body, 'Invalid Douban group topics'))?.topics
  if (!Array.isArray(topics)) throw new Error('Invalid Douban group topics')
  return topics.flatMap((value): ParsedFeedItem[] => {
    const topic = record(value)
    const id = digits(topic?.id)
    const title = text(topic?.title)
    const url = id ? httpsUrl(topic?.url, ['douban.com']) : undefined
    if (!id || !title || !url?.startsWith(`https://www.douban.com/group/topic/${id}`)) return []
    return [item(id, title, `https://www.douban.com/group/topic/${id}/`, published(topic?.create_time))]
  })
}

function sinaArticle(value: unknown): ParsedFeedItem[] {
  const row = record(value)
  const id = text(row?.docid) ?? digits(row?.id)
  const title = text(row?.title)
  const url = httpsUrl(row?.url, ['sina.com.cn', 'sina.cn'])
  if (!id || !title || !url || id.length > 80) return []
  return [item(id, title, url, published(row?.ctime ?? row?.time))]
}

function parseSinaRecommendations(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid Sina recommendations'))
  const status = record(payload?.status)
  if (!payload || status?.code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Sina recommendations')
  return payload.data.flatMap(sinaArticle)
}

function parseSinaRank(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (!body.trimStart().startsWith('var data') || start < 0 || end <= start) throw new Error('Invalid Sina rank')
  const rows = record(jsonValue(body.slice(start, end + 1), 'Invalid Sina rank'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid Sina rank')
  return rows.flatMap(sinaArticle)
}

function parseSinaRoll(body: string): readonly ParsedFeedItem[] {
  const result = record(record(jsonValue(body, 'Invalid Sina roll'))?.result)
  const status = record(result?.status)
  if (!result || status?.code !== 0 || !Array.isArray(result.data)) throw new Error('Invalid Sina roll')
  return result.data.flatMap(sinaArticle)
}

function paperArticles(rows: unknown, message: string): readonly ParsedFeedItem[] {
  if (!Array.isArray(rows)) throw new Error(message)
  return rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = digits(row?.contId)
    const title = text(row?.name)
    if (!id || !title) return []
    return [item(id, title, `https://www.thepaper.cn/newsDetail_forward_${id}`, published(row?.publishTime))]
  })
}

function parsePaperRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid The Paper rank'))
  if (!payload || payload.resultCode !== 1) throw new Error('Invalid The Paper rank')
  return paperArticles(record(payload.data)?.hotNews, 'Invalid The Paper rank')
}

function parsePaperChannel(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid The Paper channel'))
  if (!payload || payload.code !== 200) throw new Error('Invalid The Paper channel')
  return paperArticles(record(payload.data)?.list, 'Invalid The Paper channel')
}

function neteaseArticles(rows: unknown, idKey: 'docid' | 'contentId', message: string): readonly ParsedFeedItem[] {
  if (!Array.isArray(rows)) throw new Error(message)
  return rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = text(row?.[idKey])
    const title = text(row?.title)
    if (!id || !/^[A-Za-z0-9]{8,24}$/.test(id) || !title) return []
    const address = httpsUrl(row?.url, ['163.com'])
    const native = address && URL.parse(address)
    const articleUrl = native && ['m.163.com', 'www.163.com'].includes(native.hostname)
      && new RegExp(`^/(?:news|dy)/article/${id}\\.html$`).test(native.pathname)
      ? `https://www.163.com${native.pathname}` : `https://www.163.com/dy/article/${id}.html`
    const summary = text(row?.aheadBody) ?? text(row?.digest)
    return [{ ...item(id, title, articleUrl, published(row?.ptime)), ...(summary && { summary }) }]
  })
}

function parseNeteaseFocus(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid NetEase focus'))
  if (!payload || payload.code !== 0) throw new Error('Invalid NetEase focus')
  return neteaseArticles(record(payload.data)?.items, 'docid', 'Invalid NetEase focus')
}

function parseNeteaseRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid NetEase rank'))
  if (!payload || payload.code !== 0) throw new Error('Invalid NetEase rank')
  return neteaseArticles(record(payload.data)?.items, 'contentId', 'Invalid NetEase rank')
}

function parseNeteaseColumn(body: string): readonly ParsedFeedItem[] {
  const match = /^artiList\(([\s\S]*)\)\s*$/.exec(body.trim())
  if (!match?.[1]) throw new Error('Invalid NetEase column')
  const rows = record(jsonValue(match[1], 'Invalid NetEase column'))?.BD29LPUBwangning
  return neteaseArticles(rows, 'docid', 'Invalid NetEase column')
}

function parseCsdnRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid CSDN rank'))
  if (!payload || payload.code !== 200 || !Array.isArray(payload.data)) throw new Error('Invalid CSDN rank')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = digits(row?.productId)
    const title = text(row?.articleTitle)
    const url = httpsUrl(row?.articleDetailUrl, ['csdn.net'])
    if (!id || !title || !url?.includes(`/article/details/${id}`)) return []
    return [item(id, title, url, published(row?.period))]
  })
}

function parseCsdnNews(body: string): readonly ParsedFeedItem[] {
  const info = record(record(record(jsonValue(body, 'Invalid CSDN news'))?.data)?.['www-blog-recommend'])?.info
  if (!Array.isArray(info)) throw new Error('Invalid CSDN news')
  return info.flatMap((value): ParsedFeedItem[] => {
    const entry = record(record(value)?.extend)
    const id = digits(entry?.product_id)
    const title = text(entry?.title)
    const url = httpsUrl(entry?.url, ['csdn.net'])
    if (!id || !title || !url?.includes(`/article/details/${id}`)) return []
    return [item(id, title, url)]
  })
}

function parseXimalayaAlbums(body: string): readonly ParsedFeedItem[] {
  const albums = record(record(jsonValue(body, 'Invalid Ximalaya albums'))?.data)?.albums
  if (!Array.isArray(albums)) throw new Error('Invalid Ximalaya albums')
  return albums.flatMap((value): ParsedFeedItem[] => {
    const album = record(value)
    const id = digits(album?.albumId)
    const title = text(album?.albumTitle)
    if (!id || !title || album?.albumUrl !== `/album/${id}`) return []
    return [item(id, title, `https://www.ximalaya.com/album/${id}`)]
  })
}

function parseXimalayaTracks(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid Ximalaya tracks'))
  const tracks = record(payload?.data)?.list
  if (!payload || payload.ret !== 0 || !Array.isArray(tracks)) throw new Error('Invalid Ximalaya tracks')
  return tracks.flatMap((value): ParsedFeedItem[] => {
    const track = record(value)
    const id = digits(track?.trackId)
    const title = text(track?.title)
    if (!id || !title || !digits(track?.albumId)) return []
    return [item(id, title, `https://www.ximalaya.com/sound/${id}`, published(track?.createdAt))]
  })
}

function route(sourceName: string, flow: FeedFlow, url: string, parse: (body: string) => readonly ParsedFeedItem[],
  postJson?: string): FeedRoute {
  return { sourceName, flow, url, userAgent, parse, ...(postJson && { postJson }) }
}

function selected(input: FeedInputAdapter['input'], flows: readonly FeedFlow[], origin: string, pattern: RegExp, parse: (body: string) => readonly ParsedFeedItem[], locate: (id: string) => string): FeedInputAdapter {
  return {
    input, flows, format: 'json', fixedOrigin: origin, parse,
    resolve(value, flow) {
      const href = flows.includes(flow) && pattern.test(value) ? locate(value) : undefined
      return href ? new URL(href) : undefined
    },
  }
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('开源中国社区', 'F4', 'https://www.oschina.net/ApiHomeNew/homeListByBlogHot?page=1&pageSize=20&type=0', parseOschinaHot),
  route('果壳', 'F1', 'https://www.guokr.com/apis/minisite/recommend/categories.json', parseGuokrRecommendations),
  route('果壳', 'F5', 'https://www.guokr.com/beta/proxy/science_api/articles?retrieve_type=by_ukey&ukey=sbhkv5&limit=20&page=1', parseGuokrArticles),
  route('豆瓣小组', 'F4', 'https://m.douban.com/rexxar/api/v2/group/explore?start=0&count=20', parseDoubanRank),
  route('新浪新闻', 'F1', SINA_RECOMMEND, parseSinaRecommendations),
  route('新浪新闻', 'F4', SINA_RANK, parseSinaRank),
  route('新浪新闻', 'F5', SINA_ROLL, parseSinaRoll),
  route('澎湃新闻', 'F4', 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar', parsePaperRank),
  route('澎湃新闻', 'F5', PAPER_CHANNEL, parsePaperChannel, JSON.stringify({ channelId: '25950' })),
  { sourceName: '界面新闻', flow: 'F5', url: 'https://a.jiemian.com/index.php?m=article&a=rss', userAgent },
  route('网易新闻', 'F1', NETEASE_FOCUS, parseNeteaseFocus),
  route('网易新闻', 'F4', NETEASE_RANK, parseNeteaseRank),
  route('网易新闻', 'F5', NETEASE_COLUMN, parseNeteaseColumn),
  route('CSDN资讯', 'F4', 'https://blog.csdn.net/phoenix/web/blog/hot-rank?page=0&pageSize=20', parseCsdnRank),
  route('CSDN资讯', 'F5', 'https://cms-api.csdn.net/v1/web_home/select_content?componentIds=www-blog-recommend', parseCsdnNews),
  route('喜马拉雅专栏', 'F1', XIMALAYA_DISCOVERY, parseXimalayaAlbums),
  route('喜马拉雅专栏', 'F4', XIMALAYA_RANK, parseXimalayaAlbums),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['开源中国社区', selected('account', ['F5'], 'https://apiv1.oschina.net', /^[1-9]\d{0,11}$/, parseOschinaBlogs, id => `https://apiv1.oschina.net/oschinapi/blog/otherUser/web?userId=${id}&pageNum=1&pageSize=20`)],
  ['果壳', selected('community', ['F3'], 'https://www.guokr.com', /^[a-z-]{3,20}$/, parseGuokrArticles, id => GUOKR_SUBJECTS.has(id) ? `https://www.guokr.com/beta/proxy/science_api/articles?retrieve_type=by_subject&subject_key=${id}&limit=20&page=1` : '')],
  ['豆瓣小组', selected('community', ['F3'], 'https://m.douban.com', /^[1-9]\d{0,11}$/, parseDoubanTopics, id => `https://m.douban.com/rexxar/api/v2/group/${id}/topics?start=0&count=20`)],
  ['喜马拉雅专栏', selected('channel', ['F5'], 'https://mobile.ximalaya.com', /^[1-9]\d{0,15}$/, parseXimalayaTracks, id => `https://mobile.ximalaya.com/mobile/v1/album/track/?albumId=${id}&pageSize=20&pageId=1`)],
])
