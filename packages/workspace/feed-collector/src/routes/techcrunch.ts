/** TechCrunch's native WordPress search feed. */
import { parseRssFeed } from 'feedsmith'
import { parseFeed } from '../parse.ts'
import { publicArticleUrl } from '../public-article-reader.ts'
import type { NativeFeedSearchRoute } from '../public-api.ts'

const sourceName = 'TechCrunch'

function searchUrl(query: string): URL {
  const url = new URL('https://techcrunch.com/')
  url.search = new URLSearchParams({ s: query, feed: 'rss2' }).toString()
  return url
}

/** Return provider-ranked results with verified public article links. */
export const techCrunchNativeSearch: NativeFeedSearchRoute = {
  sourceName, flow: 'F5', accept: 'application/rss+xml, application/xml;q=0.9',
  resolve: searchUrl,
  parse(body, query) {
    if (!query) throw new Error('Missing TechCrunch search query')
    const expected = searchUrl(query)
    const items = parseFeed(body, expected.href)
    const self = parseRssFeed(body).atom?.links?.find(link => link.rel === 'self')?.href
    const url = self && URL.parse(self)
    if (!url || url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password || url.hash
      || url.searchParams.size !== 2 || url.searchParams.get('s') !== query || url.searchParams.get('feed') !== 'rss2') {
      throw new Error('TechCrunch returned a different search feed')
    }
    return items.flatMap(({ content: _content, ...item }) => {
      const canonical = publicArticleUrl(sourceName, item.url)
      return canonical ? [{ ...item, url: canonical.href }] : []
    })
  },
}
