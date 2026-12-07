/** AP's public homepage Most Read module from its native delivery API. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defaultTreeAdapter, parseFragment } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import { attribute, elements, text } from '../wave4/d11-html.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://apnews.com'
const QUERY_HASHES = {
  ContentPageQuery: '3bc305abbf62e9e632403a74cc86dc1cba51156d2313f09b3779efec51fc3acb',
  StoryQuery: 'd61508dd5f8c1d84fa6d49338e321266f56b4538c07c233564bb11300287d69c',
} as const

function deliveryUrl(operation: keyof typeof QUERY_HASHES, path: string): URL {
  const url = new URL('/graphql/delivery/ap/v1', ORIGIN)
  url.search = new URLSearchParams({
    operationName: operation, variables: JSON.stringify({ path }),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: QUERY_HASHES[operation] } }),
  }).toString()
  return url
}

/** Native public homepage query used by AP's delivery client. */
export const AP_MOST_READ_API = deliveryUrl('ContentPageQuery', '/').href

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid AP delivery response')
  return Object.fromEntries(Object.entries(value))
}

function rows(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid AP delivery list')
  return value
}

/** Parse only the production homepage's explicit Most Read analytics module.
 * @param body - JSON returned by AP's native homepage delivery query.
 * @returns Native article identities in the publisher's displayed rank order, with supplied synopses.
 */
export function parseApNativeMostRead(body: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  if (response.errors !== undefined) throw new Error('AP rejected the homepage query')
  const screen = record(record(response.data).Screen)
  if (screen.canonicalLink !== `${ORIGIN}/` || screen.pageTypeName !== 'Home' || screen.production !== true) {
    throw new Error('AP returned another homepage')
  }
  const modules = rows(screen.main).flatMap((value) => {
    const container = record(value)
    if (container.__typename !== 'ColumnContainer') return []
    return rows(container.columns).map(record).filter(module => module.__typename === 'PageListModule'
      && module.title === 'Most Read' && module.anchorId === 'most-read'
      && module.listType === 'ParselyAnalyticsPageItemStream' && module.mobileListModuleStyle === 'PageListRightRailA')
  })
  if (modules.length !== 1) throw new Error('AP Most Read module is unavailable')
  const entries = rows(modules[0]?.items)
  if (entries.length < 2 || entries.length > 10) throw new Error('Invalid AP Most Read list')
  const seen = new Set<string>()
  return entries.map((value, index) => {
    const item = record(value)
    const url = typeof item.url === 'string' ? URL.parse(item.url) : null
    const id = url && /^\/article\/(?:[a-z0-9-]+-)?([a-f0-9]{32})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (item.__typename !== 'PagePromo' || item.type !== 'brightspot.story.Story' || !url || url.origin !== ORIGIN
      || url.username || url.password || url.search || url.hash || !id || !title || seen.has(id)
      || item.graphqlPath !== url.pathname || item.description !== null && typeof item.description !== 'string') {
      throw new Error('Invalid AP Most Read article')
    }
    seen.add(id)
    const stamp = item.publishDateStamp
    const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0
      && Number.isFinite(new Date(stamp).getTime()) ? new Date(stamp).toISOString() : undefined
    const synopsis = typeof item.description === 'string' ? item.description.trim() : ''
    return { id, title, url: url.href,
      summary: `AP Most Read · #${index + 1}${synopsis ? `\n${synopsis}` : ''}`,
      ...(publishedAt && { publishedAt }) }
  })
}

/** Native Most Read metadata, independent of the homepage's browser verification document. */
export const apNativeMostReadRoute: FeedRoute = {
  sourceName: 'Associated Press AP', flow: 'F4', url: AP_MOST_READ_API,
  userAgent: DEFAULT_USER_AGENT, parse: parseApNativeMostRead,
}

function selectedArticle(item: Pick<ParsedFeedItem, 'id' | 'url'>): URL | undefined {
  const url = item.url && URL.parse(item.url)
  const id = url && /^\/article\/(?:[a-z0-9-]+-)?([a-f0-9]{32})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()
  return url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash
    && id === item.id ? url : undefined
}

function verifiedArticleScreen(value: unknown, item: Pick<ParsedFeedItem, 'id' | 'url'>): Record<string, unknown> {
  const screen = record(value)
  const selected = selectedArticle(item)
  if (!selected || screen.canonicalLink !== selected.href || screen.pageTypeName !== 'Story' || screen.production !== true
    || typeof screen.contentId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(screen.contentId)) {
    throw new Error('AP returned another article identity')
  }
  return screen
}

function storyProse(body: unknown): string | undefined {
  const fragments: string[] = []
  for (const value of rows(body)) {
    const node = record(value)
    switch (node.__typename) {
      case 'HtmlString':
        if (typeof node.html !== 'string') return undefined
        fragments.push(node.html)
        break
      case 'LinkEnhancement': {
        const label = rows(node.body)
        if (!label.every(value => typeof value === 'string')) return undefined
        fragments.push(label.join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
        break
      }
      case 'RichTextHeading': {
        const headings = rows(node.htmlText)
        if (!headings.every(value => typeof value === 'string')) return undefined
        fragments.push(headings.join(''))
        break
      }
      case 'AdRichTextElement':
      case 'ImageEnhancement':
      case 'VideoEnhancement':
      case 'PageListEnhancement':
        break
      case 'HtmlModuleEnhancement':
        if (rows(node.item).length) return undefined
        break
      default:
        return undefined
    }
  }
  const root = parseFragment(fragments.join(''))
  if ([...elements(root)].some(node => ['script', 'style', 'template'].includes(node.tagName)
    || attribute(node, 'hidden') !== undefined || attribute(node, 'aria-hidden') === 'true'
    || /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))/i.test(attribute(node, 'style') ?? ''))) return undefined
  const paragraphs: string[] = []
  for (const node of root.childNodes) {
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === 'div' && !node.childNodes.length
      && attribute(node, 'id') === 'optimizelyHubpeekId' && attribute(node, 'class') === 'optimizelyHubpeekClass') continue
    if (!defaultTreeAdapter.isElementNode(node) || !['p', 'h2', 'h3', 'blockquote', 'ul', 'ol'].includes(node.tagName)) {
      if (defaultTreeAdapter.isTextNode(node) && !node.value.trim()) continue
      return undefined
    }
    const paragraph = text(node)
    if (paragraph) paragraphs.push(paragraph)
  }
  return paragraphs.length ? paragraphs.join('\n\n') : undefined
}

/** Public article prose bound from its canonical URL to the native StoryPage identity in two bounded GETs. */
export const apNativeArticleDetail: NativeFeedDetailRoute = {
  sourceName: 'Associated Press AP', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item) {
    const selected = selectedArticle(item)
    return selected && deliveryUrl('ContentPageQuery', selected.pathname)
  },
  read: {
    maxRequests: 2,
    async get(url, fetcher, item) {
      const metadata = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
      if (!metadata.ok) throw new Error('AP article metadata is unavailable')
      const response = record(await metadata.json())
      if (response.errors !== undefined) throw new Error('AP article metadata was rejected')
      const screen = verifiedArticleScreen(record(response.data).Screen, item)
      const selected = selectedArticle(item)
      if (!selected) throw new Error('Invalid AP article selection')
      const content = await fetcher(deliveryUrl('StoryQuery', selected.pathname), {
        headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      })
      if (!content.ok) throw new Error('AP article prose is unavailable')
      const story = record(await content.json())
      if (story.errors !== undefined) throw new Error('AP article prose was rejected')
      return JSON.stringify({ screen, story: record(story.data).StoryPage })
    },
  },
  parse(body, item) {
    const response = record(JSON.parse(body))
    const screen = verifiedArticleScreen(response.screen, item)
    const story = record(response.story)
    if (story.__typename !== 'StoryPage' || story.production !== true || story.id !== screen.contentId
      || typeof story.headline !== 'string' || !story.headline.trim() || typeof story.authorByline !== 'string'
      || !story.authorByline.trim()) throw new Error('AP returned another or unavailable story')
    const authors = rows(story.authors).map(record)
    const byline = authors.some((author) => {
      const url = typeof author.url === 'string' && URL.parse(author.url)
      return author.__typename === 'Author' && typeof author.name === 'string' && author.name.trim()
        && url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash
        && /^\/author\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(url.pathname)
    })
    if (!byline) throw new Error('AP article byline is unavailable')
    const prose = storyProse(story.storyBody)
    if (!prose) throw new Error('AP article prose is unavailable')
    return { text: prose, format: 'text' }
  },
}
