/** Public news rankings available on the publishers' rendered pages. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const benzinga = 'https://www.benzinga.com'
const benzingaHome = `${benzinga}/`
const benzingaArticlePath = '^/(?:[a-z][a-z0-9-]*/){1,3}\\d{2}/(?:0[1-9]|1[0-2])/([1-9]\\d{5,10})/[a-z0-9]+(?:-[a-z0-9]+)+/?$'
const marketWatch = 'https://www.marketwatch.com'
const marketWatchArticlePath = '^/story/[a-z0-9]+(?:-[a-z0-9]+)+$'
const economist = 'https://www.economist.com'
const economistHome = `${economist}/`

const benzingaTrending: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Benzinga Trending Stories requires a browser')
  const rows = await page.evaluate(({ origin, path }) => {
    if (location.origin !== origin || location.pathname !== '/') throw new Error('Unexpected Benzinga homepage')
    if (/^(?:Just a moment|Attention Required)/i.test(document.title)) return null
    const heading = [...document.querySelectorAll('h2')].find(node => node.textContent.trim() === 'Trending Stories')
    const header = heading?.closest('div.uppercase')
    const list = header?.nextElementSibling
    if (!list || !list.querySelector('h3') || !list.querySelector('h4')) throw new Error('Benzinga Trending Stories module unavailable')
    const idPattern = new RegExp(path)
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const entry of list.querySelectorAll('a[href] > h3, a[href] > h4')) {
      const link = entry.closest<HTMLAnchorElement>('a[href]')
      const url: URL | null = link ? URL.parse(link.href, origin) : null
      const id = url ? idPattern.exec(url.pathname)?.[1] : undefined
      const title = entry.textContent.trim().slice(0, 512)
      if (!url || url.origin !== origin || url.username || url.password || !id || !title || items.has(id)) {
        throw new Error('Invalid Benzinga Trending Stories entry')
      }
      items.set(id, { id, title, url: origin + url.pathname, summary: `Trending Stories · #${items.size + 1}` })
      if (items.size === 10) break
    }
    if (!items.size) throw new Error('Benzinga Trending Stories list has no articles')
    return [...items.values()]
  }, { origin: benzinga, path: benzingaArticlePath })
  if (!rows) throw new FeedPublicVerificationRequiredError()
  return rows
}

function newsDetail(origin: string, articlePath: string, numericId: boolean) {
  const pathMatcher = new RegExp(articlePath)
  const read: LocalFeedReader = async ({ page, args }) => {
    if (!page) throw new Error('Publisher detail requires a browser')
    const selected = typeof args.url === 'string' ? URL.parse(args.url) : null
    const match = selected && pathMatcher.exec(selected.pathname)
    if (!selected || selected.origin !== origin || selected.username || selected.password || selected.search || selected.hash || !match) {
      throw new Error('Invalid publisher article URL')
    }
    const id = numericId ? match[1] : selected.pathname
    if (!id) throw new Error('Invalid publisher article identity')
    await page.goto(selected.href)
    const item = await page.evaluate((url) => {
      if (location.href !== url) throw new Error('Unexpected publisher article')
      if (/^(?:Just a moment|Attention Required)/i.test(document.title) || document.getElementById('cmsg')) return null
      if (document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href !== url) return undefined
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        const value = script.textContent
        if (!value || value.length > 512 * 1024 || !value.includes('NewsArticle')) continue
        const data: unknown = JSON.parse(value)
        const records: readonly unknown[] = Array.isArray(data) ? data : [data]
        for (const value of records) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue
          const record = value as Record<string, unknown>
          if (record['@type'] !== 'NewsArticle' || record.url !== url || typeof record.headline !== 'string') continue
          const title = record.headline.trim().slice(0, 512)
          if (!title) continue
          const description = typeof record.description === 'string' ? record.description.trim() : ''
          const summary = (description || document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim())?.slice(0, 3000)
          if (record.isAccessibleForFree === true && typeof record.articleBody === 'string' && record.articleBody.trim()) {
            const doc = new DOMParser().parseFromString(record.articleBody, 'text/html')
            for (const node of doc.querySelectorAll('style, script, template')) node.remove()
            const content = doc.body.textContent.trim()
            if (content) return { title, content }
          }
          if (summary) return { title, summary }
        }
      }
      return undefined
    }, selected.href)
    if (item === null) throw new FeedPublicVerificationRequiredError()
    return item ? [{ id, url: selected.href, ...item }] : []
  }
  const escapedOrigin = origin.replaceAll('.', '\\.')
  return {
    input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, read,
      input: { kind: 'url', argument: 'url', pattern: escapedOrigin + articlePath.slice(1, -1) },
      parameters: [{ name: 'url', required: true }],
    },
  } as const
}

const marketWatchSearch: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('MarketWatch search requires a browser')
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query || query.length > 100) throw new Error('Invalid MarketWatch search query')
  const result = await page.evaluate(async (value) => {
    if (location.origin !== 'https://www.marketwatch.com') throw new Error('Unexpected MarketWatch page')
    if (document.getElementById('cmsg')) return null
    const params = new URLSearchParams({ searchTerm: value, tab: 'All News', pageNumber: '0' })
    const response = await fetch('/frontend-api/search?' + params.toString(), { redirect: 'error', signal: AbortSignal.timeout(7_000) })
    if (response.status === 401) return null
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('MarketWatch search unavailable')
    const body = await response.text()
    if (body.length > 1024 * 1024) throw new Error('MarketWatch search response exceeded its limit')
    const payload: unknown = JSON.parse(body)
    const data: unknown = payload && typeof payload === 'object' && 'data' in payload ? payload.data : undefined
    if (!Array.isArray(data)) throw new Error('Invalid MarketWatch search response')
    const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
    const values: readonly unknown[] = data
    for (const value of values.slice(0, 20)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const item = value as Record<string, unknown>
      const title = typeof item.headline === 'string' ? item.headline.trim().slice(0, 512) : ''
      const url: URL | null = typeof item.url === 'string' ? URL.parse(item.url) : null
      if (item['$type'] !== 'News.StoryCard' || !title || !url || url.origin !== location.origin || url.username || url.password
        || !/^\/story\/[a-z0-9]+(?:-[a-z0-9]+)+$/.test(url.pathname) || items.has(url.pathname)) continue
      const timestamp = item.timestampUtc
      const stamp = timestamp && typeof timestamp === 'object' && 'value' in timestamp && typeof timestamp.value === 'string'
        ? Date.parse(timestamp.value) : NaN
      items.set(url.pathname, {
        id: url.pathname, title, url: url.origin + url.pathname,
        ...(Number.isFinite(stamp) && { publishedAt: new Date(stamp).toISOString() }),
      })
    }
    if (data.length && !items.size) throw new Error('Invalid MarketWatch search articles')
    return [...items.values()]
  }, query)
  if (!result) throw new FeedPublicVerificationRequiredError()
  return result
}

const economistMostRead: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('The Economist Most Read requires a browser')
  const rows = await page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/') throw new Error('Unexpected Economist homepage')
    if (/^(?:Just a moment|Attention Required)/i.test(document.title) || document.getElementById('cmsg')) return null
    const heading = [...document.querySelectorAll('h2')].find(node => node.textContent.trim() === 'Stories most read by subscribers')
    let panel = heading?.parentElement
    for (let level = 0; panel && level < 4; level++, panel = panel.parentElement) {
      const headings = panel.querySelectorAll('h2')
      if (headings.length !== 1) break
      const lists = panel.querySelectorAll('ol')
      if (!lists.length) continue
      if (lists.length !== 1) break
      const list = lists[0]
      if (!list || list.start !== 1 || list.reversed) break
      const cards = [...list.querySelectorAll(':scope > li')]
      if (cards.length !== 5) break
      const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
      for (const [index, card] of cards.entries()) {
        const headline = card.querySelector('h3')
        const anchor = headline?.closest<HTMLAnchorElement>('a[href]') ?? headline?.querySelector<HTMLAnchorElement>('a[href]')
        const url: URL | null = anchor ? URL.parse(anchor.href, origin) : null
        const title = headline?.textContent.trim().slice(0, 512)
        if (!title || !url || url.origin !== origin || url.username || url.password || items.has(url.pathname)
          || !/^\/[a-z0-9-]+\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/.test(url.pathname)) {
          throw new Error('Invalid Economist Most Read article')
        }
        items.set(url.pathname, { id: url.pathname, title, url: origin + url.pathname, summary: `Most read by subscribers · #${index + 1}` })
      }
      return [...items.values()]
    }
    throw new Error('The Economist subscriber reading ranking unavailable')
  }, economist)
  if (!rows) throw new FeedPublicVerificationRequiredError()
  return rows
}

/** The publisher's Trending Stories module, retaining its displayed order. */
export const benzingaTrendingFeed = defineFeedSource('Benzinga', benzinga, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: benzingaHome, args: {}, read: benzingaTrending },
}, { publicVerificationUrl: benzingaHome, detail: newsDetail(benzinga, benzingaArticlePath, true) })

/** Publisher site search and article details for MarketWatch. */
export const marketWatchNewsOperations = defineFeedSource('MarketWatch', marketWatch, {}, {
  search: {
    flow: 'F4', command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: `${marketWatch}/`, args: {}, read: marketWatchSearch,
      input: { kind: 'query', argument: 'query', pattern: '[^\\u0000-\\u001f]{1,100}' },
      parameters: [{ name: 'query', required: true }],
    },
  },
  detail: newsDetail(marketWatch, marketWatchArticlePath, false),
})

/** The Economist homepage's five stories most read by subscribers. */
export const economistMostReadFeed = defineFeedSource('The Economist', economist, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: economistHome, args: {}, read: economistMostRead },
}, { publicVerificationUrl: economistHome })
