/** Public feeds for wave 2 group b07. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const requestHeaders = { accept: 'application/json', 'user-agent': userAgent }
const productKey = /^[a-z0-9]+(?:-[a-z0-9]+){0,6}$/
const gameSection = /^(?:game|acg|next)$/
const aliSection = /^(?:game|comic|movie|tech|esports|amuse|zl|pingce)$/
const channelId = /^[0-9]{3,9}$/
const gettrName = /^[A-Za-z0-9_]{2,32}$/
const isoTime = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/
const clockTime = /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/
const newsPath = /^\/news\/(\d{6}\/\d+)\.html$/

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

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) return value
  return undefined
}

function iso(value: unknown): string | undefined {
  const time = text(value)
  return time && isoTime.test(time) ? time : undefined
}

function clock(value: unknown): string | undefined {
  const time = text(value)
  return time && clockTime.test(time) ? time : undefined
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function nextProps(body: string, message: string): Record<string, unknown> {
  const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(body)
  if (!match?.[1]) throw new Error(message)
  const props = record(record(record(readJson(match[1], message))?.props)?.pageProps)
  if (!props) throw new Error(message)
  return props
}

function summaryOf(value: unknown, title: string): { summary: string } | undefined {
  const summary = text(value)
  if (!summary || summary === title) return undefined
  return { summary }
}

function kept(items: ParsedFeedItem[], message: string): readonly ParsedFeedItem[] {
  if (items.length === 0) throw new Error(message)
  return items
}

function parseBaiduHot(body: string): readonly ParsedFeedItem[] {
  const rows = readJson(body, 'Invalid Baidu AI Cloud hot articles')
  if (!Array.isArray(rows)) throw new Error('Invalid Baidu AI Cloud hot articles')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const title = text(item?.title)
    if (!id || !title) return []
    return [{ id, title, url: `https://developer.baidu.com/article/detail.html?id=${id}` }]
  })
}

function parseBaiduArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Baidu AI Cloud articles'))
  const rows = record(payload?.page)?.result
  if (payload?.success !== true || !Array.isArray(rows)) throw new Error('Invalid Baidu AI Cloud articles')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const title = text(item?.title)
    if (!id || !title) return []
    const publishedAt = iso(item?.updatedAt)
    return [{
      id, title, url: `https://developer.baidu.com/article/detail.html?id=${id}`,
      ...(publishedAt && { publishedAt }), ...summaryOf(item?.introduction, title),
    }]
  })
}

function autohomeArticle(value: unknown): { id: string; url: string } | undefined {
  const raw = text(value)
  if (!raw) return undefined
  const parsed = URL.parse(raw.startsWith('//') ? `https:${raw}` : raw)
  if (!parsed || parsed.username || parsed.password) return undefined
  if (parsed.hostname !== 'www.autohome.com.cn') return undefined
  const match = newsPath.exec(parsed.pathname)
  if (!match?.[1]) return undefined
  return { id: match[1], url: `https://www.autohome.com.cn/news/${match[1]}.html` }
}

function parseAutohomeFocus(body: string): readonly ParsedFeedItem[] {
  const rows = record(nextProps(body, 'Invalid Autohome recommendations').focusNewsData)?.bigFocusData
  if (!Array.isArray(rows)) throw new Error('Invalid Autohome recommendations')
  return kept(rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const article = autohomeArticle(item?.landurl)
    const title = text(item?.longtitle)
    if (!article || !title) return []
    return [{ id: article.id, title, url: article.url }]
  }), 'Invalid Autohome recommendations')
}

function parseAutohomeRank(body: string): readonly ParsedFeedItem[] {
  const rows = record(nextProps(body, 'Invalid Autohome sales rank').listRes)?.list
  if (!Array.isArray(rows)) throw new Error('Invalid Autohome sales rank')
  return kept(rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.seriesid)
    const title = text(item?.seriesname)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.autohome.com.cn/${id}/`, ...summaryOf(item?.priceinfo, title) }]
  }), 'Invalid Autohome sales rank')
}

function parseAutohomeNews(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('class="article"')) throw new Error('Invalid Autohome news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a href="\/\/www\.autohome\.com\.cn\/news\/(\d{6}\/\d+)\.html[^"]*">[\s\S]*?<h3>([^<]+)<\/h3>/g)) {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.autohome.com.cn/news/${id}.html` })
  }
  return kept(items, 'Invalid Autohome news')
}

function parseQyerThreads(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('bbs.qyer.com/thread-')) throw new Error('Invalid Qyer threads')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a href="https:\/\/bbs\.qyer\.com\/thread-(\d+)-1\.html"[^>]*>\s*<img[^>]*alt="([^"]+)"/g)) {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://bbs.qyer.com/thread-${id}-1.html` })
  }
  return kept(items, 'Invalid Qyer threads')
}

function parseQingtingStations(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Qingting stations'))
  if (payload?.Success !== 'ok' || !Array.isArray(payload.Data)) throw new Error('Invalid Qingting stations')
  return payload.Data.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.content_id)
    const title = text(item?.title)
    if (!id || !title || item?.content_type !== 'channel') return []
    return [{ id, title, url: `https://www.qtfm.cn/radios/${id}`, ...summaryOf(item.nowplaying, title) }]
  })
}

function parseQingtingHotWords(body: string): readonly ParsedFeedItem[] {
  const rows = record(readJson(body, 'Invalid Qingting hot words'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid Qingting hot words')
  const keywords = rows.map(record).find(row => Array.isArray(row?.hot_keywords))?.hot_keywords
  if (!Array.isArray(keywords)) throw new Error('Invalid Qingting hot words')
  const seen = new Set<string>()
  return keywords.flatMap((value): ParsedFeedItem[] => {
    const title = text(value)?.replace(/\s+/g, ' ')
    if (!title || title.length > 40 || seen.has(title)) return []
    seen.add(title)
    return [{ id: title, title, url: `https://www.qtfm.cn/search/?keyword=${encodeURIComponent(title)}` }]
  })
}

function parseQingtingPrograms(body: string, channel: string): readonly ParsedFeedItem[] {
  const rows = record(record(readJson(body, 'Invalid Qingting programs'))?.data)?.programs
  if (!Array.isArray(rows)) throw new Error('Invalid Qingting programs')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.id)
    const title = text(item?.title)
    if (!id || !title) return []
    const publishedAt = clock(item?.update_time)
    return [{
      id, title, url: `https://www.qtfm.cn/channels/${channel}/programs/${id}/`,
      ...(publishedAt && { publishedAt }),
    }]
  })
}

async function readQingtingChannel(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const match = /^\/capi\/v3\/channel\/([0-9]{3,9})$/.exec(url.pathname)
  const channel = match?.[1]
  if (!channel || url.search !== '?user_id=null') throw new Error('Invalid Qingting channel')
  const info = await fetcher(url, { headers: requestHeaders })
  if (!info.ok) throw new Error(`Qingting returned HTTP ${info.status}`)
  const version = text(record(record(readJson(await info.text(), 'Invalid Qingting channel'))?.data)?.v)
  if (!version || !/^[0-9a-f]{32}$/.test(version)) throw new Error('Invalid Qingting channel')
  const programs = new URL(`https://i.qtfm.cn/capi/channel/${channel}/programs/${version}`)
  programs.searchParams.set('curpage', '1')
  programs.searchParams.set('pagesize', '20')
  programs.searchParams.set('order', 'desc')
  const response = await fetcher(programs, { headers: requestHeaders })
  if (!response.ok) throw new Error(`Qingting returned HTTP ${response.status}`)
  return parseQingtingPrograms(await response.text(), channel)
}

function parse3dmHot(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('近期热门')
  if (start < 0) throw new Error('Invalid 3DM hot news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const slice = body.slice(start, start + 20_000)
  for (const match of slice.matchAll(new RegExp(
    String.raw`<a href="(https:\/\/www\.3dmgame\.com\/news\/(\d{6}\/\d+)\.html)"[^>]*>\s*<i>\s*<\/i>\s*([`
    + String.raw`^<]+)<\/a>`,
    'g',
  ))) {
    const url = match[1]
    const id = match[2]
    const title = decodeHtml(match[3] ?? '')
    if (!url || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url })
  }
  return kept(items, 'Invalid 3DM hot news')
}

function parse3dmNews(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('class="bt"')) throw new Error('Invalid 3DM news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a href="(https:\/\/www\.3dmgame\.com\/news\/(\d{6}\/\d+)\.html)"[^>]*class="bt">([^<]+)<\/a>/g)) {
    const url = match[1]
    const id = match[2]
    const title = decodeHtml(match[3] ?? '')
    if (!url || !id || !title || seen.has(id)) continue
    seen.add(id)
    const tail = body.slice(match.index, match.index + 400)
    const publishedAt = clock(/<span class="time">([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2})<\/span>/.exec(tail)?.[1])
    items.push({ id, title, url, ...(publishedAt && { publishedAt }) })
  }
  return kept(items, 'Invalid 3DM news')
}

function parseAli213Hot(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('>热门精选<')
  const end = body.indexOf('>推荐阅读<', start + 1)
  if (start < 0 || end < 0) throw new Error('Invalid Ali213 hot news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.slice(start, end).matchAll(new RegExp(
    String.raw`<a href="(https:\/\/www\.ali213\.net\/news\/html\/(\d{4}-\d+\/\d+)\.html)"[^>]*class="item`
    + String.raw` sm[^"]*"[^>]*>[\s\S]{0,2500}?class="infotit">([^<]+)<\/div>`,
    'g',
  ))) {
    const url = match[1]
    const id = match[2]
    const title = decodeHtml(match[3] ?? '')
    if (!url || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url })
  }
  return kept(items, 'Invalid Ali213 hot news')
}

function parseAli213News(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('/news/html/')) throw new Error('Invalid Ali213 news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a href="(https:\/\/www\.ali213\.net\/news\/html\/(\d{4}-\d+\/\d+)\.html)" title="([^"]+)"/g)) {
    const url = match[1]
    const id = match[2]
    const title = decodeHtml(match[3] ?? '')
    if (!url || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url })
  }
  return kept(items, 'Invalid Ali213 news')
}

function parseGettrTrends(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid GETTR trends'))
  const result = record(payload?.result)
  const list = record(result?.data)?.list
  const posts = record(record(result?.aux)?.post)
  if (payload?.rc !== 'OK' || !Array.isArray(list) || !posts) throw new Error('Invalid GETTR trends')
  return list.flatMap((value): ParsedFeedItem[] => {
    const activity = record(record(value)?.activity)
    const id = text(activity?.pstid) ?? text(activity?.tgt_id)
    const post = id ? record(posts[id]) : undefined
    const raw = text(post?.txt)
    const title = raw?.split('\n')[0]?.trim()
    if (!id || !/^p[a-z0-9]+$/.test(id) || !title) return []
    const publishedAt = millis(post?.cdate)
    return [{ id, title, url: `https://gettr.com/post/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGettrFollows(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid GETTR follows'))
  const result = record(payload?.result)
  const list = record(result?.data)?.list
  const users = record(record(result?.aux)?.uinf)
  if (payload?.rc !== 'OK' || !Array.isArray(list) || !users) throw new Error('Invalid GETTR follows')
  return list.flatMap((value): ParsedFeedItem[] => {
    if (typeof value !== 'string' || !gettrName.test(value)) return []
    const user = record(users[value])
    const title = text(user?.ousername) ?? text(user?.username) ?? value
    return [{ id: value, title, url: `https://gettr.com/user/${value}` }]
  })
}

function baiduSection(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !productKey.test(input)) return undefined
  return new URL(`https://cloud.baidu.com/api/bce_developer/article/list?pageNo=1&pageSize=20&productKey=${input}`)
}

function qingtingChannel(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !channelId.test(input)) return undefined
  return new URL(`https://i.qtfm.cn/capi/v3/channel/${input}?user_id=null`)
}

function game3dm(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !gameSection.test(input)) return undefined
  return new URL(`https://www.3dmgame.com/news/${input}/`)
}

function ali213Section(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !aliSection.test(input)) return undefined
  return new URL(`https://www.ali213.net/news/${input}/`)
}

function gettrFollows(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F2' || !gettrName.test(input)) return undefined
  return new URL(`https://api.gettr.com/u/user/${input}/followings?offset=0&max=20`)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '百度智能云社区', flow: 'F4', url: 'https://bce-cdn.bj.bcebos.com/developer-cms/online/article/hottest_article.json', userAgent, parse: parseBaiduHot },
  { sourceName: '百度智能云社区', flow: 'F5', url: 'https://cloud.baidu.com/api/bce_developer/article/list?pageNo=1&pageSize=20', userAgent, parse: parseBaiduArticles },
  { sourceName: '汽车之家', flow: 'F1', url: 'https://www.autohome.com.cn/', userAgent, parse: parseAutohomeFocus },
  { sourceName: '汽车之家', flow: 'F4', url: 'https://www.autohome.com.cn/rank/1', userAgent, parse: parseAutohomeRank },
  { sourceName: '汽车之家', flow: 'F5', url: 'https://www.autohome.com.cn/news/', userAgent, parse: parseAutohomeNews },
  { sourceName: '穷游', flow: 'F4', url: 'https://bbs.qyer.com/', userAgent, parse: parseQyerThreads },
  { sourceName: '蜻蜓FM', flow: 'F1', url: 'https://rapi.qtfm.cn/recommendations/0/channel_list?more=false&replay=false', userAgent, parse: parseQingtingStations },
  { sourceName: '蜻蜓FM', flow: 'F4', url: 'https://i.qtfm.cn/capi/search/keywords', userAgent, parse: parseQingtingHotWords },
  { sourceName: '3DM游戏', flow: 'F4', url: 'https://www.3dmgame.com/news/', userAgent, parse: parse3dmHot },
  { sourceName: '3DM游戏', flow: 'F5', url: 'https://www.3dmgame.com/news/', userAgent, parse: parse3dmNews },
  { sourceName: '游侠网', flow: 'F4', url: 'https://www.ali213.net/news/', userAgent, parse: parseAli213Hot },
  { sourceName: '游侠网', flow: 'F5', url: 'https://www.ali213.net/news/new/', userAgent, parse: parseAli213News },
  { sourceName: 'GETTR', flow: 'F4', url: 'https://api.gettr.com/u/posts/trends?max=20', userAgent, parse: parseGettrTrends },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['百度智能云社区', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://cloud.baidu.com', parse: parseBaiduArticles, resolve: baiduSection,
  }],
  ['蜻蜓FM', {
    input: 'channel', flows: ['F5'], format: 'json', fixedOrigin: 'https://i.qtfm.cn', maxRequests: 2, resolve: qingtingChannel, readFixed: readQingtingChannel,
  }],
  ['3DM游戏', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://www.3dmgame.com', parse: parse3dmNews, resolve: game3dm,
  }],
  ['游侠网', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://www.ali213.net', parse: parseAli213News, resolve: ali213Section,
  }],
  ['GETTR', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://api.gettr.com', parse: parseGettrFollows, resolve: gettrFollows,
  }],
])
