/** Provider-specific recovery for public daily RSS and malformed article text. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { FeedHttpError } from '../../bounded-fetch.ts'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import { publicRoutes as publisherRoutes } from '../wave2/b06.ts'

const ARXIV_RSS = 'https://rss.arxiv.org/rss/cs.AI'
const ARXIV_LATEST = 'https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=20'
const LESSWRONG_RSS = 'https://www.lesswrong.com/feed.xml'
const jianshu = publisherRoutes.find(route => route.sourceName === '简书' && route.flow === 'F4')
if (!jianshu?.parse) throw new Error('Missing Jianshu trending parser')

async function document(fetcher: typeof fetch, url: string): Promise<string> {
  const response = await fetcher(url, { headers: { accept: 'application/atom+xml, application/rss+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new FeedHttpError(response.status, response.headers.get('retry-after'))
  return response.text()
}

const arxiv: FeedRoute = {
  sourceName: 'arXiv', flow: 'F5', url: ARXIV_RSS,
  read: {
    origins: ['https://rss.arxiv.org', 'https://export.arxiv.org'], maxRequests: 2,
    async collect(fetcher) {
      const daily = parseFeed(await document(fetcher, ARXIV_RSS), ARXIV_RSS)
      if (daily.length) return daily
      // The daily feed declares no announcements on weekends; the API retains recent submissions.
      const latest = parseFeed(await document(fetcher, ARXIV_LATEST), ARXIV_LATEST)
      if (!latest.length || latest.some(item => !/^https?:\/\/arxiv\.org\/abs\/\d{4}\.\d{4,5}(?:v[1-9]\d*)?$/.test(item.id))) {
        throw new Error('arXiv returned no valid recent AI submissions')
      }
      return latest
    },
  },
}

const lesswrong: FeedRoute = {
  sourceName: 'LessWrong', flow: 'F3', url: LESSWRONG_RSS,
  parse(body) {
    // Author text can contain XML 1.0 forbidden controls inside an otherwise valid RSS CDATA section.
    const repaired = body.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, section =>
      section.split('').filter(character => character.charCodeAt(0) >= 32 || '\t\n\r'.includes(character)).join(''))
    return parseFeed(repaired, LESSWRONG_RSS)
  },
}

/** Public fixed feeds with bounded provider-specific recovery and unchanged item identities. */
export const recoveredPublicFeeds: readonly FeedRoute[] = [
  arxiv, lesswrong,
  { sourceName: '雷峰网', flow: 'F5', url: 'https://www.leiphone.com/feed', alternateAddressOnReset: true },
  // Jianshu rejects the custom product User-Agent; retain the actual fetch runtime's identification.
  { sourceName: jianshu.sourceName, flow: jianshu.flow, url: jianshu.url, parse: jianshu.parse },
]
