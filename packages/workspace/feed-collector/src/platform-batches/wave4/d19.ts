/** Official selected Chinese Investing.com news feeds. */
import { SyntaxValidator } from 'fast-xml-validator'
import { parseFeed } from 'feedsmith'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://cn.investing.com'
const SECTIONS = [
  { key: 'forex', path: '/rss/news_1.rss', title: '外汇资讯' },
  { key: 'stocks', path: '/rss/news_25.rss', title: '股票股市资讯' },
  { key: 'economy', path: '/rss/news_14.rss', title: '宏观与市场资讯' },
  { key: 'indicators', path: '/rss/news_95.rss', title: '经济指标资讯' },
  { key: 'crypto', path: '/rss/news_301.rss', title: '虚拟货币最新消息_今日加密数字货币资讯' },
] as const

const chineseInvestingSections: FeedInputAdapter = {
  input: 'community', flows: ['F2'], format: 'xml', fixedOrigin: ORIGIN,
  resolve(input, flow) {
    const key = input.trim().toLowerCase()
    const section = SECTIONS.find(item => item.key === key || item.title === key)
    return flow === 'F2' && section ? new URL(section.path, ORIGIN) : undefined
  },
  async readFixed(url, fetcher) {
    const section = SECTIONS.find(item => item.path === url.pathname)
    if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash || !section) throw new Error('Invalid Investing.com RSS section')
    const response = await fetcher(url, { headers: { accept: 'application/rss+xml' } })
    if (!response.ok || !/^application\/rss\+xml(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      throw new Error('Investing.com RSS is unavailable')
    }
    const body = await response.text()
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) throw new Error('Invalid Investing.com RSS declaration')
    SyntaxValidator.validate(body)
    const result = parseFeed(body)
    if (result.format !== 'rss' || result.feed.title !== section.title || result.feed.link !== ORIGIN) {
      throw new Error('Unexpected Investing.com RSS section')
    }
    const rows = new Map<string, ParsedFeedItem>()
    for (const item of result.feed.items ?? []) {
      const link = typeof item.link === 'string' && URL.parse(item.link)
      const title = item.title?.trim()
      if (!link || link.origin !== ORIGIN || !title || link.username || link.password || link.search || link.hash) continue
      const id = /^\/news\/[a-z-]+\/article-(?:[A-Z0-9]+-)?([1-9]\d{0,15})$/.exec(link.pathname)?.[1]
      if (!id || rows.has(id)) continue
      const date = item.pubDate
      const publishedAt = date && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date) ? date : undefined
      rows.set(id, { id, title: title.slice(0, 512), url: link.href, ...(publishedAt && { publishedAt }) })
      if (rows.size === 30) break
    }
    if (result.feed.items?.length && !rows.size) throw new Error('Unrecognized Investing.com RSS entries')
    return [...rows.values()]
  },
}

/** F2 resource selectors for publisher-syndicated news sections in the Simplified Chinese edition. */
export const wave4D19Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([['英为财情Investing.com', chineseInvestingSections]])
