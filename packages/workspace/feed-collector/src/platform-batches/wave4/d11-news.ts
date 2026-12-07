/** Publisher-author feeds and public Google News search. */
import { parseFeed as parseDocument } from 'feedsmith'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const WAPO = 'https://www.washingtonpost.com'
const WAPO_AUTHOR = /^\/arcio\/rss\/author\/([a-z0-9]+(?:-[a-z0-9]+){1,7})\/$/i
const WAPO_PROFILE = /^\/people\/([a-z0-9]+(?:-[a-z0-9]+){1,7})\/?$/i
const WAPO_ARTICLE = /^\/(?:[a-z0-9-]+\/){1,3}\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]{1,240}\/?$/
const NEWS = 'https://news.google.com'
const NEWS_ARTICLE = /^\/(?:rss\/)?(?:articles|read)\/([a-zA-Z0-9_-]{16,1500})\/?$/
const MAX_ITEMS = 40

function safeUrl(value: string, origin: string): URL | undefined {
  const url = URL.parse(value, origin)
  return url?.origin === origin && !url.username && !url.password ? url : undefined
}

function wapoArticle(href: string): string | undefined {
  const url = safeUrl(href, WAPO)
  return url && WAPO_ARTICLE.test(url.pathname) ? `${WAPO}${url.pathname.replace(/\/$/, '')}/` : undefined
}

function authorSlug(value: string): string {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[.'’]/g, '').trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function wapoSelector(input: string): URL | undefined {
  if (input.length > 240 || !input.startsWith(`${WAPO}/`)) return undefined
  const url = safeUrl(input, WAPO)
  if (!url || url.search || url.hash) return undefined
  if (WAPO_AUTHOR.test(url.pathname)) return url
  const profile = WAPO_PROFILE.exec(url.pathname)?.[1]
  return profile ? new URL(`/arcio/rss/author/${profile}/`, WAPO) : undefined
}

async function wapoAuthor(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const expected = WAPO_AUTHOR.exec(url.pathname)?.[1]?.toLowerCase()
  if (!expected) throw new Error('Select a Washington Post author profile or its RSS URL')
  const response = await fetcher(url, { headers: { accept: 'application/rss+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Washington Post author feed returned HTTP ${response.status}`)
  const body = await response.text()
  const normalized = parseFeed(body, url.href)
  const document = parseDocument(body)
  if (document.format !== 'rss' || !document.feed.title || authorSlug(document.feed.title) !== expected
    || !document.feed.link || safeUrl(document.feed.link, WAPO)?.pathname !== '/') {
    throw new Error('Washington Post returned another author feed')
  }
  const authorsByArticle = new Set((document.feed.items ?? []).flatMap(item =>
    item.link && item.dc?.creators?.some(name => authorSlug(name) === expected) ? [item.link] : []))
  const rows = new Map<string, ParsedFeedItem>()
  for (const item of normalized) {
    const canonical = item.url && wapoArticle(item.url)
    if (!canonical || !authorsByArticle.has(item.url ?? '')) continue
    if (!rows.has(canonical)) rows.set(canonical, {
      id: canonical, url: canonical, title: item.title,
      ...(item.publishedAt && { publishedAt: item.publishedAt }),
      ...(item.summary && { summary: item.summary }),
    })
    if (rows.size === MAX_ITEMS) break
  }
  if (document.feed.items?.length && !rows.size) throw new Error('Washington Post returned no articles by the selected author')
  return [...rows.values()]
}

function googleNewsSearch(query: string): URL {
  const url = new URL('/rss/search', NEWS)
  url.search = new URLSearchParams({ q: query, hl: 'en-US', gl: 'US', ceid: 'US:en' }).toString()
  return url
}

/** Read the official Washington Post RSS for the selected reporter. */
export const wave4D11NewsInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['The Washington Post', {
    input: 'account', flows: ['F5'], fixedOrigin: WAPO, format: 'xml',
    resolve: (input, flow) => flow === 'F5' ? wapoSelector(input) : undefined,
    readFixed: wapoAuthor,
  }],
]

/** Run a caller's query in Google News RSS search; the search does not supply recommendations. */
export const wave4D11NewsSearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'Google News', flow: 'F5',
  resolve: googleNewsSearch,
  parse(body, query) {
    if (query === undefined) throw new Error('Missing Google News search query')
    const target = googleNewsSearch(query)
    const normalized = parseFeed(body, target.href)
    const document = parseDocument(body)
    const channel = document.format === 'rss' && document.feed.link ? safeUrl(document.feed.link, NEWS) : undefined
    if (!channel || channel.pathname !== '/search' || channel.searchParams.get('q') !== query) {
      throw new Error('Google News returned another search feed')
    }
    const rows = new Map<string, ParsedFeedItem>()
    for (const item of normalized) {
      const url = item.url && safeUrl(item.url, NEWS)
      const id = url && NEWS_ARTICLE.exec(url.pathname)?.[1]
      if (!id || !item.title || rows.has(id)) continue
      rows.set(id, { ...item, id })
      if (rows.size === MAX_ITEMS) break
    }
    if (normalized.length && !rows.size) throw new Error('Google News returned no recognized search results')
    return [...rows.values()]
  },
}]

type HtmlNode = DefaultTreeAdapterTypes.Node
type HtmlElement = DefaultTreeAdapterTypes.Element

function attribute(node: HtmlElement, key: string): string | undefined {
  return node.attrs.find(attr => attr.name === key)?.value
}

function* descendants(root: HtmlNode): Iterable<HtmlNode> {
  const queue: HtmlNode[] = [root]
  while (queue.length) {
    const next = queue.pop()
    if (!next || defaultTreeAdapter.isElementNode(next)
      && (['script', 'style', 'template'].includes(next.tagName) || attribute(next, 'hidden') !== undefined
        || attribute(next, 'aria-hidden') === 'true')) continue
    yield next
    if ('childNodes' in next) {
      for (let index = next.childNodes.length - 1; index >= 0; index--) {
        const child = next.childNodes[index]
        if (child) queue.push(child)
      }
    }
  }
}

function elements(root: HtmlNode): HtmlElement[] {
  return [...descendants(root)].filter(node => defaultTreeAdapter.isElementNode(node))
}

function label(root: HtmlNode): string {
  return [...descendants(root)].filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value)
    .join('').replace(/\s+/g, ' ').trim()
}

function wapoMostRead(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const main = elements(page).find(node => node.tagName === 'main' || attribute(node, 'role') === 'main')
  if (!main) throw new Error('Washington Post homepage is unavailable')
  const labels = elements(main).filter(node => label(node) === 'Most Read'
    && !node.childNodes.some(child => defaultTreeAdapter.isElementNode(child) && label(child) === 'Most Read'))
  for (const heading of labels) {
    // Stop at the smallest ancestor containing the publisher's explicit ordered cards.
    let parent = heading.parentNode
    while (parent && parent !== main) {
      const ordered: ParsedFeedItem[] = []
      const nodes = elements(parent)
      let nextRank = 1
      let precedingRank = false
      for (const node of nodes.slice(nodes.indexOf(heading) + 1)) {
        if (node.childNodes.length <= 1 && label(node) === String(nextRank)) {
          precedingRank = true
          continue
        }
        if (node.tagName !== 'a') continue
        const href = attribute(node, 'href')
        const url = href && wapoArticle(href)
        if (!url || ordered.some(row => row.id === url)) continue
        const children = elements(node)
        const embeddedRank = children.some(child => child !== node && label(child) === String(nextRank))
        const nestedHeadline = children.find(child => /^h[2-4]$/.test(child.tagName))
        const title = nestedHeadline ? label(nestedHeadline) : label(node)
        if (title.length < 8 || !precedingRank && (!embeddedRank || !nestedHeadline)) continue
        ordered.push({ id: url, url, title, summary: `Most Read · #${nextRank}` })
        precedingRank = false
        nextRank++
        if (ordered.length === 4) return ordered
      }
      parent = 'parentNode' in parent ? parent.parentNode : null
    }
  }
  throw new Error('Washington Post homepage has no readable Most Read ranking')
}

/** The Post homepage's explicitly numbered Most Read module. */
export const wave4D11NewsRoutes: readonly FeedRoute[] = [{
  sourceName: 'The Washington Post', flow: 'F4', url: `${WAPO}/`, parse: wapoMostRead,
}]

/** Read only the selected article's public publisher teaser. */
export const wave4D11NewsDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'The Washington Post', coverage: 'summary', accept: 'text/html',
  resolve(item) {
    const canonical = item.url && wapoArticle(item.url)
    return canonical && canonical === item.id ? new URL(canonical) : undefined
  },
  parse(body, item) {
    const nodes = elements(parse(body))
    const canonical = nodes.find(node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
    const href = canonical && attribute(canonical, 'href')
    if (!href || wapoArticle(href) !== item.id) return undefined
    const type = nodes.find(node => node.tagName === 'meta' && attribute(node, 'property') === 'og:type')
    if (!type || attribute(type, 'content') !== 'article') return undefined
    const desc = nodes.find(node => node.tagName === 'meta' && attribute(node, 'property') === 'og:description')
    const text = desc && attribute(desc, 'content')?.trim()
    return text ? { text, format: 'text' } : undefined
  },
}]
