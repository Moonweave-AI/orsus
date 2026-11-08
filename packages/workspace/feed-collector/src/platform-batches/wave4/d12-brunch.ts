/** Subscriptions to writer feeds advertised by public Brunchstory profiles. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'

const ORIGIN = 'https://brunch.co.kr'
const PROFILE = /^\/@[a-z0-9][a-z0-9_-]{1,31}$/i
const ID_PROFILE = /^\/@@[a-z0-9]{2,16}$/i
const RSS_PATH = /^\/rss\/@@([a-z0-9]{2,16})$/i

function officialUrl(value: string | undefined | null): URL | undefined {
  const url = value ? URL.parse(value) : null
  return url?.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

async function advertisedFeed(url: URL, fetcher: typeof fetch): Promise<URL | undefined> {
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(await response.text(), { url: url.href })
  try {
    const doc = window.document
    const canonical = officialUrl(doc.querySelector('link[rel="canonical"]')?.getAttribute('href'))
    if (canonical?.href !== url.href) throw new Error('Invalid Brunchstory writer identity')
    return officialUrl(doc.querySelector('link[rel="alternate"][type="application/rss+xml"]')?.getAttribute('href'))
  } finally {
    window.close()
  }
}

/** Read the official RSS for a public Brunchstory writer chosen by profile URL. */
export const brunchWriterSubscription: FeedInputAdapter = {
  input: 'url', flows: ['F2'], format: 'xml', fixedOrigin: ORIGIN, maxRequests: 2,
  resolve(input, flow) {
    const url = officialUrl(input)
    if (!url || flow !== 'F2') return undefined
    const path = url.pathname.replace(/\/$/, '')
    if (ID_PROFILE.test(path)) return new URL(`/rss${path}`, ORIGIN)
    return PROFILE.test(path) ? new URL(path, ORIGIN) : undefined
  },
  async readFixed(url, fetcher) {
    const feed = RSS_PATH.test(url.pathname) ? url : await advertisedFeed(url, fetcher)
    const id = feed && RSS_PATH.exec(feed.pathname)?.[1]
    if (!feed || !id) throw new Error('Missing Brunchstory writer RSS')
    const syndication = await fetcher(feed, { headers: { accept: 'application/rss+xml, application/xml, text/xml' } })
    const articlePath = new RegExp(`^/@@${id}/[1-9]\\d{0,12}$`)
    return parseFeed(await syndication.text(), feed.href).map((item) => {
      const article = officialUrl(item.url)
      if (!article || !articlePath.test(article.pathname)) throw new Error('Invalid Brunchstory article identity')
      return item
    })
  },
}
