/** Yelp's public Talk conversations, native search, and opening messages. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from './d11-html.ts'

type Node = DefaultTreeAdapterTypes.Node
const ORIGIN = 'https://www.yelp.com'
const SEARCH = '/message_board_search'
const CITY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const FORUM = /^\/talk\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:\/category\/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)?$/u
const TOPIC = /^\/topic\/((?:[a-z0-9-]|%[0-9A-Fa-f]{2}){1,480})$/u
const PAGE_SIZE = 20
const MAX_PAGES = 2

function sameSite(value: string | undefined): URL | undefined {
  const url = value && URL.parse(value, ORIGIN)
  if (url && url.origin === ORIGIN && !url.username && !url.password && !url.hash) return url
}

function forumUrl(input: string): URL | undefined {
  const url = CITY.test(input) ? new URL(`/talk/${input}`, ORIGIN) : sameSite(input)
  if (!url || url.search || !FORUM.test(url.pathname)) return undefined
  return url
}

function topicUrl(input: string | undefined): { id: string; url: string } | undefined {
  const url = sameSite(input)
  const segment = url && TOPIC.exec(url.pathname)?.[1]
  if (!url || !segment || url.search) return undefined
  let slug: string
  try {
    slug = decodeURIComponent(segment)
  } catch (error) {
    if (error instanceof URIError) return undefined
    throw error
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}-]{0,239}$/u.test(slug)) return undefined
  const id = encodeURIComponent(slug)
  return { id: `talk:${id}`, url: `${ORIGIN}/topic/${id}` }
}

function canonical(root: Node): string | undefined {
  const link = element(root, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  return link && attribute(link, 'href')
}

function topicItems(root: Node): readonly ParsedFeedItem[] {
  const list = element(root, node => hasClass(node, 'topics-list'))
  if (!list) throw new Error('Yelp Talk topics unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(list)) {
    if (!hasClass(row, 'media-story')) continue
    const heading = element(row, node => node.tagName === 'h3' && hasClass(node, 'topic-title'))
    const link = heading && element(heading, node => node.tagName === 'a')
    const item = link && topicUrl(attribute(link, 'href'))
    const title = link && text(link)
    if (!item || !title) throw new Error('Invalid Yelp Talk topic')
    const preview = element(row, node => hasClass(node, 'talk-display-message'))
    const summary = preview && text(preview, 'subtle-text')
    if (!items.has(item.id)) items.set(item.id, { ...item, title, ...(summary && { summary }) })
    if (items.size === PAGE_SIZE) break
  }
  if (!items.size) throw new Error('Yelp Talk returned no recognized topics')
  return [...items.values()]
}

function matchesForumPage(doc: Node, selection: URL, target: URL, index: number): boolean {
  const reported = sameSite(canonical(doc))
  if (reported?.href === target.href) return true
  const category = /^(.+\/category)\/([^/]+)$/u.exec(selection.pathname)
  const offset = target.searchParams.get('results_pagestart')
  if (!reported || !category?.[1] || !category[2] || !offset) return false
  // Yelp places the category in the canonical offset value on later category pages.
  const alternate = new URL(category[1], ORIGIN)
  alternate.searchParams.set('results_pagestart', `${offset}/${category[2]}`)
  const page = element(doc, node => hasClass(node, 'page-of-pages'))
  return reported.href === alternate.href && Boolean(page && text(page).startsWith(`Page ${index + 1} of `))
}

async function readForum(selection: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  if (forumUrl(selection.href)?.href !== selection.href) throw new Error('Invalid Yelp Talk selection')
  const items = new Map<string, ParsedFeedItem>()
  let target = selection
  for (let index = 0; index < MAX_PAGES; index++) {
    const request = new URL(target)
    // Yelp redirects San Francisco's All Conversations tab to its bare Talk path.
    if (request.pathname === '/talk/sf') request.pathname = '/talk'
    const response = await fetcher(request, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Yelp Talk returned HTTP ${response.status}`)
    const doc = parse(await response.text())
    const tab = element(doc, node => node.tagName === 'a' && hasClass(node, 'titled-nav_link') && hasClass(node, 'is-active'))
    if (!tab || sameSite(attribute(tab, 'href'))?.href !== selection.href || !matchesForumPage(doc, selection, request, index)) {
      throw new Error('Yelp Talk returned a different forum')
    }
    const conversations = element(doc, node => hasClass(node, 'talk-conversations'))
    if (!conversations) throw new Error('Yelp Talk conversation list unavailable')
    for (const item of topicItems(conversations)) if (!items.has(item.id)) items.set(item.id, item)
    const next = element(conversations, node => node.tagName === 'a' && hasClass(node, 'next') && hasClass(node, 'pagination-links_anchor'))
    if (!next || index + 1 === MAX_PAGES) break
    const expected = new URL(selection)
    expected.searchParams.set('results_pagestart', String((index + 1) * PAGE_SIZE))
    if (sameSite(attribute(next, 'href'))?.href !== expected.href) throw new Error('Invalid Yelp Talk next page')
    target = expected
  }
  return [...items.values()]
}

/** Read recent topics from the selected public Talk city or category in provider order. */
export const yelpTalkInputs: readonly (readonly [string, FeedInputAdapter])[] = [['Yelp', {
  input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: ORIGIN, maxRequests: MAX_PAGES,
  resolve: (input, flow) => flow === 'F3' ? forumUrl(input) : undefined,
  readFixed: readForum,
}]]

/** Search Yelp Talk using the same location selection that Yelp supplies for an anonymous visitor. */
export const yelpTalkSearch: NativeFeedSearchRoute = {
  sourceName: 'Yelp', flow: 'F3', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve(query) {
    const url = new URL(SEARCH, ORIGIN)
    url.searchParams.set('talk_query', query)
    return url
  },
  parse(body, query) {
    const doc = parse(body)
    const title = element(doc, node => node.tagName === 'title')
    const form = element(doc, node => node.tagName === 'form' && attribute(node, 'action') === SEARCH)
    const input = form && element(form, node => node.tagName === 'input' && attribute(node, 'name') === 'talk_query')
    if (!query || !title || text(title) !== 'Talk - Search Results - Yelp' || !input || attribute(input, 'value') !== query) {
      throw new Error('Invalid Yelp Talk search results')
    }
    const empty = element(doc, node => hasClass(node, 'no-search-results'))
    if (empty && text(empty).startsWith("Sorry, we didn't find anything.")) return []
    return topicItems(doc)
  },
}

/** Resolve only retained Yelp Talk topic identities and read their opening message. */
export const yelpTalkDetail: NativeFeedDetailRoute = {
  sourceName: 'Yelp', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve(item, flow) {
    const topic = topicUrl(item.url)
    return flow === 'F3' && topic?.id === item.id ? new URL(topic.url) : undefined
  },
  parse(body, item) {
    const doc = parse(body)
    const topic = topicUrl(canonical(doc))
    if (!topic || topic.id !== item.id || topic.url !== item.url) return undefined
    const thread = element(doc, node => hasClass(node, 'talk-thread'))
    const beginning = thread && element(thread, node => node.tagName === 'ol' && hasClass(node, 'beginning-replies'))
    const opening = beginning && element(beginning, node => hasClass(node, 'topic-reply'))
    const message = opening && element(opening, node => node.tagName === 'p' && hasClass(node, 'message-text'))
    return message && text(message) ? { format: 'html', text: serialize(message).trim() } : undefined
  },
}
