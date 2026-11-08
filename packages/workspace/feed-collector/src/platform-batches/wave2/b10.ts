/** Public feeds for wave 2 group b10. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parse } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from '../wave4/d11-html.ts'

const userAgent = DEFAULT_USER_AGENT
const WEREAD_NEW_BOOKS = 'https://weread.qq.com/web/bookListInCategory/newbook?rank=1&maxIndex=0'
const TONGHUASHUN_HOT = 'https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=hour&list_type=normal'
const TONGHUASHUN_NEWS = 'https://news.10jqka.com.cn/tapp/news/push/stock/?page=1&tag=&track=website&pagesize=20'
const ZHIHU_TOPICS = 'https://www.zhihu.com/topics'
const ZHIHU_RINGS = 'https://www.zhihu.com/ring'
const SCHOLAR_ID = /^[A-Za-z0-9_-]{12}$/
const SHORTS_CHANNEL = /^UC([A-Za-z0-9_-]{22})$/
const WEREAD_LINK = /^https:\/\/weread\.qq\.com\/book-detail\?type=1&v=[A-Za-z0-9]+$/
const NEWS_URL = /^https:\/\/news\.10jqka\.com\.cn\/\d{8}\/c(\d+)\.shtml$/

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

function decodeText(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseWereadNewBooks(body: string): readonly ParsedFeedItem[] {
  const books = record(readJson(body, 'Invalid WeRead new books'))?.books
  if (!Array.isArray(books)) throw new Error('Invalid WeRead new books')
  return books.flatMap((value): ParsedFeedItem[] => {
    const info = record(record(value)?.bookInfo)
    const bookId = info?.bookId
    const title = info?.title
    if (!info || typeof bookId !== 'string' || !/^\d{1,12}$/.test(bookId) || typeof title !== 'string' || !title.trim()) return []
    const link = info.deepLink
    const url = typeof link === 'string' && WEREAD_LINK.test(link) ? link : undefined
    const published = info.publishTime
    const publishedAt = typeof published === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(published) ? published : undefined
    return [{ id: bookId, title: title.trim(), ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

function parseTonghuashunHot(body: string): readonly ParsedFeedItem[] {
  const stocks = record(record(readJson(body, 'Invalid Tonghuashun hot stocks'))?.data)?.stock_list
  if (!Array.isArray(stocks)) throw new Error('Invalid Tonghuashun hot stocks')
  return stocks.flatMap((value): ParsedFeedItem[] => {
    const stock = record(value)
    const code = stock?.code
    const name = stock?.name
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || typeof name !== 'string' || !name.trim()) return []
    return [{ id: code, title: name.trim(), url: `https://stockpage.10jqka.com.cn/${code}/` }]
  })
}

function parseTonghuashunNews(body: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Tonghuashun news'))
  const items = record(payload?.data)?.list
  if (payload?.code !== '200' || !Array.isArray(items)) throw new Error('Invalid Tonghuashun news')
  return items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = item?.id
    const seq = item?.seq
    const title = item?.title
    const url = item?.url
    if (!item || typeof id !== 'string' || !/^\d+$/.test(id) || typeof seq !== 'string' || !/^\d+$/.test(seq) || typeof title !== 'string' || !title.trim() || typeof url !== 'string') return []
    const match = NEWS_URL.exec(url)
    if (match?.[1] !== seq) return []
    const ctime = item.ctime
    const published = typeof ctime === 'string' && /^\d{10}$/.test(ctime) ? new Date(Number(ctime) * 1000) : undefined
    const publishedAt = published && Number.isFinite(published.getTime()) ? published.toISOString() : undefined
    return [{ id, title: title.trim(), url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseZhihuTopics(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const section = element(page, node => hasClass(node, 'explore-side-section')
    && !!element(node, child => child.tagName === 'h3' && text(child) === '热门话题'))
  const list = section && element(section, node => node.tagName === 'ul' && hasClass(node, 'hot-topics'))
  if (!list) throw new Error('Invalid Zhihu topics')
  const seen = new Set<string>()
  const rows = [...elements(list)].filter(node => node.tagName === 'li')
  return rows.flatMap((row): ParsedFeedItem[] => {
    const content = element(row, node => hasClass(node, 'content'))
    const link = content && element(content, node => node.tagName === 'a')
    const id = link && /^\/topic\/(\d{4,12})$/.exec(attribute(link, 'href') ?? '')?.[1]
    const title = link && text(link)
    if (!id || !title || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `https://www.zhihu.com/topic/${id}` }]
  })
}

function parseZhihuRings(body: string): readonly ParsedFeedItem[] {
  const marker = body.indexOf('js-initialData')
  const start = marker < 0 ? -1 : body.indexOf('{', marker)
  const end = start < 0 ? -1 : body.indexOf('</script>', start)
  if (start < 0 || end < 0) throw new Error('Invalid Zhihu rings')
  const rings = record(record(record(readJson(body.slice(start, end), 'Invalid Zhihu rings'))?.initialState)?.entities)?.rings
  const entries = record(rings)
  if (!entries) throw new Error('Invalid Zhihu rings')
  return Object.values(entries).flatMap((value): ParsedFeedItem[] => {
    const ring = record(value)
    const ringId = ring?.ringId
    const ringName = ring?.ringName
    if (!ring || typeof ringId !== 'string' || !/^\d{16,20}$/.test(ringId) || typeof ringName !== 'string' || !ringName.trim()) return []
    const url = `https://www.zhihu.com/ring/host/${ringId}`
    if (ring.actionUrl !== url) return []
    return [{ id: ringId, title: ringName.trim(), url }]
  })
}

function scholarWorks(body: string): readonly ParsedFeedItem[] {
  const fragment = record(readJson(body, 'Invalid Scholar papers'))?.B
  if (typeof fragment !== 'string') throw new Error('Invalid Scholar papers')
  const rows = fragment.matchAll(/<tr class="gsc_a_tr">([\s\S]*?)<\/tr>/g)
  return [...rows].flatMap((match): ParsedFeedItem[] => {
    const row = match[1] ?? ''
    const cite = /citation_for_view=([A-Za-z0-9_-]{12}):([A-Za-z0-9_-]+)/.exec(row)
    const title = /class="gsc_a_at">([^<]+)/.exec(row)?.[1]
    const user = cite?.[1]
    const paper = cite?.[2]
    if (!user || !paper || !title || !decodeText(title)) return []
    const year = /class="gsc_a_h[^"]*">(\d{4})</.exec(row)?.[1]
    return [{
      id: `${user}:${paper}`,
      title: decodeText(title),
      url: `https://scholar.google.com/citations?view_op=view_citation&hl=en&user=${user}&citation_for_view=${user}:${paper}`,
      ...(year && { publishedAt: year }),
    }]
  })
}

function scholarUrl(input: string, sort: 'pubdate' | 'citedby'): URL {
  const url = new URL('https://scholar.google.com/citations')
  url.searchParams.set('user', input)
  url.searchParams.set('hl', 'en')
  url.searchParams.set('cstart', '0')
  url.searchParams.set('pagesize', '20')
  url.searchParams.set('sortby', sort)
  url.searchParams.set('view_op', 'list_works')
  url.searchParams.set('json', '1')
  return url
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '微信读书', flow: 'F5', url: WEREAD_NEW_BOOKS, userAgent, parse: parseWereadNewBooks },
  { sourceName: '同花顺', flow: 'F4', url: TONGHUASHUN_HOT, userAgent, parse: parseTonghuashunHot },
  { sourceName: '同花顺', flow: 'F5', url: TONGHUASHUN_NEWS, userAgent, parse: parseTonghuashunNews },
  { sourceName: '知乎话题与圈子', flow: 'F4', url: ZHIHU_TOPICS, userAgent, parse: parseZhihuTopics },
  { sourceName: '知乎话题与圈子', flow: 'F3', url: ZHIHU_RINGS, userAgent, parse: parseZhihuRings },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Google Scholar', {
    input: 'account', flows: ['F4', 'F5'], format: 'json', fixedOrigin: 'https://scholar.google.com', parse: scholarWorks,
    resolve(input, flow) {
      if (!SCHOLAR_ID.test(input)) return undefined
      if (flow === 'F5') return scholarUrl(input, 'pubdate')
      if (flow === 'F4') return scholarUrl(input, 'citedby')
      return undefined
    },
  }],
  ['YouTube Shorts', {
    input: 'channel', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.youtube.com',
    resolve(input, flow) {
      const channel = flow === 'F5' ? SHORTS_CHANNEL.exec(input) : undefined
      const suffix = channel?.[1]
      return suffix ? new URL(`https://www.youtube.com/feeds/videos.xml?playlist_id=UUSH${suffix}`) : undefined
    },
  }],
])
