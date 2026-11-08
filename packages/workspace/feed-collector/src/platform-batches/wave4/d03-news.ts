/** Publisher search and body parsing for public Chinese news and essays. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const YICAI = 'https://www.yicai.com'
const IFANR = 'https://www.ifanr.com'
const JIANSHU = 'https://www.jianshu.com'
const SOHU = 'https://www.sohu.com'
const SOHU_HOT = 'https://uis.mp.sohu.com/blog/outer/temp/feeds/ark'
const SOHU_MOBILE = 'https://m.sohu.com'
const YICAI_PATH = /^\/(?:news|video)\/([1-9]\d{5,12})\.html$/
const IFANR_PATH = /^\/([1-9]\d{5,12})$/
const JIANSHU_PATH = /^\/p\/[a-f0-9]{12}$/
const SOHU_PATH = /^\/a\/([1-9]\d{5,12})_[1-9]\d{3,12}\/?$/

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function* nodes(root: Node): Iterable<Node> {
  const remaining = [root]
  while (remaining.length) {
    const node = remaining.pop()
    if (!node) continue
    yield node
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (child) remaining.push(child)
      }
    }
  }
}

function element(root: Node, matches: (node: Element) => boolean): Element | undefined {
  for (const node of nodes(root)) {
    if (defaultTreeAdapter.isElementNode(node) && matches(node)) return node
  }
  return undefined
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function text(root: Node): string {
  const parts: string[] = []
  for (const node of nodes(root)) {
    if (defaultTreeAdapter.isTextNode(node)) parts.push(node.value)
  }
  return parts.join('').trim()
}

function trustedUrl(value: string | undefined, origin: string, path: RegExp): URL | undefined {
  const url = value && URL.parse(value, origin)
  if (!url || url.origin !== origin || url.username || url.password || !path.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), origin)
}

function bodyOf(node: Element | undefined): FeedItemBody | undefined {
  if (!node || !text(node)) return undefined
  return { format: 'html', text: serialize(node).trim() }
}

function canonical(root: Node): string | undefined {
  const link = element(root, node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  if (link) return attr(link, 'href')
  const meta = element(root, node => node.tagName === 'meta' && attr(node, 'property') === 'og:url')
  return meta && attr(meta, 'content')
}

function parseYicaiSearch(body: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  const docs = record(response?.results)?.docs
  if (response?.status !== 1 || !Array.isArray(docs) || docs.length > 20) throw new Error('Invalid Yicai search results')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of docs) {
    const entry = record(row)
    const id = entry?.id
    const url = trustedUrl(typeof entry?.url === 'string' ? entry.url : undefined, YICAI, YICAI_PATH)
    const title = typeof entry?.title === 'string' ? text(parseFragment(entry.title)) : ''
    if (!url || typeof id !== 'string' || YICAI_PATH.exec(url.pathname)?.[1] !== id || !title) {
      throw new Error('Invalid Yicai search item')
    }
    const summary = typeof entry?.desc === 'string' ? text(parseFragment(entry.desc)) : ''
    if (!items.has(id)) items.set(id, { id, title, url: url.href, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/** Full-site search using the publisher's default full-text filter and result order. */
export const yicaiSearch: NativeFeedSearchRoute = {
  sourceName: '第一财经', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/api/ajax/getSearchResult', YICAI)
    url.search = new URLSearchParams({ page: '0', pagesize: '20', keys: encodeURIComponent(query), type: '0' }).toString()
    return url
  },
  parse: parseYicaiSearch,
}

function parseSohuHot(body: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  const list = record(record(response?.data)?.coze_ark_001)?.list
  if (response?.success !== true || response.code !== 0 || !Array.isArray(list) || list.length > 20) {
    throw new Error('Invalid Sohu hot news results')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const row of list) {
    const entry = record(row)
    const id = entry?.id
    const url = trustedUrl(typeof entry?.url === 'string' ? entry.url : undefined, SOHU, SOHU_PATH)
    const title = typeof entry?.title === 'string' ? entry.title.trim() : ''
    if (!url || typeof id !== 'string' || SOHU_PATH.exec(url.pathname)?.[1] !== id || !title) {
      throw new Error('Invalid Sohu hot news item')
    }
    const summary = typeof entry?.brief === 'string' ? entry.brief.trim() : ''
    const timestamp = entry?.createTime
    const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp >= 1e12 && timestamp < 1e13
      ? new Date(timestamp).toISOString()
      : undefined
    if (!items.has(id)) items.set(id, { id, title, url: url.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  return [...items.values()]
}

/** Sohu's own daily hot news and its keyword-filtered operation. */
export const sohuHotRoute: FeedRoute = {
  sourceName: '搜狐新闻', flow: 'F4', url: `${SOHU_HOT}?count=20`, userAgent: DEFAULT_USER_AGENT, parse: parseSohuHot,
}

/** Search the publisher's hot news by keyword. */
export const sohuHotSearch: NativeFeedSearchRoute = {
  sourceName: '搜狐新闻', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL(SOHU_HOT)
    url.search = new URLSearchParams({ count: '20', q: query }).toString()
    return url
  },
  parse: parseSohuHot,
}

function parseIfanrTopSearch(body: string): readonly ParsedFeedItem[] {
  const words = record(JSON.parse(body))?.words
  if (!Array.isArray(words) || words.length > 20) throw new Error('Invalid Ifanr top search terms')
  const terms = new Set<string>()
  for (const value of words) {
    const term = typeof value === 'string' ? value.trim() : ''
    if (!term || term.length > 120 || /[\u0000-\u001f\u007f]/.test(term)) throw new Error('Invalid Ifanr top search term')
    terms.add(term)
  }
  return [...terms].map((title) => {
    const url = new URL('/search', IFANR)
    url.searchParams.set('query', title)
    return { id: `search:${title}`, title, url: url.href }
  })
}

/** Ifanr's publisher-selected top search terms linked to its current search page. */
export const ifanrTopSearchRoute: FeedRoute = {
  sourceName: '爱范儿', flow: 'F4', url: 'https://sso.ifanr.com/api/v5/wp/top-search/?limit=20',
  userAgent: DEFAULT_USER_AGENT, parse: parseIfanrTopSearch,
}

/** Publisher articles with body and retained item identity checks. */
export const chineseArticleDetails: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: '第一财经', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      const url = trustedUrl(item.url, YICAI, YICAI_PATH)
      return url && YICAI_PATH.exec(url.pathname)?.[1] === item.id ? url : undefined
    },
    parse(body, item) {
      const doc = parse(body)
      const identity = element(doc, node => node.tagName === 'comment' && attr(node, 'id') === item.id)
      if (!identity) return undefined
      return bodyOf(element(doc, node => attr(node, 'id') === 'multi-text'))
    },
  },
  {
    sourceName: '爱范儿', userAgent: DEFAULT_USER_AGENT,
    resolve: item => trustedUrl(item.url, IFANR, IFANR_PATH),
    parse(body, item) {
      const doc = parse(body)
      const actual = trustedUrl(canonical(doc), IFANR, IFANR_PATH)
      const expected = trustedUrl(item.url, IFANR, IFANR_PATH)
      if (!actual || actual.href !== expected?.href) return undefined
      return bodyOf(element(doc, node => attr(node, 'id') === 'article-content'))
    },
  },
  {
    sourceName: '简书', userAgent: DEFAULT_USER_AGENT,
    resolve: item => trustedUrl(item.url, JIANSHU, JIANSHU_PATH),
    parse(body, item) {
      const doc = parse(body)
      const actual = trustedUrl(canonical(doc), JIANSHU, JIANSHU_PATH)
      const expected = trustedUrl(item.url, JIANSHU, JIANSHU_PATH)
      if (!actual || actual.href !== expected?.href) return undefined
      return bodyOf(element(doc, node => node.tagName === 'article' && attr(node, 'class') === '_2rhmJa'))
    },
  },
  {
    sourceName: '搜狐新闻', userAgent: DEFAULT_USER_AGENT,
    resolve(item) {
      const url = trustedUrl(item.url, SOHU, SOHU_PATH) ?? trustedUrl(item.url, SOHU_MOBILE, SOHU_PATH)
      return url && SOHU_PATH.exec(url.pathname)?.[1] === item.id ? new URL(`${url.pathname}/`, SOHU_MOBILE) : undefined
    },
    parse(body, item) {
      const doc = parse(body)
      const actual = trustedUrl(canonical(doc), SOHU, SOHU_PATH)
      const expected = trustedUrl(item.url, SOHU, SOHU_PATH) ?? trustedUrl(item.url, SOHU_MOBILE, SOHU_PATH)
      if (!actual || actual.pathname !== expected?.pathname) return undefined
      return bodyOf(element(doc, node => attr(node, 'id') === 'articleContent'))
    },
  },
]
