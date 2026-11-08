/** Publisher-syndicated Investing.com news and analysis in a clean browser session. */
import { defineFeedSource, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { appleMusicNativeFeed } from './d19-apple-music-native.ts'

function rss(origin: string, path: string, channelTitle: string, section: 'analysis' | 'news'): FeedCommand {
  const url = `${origin}${path}`
  return {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: url,
    networkOrigins: [origin], maxRequests: 1, fields: { publishedAt: 'publishedAt' },
    async read({ page, sessionFetch }) {
      if (!page || !sessionFetch) throw new Error('Investing.com RSS requires the anonymous browser transport')
      const response = await sessionFetch(url, { headers: { accept: 'application/rss+xml' } })
      if (!response.ok || !/^application\/rss\+xml(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
        throw new Error('Investing.com RSS unavailable')
      }
      const xml = await response.text()
      const items = await page.evaluate((input, expectedOrigin, expectedTitle, expectedSection) => {
        if (/<!DOCTYPE/i.test(input)) return null
        const feed = new DOMParser().parseFromString(input, 'application/xml')
        const child = (element: Element, key: string) => [...element.children].find(node => node.localName === key)
        const channel = feed.documentElement.tagName === 'rss' ? child(feed.documentElement, 'channel') : undefined
        const field = (element: Element, key: string) => child(element, key)?.textContent.trim()
        if (!channel || field(channel, 'title') !== expectedTitle || field(channel, 'link') !== expectedOrigin) return null

        const rows = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
        for (const item of channel.children) {
          if (rows.size >= 30) break
          if (item.localName !== 'item') continue
          const title = field(item, 'title')
          const link = field(item, 'link')
          if (!title || !link || link.length > 2048 || !URL.canParse(link)) continue
          const target = new URL(link)
          const id = /-([1-9]\d{0,15})$/.exec(target.pathname)?.[1]
          if (target.origin !== expectedOrigin || !target.pathname.startsWith(`/${expectedSection}/`) || !id
            || target.username || target.password || target.search || target.hash || rows.has(id)) continue
          const date = field(item, 'pubDate')
          const clock = date && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date) ? date : undefined
          const timestamp = date && / GMT$/.test(date) ? Date.parse(date) : NaN
          const publishedAt = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : clock
          rows.set(id, { id, title: title.slice(0, 512), url: target.href, ...(publishedAt && { publishedAt }) })
        }
        return [...rows.values()]
      }, xml, origin, channelTitle, section)
      if (!items?.length) throw new Error('Unrecognized Investing.com RSS response')
      return items
    },
  }
}

/** Recent publisher rankings and news feeds in the English and Simplified Chinese editions. */
export const wave4D19Feeds: readonly OpenCliFeedDescriptor[] = [
  appleMusicNativeFeed,
  defineFeedSource('Investing.com', 'https://www.investing.com', {
    F4: rss('https://www.investing.com', '/rss/286.rss', 'Most Popular Analysis', 'analysis'),
    F5: rss('https://www.investing.com', '/rss/news.rss', 'All News', 'news'),
  }),
  defineFeedSource('英为财情Investing.com', 'https://cn.investing.com', {
    F4: rss('https://cn.investing.com', '/rss/286.rss', '最热门财经评论与分析', 'analysis'),
    F5: rss('https://cn.investing.com', '/rss/news.rss', '所有资讯', 'news'),
  }),
]
