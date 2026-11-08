/** Public feeds for wave 2 group b05. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function instant(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function parseArtStation(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body))?.data
  if (!Array.isArray(data)) throw new Error('Invalid ArtStation projects')
  return data.flatMap((value): ParsedFeedItem[] => {
    const project = record(value)
    const title = text(project?.title)
    const username = text(record(project?.user)?.username)
    if (!project || typeof project.id !== 'number' || !Number.isSafeInteger(project.id) || project.id <= 0 || !title) return []
    if (typeof project.url !== 'string' || !/^https:\/\/www\.artstation\.com\/artwork\/[A-Za-z0-9]+$/.test(project.url)) return []
    return [{ id: String(project.id), title: title.slice(0, 512), url: project.url, ...(username && { summary: username }) }]
  })
}

function brunchArticle(value: unknown): Record<string, unknown> | undefined {
  const row = record(value)
  return record(row?.article) ?? row
}

function parseBrunchArticles(body: string): readonly ParsedFeedItem[] {
  const list = record(record(JSON.parse(body))?.data)?.list
  if (!Array.isArray(list)) throw new Error('Invalid Brunch articles')
  return list.flatMap((value): ParsedFeedItem[] => {
    const article = brunchArticle(value)
    const title = text(article?.title)
    const profileId = text(article?.profileId)
    if (!article || article.private === true || article.status !== 'publish' || !title) return []
    if (typeof article.no !== 'number' || !Number.isSafeInteger(article.no) || article.no <= 0) return []
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(profileId)) return []
    const publishedAt = instant(article.publishTime)
    const summary = text(article.contentSummary)
    return [{
      id: `${profileId}/${article.no}`,
      title: title.slice(0, 512),
      url: `https://brunch.co.kr/@${profileId}/${article.no}`,
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary: summary.slice(0, 1024) }),
    }]
  })
}

function parseBrunchWriters(body: string): readonly ParsedFeedItem[] {
  const writers = record(record(JSON.parse(body))?.data)?.profileList
  if (!Array.isArray(writers)) throw new Error('Invalid Brunch writers')
  return writers.flatMap((value): ParsedFeedItem[] => {
    const writer = record(value)
    const name = text(writer?.userName)
    const profileId = text(writer?.profileId)
    const userId = text(writer?.userId)
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(profileId) || !/^[A-Za-z0-9]{2,16}$/.test(userId)) return []
    return [{ id: userId, title: name.slice(0, 512), url: `https://brunch.co.kr/@${profileId}` }]
  })
}

function parseBahamutRank(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Bahamut rank')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const title = text(row?.title)
    if (!row || typeof row.bsn !== 'number' || !Number.isSafeInteger(row.bsn) || row.bsn <= 0 || !title) return []
    if (typeof row.snA !== 'string' || !/^[1-9][0-9]{0,11}$/.test(row.snA)) return []
    return [{ id: `${row.bsn}-${row.snA}`, title: title.slice(0, 512), url: `https://forum.gamer.com.tw/C.php?bsn=${row.bsn}&snA=${row.snA}` }]
  })
}

function parseGoodreadsSearch(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Goodreads search')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const book = record(value)
    const title = text(book?.title)
    const author = text(record(book?.author)?.name)
    if (!book || typeof book.bookId !== 'string' || !/^[1-9][0-9]{0,11}$/.test(book.bookId) || !title) return []
    if (typeof book.bookUrl !== 'string' || !book.bookUrl.startsWith(`/book/show/${book.bookId}`)) return []
    return [{
      id: book.bookId,
      title: title.slice(0, 512),
      url: `https://www.goodreads.com${book.bookUrl}`,
      ...(author && { summary: author }),
    }]
  })
}

const investingSections = new Map<string, string>([
  ['forex', 'news_1.rss'],
  ['commodities', 'news_11.rss'],
  ['stocks', 'news_25.rss'],
  ['indicators', 'news_95.rss'],
  ['economy', 'news_14.rss'],
  ['crypto', 'news_301.rss'],
  ['world', 'news_287.rss'],
  ['company', 'news_356.rss'],
  ['insider', 'news_357.rss'],
  ['analysis', '121899.rss'],
  ['editors', '290.rss'],
  ['market', 'market_overview.rss'],
  ['stock-opinion', 'stock.rss'],
  ['forex-opinion', 'forex.rss'],
  ['commodity-opinion', 'commodities.rss'],
  ['crypto-opinion', '302.rss'],
  ['bonds', 'bonds.rss'],
  ['etf', '320.rss'],
])

const artstationExplore = 'https://www.artstation.com/api/v2/community/explore/projects'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Investing.com', flow: 'F4', url: 'https://www.investing.com/rss/news_285.rss' },
  { sourceName: 'Investing.com', flow: 'F5', url: 'https://www.investing.com/rss/news.rss' },
  { sourceName: 'ArtStation', flow: 'F1', url: `${artstationExplore}/community.json?page=1&per_page=20`, parse: parseArtStation },
  { sourceName: 'ArtStation', flow: 'F4', url: `${artstationExplore}/trending.json?page=1&per_page=20`, parse: parseArtStation },
  { sourceName: 'Dribbble', flow: 'F1', url: 'https://dribbble.com/stories.rss' },
  { sourceName: 'Bahamut巴哈姆特', flow: 'F1', url: 'https://gnn.gamer.com.tw/rss.xml' },
  { sourceName: 'Bahamut巴哈姆特', flow: 'F4', url: 'https://forum.gamer.com.tw/ajax/rank.php?page=1', parse: parseBahamutRank },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Investing.com', {
    input: 'community', flows: ['F2'], format: 'xml', fixedOrigin: 'https://www.investing.com',
    resolve(input, flow) {
      const file = investingSections.get(input.trim().toLowerCase())
      if (flow !== 'F2' || !file) return undefined
      return new URL(`/rss/${file}`, 'https://www.investing.com')
    },
  }],
  ['ArtStation', {
    input: 'query', flows: ['F3'], format: 'json', fixedOrigin: 'https://www.artstation.com', parse: parseArtStation,
    resolve(input, flow) {
      const query = input.trim()
      if (flow !== 'F3' || query.length > 60 || !/^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff ._-]{0,59}$/.test(query)) return undefined
      const url = new URL('/api/v2/search/projects.json', 'https://www.artstation.com')
      url.searchParams.set('page', '1')
      url.searchParams.set('per_page', '20')
      url.searchParams.set('query', query)
      return url
    },
  }],
  ['Goodreads', {
    input: 'query', flows: ['F3'], format: 'json', fixedOrigin: 'https://www.goodreads.com', parse: parseGoodreadsSearch,
    resolve(input, flow) {
      const query = input.trim()
      if (flow !== 'F3' || query.length > 60 || !/^[A-Za-z0-9][A-Za-z0-9 .'-]{0,59}$/.test(query)) return undefined
      const url = new URL('/book/auto_complete', 'https://www.goodreads.com')
      url.searchParams.set('format', 'json')
      url.searchParams.set('q', query)
      return url
    },
  }],
  ['Ameba Blog', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml', fixedOrigin: 'https://rssblog.ameba.jp',
    resolve(input, flow) {
      const id = input.trim()
      if ((flow !== 'F2' && flow !== 'F5') || !/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}[A-Za-z0-9])?$/.test(id)) return undefined
      return new URL(`/${id}/rss20.xml`, 'https://rssblog.ameba.jp')
    },
    async readFixed(url, fetcher) {
      const account = /^\/([A-Za-z0-9_-]+)\/rss20\.xml$/.exec(url.pathname)?.[1]
      if (!account) throw new Error('Invalid Ameba blog')
      const response = await fetcher(url)
      return parseFeed(await response.text(), url.href).map((item) => {
        const link = item.url ? URL.parse(item.url) : null
        const match = link ? /^\/([A-Za-z0-9_-]+)\/entry-\d+\.html$/.exec(link.pathname) : null
        if (!link || link.origin !== 'https://ameblo.jp' || link.username || link.password || match?.[1] !== account) {
          throw new Error('Invalid Ameba article identity')
        }
        return item
      })
    },
  }],
  ['Kakao Brunchstory', {
    input: 'query', flows: ['F1', 'F4', 'F5'], format: 'json', fixedOrigin: 'https://api.brunch.co.kr',
    resolve(input, flow) {
      const value = input.trim()
      if (flow === 'F5') {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(value)) return undefined
        const url = new URL(`/v1/article/@${value}`, 'https://api.brunch.co.kr')
        url.searchParams.set('listSize', '20')
        return url
      }
      if (flow === 'F4') {
        if (!/^[A-Za-z0-9\uac00-\ud7a3\u4e00-\u9fff][A-Za-z0-9\uac00-\ud7a3\u4e00-\u9fff_-]{0,31}$/.test(value)) return undefined
        return new URL(`/v1/top/keyword/${encodeURIComponent(value)}`, 'https://api.brunch.co.kr')
      }
      if (flow === 'F1') {
        if (value.length > 60
          || !/^[A-Za-z0-9\uac00-\ud7a3\u4e00-\u9fff][A-Za-z0-9\uac00-\ud7a3\u4e00-\u9fff ._-]{0,59}$/.test(value)) return undefined
        const url = new URL('/v1/search/article', 'https://api.brunch.co.kr')
        url.searchParams.set('q', value)
        url.searchParams.set('page', '1')
        url.searchParams.set('pageSize', '20')
        return url
      }
      return undefined
    },
    parse(body) {
      const data = record(record(JSON.parse(body))?.data)
      if (data && 'profileList' in data) return parseBrunchWriters(body)
      return parseBrunchArticles(body)
    },
  }],
  ['PTT', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://www.ptt.cc',
    resolve(input, flow) {
      const board = input.trim()
      if (flow !== 'F3' || !/^[A-Za-z0-9_]{2,32}$/.test(board)) return undefined
      return new URL(`/atom/${board}.xml`, 'https://www.ptt.cc')
    },
  }],
])
