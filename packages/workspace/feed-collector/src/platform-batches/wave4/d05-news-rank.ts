/** The MarketWatch publisher's Most Popular article stream. */
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const marketWatchOrigin = 'https://www.marketwatch.com'
const articlePath = /^\/story\/[a-z0-9]+(?:-[a-z0-9]+)+$/

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function marketWatchMostPopular(body: string): readonly ParsedFeedItem[] {
  const entries = object(JSON.parse(body)).mostPopular
  if (!Array.isArray(entries) || !entries.length) throw new Error('Invalid MarketWatch Most Popular response')
  const seen = new Set<string>()
  return entries.slice(0, 10).map((value, index) => {
    const article = object(value)
    const { id, headline, timestampUtc } = article
    const url = typeof article.url === 'string' ? URL.parse(article.url) : null
    const stamp = typeof timestampUtc === 'string' ? Date.parse(timestampUtc) : NaN
    if (article.source !== 'marketwatch' || article.type !== 'article' || typeof id !== 'string' || !/^WP-MKTW-\d{10}$/.test(id)
      || typeof headline !== 'string' || !headline.trim() || !url || url.origin !== marketWatchOrigin
      || url.username || url.password || !articlePath.test(url.pathname) || !Number.isFinite(stamp) || seen.has(url.pathname)) {
      throw new Error('Invalid MarketWatch Most Popular entry')
    }
    seen.add(url.pathname)
    return {
      id: url.pathname, title: headline.trim().slice(0, 512), url: url.origin + url.pathname,
      publishedAt: new Date(stamp).toISOString(), summary: `Most Popular · #${index + 1}`,
    }
  })
}

/** Popular articles in the order served by MarketWatch's Dow Jones website API. */
export const marketWatchMostPopularRoute: FeedRoute = {
  sourceName: 'MarketWatch', flow: 'F4', url: 'https://api.wsj.net/api/mw-chute/mostpopular', parse: marketWatchMostPopular,
}
