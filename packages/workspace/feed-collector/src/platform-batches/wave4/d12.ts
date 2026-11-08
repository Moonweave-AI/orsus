/** Public article and forum feeds for Daum, Kaskus, and Mobile01. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedSearchRoute, RegisteredNativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { pocketCastsDetail, pocketCastsEpisodes, pocketCastsSearch } from './d12-pocket-casts.ts'
import { steamGameAnnouncements } from './d12-steam.ts'
import { itchDevlogDetail, itchProjectDevlogs } from './d12-itch.ts'
import { brunchWriterSubscription } from './d12-brunch.ts'
import { bahamutCreationSubscription } from './d12-bahamut-creation-subscription.ts'
import { mobileAuthorProfile, readMobileAuthor } from './d12-mobile01-author.ts'

const DAUM_CHANNEL_API = 'https://hades-cerberus.v.daum.net'
const DAUM_CHANNEL_RANK = '/charon/channel_home_ranking_latest/data'
const DAUM_MOBILE_FEED = 'https://m.daum.net/api/tiller/v2/m'
const DAUM_MOST_VIEWED_SLOT = 7844
const KASKUS = 'https://www.kaskus.co.id'
const MOBILE = 'https://www.mobile01.com'
const COMMUNITY_ID = /^[1-9]\d{0,8}$/
const KASKUS_THREADS = /^\/api\/(communities|users)\/([1-9]\d{0,8})\/threads$/
type KaskusSelection = { scope: 'communities' | 'users'; id: string } | { scope: 'hot' | 'search' }

function daumArticle(link: unknown): { id: string; url: string } | undefined {
  const id = typeof link === 'string' && /^https:\/\/v\.daum\.net\/v\/(\d{17})$/.exec(link)?.[1]
  return id ? { id, url: `https://v.daum.net/v/${id}` } : undefined
}

function parseDaumChannel(body: string): readonly ParsedFeedItem[] {
  const document: unknown = JSON.parse(body)
  if (!document || typeof document !== 'object' || !('items' in document) || !Array.isArray(document.items)) {
    throw new Error('Invalid Daum media channel')
  }
  const items: readonly unknown[] = document.items
  return items.map(daumChannelItem)
}

function daumChannelItem(value: unknown): ParsedFeedItem {
  const row = object(value)
  const article = daumArticle(row.pcLink)
  if (!article || typeof row.title !== 'string' || !row.title.trim()) throw new Error('Invalid Daum channel article')
  const date = typeof row.createDt === 'number' ? new Date(row.createDt) : undefined
  const publishedAt = date && Number.isFinite(date.valueOf()) ? date.toISOString() : undefined
  return { ...article, title: row.title, ...(publishedAt && { publishedAt }) }
}

function parseDaumChannelRank(body: string, publisher: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload) || payload.length > 5) throw new Error('Invalid Daum publisher ranking')
  const rows: readonly unknown[] = payload
  return rows.map((value, index) => {
    const row = object(value)
    const rank = index + 1
    if (row.cpId !== Number(publisher) || row.index !== rank || typeof row.pv !== 'number'
      || !Number.isSafeInteger(row.pv) || row.pv < 0) throw new Error('Invalid Daum publisher rank or identity')
    return { ...daumChannelItem(value), summary: `Publisher ranking #${rank} · ${row.pv} views` }
  })
}

function parseDaumMostViewed(body: string): readonly ParsedFeedItem[] {
  const envelope = object(JSON.parse(body))
  const slots = object(object(envelope.body).boxes).news
  if (object(envelope.status).code !== 200 || !Array.isArray(slots) || slots.length !== 1) {
    throw new Error('Invalid Daum mobile news feed')
  }
  const slot = object(slots[0])
  const data = object(slot.feeds).many_visit_news
  if (slot.code !== DAUM_MOST_VIEWED_SLOT || slot.type !== 'MANY_VISIT_NEWS_TEXT' || slot.hidden !== false
    || object(object(slot.items).op).slotTitle !== '많이 본 뉴스' || typeof data !== 'string') {
    throw new Error('Invalid Daum Most Viewed News section')
  }
  const rows: unknown = JSON.parse(data)
  if (!Array.isArray(rows) || rows.length > 5) throw new Error('Invalid Daum Most Viewed News list')
  const seen = new Set<string>()
  return rows.map((value: unknown, index): ParsedFeedItem => {
    const row = object(value)
    const rank = index + 1
    const article = typeof row.mobileLink === 'string' && daumArticle(row.mobileLink.replace(/\?f=m$/u, ''))
    const title = typeof row.title === 'string' && row.title.trim()
    if (!article || !title || row.contentUniqueKey !== `hamny-${article.id}` || seen.has(article.id)
      || object(row.combineAdditionalInfo).index !== rank) throw new Error('Invalid Daum Most Viewed News article or rank')
    seen.add(article.id)
    return { ...article, title, summary: `Most Viewed News #${rank}` }
  })
}

function mobileTopics(url: URL, body: string, board?: string): readonly ParsedFeedItem[] {
  return parseFeed(body, url.href).map((item) => {
    const link = item.url && new URL(item.url)
    const id = link && link.searchParams.get('t')
    if (!link || link.hostname !== 'www.mobile01.com' || link.port || link.username || link.password
      || link.pathname !== '/topicdetail.php' || !id || !COMMUNITY_ID.test(id)) {
      throw new Error('Invalid Mobile01 topic')
    }
    const forum = link.searchParams.get('f')
    if (!forum || !COMMUNITY_ID.test(forum) || (board && forum !== board)) throw new Error('Invalid Mobile01 forum')
    const canonical = new URL(`/topicdetail.php?f=${forum}&t=${id}`, MOBILE)
    return { ...item, id, url: canonical.href }
  })
}

const mobileHot = new URL('/rss/hottopics.xml', MOBILE)

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)) : {}
}

function parseKaskusThreads(body: string, selection: KaskusSelection): readonly ParsedFeedItem[] {
  const result = object(JSON.parse(body))
  const meta = object(result.meta)
  const { scope } = selection
  const limit = scope === 'communities' ? 20 : 5
  const page = scope === 'search' ? object(meta.pagination).page : meta.page
  const firstPage = scope === 'hot' ? typeof meta.cursor === 'string' : page === 1
  if (!Array.isArray(result.data) || result.data.length > limit || !firstPage) throw new Error('Invalid Kaskus thread page')
  const rows: readonly unknown[] = result.data
  const threads = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = object(value)
    const { id, title, slug, dateline } = row
    const matchesScope = 'id' in selection
      ? object(scope === 'communities' ? row.community : row.thread_starter).id === selection.id
      : scope === 'search' || typeof object(row.hot_thread_data).description === 'string'
    if (!matchesScope || typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)
      || typeof title !== 'string' || !title.trim() || typeof slug !== 'string' || !/^[a-z0-9-]+$/.test(slug)) {
      throw new Error('Invalid Kaskus thread or selection')
    }
    const date = typeof dateline === 'number' && dateline > 0 ? new Date(dateline * 1000) : undefined
    const publishedAt = date && Number.isFinite(date.valueOf()) ? date.toISOString() : undefined
    threads.set(id, { id, title, url: `${KASKUS}/thread/${id}/${slug}`, ...(publishedAt && { publishedAt }) })
  }
  return [...threads.values()]
}

/** Daum’s site-wide mobile chart, Mobile01’s syndicated hot topics and the Kaskus Hot Thread tab. */
export const wave4D12Routes: readonly FeedRoute[] = [
  { sourceName: 'Daum News', flow: 'F4', url: DAUM_MOBILE_FEED,
    postJson: JSON.stringify({ boxes: ['news'], slotCodes: [DAUM_MOST_VIEWED_SLOT], dataSetOptions: { useCache: 'false' } }),
    parse: parseDaumMostViewed },
  { sourceName: 'Mobile01', flow: 'F4', url: mobileHot.href, parse: body => mobileTopics(mobileHot, body) },
  { sourceName: 'Kaskus', flow: 'F4', url: `${KASKUS}/api/hot-threads?limit=5`, parse: body => parseKaskusThreads(body, { scope: 'hot' }) },
]

/** Public thread and podcast search. */
export const wave4D12SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'Kaskus', flow: 'F3',
  resolve(query) {
    const url = new URL('/api/search/threads', KASKUS)
    url.search = new URLSearchParams({ page: '1', searchterm: query, limit: '5', order: 'desc', content_safety: 'safe' }).toString()
    return url
  },
  parse: body => parseKaskusThreads(body, { scope: 'search' }),
}, pocketCastsSearch]

/** Published podcast descriptions and selected developer logs. */
export const wave4D12DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [pocketCastsDetail, itchDevlogDetail]

/** Read a selected publisher, author, or forum board. */
export const wave4D12Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Kakao Brunchstory', brunchWriterSubscription],
  ['Bahamut巴哈姆特', bahamutCreationSubscription],
  ['itch.io', itchProjectDevlogs],
  ['Pocket Casts', pocketCastsEpisodes],
  ['Steam', steamGameAnnouncements],
  ['Daum News', {
    input: 'account', flows: ['F4', 'F5'], format: 'json', fixedOrigin: DAUM_CHANNEL_API, parse: parseDaumChannel,
    resolve(input, flow) {
      if (!COMMUNITY_ID.test(input)) return undefined
      if (flow === 'F4') return new URL(`${DAUM_CHANNEL_RANK}?cpId=${input}&consumerId=media&size=5&hours=1`, DAUM_CHANNEL_API)
      if (flow === 'F5') return new URL(`/charon/media_home_news_all/data?cpId=${input}&size=30`, DAUM_CHANNEL_API)
    },
    async readFixed(url, fetcher) {
      const body = await (await fetcher(url)).text()
      if (url.pathname !== DAUM_CHANNEL_RANK) return parseDaumChannel(body)
      const publisher = url.searchParams.get('cpId')
      if (!publisher || !COMMUNITY_ID.test(publisher)) throw new Error('Invalid Daum publisher')
      return parseDaumChannelRank(body, publisher)
    },
  }],
  ['Mobile01', {
    input: 'community', inputByFlow: { F5: 'account' }, flows: ['F3', 'F5'], format: 'xml', fixedOrigin: MOBILE,
    resolve(input, flow) {
      if (flow === 'F5') return mobileAuthorProfile(input)
      if (flow === 'F3' && COMMUNITY_ID.test(input)) return new URL(`/rss/topiclist${input}.xml`, MOBILE)
    },
    readFixed: async (url, fetcher) => {
      if (url.pathname === '/userinfo.php') return readMobileAuthor(url, fetcher)
      const board = /^\/rss\/topiclist([1-9]\d{0,8})\.xml$/.exec(url.pathname)?.[1]
      if (!board) throw new Error('Invalid Mobile01 forum')
      const response = await fetcher(url)
      return mobileTopics(url, await response.text(), board)
    },
  }],
  ['Kaskus', {
    input: 'community', inputByFlow: { F5: 'account' }, flows: ['F3', 'F5'], format: 'json', fixedOrigin: KASKUS,
    resolve(input, flow) {
      if (!COMMUNITY_ID.test(input) || (flow !== 'F3' && flow !== 'F5')) return undefined
      const scope = flow === 'F3' ? 'communities' : 'users'
      const limit = flow === 'F3' ? 20 : 5
      return new URL(`/api/${scope}/${input}/threads?limit=${limit}&page=1`, KASKUS)
    },
    async readFixed(url, fetcher) {
      const selection = KASKUS_THREADS.exec(url.pathname)
      const scope = selection?.[1]
      const id = selection?.[2]
      if ((scope !== 'communities' && scope !== 'users') || !id) throw new Error('Invalid Kaskus selection')
      const response = await fetcher(url)
      return parseKaskusThreads(await response.text(), { scope, id })
    },
  }],
])
