/** Publisher-maintained popularity lists and Caixin's public article search. */
import { randomUUID } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import { publicArticleUrl } from '../../public-article-reader.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function classPrefix(node: Element, prefix: string): boolean {
  return attr(node, 'class')?.split(/\s+/).some(value => value.startsWith(prefix)) ?? false
}

function* nodes(root: Node): Iterable<Node> {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (!node || defaultTreeAdapter.isElementNode(node)
      && (['script', 'style', 'template'].includes(node.tagName) || attr(node, 'hidden') !== undefined
        || attr(node, 'aria-hidden') === 'true')) continue
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i]
        if (child) pending.push(child)
      }
    }
  }
}

function elements(root: Node): Element[] {
  return [...nodes(root)].filter(node => defaultTreeAdapter.isElementNode(node))
}

function text(node: Node): string {
  return [...nodes(node)].filter(node => defaultTreeAdapter.isTextNode(node)).map(child => child.value)
    .join('').replace(/\s+/g, ' ').trim()
}

function directEntries(list: Element): Element[] {
  return list.childNodes.filter((child): child is Element => defaultTreeAdapter.isElementNode(child) && child.tagName === 'li')
}

interface PopularPublisher {
  readonly name: string
  readonly url: string
  readonly articlePath: RegExp
  readonly section: (node: Element) => boolean
  readonly heading: (node: Element) => boolean
  readonly anchors: (section: Element) => readonly Element[]
}

function mostPopular(body: string, publisher: PopularPublisher): readonly ParsedFeedItem[] {
  const page = elements(parse(body))
  const canonicalNode = page.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  const href = canonicalNode && attr(canonicalNode, 'href')
  if (!href || URL.parse(href)?.href !== publisher.url) throw new Error(`${publisher.name} opened another page`)
  const sections = page.filter(publisher.section).filter(section =>
    elements(section).some(node => publisher.heading(node) && text(node) === 'Most Popular'))
  const section = sections.length === 1 ? sections[0] : undefined
  if (!section) throw new Error(`${publisher.name} Most Popular section is unavailable`)
  const anchors = publisher.anchors(section)
  if (anchors.length < 2 || anchors.length > 30) throw new Error(`${publisher.name} Most Popular list is unavailable`)
  const articles = new Map<string, ParsedFeedItem>()
  const origin = new URL(publisher.url).origin
  for (const anchor of anchors) {
    const href = attr(anchor, 'href')
    const url = href ? URL.parse(href, publisher.url) : null
    const title = text(anchor)
    if (!url || url.origin !== origin || url.username || url.password || !publisher.articlePath.test(url.pathname)
      || !title || title.length > 512) throw new Error(`Invalid ${publisher.name} Most Popular article`)
    const article = `${origin}${url.pathname}`
    if (articles.has(article)) throw new Error(`Duplicate ${publisher.name} Most Popular article`)
    articles.set(article, { id: article, url: article, title, summary: 'Most Popular' })
  }
  return [...articles.values()]
}

const publishers: readonly PopularPublisher[] = [
  {
    name: 'TechCrunch', url: 'https://techcrunch.com/', articlePath: /^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]{1,250}\/$/,
    section: node => hasClass(node, 'wp-block-techcrunch-most-popular-posts'),
    heading: node => node.tagName === 'h2' && attr(node, 'id') === 'h-most-popular',
    anchors(section) {
      const list = elements(section).find(node => node.tagName === 'ul' && hasClass(node, 'wp-block-post-template'))
      if (!list) return []
      return directEntries(list).map((entry) => {
        const anchor = elements(entry).find(node => node.tagName === 'a' && hasClass(node, 'loop-card__title-link'))
        if (!anchor) throw new Error('Missing TechCrunch Most Popular headline')
        return anchor
      })
    },
  },
  {
    name: 'The Verge', url: 'https://www.theverge.com/', articlePath: /^\/(?:[a-z0-9-]+\/){1,2}\d{5,12}\/[a-z0-9-]{1,250}\/?$/,
    section: node => node.tagName === 'section' && hasClass(node, 'duet--homepage--most-popular'),
    heading: node => node.tagName === 'h2',
    anchors(section) {
      const list = elements(section).find(node => node.tagName === 'ol')
      if (!list || (attr(list, 'start') ?? '1') !== '1') return []
      return directEntries(list).map((entry, index) => {
        const children = elements(entry)
        const anchors = children.filter(node => node.tagName === 'a')
        const rank = String(index + 1)
        if (anchors.length !== 1 || !anchors[0] || (attr(entry, 'value') ?? rank) !== rank
          || !children.some(node => node.tagName === 'div' && text(node) === rank)) {
          throw new Error('Invalid The Verge Most Popular rank')
        }
        return anchors[0]
      })
    },
  },
  {
    name: 'Wired', url: 'https://www.wired.com/about/sitemap/', articlePath: /^\/story\/[a-z0-9-]{1,250}\/$/,
    section: node => hasClass(node, 'recirc-most-popular-sparrow-tracking'),
    heading: node => classPrefix(node, 'SectionTitleHed-'),
    anchors(section) {
      const anchors = elements(section).filter(node => node.tagName === 'a' && hasClass(node, 'summary-item__hed-link'))
      if (anchors.some((anchor, index) => !hasClass(anchor, `right_rail-${index + 1}`))) {
        throw new Error('Invalid WIRED Most Popular rank')
      }
      return anchors
    },
  },
  {
    name: 'MIT Technology Review', url: 'https://www.technologyreview.com/',
    articlePath: /^\/\d{4}\/\d{2}\/\d{2}\/\d{5,12}\/[a-z0-9-]{1,250}\/$/,
    section: node => classPrefix(node, 'gallerySection__wrapper--'),
    heading: node => node.tagName === 'h2' && classPrefix(node, 'gallerySection__title--'),
    anchors(section) {
      const cards = elements(section).filter(node => classPrefix(node, 'homepageStoryCard__cardContent--'))
      return cards.map((card) => {
        const anchor = elements(card).find(node => node.tagName === 'a' && Boolean(text(node))
          && /^https:\/\/www\.technologyreview\.com\/\d{4}\//.test(attr(node, 'href') ?? ''))
        if (!anchor) throw new Error('Missing MIT Technology Review Most Popular headline')
        return anchor
      })
    },
  },
]

const CNN_ORIGIN = 'https://prod.di.api.cnn.io'
const CNN_RECOMMENDATIONS = `${CNN_ORIGIN}/recommendations`
const CNN_RANK_LIMIT = 10
const GEEK_WEEKLY = 'https://mainssl.geekpark.net/api/v1/posts/hot_in_week?per=7'
const JIEMIAN_NEWS = 'https://www.jiemian.com/lists/801.html'
const NIKKEI_HOME = 'https://asia.nikkei.com/'
const CAIXIN_HOT_NEWS = 'https://gateway.caixin.com/api/app-api/search/getkeyword'
const CAIXIN_SEARCH = 'https://gateway.caixin.com/api/dataplatform/common/search'
const CAIXIN_SEARCH_PAGE_SIZE = 20

function nikkeiArticle(value: string | undefined): URL | undefined {
  const url = value && URL.parse(value, NIKKEI_HOME)
  if (!url || url.origin !== new URL(NIKKEI_HOME).origin || url.username || url.password
    || !/^\/(?:[a-z\d-]+\/){1,5}[a-z\d][a-z\d.-]{1,250}\/?$/i.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), NIKKEI_HOME)
}

function meta(page: readonly Element[], property: string): string | undefined {
  const field = page.find(node => node.tagName === 'meta' && attr(node, 'property') === property)
  return field && attr(field, 'content')
}

function nikkeiMostRead(body: string): readonly ParsedFeedItem[] {
  const page = elements(parse(body))
  const canonical = meta(page, 'og:url')
  const sections = page.filter(node => attr(node, 'data-test') === 'popular-headlines-listing')
  const section = sections.length === 1 ? sections[0] : undefined
  if (!canonical || URL.parse(canonical)?.href !== NIKKEI_HOME || !section
    || !elements(section).some(node => node.tagName === 'h1' && text(node) === 'Most Read')) {
    throw new Error('Nikkei Asia Most Read section is unavailable')
  }
  const anchors = elements(section).filter(node => node.tagName === 'a' && attr(node, 'data-test')?.startsWith('slot-'))
  if (!anchors.length || anchors.length > 5) throw new Error('Invalid Nikkei Asia Most Read list')
  const seen = new Set<string>()
  return anchors.map((anchor, index) => {
    const url = nikkeiArticle(attr(anchor, 'href'))?.href
    const title = text(anchor)
    if (attr(anchor, 'data-test') !== `slot-${index + 1}` || !url || !title || title.length > 512 || seen.has(url)) {
      throw new Error('Invalid Nikkei Asia Most Read article')
    }
    seen.add(url)
    return { id: url, url, title, summary: `Most Read · #${index + 1}` }
  })
}

/** Read the matching article's public publisher synopsis. */
export const nikkeiPopularDetails: NativeFeedDetailRoute = {
  sourceName: 'Nikkei Asia', coverage: 'summary', accept: 'text/html', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const url = flow === 'F4' && nikkeiArticle(item.url)
    return url && url.href === item.id ? url : undefined
  },
  parse(body, item) {
    const page = elements(parse(body))
    const url = nikkeiArticle(meta(page, 'og:url'))
    const summary = meta(page, 'og:description')?.trim()
    return url && url.href === item.url && meta(page, 'og:type') === 'article'
      && meta(page, 'og:site_name') === 'Nikkei Asia' && summary ? { text: summary, format: 'text' } : undefined
  },
}

function jiemianHot(body: string): readonly ParsedFeedItem[] {
  const page = elements(parse(body))
  const title = page.find(node => node.tagName === 'title')
  const sections = page.filter(node => hasClass(node, 'right-module__container')
    && elements(node).some(child => hasClass(child, 'right-module__title') && text(child) === '最热'))
  const section = sections.length === 1 ? sections[0] : undefined
  const list = section && elements(section).find(node => node.tagName === 'ul' && hasClass(node, 'left-small-img__list'))
  const entries = list ? directEntries(list) : []
  if (!title || text(title) !== '新闻_界面新闻' || !entries.length || entries.length > 20) {
    throw new Error('界面新闻最热榜不可用')
  }
  const seen = new Set<string>()
  return entries.map((entry, index) => {
    const header = elements(entry).find(node => hasClass(node, 'left-small-img__header'))
    const link = header && elements(header).find(node => node.tagName === 'a')
    const url = link && publicArticleUrl('界面新闻', attr(link, 'href'))
    const id = url && /^\/article\/(\d+)\.html$/.exec(url.pathname)?.[1]
    const headline = link && text(link)
    if (!url || !id || !headline || headline.length > 512 || seen.has(id)) {
      throw new Error('界面新闻最热榜的文章无效')
    }
    seen.add(id)
    return { id, url: url.href, title: headline, summary: `最热 · #${index + 1}` }
  })
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function caixinArticle(value: unknown): { id: string; url: URL } | undefined {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
    || !/^[a-z][a-z0-9-]*\.caixin\.com$/.test(url.hostname)) return undefined
  const id = /^\/\d{4}-\d{2}-\d{2}\/([1-9]\d{8})\.html$/.exec(url.pathname)?.[1]
  return id ? { id, url } : undefined
}

function caixinHotNews(body: string): readonly ParsedFeedItem[] {
  const payload = object(JSON.parse(body))
  const rows = object(payload.data).hot_news
  if (payload.code !== 0 || !Array.isArray(rows) || !rows.length || rows.length > 20) {
    throw new Error('财新热点新闻榜不可用')
  }
  const seen = new Set<string>()
  return rows.map((value) => {
    const row = object(value)
    const article = caixinArticle(row.web_url)
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    const summary = typeof row.summary === 'string' ? row.summary.trim() : ''
    const published = row.time
    if (!article || Number(article.id) !== row.sourceId || row.article_type !== 1 || !title || title.length > 512
      || typeof published !== 'number' || !Number.isSafeInteger(published) || published < 1 || published >= 10_000_000_000
      || seen.has(article.id)) throw new Error('财新热点新闻榜的文章无效')
    seen.add(article.id)
    return { id: article.id, url: article.url.href, title, publishedAt: new Date(published * 1000).toISOString(),
      ...(summary && { summary }) }
  })
}

/** Search the comprehensive article category in Caixin's public web search. */
export const caixinNewsSearch: NativeFeedSearchRoute = {
  sourceName: '财新', flow: 'F5', accept: 'application/json', userAgent: DEFAULT_USER_AGENT,
  resolve: () => new URL(CAIXIN_SEARCH),
  postJson: keyword => JSON.stringify({
    categoryId: 119, categoryCode: '20', currentPage: 1, pageSize: CAIXIN_SEARCH_PAGE_SIZE, sort: 3,
    timeRange: 0, keyword, sysType: 'pc',
  }),
  parse(body) {
    const payload = object(JSON.parse(body))
    const data = object(payload.data)
    if (payload.code !== 0 || data.currentPage !== 1 || data.pageSize !== CAIXIN_SEARCH_PAGE_SIZE
      || !Array.isArray(data.articleList) || data.articleList.length > CAIXIN_SEARCH_PAGE_SIZE) {
      throw new Error('财新文章搜索不可用')
    }
    return data.articleList.flatMap((value) => {
      const row = object(value)
      const article = caixinArticle(row.url)
      const title = typeof row.titleNoFont === 'string' ? row.titleNoFont.trim() : ''
      const published = row.time
      if (!article || article.id !== row.articleId || article.id !== row.contentId || !title || title.length > 512
        || row.source !== '100' || row.type !== '2' || row.status !== '2' || row.appArticleType !== '1'
        || typeof published !== 'number' || !Number.isSafeInteger(published) || published < 1 || published >= 10_000_000_000_000) return []
      const summary = typeof row.summary === 'string' ? text(parse(row.summary)) : ''
      return [{ id: article.id, url: article.url.href, title, publishedAt: new Date(published).toISOString(),
        ...(summary && { summary }) }]
    })
  },
}

/** Read the selected Caixin ranked or searched article's public share synopsis. */
export const caixinHotNewsDetails: NativeFeedDetailRoute = {
  sourceName: '财新', coverage: 'summary', accept: 'text/html', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const article = flow === 'F4' || flow === 'F5' ? caixinArticle(item.url) : undefined
    return article?.id === item.id ? article.url : undefined
  },
  parse(body, item) {
    const page = elements(parse(body))
    const article = caixinArticle(meta(page, 'og:url'))
    const summary = meta(page, 'og:description')?.trim()
    return article && article.id === item.id && article.url.href === item.url && meta(page, 'og:type') === 'article'
      && summary ? { text: summary, format: 'text' } : undefined
  },
}

async function cnnPopular(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  // CNN's homepage client derives the English tenant from its popular model and locale.
  const response = await fetcher(CNN_RECOMMENDATIONS, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: JSON.stringify({
      request_id: `autofill-${randomUUID()}`, content_types: ['article'], sections: [], tenant_id: 'popular.en',
      requested_recommendation_count: CNN_RANK_LIMIT, user: { user_agent: DEFAULT_USER_AGENT, zaid: null },
    }),
  })
  if (!response.ok) throw new Error(`CNN Popular returned HTTP ${response.status}`)
  const payload = object(await response.json())
  const rows = payload.recommendations
  if (payload.tenant_id !== 'popular.en' || !Array.isArray(rows) || rows.length < 2 || rows.length > CNN_RANK_LIMIT) {
    throw new Error('CNN returned another recommendation list')
  }
  const urls = new Set<string>()
  let previous = Infinity
  return rows.map((value, index) => {
    const row = object(value)
    const title = typeof row.headline === 'string' ? row.headline.trim() : ''
    const description = typeof row.description === 'string' ? row.description.trim() : ''
    const url = typeof row.url === 'string' ? URL.parse(row.url) : null
    const score = row._score
    if (row.content_type !== 'NewsArticle' || !title || title.length > 512 || !url
      || !['https://www.cnn.com', 'https://edition.cnn.com'].includes(url.origin) || url.username || url.password
      || !/^(?:\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]{1,80}|\/travel)\/[a-z0-9-]{1,250}(?:\/index\.html)?\/?$/.test(url.pathname)
      || typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > previous) {
      throw new Error('Invalid CNN Popular article or score order')
    }
    previous = score
    const path = url.pathname.replace(/(?:\/index\.html)?\/$|\/index\.html$/, '')
    const canonical = `https://www.cnn.com${path}`
    if (urls.has(canonical)) throw new Error('Duplicate CNN Popular article')
    urls.add(canonical)
    const rank = `CNN Popular · #${index + 1}`
    return { id: canonical, url: canonical, title, summary: description ? `${rank}\n${description}` : rank }
  })
}

function geekWeekly(body: string): readonly ParsedFeedItem[] {
  const rows = object(JSON.parse(body)).posts
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 7) throw new Error('Invalid 极客公园 七日热门 list')
  const ids = new Set<number>()
  return rows.map((entry, index) => {
    const row = object(entry)
    const { id, views, published_timestamp: published } = row
    const title = typeof row.title === 'string' ? row.title.trim() : ''
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || ids.has(id)
      || typeof views !== 'number' || !Number.isSafeInteger(views) || views < 0
      || typeof published !== 'number' || !Number.isSafeInteger(published) || published < 1 || published >= 10_000_000_000
      || !title || title.length > 512) throw new Error('Invalid 极客公园 七日热门 article')
    ids.add(id)
    // The weekly endpoint supplies order independently of each article's lifetime view counter.
    return { id: String(id), url: `https://www.geekpark.net/news/${id}`, title,
      publishedAt: new Date(published * 1000).toISOString(), summary: `七日热门 · #${index + 1}` }
  })
}

/** Read the publisher's own Most Popular module in its displayed order. */
export const wave4D11PopularRoutes: readonly FeedRoute[] = [
  ...publishers.map((publisher): FeedRoute => ({
    sourceName: publisher.name, flow: 'F4', url: publisher.url, parse: body => mostPopular(body, publisher),
  })),
  {
    sourceName: 'CNN', flow: 'F4', url: CNN_RECOMMENDATIONS,
    read: { origins: [CNN_ORIGIN], maxRequests: 1, collect: cnnPopular },
  },
  { sourceName: '极客公园', flow: 'F4', url: GEEK_WEEKLY, parse: geekWeekly },
  { sourceName: '界面新闻', flow: 'F4', url: JIEMIAN_NEWS, parse: jiemianHot, userAgent: DEFAULT_USER_AGENT },
  { sourceName: 'Nikkei Asia', flow: 'F4', url: NIKKEI_HOME, parse: nikkeiMostRead, userAgent: DEFAULT_USER_AGENT },
  { sourceName: '财新', flow: 'F4', url: CAIXIN_HOT_NEWS, parse: caixinHotNews, userAgent: DEFAULT_USER_AGENT },
]
