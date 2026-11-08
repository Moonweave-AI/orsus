/** Public native recommendation pages and explicitly selected annual event charts. */
import { createHash } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const origin = 'https://www.jiqizhixin.com'
const chartPath = '/awards/2021/events'
const heading = '年度开源事件 TOP 10'
const recommendations = 'https://recommend.10jqka.com.cn/feed/api/v3/index?reqType=2&plat=g&time=0&gid=0'
const news = 'https://news.10jqka.com.cn'
const newsId = /^[1-9]\d{0,10}$/
const tiger = 'https://frontend-community.laohu8.com'
const tigerPicked = `${tiger}/v1/feed/picked?pageSize=20&pageCount=1&startFromId=0`
const tweetId = /^[1-9]\d{0,30}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseRecommendations(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload.errorCode !== 0 || !Array.isArray(payload.pageItems)) throw new Error('Invalid Tonghuashun recommendations')
  const seen = new Set<string>()
  const items = payload.pageItems.flatMap((value) => {
    const item = record(value)
    const info = record(item.info)
    if (info.subject !== 'news' || info.type !== 1) return []
    const id = text(item.itemId)
    const url = `${news}/m${id}/`
    if (!newsId.test(id) || BigInt(id) >= 100_000_000_000n || info.jumpUrl !== url || info.webrsid !== `seq_${id}`
      || !Array.isArray(item.combination)) throw new Error('Invalid Tonghuashun recommended article identity')
    const components = item.combination.map(record)
    const title = components.map(row => text(record(row.title).content) || text(record(row.simpleModule).title)).find(Boolean)
    const summary = components.map(row => text(record(row.abstract).content)).find(Boolean)
    const bar = components.map(row => record(row.bottomBar ?? record(row.simpleModule).bottomBar)).find(row => typeof row.time === 'number')
    const stamp = bar?.time
    const source = text(bar?.source)
    if (!title || typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp <= 0 || stamp > 8.64e15) {
      throw new Error('Incomplete Tonghuashun recommended article')
    }
    if (seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url, publishedAt: new Date(stamp).toISOString(),
      ...((source || summary) && { summary: [source, summary].filter(Boolean).join(' · ') }) }]
  })
  if (!items.length) throw new Error('Tonghuashun returned no readable recommended articles')
  return items
}

function encodedSeq(id: string): string {
  const check = id.split('').reduce((sum, digit) => sum + Number(digit), 0) % 10
  const digest = createHash('md5').update(`${id}${check}`).digest('hex')
  const value = (BigInt(id) * 2_147_483_647n % 100_000_000_000n).toString().padStart(11, '0')
  return `${digest.slice(0, 4)}${value}${check}${digest.slice(-3)}`
}

function newsIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): boolean {
  return newsId.test(item.id) && BigInt(item.id) < 100_000_000_000n && item.url === `${news}/m${item.id}/`
}

function tigerIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): boolean {
  return tweetId.test(item.id) && (item.url === `https://laohu8.com/post/${item.id}` || item.url === `https://www.laohu8.com/post/${item.id}`)
}

function parseTigerPicked(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const data = record(payload.data)
  if (payload.success !== true || payload.status !== '200' || !Array.isArray(data.list) || typeof data.bottom !== 'boolean') {
    throw new Error('Invalid Tiger native selected posts')
  }
  const seen = new Set<string>()
  const items = data.list.flatMap((value) => {
    const card = record(value)
    if (card.cardType !== 'TWEET') return []
    if (!Array.isArray(card.cardData)) throw new Error('Invalid Tiger selected post card')
    return card.cardData.flatMap((value) => {
      const post = record(value)
      const id = text(post.tweetId)
      const url = text(post.shareLink)
      if (!tigerIdentity({ id, url }) || card.cardId !== `TWEET.${id}`) throw new Error('Invalid Tiger selected post identity')
      if (post.auditStatus !== 'PASSED' || post.subscribersOnly === true && post.subscribersOnlyAccessible !== true) return []
      const digest = text(post.plainDigest)
      const title = text(post.title) || digest.split('\n')[0]?.slice(0, 200)
      const stamp = post.gmtCreate
      if (!title || typeof stamp !== 'number' || !Number.isFinite(stamp) || stamp <= 0 || stamp > 8.64e15) {
        throw new Error('Incomplete Tiger selected post')
      }
      if (seen.has(id)) return []
      seen.add(id)
      return [{ id, url, title, publishedAt: new Date(stamp).toISOString(),
        ...(digest && { summary: digest }) }]
    })
  })
  if (!items.length) throw new Error('Tiger returned no readable native selected posts')
  return items
}

/** Anonymous cold-start recommendations from the native 推荐 tab, without an invented account ID. */
export const newsFinanceRoutes: readonly FeedRoute[] = [{
  sourceName: '同花顺', flow: 'F1', url: recommendations,
  read: {
    origins: ['https://recommend.10jqka.com.cn'], maxRequests: 1,
    async collect(fetcher) {
      const response = await fetcher(recommendations, { redirect: 'error', headers: {
        accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT,
      } })
      if (!response.ok) throw new Error(`Tonghuashun recommendations returned HTTP ${response.status}`)
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Unreadable Tonghuashun recommendations')
      return parseRecommendations(await response.text())
    },
  },
}, {
  sourceName: '老虎社区', flow: 'F1', url: tigerPicked,
  read: {
    origins: [tiger], maxRequests: 1,
    async collect(fetcher) {
      const response = await fetcher(tigerPicked, { redirect: 'error', headers: {
        accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT,
      } })
      if (!response.ok) throw new Error(`Tiger native selected posts returned HTTP ${response.status}`)
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Unreadable Tiger native selected posts')
      return parseTigerPicked(await response.text())
    },
  },
}]

/** Exact recommended news bodies use the current native detail client's public encoded identifier. */
export const newsFinanceDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '同花顺', accept: 'application/json', userAgent: DEFAULT_USER_AGENT,
  referer: item => `${news}/m${item.id}/`,
  resolve: item => newsIdentity(item) ? new URL(`/mobile_api/news/article/v1/encoded/${encodedSeq(item.id)}`, news) : undefined,
  parse(body, item) {
    if (!newsIdentity(item)) return undefined
    const payload = record(JSON.parse(body))
    const article = record(record(payload.data).newsInfo)
    const content = text(article.content)
    if (payload.status_code !== 0 || article.seq !== item.id || article.encodedSeq !== encodedSeq(item.id)
      || article.title !== item.title || !content) throw new Error('Tonghuashun returned a different or unavailable article')
    return { text: content, format: 'html' }
  },
}, {
  sourceName: '老虎社区', accept: 'application/json', userAgent: DEFAULT_USER_AGENT,
  resolve: item => tigerIdentity(item) ? new URL('/v3/tweet/info', tiger) : undefined,
  postJson: item => tigerIdentity(item) ? JSON.stringify({ tweetId: item.id }) : undefined,
  parse(body, item) {
    if (!tigerIdentity(item)) return undefined
    const payload = record(JSON.parse(body))
    const post = record(payload.data)
    const content = text(post.html)
    const sameLink = post.link === item.url || post.link === `https://laohu8.com/post/${item.id}`
    if (payload.success !== true || payload.status !== '200' || post.tweetId !== item.id || !sameLink || post.readableState !== 1
      || post.subscribersOnly === true && post.subscribersOnlyAccessible !== true || !content) {
      throw new Error('Tiger returned a different or inaccessible post')
    }
    return { text: content, format: 'html' }
  },
}]

function chartUrl(input: string): URL | undefined {
  const url = URL.parse(input)
  if (!url || url.origin !== origin || url.username || url.password || url.pathname !== chartPath || url.hash
    || url.search && (url.searchParams.size !== 1 || url.searchParams.get('source') !== 'rss')) return undefined
  return new URL(`${chartPath}?source=rss`, origin)
}

async function readChart(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  if (chartUrl(url.href)?.href !== url.href) throw new Error('Invalid Machine Intelligence event chart')
  const response = await fetcher(url, { redirect: 'error', headers: {
    accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT, referer: `${origin}/`,
  } })
  if (!response.ok) throw new Error(`Machine Intelligence chart returned HTTP ${response.status}`)
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(await response.text())
  try {
    const doc = window.document
    const text = (node: Element | null) => node?.textContent.trim() ?? ''
    const title = doc.querySelector('.detail__text-block')
    const description = text(doc.querySelector('.detail__desc'))
    if (doc.title !== '2021年度榜单 ｜ 机器之心' || text(title?.querySelector('p') ?? null) !== heading
      || !text(title ?? null).includes('2021 年度评选') || !description.includes('以下十大事件以发生日期顺序排列')) {
      throw new Error('Machine Intelligence returned a different or unavailable chart')
    }
    const cards = [...doc.querySelectorAll('.event__content > .content__card-area > .event-card-area__card')]
    if (cards.length !== 10) throw new Error('Incomplete Machine Intelligence annual event chart')
    const numbers = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
    return cards.map((card, index) => {
      const title = text(card.querySelector('.card-title'))
      const time = text(card.querySelector('.card-left-time'))
      const body = card.querySelector('.card-content')
      if (!title.startsWith(`事件${numbers[index]}：`) || !/^2021年(?:[1-9]|1[0-2])月(?:[1-9]|[12]\d|3[01])?日?$/.test(time)
        || !body || !text(body)) throw new Error('Invalid Machine Intelligence annual event')
      const paragraphs = [...body.querySelectorAll('p')].map(node => text(node)).filter(Boolean)
      const content = paragraphs.length ? paragraphs.join('\n\n') : text(body)
      const tags = [...card.querySelectorAll('.card-tag')].map(node => text(node)).filter(Boolean)
      return { id: `awards:2021:events:${index + 1}`, title, url: `${origin}${chartPath}`,
        summary: `2021 · ${heading} · ${time} · 按发生日期排列`,
        content: { text: [title, time, tags.join('、'), content].filter(Boolean).join('\n\n'), format: 'text' as const } }
    })
  } finally {
    window.close()
  }
}

/** Reads a required annual event-chart URL; the year and provider ordering remain visible. */
export const newsFinanceInputs: readonly (readonly [string, FeedInputAdapter])[] = [['机器之心', {
  input: 'url', flows: ['F4'], format: 'json', fixedOrigin: origin, maxRequests: 1, accept: 'text/html',
  resolve: (input, flow) => flow === 'F4' ? chartUrl(input) : undefined,
  readFixed: readChart,
}]]
