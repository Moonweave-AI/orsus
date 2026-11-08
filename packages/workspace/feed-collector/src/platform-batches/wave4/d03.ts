/** Public native search and article detail for Chinese publishing sources. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { d03DocumentInputs } from './d03-documents.ts'
import { doubanReadInputs } from './d03-douban.ts'
import { jianshuSubscription } from './d03-jianshu.ts'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { chineseArticleDetails, ifanrTopSearchRoute, sohuHotRoute, sohuHotSearch, yicaiSearch } from './d03-news.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const QBITAI = 'https://www.qbitai.com'
const AIERA = 'https://aiera.com.cn'
const QIDIAN = 'https://m.qidian.com'
const XIMALAYA_MOBILE = 'https://mobile.ximalaya.com'
const XIMALAYA_ID = /^[1-9]\d{0,15}$/
const XIMALAYA_PAGE_SIZE = 20
const ID = /^[1-9]\d{0,14}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function decimal(value: unknown, pattern = ID): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return undefined
  const id = String(value)
  return pattern.test(id) ? id : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function aieraArticle(id: string): string {
  return `${AIERA}/asi-post.html?id=${id}`
}

function qbitaiArticle(post: Record<string, unknown>, id: string): string | undefined {
  const value = post.url
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.origin !== QBITAI || url.username || url.password || url.search || url.hash
    || !/^\/\d{4}\/\d{2}\/[1-9]\d{0,14}\.html$/.test(url.pathname) || !url.pathname.endsWith(`/${id}.html`)) return undefined
  return url.href
}

function wordpressSearch(
  sourceName: string, origin: string, article: (post: Record<string, unknown>, id: string) => string | undefined,
): NativeFeedSearchRoute {
  return {
    sourceName, flow: 'F5',
    resolve(query) {
      const url = new URL('/wp-json/wp/v2/search', origin)
      url.search = new URLSearchParams({ search: query, type: 'post', subtype: 'post', per_page: '20' }).toString()
      return url
    },
    parse(body) {
      const rows: unknown = JSON.parse(body)
      if (!Array.isArray(rows) || rows.length > 20) throw new Error(`Invalid ${sourceName} search result`)
      const items = new Map<string, ParsedFeedItem>()
      for (const row of rows) {
        const post = record(row)
        const id = decimal(post?.id)
        const title = text(post?.title)
        const url = post && id ? article(post, id) : undefined
        if (post?.type !== 'post' || post.subtype !== 'post' || !id || !title || !url) {
          throw new Error(`Invalid ${sourceName} search item`)
        }
        if (!items.has(id)) items.set(id, { id, title, url })
      }
      return [...items.values()]
    },
  }
}

function qidianPageData(body: string): Record<string, unknown> | undefined {
  const state = /<script id="vite-plugin-ssr_pageContext" type="application\/json">([\s\S]*?)<\/script>/.exec(body)?.[1]
  if (!state) return undefined
  const page = record(record(JSON.parse(state))?.pageContext)
  return record(record(page?.pageProps)?.pageData)
}

function qidianSearch(body: string): readonly ParsedFeedItem[] {
  const data = qidianPageData(body)
  if (!data) throw new Error('Missing Qidian search data')
  const books = record(data.bookInfo)?.records
  if (!Array.isArray(books) || books.length > 30) throw new Error('Invalid Qidian search response')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of books) {
    const book = record(row)
    const id = decimal(book?.bid)
    const title = text(book?.bName)
    if (!id || !title) throw new Error('Invalid Qidian search item')
    if (items.has(id)) continue
    const summary = text(book?.desc)
    items.set(id, { id, title, url: `https://book.qidian.com/info/${id}/`, ...(summary && { summary }) })
  }
  return [...items.values()]
}

const ximalayaAlbumUpdates: FeedInputAdapter = {
  input: 'channel', flows: ['F5'], format: 'json', fixedOrigin: XIMALAYA_MOBILE, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F5' || !XIMALAYA_ID.test(input)) return undefined
    const url = new URL('/mobile/v1/album/track/', XIMALAYA_MOBILE)
    url.search = new URLSearchParams({ albumId: input, pageId: '1', pageSize: String(XIMALAYA_PAGE_SIZE), isAsc: 'false' }).toString()
    return url
  },
  async readFixed(url, fetcher) {
    const album = url.searchParams.get('albumId')
    const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Ximalaya tracks returned HTTP ${response.status}`)
    const payload = record(await response.json())
    const data = record(payload?.data)
    const tracks = data?.list
    if (payload?.ret !== 0 || data?.pageId !== 1 || data.pageSize !== XIMALAYA_PAGE_SIZE
      || !Array.isArray(tracks) || tracks.length > XIMALAYA_PAGE_SIZE) {
      throw new Error('Ximalaya album tracks are unavailable')
    }
    const updates = new Map<string, ParsedFeedItem>()
    for (const value of tracks) {
      const track = record(value)
      const id = decimal(track?.trackId, XIMALAYA_ID)
      const title = text(track?.title)
      if (!track || decimal(track.albumId, XIMALAYA_ID) !== album || !id || !title) throw new Error('Invalid Ximalaya album track identity')
      if (track.isDraft === true || track.isPublic === false) continue
      if (track.isDraft !== false || track.isPublic !== true || track.status !== 1) throw new Error('Invalid Ximalaya album track status')
      const time = track.createdAt
      const publishedAt = typeof time === 'number' && Number.isSafeInteger(time) && time >= 1e12 && time < 1e13
        ? new Date(time).toISOString()
        : undefined
      if (!updates.has(id)) updates.set(id, { id, title, url: `https://www.ximalaya.com/sound/${id}`, ...(publishedAt && { publishedAt }) })
    }
    return [...updates.values()]
  },
}

/** Subscriptions and update reads scoped to a selected provider resource. */
export const wave4D03Inputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ...d03DocumentInputs,
  ['喜马拉雅专栏', ximalayaAlbumUpdates],
  ['豆瓣阅读', doubanReadInputs],
  ['简书', jianshuSubscription],
]

/** Fixed provider flows validated against publisher responses. */
export const wave4D03Routes: readonly FeedRoute[] = [sohuHotRoute, ifanrTopSearchRoute]

/** Source-native search without changing the existing latest and popular flows. */
export const wave4D03SearchRoutes: readonly NativeFeedSearchRoute[] = [
  wordpressSearch('量子位', QBITAI, qbitaiArticle),
  wordpressSearch('新智元', AIERA, (_, id) => aieraArticle(id)),
  yicaiSearch,
  sohuHotSearch,
  {
    sourceName: '起点中文网', flow: 'F5',
    resolve: query => new URL(`/so/${encodeURIComponent(query)}.html`, QIDIAN),
    parse: qidianSearch,
  },
]

function qbitDetailIdentity(url: string | undefined): { id: string; link: string } | undefined {
  if (!url) return undefined
  const value = URL.parse(url)
  const id = value && /\/([1-9]\d{0,14})\.html$/.exec(value.pathname)?.[1]
  const link = value && id ? qbitaiArticle({ url: value.href }, id) : undefined
  return id && link ? { id, link } : undefined
}

const QIDIAN_CHAPTER_PATH = /^\/chapter\/([1-9]\d{5,12})\/([1-9]\d{5,12})\/$/

function qidianChapter(url: string | undefined): [string, string] | undefined {
  const target = url && URL.parse(url)
  if (!target || target.origin !== QIDIAN || target.username || target.password) return undefined
  const match = QIDIAN_CHAPTER_PATH.exec(target.pathname)
  return match?.[1] && match[2] ? [match[1], match[2]] : undefined
}

const qidianChapterDetail: NativeFeedDetailRoute = {
  sourceName: '起点中文网', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const chapter = qidianChapter(item.url)
    if (!chapter || (item.id !== chapter[1] && item.id !== chapter.join(':'))) return undefined
    return new URL(`/chapter/${chapter.join('/')}/`, QIDIAN)
  },
  parse(body, item) {
    const identity = qidianChapter(item.url)
    if (!identity) return undefined
    const data = qidianPageData(body)
    const chapter = record(data?.chapterInfo)
    if (decimal(record(data?.bookInfo)?.bookId) !== identity[0] || decimal(chapter?.chapterId) !== identity[1]
      || chapter?.isBuy !== 1 || chapter.price !== 0 || chapter.fEnS !== 0) return undefined
    const html = text(chapter.content)
    return html ? { format: 'html', text: html } : undefined
  },
}

/** Public article bodies from original publisher pages and REST endpoints. */
export const wave4D03DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '新智元',
  resolve(item) {
    const id = decimal(item.id)
    if (!id) return undefined
    const url = new URL(`/wp-json/wp/v2/posts/${id}`, AIERA)
    url.searchParams.set('_fields', 'id,link,content')
    return url
  },
  parse(body, item) {
    const post = record(JSON.parse(body))
    const content = record(post?.content)
    if (decimal(post?.id) !== item.id || post?.link !== aieraArticle(item.id) || content?.protected !== false) return undefined
    const html = text(content.rendered)
    return html ? { format: 'html', text: html } : undefined
  },
}, {
  sourceName: '量子位', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const identity = qbitDetailIdentity(item.url)
    if (!identity) return undefined
    const url = new URL(`/wp-json/wp/v2/posts/${identity.id}`, QBITAI)
    url.searchParams.set('_fields', 'id,link,content')
    return url
  },
  parse(body, item) {
    const identity = qbitDetailIdentity(item.url)
    const post = record(JSON.parse(body))
    const content = record(post?.content)
    if (!identity || decimal(post?.id) !== identity.id || post?.link !== identity.link || content?.protected !== false) return undefined
    const html = text(content.rendered)
    return html ? { format: 'html', text: html } : undefined
  },
}, qidianChapterDetail, ...chineseArticleDetails]
