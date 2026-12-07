/** Official travel rankings, publisher newsrooms, and selected Taiwan ticker news. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'
import { expediaPressReleaseDetail, expediaPressReleases } from './d11-expedia-releases.ts'
import { blockworksPublicReportDetails } from './d11-finance.ts'
import { attribute, classText, element, elements, hasClass, text } from './d11-html.ts'
import { AP_HOME, EXPEDIA_ISLANDS, apMostRead, expediaIslandRanking } from './d11-public-rankings.ts'
import { yahooFinanceDetails } from './d11-yahoo.ts'

export { wave4D11FinanceInputs as wave4D11FinancePublisherInputs } from './d11-finance.ts'
export { wave4D11YahooInputs } from './d11-yahoo.ts'

const BOOKING_ORIGIN = 'https://news.booking.com'
const BOOKING_PRESS = `${BOOKING_ORIGIN}/feed/`
const BOOKING_CITY_AWARDS = new Map([
  ['2025', '/bookingcom-reveals-the-worlds-most-welcoming-cities-for-2025/'],
  ['2026', '/bookingcom-announces-the-worlds-most-welcoming-cities-for-2026/'],
])
const YELP = 'https://www.yelp.com'
const YELP_RESTAURANT_YEARS = new Map([
  ['2025', 'Yelp’s Top 100 US Restaurants 2025'],
  ['2026', 'Top 100 US Restaurants 2026'],
])
const TRIPADVISOR_PRESS = 'https://tripadvisor.mediaroom.com'
const TRIPADVISOR = 'https://www.tripadvisor.com'
const TRIPADVISOR_FORUM = /^\/ShowForum-g([1-9]\d{0,11})-i([1-9]\d{0,11})-[A-Za-z0-9_.-]{1,220}\.html$/
const TRIPADVISOR_TOPIC = /^\/ShowTopic-g([1-9]\d{0,11})-i([1-9]\d{0,11})-k([1-9]\d{0,11})-[A-Za-z0-9_.-]{1,280}\.html$/
const TRIPADVISOR_AWARDS = new Map([
  ['2025/beaches', '/2025-02-18-Paradise-Found-Tripadvisor-Names-Worlds-Best-Beaches-in-Travelers-Choice-Awards'],
  ['2026/beaches', '/2026-02-17-Top-Beaches-2026-Tripadvisor-Travelers-Choice-Awards-Worlds-Best'],
  ['2026/hotels', '/2026-06-09-Tripadvisor-Announces-Its-2026-Travelers-Choice-Awards-Best-of-the-Best-Hotels-Winners,-Revealing-the-Worlds-Most-Memorable-Stays'],
])
const AIRBNB_REPORT = new URL('https://news.airbnb.com/en-uk/summertraveltrends')
const AIRBNB_GROUPS = new Map([
  ['2026/uk-rural', { heading: 'Top trending UK rural destinations', tag: 'p', label: 'UK rural destinations' }],
  ['2026/uk-city-fringe', { heading: "The rise of 'City-Fringe' Summers", tag: 'h2', label: 'UK city-fringe destinations' }],
])
const SKYSCANNER_REPORT = 'https://www.partners.skyscanner.net/news-case-studies/horizons-2026-top-trending-destinations'
const SKYSCANNER_NEWS = new URL('https://www.partners.skyscanner.net/news-case-studies/rss.xml')
const SKYSCANNER_DATA = 'https://datawrapper.dwcdn.net'
const SKYSCANNER_TABLES = new Map([
  ['2026/emea/searches', '/w9JFB/4/dataset.csv'], ['2026/emea/growth', '/5rY9P/3/dataset.csv'],
  ['2026/apac/searches', '/I553w/3/dataset.csv'], ['2026/apac/growth', '/0Fm23/2/dataset.csv'],
  ['2026/amer/searches', '/iIT4F/2/dataset.csv'], ['2026/amer/growth', '/HsQz0/2/dataset.csv'],
])
type Element = DefaultTreeAdapterTypes.Element

function canonicalArticleUrl(href: string): string | undefined {
  const url = URL.parse(href, BOOKING_ORIGIN)
  if (!url || url.origin !== BOOKING_ORIGIN || url.username || url.password
    || !/^\/(?:[a-z0-9]{2}(?:-[a-z0-9]{2,4})?\/)?[a-z0-9-]+\/$/.test(url.pathname)) return undefined
  return `${BOOKING_ORIGIN}${url.pathname}`
}

function parseBookingPress(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const item of parseFeed(body, BOOKING_PRESS)) {
    const canonical = item.url && canonicalArticleUrl(item.url)
    if (!canonical || items.has(canonical)) continue
    const { summary, ...article } = item
    // The Press RSS description carries the article HTML; Presspage supplies the teaser separately.
    items.set(canonical, {
      ...article, id: canonical, url: canonical,
      ...(!article.content && summary && { content: { text: summary, format: 'html' } }),
    })
  }
  if (items.size === 0) throw new Error('Booking.com Press returned no recognized articles')
  return [...items.values()]
}

function publishedDate(row: Element): string | undefined {
  const day = classText(row, 'pp_date_day')
  const month = classText(row, 'pp_date_month')
  const year = classText(row, 'pp_date_year')
  if (!/^\d{1,2}$/.test(day) || !/^[A-Z][a-z]{2}$/.test(month) || !/^\d{4}$/.test(year)) return undefined
  const time = Date.parse(`${day} ${month} ${year} UTC`)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined
}

function parseBookingSearch(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  if (classText(page, 'search_maintitle') !== 'Search within Booking.com: Press') throw new Error('Invalid Booking.com Press search page')
  if (classText(page, 'div_resultmsg').startsWith('Sorry, your search returned zero results (')) return []
  const results = element(page, node => node.tagName === 'table' && hasClass(node, 'table_search_releases'))
  if (!results) throw new Error('Missing Booking.com Press search results')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(results)) {
    if (row.tagName !== 'td' || !hasClass(row, 'td_content')) continue
    const titleBlock = element(row, node => hasClass(node, 'pp_search_result_title'))
    const link = titleBlock && element(titleBlock, node => node.tagName === 'a')
    const href = link && attribute(link, 'href')
    const url = href && canonicalArticleUrl(href)
    const title = link && text(link, 'pp_search_result_subtitle')
    if (!url || !title || items.has(url)) continue
    const publishedAt = publishedDate(row)
    const preview = element(row, node => hasClass(node, 'searchresult_text'))
    const summary = preview && text(preview, 'searchresult_readmore')
    items.set(url, { id: url, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
  }
  if (!items.size) throw new Error('Booking.com Press returned no recognized search results')
  return [...items.values()]
}

function parseBookingArticle(body: string, expected: string): FeedItemBody | undefined {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const href = canonical && attribute(canonical, 'href')
  if (!href || canonicalArticleUrl(href) !== expected) return undefined
  const article = element(page, node => node.tagName === 'article' && hasClass(node, 'div_text_companyprofile'))
  if (!article) return undefined
  const blocks = [...elements(article)].filter(node => hasClass(node, 'text_companyprofile'))
  const content = blocks.map(block => serialize(block).trim()).filter(Boolean).join('\n')
  return content ? { text: content, format: 'html' } : undefined
}

function bookingCityAwards(body: string, url: URL): readonly ParsedFeedItem[] {
  const year = /-(202[56])\/$/.exec(url.pathname)?.[1]
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const canonicalHref = canonical && attribute(canonical, 'href')
  const article = element(page, node => node.tagName === 'article' && hasClass(node, 'div_text_companyprofile'))
  if (!year || BOOKING_CITY_AWARDS.get(year) !== url.pathname || !article || !canonicalHref
    || canonicalArticleUrl(canonicalHref) !== url.href
    || !classText(article, 'title_companyprofile').endsWith(`Most Welcoming Cities for ${year}`)) {
    throw new Error('Invalid Booking.com Most Welcoming Cities release')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const block of elements(article)) {
    if (!hasClass(block, 'text_companyprofile')) continue
    const heading = element(block, node => node.tagName === 'h3')
    if (!heading) continue
    const link = element(heading, node => node.tagName === 'a')
    const href = link && attribute(link, 'href')
    const city = href && URL.parse(href)
    const identity = city && /^\/(?:resorts\/)?city\/([a-z]{2}\/[a-z0-9-]+)\.html$/.exec(city.pathname)?.[1]
    const title = text(heading)
    const html = serialize(block).trim()
    if (!city || city.origin !== 'https://www.booking.com' || city.username || city.password || !identity || !title
      || !element(block, node => node.tagName === 'p' && text(node).length > 0) || items.has(identity)) {
      throw new Error('Invalid Booking.com city award entry')
    }
    items.set(identity, { id: `${year}:${identity}`, title, url: `${city.origin}${city.pathname}`,
      summary: `Booking.com Most Welcoming Cities ${year} · #${items.size + 1}`,
      content: { text: html, format: 'html' },
    })
  }
  if (items.size !== 10) throw new Error('Incomplete Booking.com Most Welcoming Cities ranking')
  return [...items.values()]
}

function awardReleaseTitle(title: string, category: string): boolean {
  if (category === 'hotels') return /Travelers' Choice Awards: Best of the Best Hotels Winners\b/.test(title)
  return new RegExp(
    String.raw`Top Beaches \d{4}: Tripadvisor Travelers' Choice Awards World's Best\b|Tripadvisor Names W`
    + String.raw`orld's Best Beaches in Travelers' Choice Awards\b`,
    '',
  ).test(title)
}

function awardItem(row: Element, year: string, category: string, rank: number): ParsedFeedItem {
  const link = element(row, node => node.tagName === 'a')
  const href = link && attribute(link, 'href')
  let url = href ? URL.parse(href) : null
  if (url && ['https://edge.prnewswire.com', 'https://c212.net'].includes(url.origin) && url.pathname === '/c/link/') {
    url = URL.parse(url.searchParams.get('u') ?? '')
  }
  const review = category === 'hotels' ? 'Hotel_Review' : 'Attraction_Review'
  const id = url && (/^\/([1-9]\d{0,12})\/?$/.exec(url.pathname)?.[1]
    ?? new RegExp(`^/${review}-g[1-9][0-9]{0,12}-d([1-9][0-9]{0,12})(?:-|$)`).exec(url.pathname)?.[1])
  const title = link && text(link)
  if (!title || !id || !url || !['https://www.tripadvisor.com', 'https://tripadvisor.com'].includes(url.origin)
    || url.username || url.password) throw new Error('Invalid Tripadvisor award entry')
  return {
    id: `${year}:${category}:${id}`,
    title,
    url: `${url.origin}${url.pathname}`,
    summary: `Travelers’ Choice ${year} · World ${category} · #${rank}`,
  }
}

function awardRows(body: string, year: string, category: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const article = element(page, node => hasClass(node, 'wd_news_body'))
  if (!article || !awardReleaseTitle(classText(page, 'wd_title'), category)) throw new Error('Invalid Tripadvisor award release')
  const blocks = article.childNodes.filter(node => defaultTreeAdapter.isElementNode(node))
  const label = category === 'hotels' ? "The rest of the World's Top 10 Hotels:" : `Top 10 Beaches in the World for ${year}`
  const heading = blocks.findIndex(block => block.tagName === 'p' && text(block) === label)
  if (heading < 0) throw new Error('Missing world ranking in Tripadvisor award release')
  const afterHeading = blocks.slice(heading + 1)
  const list = afterHeading[0]
  const nextHeading = afterHeading.findIndex(block => block.tagName === 'p' && /^Top \d+ Beaches\b/.test(text(block)))
  const section = nextHeading < 0 ? afterHeading : afterHeading.slice(0, nextHeading)
  const rows = category === 'hotels'
    ? (list?.tagName === 'ol' ? list.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)).filter(row => row.tagName === 'li') : [])
    : section.filter(row => row.tagName === 'p' && /^\d+\.\s/.test(text(row)))
  if (rows.length !== 10 || (category === 'beaches' && rows.some((row, index) => !text(row).startsWith(`${index + 1}. `)))) {
    throw new Error('Incomplete world ranking in Tripadvisor award release')
  }
  const items = rows.map((row, index) => awardItem(row, year, category, index + 1))
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Duplicate Tripadvisor award entries')
  return items
}

function airbnbRanks(body: string, input: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const group = AIRBNB_GROUPS.get(input)
  if (!canonical || attribute(canonical, 'href') !== AIRBNB_REPORT.href || !group) throw new Error('Invalid Airbnb summer travel report')
  const heading = element(page, node => node.tagName === group.tag && text(node) === group.heading)
  const siblings = heading?.parentNode?.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)) ?? []
  const following = heading ? siblings.slice(siblings.indexOf(heading) + 1) : []
  const tableBlock = following.find(node => ['figure', 'h2'].includes(node.tagName))
  if (tableBlock?.tagName !== 'figure') throw new Error('Missing Airbnb destination ranking')
  const table = element(tableBlock, node => node.tagName === 'table')
  const rows = table ? [...elements(table)].filter(node => node.tagName === 'tr').map(row =>
    row.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)).filter(node => ['td', 'th'].includes(node.tagName)).map(cell => text(cell))) : []
  const [header, ...data] = rows
  if (header?.[0] !== 'Destination' || header[1] !== 'YoY Search Growth (Summer 2026)' || data.length !== 5) {
    throw new Error('Invalid Airbnb destination ranking table')
  }
  let previous = Infinity
  return data.map(([title, growth], index) => {
    const percentage = growth && /^\+(\d+)%$/.exec(growth)?.[1]
    if (!title || !percentage || Number(percentage) > previous) throw new Error('Invalid Airbnb destination rank')
    previous = Number(percentage)
    return { id: `${input}:${title}`, title, url: AIRBNB_REPORT.href,
      summary: `#${index + 1} · ${group.label} · Summer 2026 YoY search growth ${growth}`,
    }
  })
}

function skyscannerRanks(body: string, selection: string): readonly ParsedFeedItem[] {
  const market = selection.split('/')[1]?.toUpperCase()
  const growth = selection.endsWith('/growth')
  const metric = growth ? 'YoY Redirects' : 'Searches'
  const [header, ...data] = body.trimEnd().split(/\r?\n/).map(line => line.split('\t'))
  const metricIndex = header?.indexOf(metric) ?? -1
  if (!market || !header || (header[0] !== 'Destination' && header[0] !== '') || metricIndex < 1
    || data.length < 9 || data.length > 10) throw new Error('Invalid Skyscanner Horizons dataset')
  let previous = Infinity
  return data.map((row, index) => {
    const title = row[0]?.replace(/^:[a-z]{2}:\s*/i, '').trim()
    const value = row[metricIndex]?.trim()
    const amount = value && (growth ? /^\d+%$/.test(value) : /^\d{1,3}(?:,\d{3})*$/.test(value))
      ? Number(value.replaceAll(/[,%]/g, '')) : NaN
    if (!title || row.length !== header.length || !Number.isFinite(amount) || amount > previous) throw new Error('Invalid Skyscanner destination rank')
    previous = amount
    return { id: `${selection}:${title}`, title, url: SKYSCANNER_REPORT,
      summary: `#${index + 1} · Horizons 2026 · ${market} · ${metric} ${value}`,
    }
  })
}

function skyscannerNews(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const item of parseFeed(body, SKYSCANNER_NEWS.href)) {
    const url = skyscannerArticleUrl(item.url)
    if (!url) continue
    const summary = item.summary ? text(parse(item.summary)) : undefined
    if (!items.has(url)) items.set(url, {
      id: url, title: item.title, url,
      ...(item.publishedAt !== undefined && { publishedAt: item.publishedAt }),
      ...(summary !== undefined && { summary }),
    })
  }
  if (!items.size) throw new Error('Missing Skyscanner Partner News articles')
  return [...items.values()]
}

function skyscannerArticleUrl(value: unknown): string | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== SKYSCANNER_NEWS.origin || url.username || url.password
    || !/^\/news-case-studies\/[a-z0-9-]+\/?$/.test(url.pathname)) return undefined
  return `${url.origin}${url.pathname.replace(/\/$/, '')}`
}

function parseSkyscannerSearch(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!payload || typeof payload !== 'object' || !('results' in payload) || !Array.isArray(payload.results)) {
    throw new Error('Invalid Skyscanner Partners search response')
  }
  const items = new Map<string, ParsedFeedItem>()
  const results: readonly unknown[] = payload.results
  for (const value of results) {
    if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'BLOG_POST'
      || !('title' in value) || typeof value.title !== 'string' || !('url' in value)) continue
    const url = skyscannerArticleUrl(value.url)
    const title = text(parse(value.title))
    const summary = 'description' in value && typeof value.description === 'string' ? text(parse(value.description)) : ''
    if (!url || !title || items.has(url)) continue
    items.set(url, { id: url, title, url, ...(summary && { summary }) })
  }
  return [...items.values()]
}

function parseSkyscannerArticle(body: string, expected: string): FeedItemBody | undefined {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  if (!canonical || skyscannerArticleUrl(attribute(canonical, 'href')) !== expected) return undefined
  const article = element(page, node => node.tagName === 'article' && hasClass(node, 'blog-post'))
  const content = article && element(article, node => attribute(node, 'id') === 'hs_cos_wrapper_post_body')
  return content && text(content) ? { text: serialize(content).trim(), format: 'html' } : undefined
}

function yelpBusinessId(url: URL): string | undefined {
  const segment = /^\/biz\/([A-Za-z0-9_%\-]{2,450})\/?$/.exec(url.pathname)?.[1]
  if (!segment) return undefined
  let id: string
  try {
    id = decodeURIComponent(segment)
  } catch (error) {
    throw new Error('Invalid Yelp business link encoding', { cause: error })
  }
  return /^[\p{L}\p{N}\p{M}_-]{2,150}$/u.test(id) ? encodeURIComponent(id) : undefined
}

function yelpRestaurantAwards(body: string, expected: URL): readonly ParsedFeedItem[] {
  const year = /^\/article\/top-100-us-restaurants-(202[56])$/.exec(expected.pathname)?.[1]
  const page = expected.hash === '' ? 1 : Number(/^#page=(10|[2-9])$/.exec(expected.hash)?.[1])
  if (expected.origin !== YELP || !year || expected.search || !Number.isInteger(page)) throw new Error('Invalid Yelp award selector')
  const publication = `${YELP}${expected.pathname}`
  const doc = parse(body)
  const canonical = element(doc, node => node.tagName === 'meta' && attribute(node, 'property') === 'og:url')
  const heading = element(doc, node => node.tagName === 'h1' && text(node) === YELP_RESTAURANT_YEARS.get(year))
  if (!canonical || attribute(canonical, 'content') !== publication || !heading) throw new Error('Invalid Yelp award edition')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const row of elements(doc)) {
    if (row.tagName !== 'h2' && (page === 1 || row.tagName !== 'p')) continue
    const rank = Number(/^([1-9]\d{0,2})\.\s/.exec(text(row))?.[1])
    if (!rank || rank > page * 10) continue
    const link = element(row, node => node.tagName === 'a')
    const href = link && attribute(link, 'href')
    const url = href && URL.parse(href, YELP)
    const title = link && text(link)
    const id = url && yelpBusinessId(url)
    // The 2025 publication uses HTTP links for some businesses; always return HTTPS.
    if (!url || (url.origin !== YELP && url.origin !== 'http://www.yelp.com') || url.username || url.password || !id || !title
      || rank !== seen.size + 1 || seen.has(id)) throw new Error('Invalid Yelp award entry')
    seen.add(id)
    if (rank > (page - 1) * 10) items.push({ id, title, url: `${YELP}/biz/${id}`, summary: `#${rank} · Yelp Top 100 US Restaurants ${year}` })
  }
  if (items.length !== 10) throw new Error('Incomplete Yelp award list')
  return items
}

function tripadvisorForumUrl(input: string): URL | undefined {
  const url = URL.parse(input)
  if (url?.origin === TRIPADVISOR && !url.username && !url.password && !url.search && !url.hash
    && TRIPADVISOR_FORUM.test(url.pathname)) return url
}

function tripadvisorTopics(body: string, selected: URL): readonly ParsedFeedItem[] {
  const forum = TRIPADVISOR_FORUM.exec(selected.pathname)
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const href = canonical && attribute(canonical, 'href')
  if (!forum || !href || tripadvisorForumUrl(href)?.href !== selected.href) throw new Error('Invalid Tripadvisor forum identity')
  const table = element(page, (node) => {
    if (node.tagName !== 'table') return false
    const headings = [...elements(node)].filter(child => child.tagName === 'th').map(child => text(child).toLowerCase())
    return headings.includes('forum') && headings.includes('topic') && headings.includes('replies') && headings.includes('last post')
  })
  if (!table) throw new Error('Tripadvisor forum topic table unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(table)) {
    if (row.tagName !== 'tr') continue
    for (const link of elements(row)) {
      const href = link.tagName === 'a' && attribute(link, 'href')
      const url = href ? URL.parse(href, selected) : null
      const topic = url?.origin === TRIPADVISOR && !url.username && !url.password && TRIPADVISOR_TOPIC.exec(url.pathname)
      const title = topic && text(link)
      if (!url || !topic || topic[1] !== forum[1] || topic[2] !== forum[2] || !topic[3] || !title || items.has(topic[3])) continue
      items.set(topic[3], { id: topic[3], title, url: `${TRIPADVISOR}${url.pathname}` })
      break
    }
    if (items.size === 20) break
  }
  if (!items.size) throw new Error('No topics in the selected Tripadvisor forum')
  return [...items.values()]
}

/** Read one ten-rank group from a selected edition of Yelp's annual US restaurant awards. */
export const wave4D11YelpInputs: readonly (readonly [string, FeedInputAdapter])[] = [['Yelp', {
  input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: YELP, maxRequests: 1,
  resolve(input, flow) {
    const match = /^(202[56])(?:\/(10|[1-9]))?$/.exec(input)
    if (flow !== 'F4' || !match?.[1]) return undefined
    const url = new URL(`/article/top-100-us-restaurants-${match[1]}`, YELP)
    if (match[2] && match[2] !== '1') url.hash = `page=${match[2]}`
    return url
  },
  async readFixed(url, fetcher) {
    const publication = new URL(url)
    publication.hash = ''
    const response = await fetcher(publication, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Yelp award request returned HTTP ${response.status}`)
    return yelpRestaurantAwards(await response.text(), url)
  },
}]]

/** Read the first topic table in a selected public Tripadvisor destination forum. */
export const tripadvisorForumInputs: readonly (readonly [string, FeedInputAdapter])[] = [['Tripadvisor', {
  input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: TRIPADVISOR, maxRequests: 1,
  resolve: (input, flow) => flow === 'F3' ? tripadvisorForumUrl(input) : undefined,
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Tripadvisor forum request returned HTTP ${response.status}`)
    return tripadvisorTopics(await response.text(), url)
  },
}]]

/** Read a provider's official travel ranking for the selected award year. */
export const wave4D11Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([['Booking.com', {
  input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: BOOKING_ORIGIN,
  resolve(input) {
    const path = BOOKING_CITY_AWARDS.get(input)
    return path ? new URL(path, BOOKING_ORIGIN) : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    return bookingCityAwards(await response.text(), url)
  },
}], ['Tripadvisor', {
  input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: TRIPADVISOR_PRESS, maxRequests: 1,
  resolve(input) {
    const path = TRIPADVISOR_AWARDS.get(input)
    return path ? new URL(path, TRIPADVISOR_PRESS) : undefined
  },
  async readFixed(url, fetcher) {
    const selection = [...TRIPADVISOR_AWARDS].find(([, path]) => url.href === new URL(path, TRIPADVISOR_PRESS).href)?.[0]
    const [year, category] = selection?.split('/') ?? []
    if (!year || !category) throw new Error('Invalid Tripadvisor award selector')
    const release = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    return awardRows(await release.text(), year, category)
  },
}], ['Airbnb', {
  input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: AIRBNB_REPORT.origin,
  resolve(input) {
    if (!AIRBNB_GROUPS.has(input)) return undefined
    const url = new URL(AIRBNB_REPORT)
    url.hash = input
    return url
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(AIRBNB_REPORT, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    return airbnbRanks(await response.text(), url.hash.slice(1))
  },
}], ['Skyscanner', {
  input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: SKYSCANNER_DATA,
  resolve(input) {
    const path = SKYSCANNER_TABLES.get(input)
    return path ? new URL(path, SKYSCANNER_DATA) : undefined
  },
  async readFixed(url, fetcher) {
    const selection = [...SKYSCANNER_TABLES].find(([, path]) => path === url.pathname)?.[0]
    if (!selection) throw new Error('Unknown Skyscanner Horizons table')
    const response = await fetcher(url, { headers: { accept: 'text/tab-separated-values, application/octet-stream' } })
    return skyscannerRanks(await response.text(), selection)
  },
}]])

/** Current releases from the providers' official newsrooms. */
export const wave4D11Routes: readonly FeedRoute[] = [
  { sourceName: 'Booking.com', flow: 'F5', url: BOOKING_PRESS, userAgent: DEFAULT_USER_AGENT, parse: parseBookingPress },
  { sourceName: 'Associated Press AP', flow: 'F4', url: AP_HOME, userAgent: DEFAULT_USER_AGENT, parse: apMostRead },
  { sourceName: 'Expedia', flow: 'F4', url: EXPEDIA_ISLANDS, userAgent: DEFAULT_USER_AGENT, parse: expediaIslandRanking },
  expediaPressReleases,
  { sourceName: 'Skyscanner', flow: 'F5', url: SKYSCANNER_NEWS.href, userAgent: DEFAULT_USER_AGENT, parse: skyscannerNews },
]

/** The newsrooms' first search-results page in publisher order. */
export const wave4D11SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'Booking.com',
  flow: 'F5',
  userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL(BOOKING_ORIGIN)
    url.searchParams.set('q', query)
    return url
  },
  parse: parseBookingSearch,
}, {
  sourceName: 'Skyscanner', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/_hcms/search', SKYSCANNER_NEWS.origin)
    url.search = new URLSearchParams({ term: query, type: 'BLOG_POST', limit: '10' }).toString()
    return url
  },
  parse: parseSkyscannerSearch,
}]

/** Article text for retained newsroom and public research results. */
export const wave4D11DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Booking.com',
  userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const canonical = item.url && canonicalArticleUrl(item.url)
    return flow === 'F5' && canonical && canonical === item.id ? new URL(canonical) : undefined
  },
  parse(body, item) {
    return parseBookingArticle(body, item.id)
  },
}, {
  sourceName: 'Skyscanner', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const canonical = skyscannerArticleUrl(item.url)
    return flow === 'F5' && canonical && canonical === item.id ? new URL(canonical) : undefined
  },
  parse(body, item) {
    return parseSkyscannerArticle(body, item.id)
  },
}, expediaPressReleaseDetail, blockworksPublicReportDetails, yahooFinanceDetails]
