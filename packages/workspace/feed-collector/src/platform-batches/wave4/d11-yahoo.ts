/** Yahoo Finance author updates, ticker news, and public article bodies. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from './d11-html.ts'

const taiwan = 'https://tw.stock.yahoo.com'
const finance = 'https://finance.yahoo.com'
const nimbus = 'https://finance-nimbus-production.finance.yahoo.com'
const nexus = 'https://nexus-finance-prod.media.yahoo.com/'
const taiwanSymbol = /^[1-9]\d{3,5}\.(?:TW|TWO)$/
const quoteSymbol = /^(?:\^)?[A-Z0-9][A-Z0-9.-]{0,29}(?:=[A-Z])?$/
const quotePath = /^\/quote\/([^/]+)(?:\/(?:latest-news|news))?\/?$/
const authorPath = /^\/author\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/
const articlePath = /^\/(?:news\/|(?:[a-z0-9-]+\/){1,3}articles?\/)[a-z0-9_-]+-\d{6,20}\.html$/i
const storyId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function articleUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' && value.length <= 2048 ? URL.parse(value) : null
  return url && url.origin === finance && !url.username && !url.password && !url.search && !url.hash
    && articlePath.test(url.pathname) ? url : undefined
}

function canonical(page: DefaultTreeAdapterTypes.Document) {
  const link = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  return link && attribute(link, 'href')
}

function tickerFromUrl(url: URL): string | undefined {
  if (url.origin !== finance || url.username || url.password || url.search || url.hash) return undefined
  const segment = quotePath.exec(url.pathname)?.[1]
  if (!segment || !/^(?:%5e|\^)?[a-z\d][a-z\d.-]{0,29}(?:(?:%3d|=)[a-z])?$/i.test(segment)) return undefined
  return decodeURIComponent(segment).toUpperCase()
}

function storyCards(
  feed: DefaultTreeAdapterTypes.Element, module: 'author-news' | 'qsp-news', ticker?: string,
): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const card of elements(feed)) {
    const analytics = attribute(card, 'data-yga')
    if (attribute(card, 'data-testid') !== 'stream-card' || !analytics) continue
    const data = object(JSON.parse(analytics))
    const id = data?.yDestinationContentUUID
    if (data?.yModuleName !== module || data.yContentType !== 'story'
      || typeof id !== 'string' || !storyId.test(id) || items.has(id)) continue
    if (ticker && (data.ySubModuleName !== 'news' || !element(card, (node) => {
      const href = attribute(node, 'href')
      const url = node.tagName === 'a' && attribute(node, 'data-testid') === 'ticker-container' && href && URL.parse(href, finance)
      return Boolean(url && tickerFromUrl(url) === ticker)
    }))) continue
    const link = element(card, node => node.tagName === 'a' && element(node, child => child.tagName === 'h3') !== undefined)
    const title = link && text(link).slice(0, 512)
    const url = articleUrl(link && attribute(link, 'href'))
    if (url && title) items.set(id, { id, title, url: url.href })
  }
  return [...items.values()].slice(0, 20)
}

function quoteArticles(html: string, target: URL): readonly ParsedFeedItem[] {
  const page = parse(html)
  const identity = canonical(page)
  const url = identity && URL.parse(identity)
  const ticker = tickerFromUrl(target)
  const feed = element(page, node => attribute(node, 'data-testid') === 'news-stream')
  if (!ticker || !url || tickerFromUrl(url) !== ticker || !url.pathname.endsWith('/latest-news/') || !feed) {
    throw new Error('Yahoo Finance selected ticker news page unavailable')
  }
  const items = storyCards(feed, 'qsp-news', ticker)
  if (!items.length) throw new Error('Yahoo Finance selected ticker stories unavailable')
  return items
}

function nexusResult(page: DefaultTreeAdapterTypes.Document, key: 'assetLookup' | 'authorStream') {
  for (const script of elements(page)) {
    if (script.tagName !== 'script' || attribute(script, 'type') !== 'application/json'
      || attribute(script, 'data-url') !== nexus || attribute(script, 'data-sveltekit-fetched') === undefined) continue
    const node = script.childNodes[0]
    if (!node || !defaultTreeAdapter.isTextNode(node)) continue
    const envelope = object(JSON.parse(node.value))
    if (envelope?.status !== 200 || typeof envelope.body !== 'string') continue
    const result = object(object(object(JSON.parse(envelope.body))?.data)?.[key])
    if (result && (key !== 'assetLookup' || result.statusCode === 200)) return result
  }
}

function authorArticles(html: string, target: URL): readonly ParsedFeedItem[] {
  const page = parse(html)
  const canonicalUrl = canonical(page)
  const feed = element(page, node => attribute(node, 'data-testid') === 'author-feed')
  if ((canonicalUrl !== target.href && canonicalUrl !== finance + target.pathname) || !feed
    || !element(feed, node => node.tagName === 'h2' && text(node) === 'Most Recent')) {
    throw new Error('Yahoo Finance author page unavailable')
  }
  const stream = nexusResult(page, 'authorStream')
  if (!stream) {
    const items = storyCards(feed, 'author-news')
    if (!items.length) throw new Error('Yahoo Finance author cards unavailable')
    return items
  }
  const author = object(stream.author)
  if (author?.__typename !== 'Author' || typeof author.displayName !== 'string' || !Array.isArray(stream.stream)) {
    throw new Error('Invalid Yahoo Finance author stream')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of stream.stream) {
    const wrapper = object(value)
    const asset = object(wrapper?.asset)
    const attributes = object(asset?.contentAttributes)
    const url = articleUrl(attributes?.canonicalUrl)
    const id = asset?.id
    const title = typeof asset?.title === 'string' ? asset.title.trim().slice(0, 512) : ''
    if (wrapper?.__typename !== 'HydratedAsset' || asset?.__typename !== 'Story' || !url
      || attributes?.isHosted !== true || typeof id !== 'string' || !storyId.test(id) || !title || items.has(id)) continue
    const summary = typeof attributes.summary === 'string' ? attributes.summary.trim().slice(0, 4096) : ''
    const stamp = typeof attributes.pubDate === 'string' ? Date.parse(attributes.pubDate) : NaN
    items.set(id, { id, title, url: url.href, ...(summary && { summary }),
      ...(Number.isFinite(stamp) && { publishedAt: new Date(stamp).toISOString() }) })
  }
  return [...items.values()].slice(0, 20)
}

/** Read a selected ticker's native news or a selected Yahoo Finance author's story stream. */
export const wave4D11YahooInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([['Yahoo Finance', {
  input: 'query', flows: ['F2', 'F5'], format: 'xml', accept: 'text/html,application/rss+xml,application/xml,text/xml', maxRequests: 1,
  resolve(input, flow) {
    const symbol = input.trim().toUpperCase()
    if ((flow === 'F2' || flow === 'F5') && taiwanSymbol.test(symbol)) {
      const url = new URL('/rss', taiwan)
      url.searchParams.set('s', symbol)
      return url
    }
    if (flow !== 'F2' && flow !== 'F5') return undefined
    const url = URL.parse(input, finance)
    if (!url || url.origin !== finance || url.username || url.password || url.search || url.hash
      || url.pathname.length > 140) return undefined
    const path = url.pathname.endsWith('/') ? url.pathname : url.pathname + '/'
    if (flow === 'F5' && authorPath.test(path)) return new URL(path, nimbus)
    const ticker = quoteSymbol.test(symbol) ? symbol : tickerFromUrl(url)
    return ticker ? new URL(`/quote/${encodeURIComponent(ticker)}/latest-news/`, finance) : undefined
  },
  async read(url, get) {
    if (url.origin === nimbus && authorPath.test(url.pathname) && !url.search && !url.hash) return authorArticles(await get(url), url)
    if (tickerFromUrl(url) && url.pathname.endsWith('/latest-news/')) return quoteArticles(await get(url), url)
    const symbol = url.searchParams.get('s') ?? ''
    if (url.origin !== taiwan || url.pathname !== '/rss' || !taiwanSymbol.test(symbol)) throw new Error('Invalid Yahoo Finance selector')
    return parseFeed(await get(url), url.href).filter((item) => {
      const target = item.url && URL.parse(item.url)
      return target && target.origin === taiwan && !target.username && !target.password && /^\/news\/[^/]+\.html$/.test(target.pathname)
    }).slice(0, 20)
  },
}]])

/** Read only rendered article text for matching non-premium Yahoo Finance stories. */
export const yahooFinanceDetails: NativeFeedDetailRoute = {
  sourceName: 'Yahoo Finance', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve(item, flow) {
    const canonical = articleUrl(item.url)
    if (!canonical) return undefined
    const matches = ((flow === 'F2' || flow === 'F5') && storyId.test(item.id))
      || ((flow === 'F1' || flow === 'F2') && canonical.pathname === item.id)
    return matches ? new URL(canonical.pathname, nimbus) : undefined
  },
  parse(html, item) {
    const page = parse(html)
    const lookup = nexusResult(page, 'assetLookup')
    const asset = object(lookup?.asset)
    const path = articleUrl(item.url)?.pathname
    if (lookup?.statusCode !== 200 || !asset || asset.__typename !== 'Story' || asset.isPremiumNews !== false
      || (asset.uuid !== item.id && path !== item.id)) return undefined
    const shareUrl = element(page, node => node.tagName === 'meta' && attribute(node, 'property') === 'og:url')
    if (canonical(page) !== item.url && (asset.uuid !== item.id || !shareUrl || attribute(shareUrl, 'content') !== item.url)) return undefined
    const article = element(page, node => attribute(node, 'data-testid') === 'article-body')
    if (!article) return undefined
    const paragraphs = [...elements(article)].filter(node => node.tagName === 'p' && hasClass(node, 'paragraph')).map(node => text(node)).filter(Boolean)
    return paragraphs.length ? { text: paragraphs.join('\n\n'), format: 'text' } : undefined
  },
}
