/** Public Snapchat Discover media stories and Rumble video search. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, html, parse, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const SNAP = 'https://www.snapchat.com'
const DISCOVER = `${SNAP}/discover`
const RUMBLE = 'https://rumble.com'
const USERNAME = /^[A-Za-z][A-Za-z0-9_.-]{1,29}$/u
const SNAP_ID = /^[A-Za-z0-9_-]{32,128}$/u
const STORY_ID = /^-?[1-9][0-9]{0,18}$/u
const VIDEO_PATH = /^\/(v[a-z0-9]{4,24})-[a-z0-9]+(?:-[a-z0-9]+)*\.html$/u
const ITEM_LIMIT = 20

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/gu, ' ').trim()
  return trimmed || undefined
}

function readJson(body: string, label: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(label)
    throw error
  }
}

function attr(element: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return element.attrs.find(attribute => attribute.name === name)?.value
}

function hasClass(element: DefaultTreeAdapterTypes.Element, name: string): boolean {
  return attr(element, 'class')?.split(/\s+/u).includes(name) === true
}

function walk(node: DefaultTreeAdapterTypes.Node, visit: (element: DefaultTreeAdapterTypes.Element) => void): void {
  if (defaultTreeAdapter.isElementNode(node)) visit(node)
  if ('childNodes' in node) {
    for (const child of node.childNodes) walk(child, visit)
  }
}

function elements(root: DefaultTreeAdapterTypes.Node, tag: string): DefaultTreeAdapterTypes.Element[] {
  const found: DefaultTreeAdapterTypes.Element[] = []
  walk(root, (element) => {
    if (element.tagName === tag) found.push(element)
  })
  return found
}

function textContent(node: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  if (!('childNodes' in node)) return ''
  return node.childNodes.map(textContent).join('')
}

function canonicalHref(root: DefaultTreeAdapterTypes.Node, label: string): URL {
  const links = elements(root, 'link').flatMap((element) => {
    const rel = attr(element, 'rel')?.split(/\s+/u) ?? []
    const href = rel.includes('canonical') ? attr(element, 'href') : undefined
    return href ? [href] : []
  })
  const href = links.length === 1 ? links[0] : undefined
  const url = href ? URL.parse(href) : null
  if (!url || url.username || url.password || url.hash) throw new Error(label)
  return url
}

function publishedAt(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const ms = value >= 1e12 && value < 1e14 ? value : value >= 1e9 && value < 1e11 ? value * 1000 : Number.NaN
  if (!Number.isFinite(ms)) return undefined
  return new Date(ms).toISOString()
}

function discoverDocument(body: string): Record<string, unknown> {
  const label = 'Invalid Snapchat Discover page'
  const document = parse(body)
  const canonical = canonicalHref(document, label)
  if (canonical.origin !== SNAP || canonical.pathname !== '/discover' || canonical.search) throw new Error(label)
  const scripts = elements(document, 'script').filter(element => attr(element, 'id') === '__NEXT_DATA__'
    && attr(element, 'type') === 'application/json')
  const script = scripts.length === 1 ? scripts[0] : undefined
  if (!script) throw new Error(label)
  const root = record(readJson(textContent(script), label))
  const page = record(record(root?.props)?.pageProps)
  const state = record(record(page?.initialApollo)?.state)
  if (!state) throw new Error(label)
  return state
}

function discoverStories(state: Record<string, unknown>): readonly unknown[] {
  const label = 'Invalid Snapchat Discover feed'
  const root = record(state.ROOT_QUERY)
  const feeds = Object.entries(root ?? {}).filter(([key]) => key.startsWith('discoverFeed('))
  const feed = feeds.length === 1 ? record(feeds[0]?.[1]) : undefined
  if (!feed || feed.__typename !== 'StoryFeed' || !Array.isArray(feed.stories)) throw new Error(label)
  if (feed.stories.length > ITEM_LIMIT) throw new Error(label)
  if (feed.stories.length === 0) throw new Error('Snapchat Discover did not include stories')
  return feed.stories
}

function storyMedia(story: Record<string, unknown>, state: Record<string, unknown>): string | undefined {
  if (!Array.isArray(story.snaps) || !story.snaps.length) return undefined
  const parts: string[] = []
  const seen = new Set<string>()
  for (const value of story.snaps) {
    const ref = text(record(value)?.__ref)
    const snap = ref ? record(state[ref]) : undefined
    const id = text(snap?.id)
    const media = record(snap?.snapUrls)
    const url = URL.parse(text(media?.mediaUrl) ?? '')
    if (snap?.__typename !== 'Snap' || !id || !SNAP_ID.test(id) || ref !== `Snap:${id}` || seen.has(id)
      || media?.__typename !== 'SnapMedia' || !url || url.origin !== 'https://cf-st.sc-cdn.net'
      || url.username || url.password || url.hash || !url.pathname.startsWith('/d/')) return undefined
    const tag = snap.snapMediaType === 'IMAGE' ? 'img' : snap.snapMediaType === 'VIDEO' || snap.snapMediaType === 'VIDEO_NO_SOUND' ? 'video' : undefined
    if (!tag) return undefined
    const element = defaultTreeAdapter.createElement(tag, html.NS.HTML, [
      { name: 'src', value: url.href },
      { name: 'data-snap-id', value: id },
      ...(tag === 'video' ? [{ name: 'controls', value: '' }] : [{ name: 'alt', value: '' }]),
    ])
    parts.push(serializeOuter(element))
    seen.add(id)
  }
  return parts.join('\n')
}

function profileStory(value: unknown, state: Record<string, unknown>): ParsedFeedItem | undefined {
  const ref = text(record(value)?.__ref)
  const story = ref ? record(state[ref]) : undefined
  if (!story || story.__typename !== 'SnapProStory') return undefined
  const creator = record(story.creator)
  const username = text(creator?.username)
  const id = text(story.tapId)
  const title = text(story.title) ?? text(creator?.title)
  if (story.type !== 'PUBLIC_USER_STORY' || creator?.__typename !== 'PublicProfileUser'
    || !id || !STORY_ID.test(id) || !username || story.id !== username || ref !== `SnapProStory:${username}`
    || !USERNAME.test(username) || !title) return undefined
  const content = storyMedia(story, state)
  if (!content) return undefined
  const stamp = publishedAt(story.publishedTimeInSec)
  return {
    id,
    title: title.slice(0, 180),
    url: `${SNAP}/@${username}`,
    ...(stamp && { publishedAt: stamp }),
    // Discover publishes media without captions or a transcript; the share URL opens the creator profile.
    content: { text: content, format: 'html' },
  }
}

function parseSnapchatDiscover(body: string): readonly ParsedFeedItem[] {
  const state = discoverDocument(body)
  const stories = discoverStories(state)
  const items = new Map<string, ParsedFeedItem>()
  for (const story of stories) {
    const item = profileStory(story, state)
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  if (items.size === 0) throw new Error('Snapchat Discover did not include readable public stories')
  return [...items.values()]
}

function searchQuery(query: string | undefined): string {
  const trimmed = query?.trim() ?? ''
  if (!trimmed || trimmed.length > 120 || /[\u0000-\u001F\u007F]/u.test(trimmed)) throw new Error('Invalid Rumble search query')
  return trimmed
}

function videoTarget(value: string | undefined): { id: string; url: URL } | undefined {
  const parsed = value ? URL.parse(value, RUMBLE) : null
  if (!parsed || parsed.origin !== RUMBLE || parsed.username || parsed.password || parsed.port) return undefined
  const id = VIDEO_PATH.exec(parsed.pathname)?.[1]
  if (!id) return undefined
  return { id, url: new URL(parsed.pathname, RUMBLE) }
}

function parseRumbleSearch(body: string, query?: string): readonly ParsedFeedItem[] {
  const label = 'Invalid Rumble search page'
  const expected = searchQuery(query)
  const document = parse(body)
  const canonical = canonicalHref(document, label)
  if (canonical.origin !== RUMBLE || canonical.pathname !== '/search/video' || canonical.searchParams.get('q') !== expected
    || [...canonical.searchParams.keys()].length !== 1) throw new Error(label)
  const items = new Map<string, ParsedFeedItem>()
  const cards = elements(document, 'li').filter(element => hasClass(element, 'video-listing-entry'))
  for (const card of cards) {
    if (items.size === ITEM_LIMIT) break
    let video: { id: string; url: URL } | undefined
    for (const anchor of elements(card, 'a')) {
      video = videoTarget(attr(anchor, 'href'))
      if (video) break
    }
    const heading = elements(card, 'h3').map(element => text(textContent(element))).find(value => value)
    if (!video || !heading || items.has(video.id)) continue
    items.set(video.id, { id: video.id, title: heading.slice(0, 180), url: video.url.href })
  }
  if (cards.length > 0 && items.size === 0) throw new Error('Rumble search did not include videos')
  return [...items.values()]
}

function metaContent(metas: readonly DefaultTreeAdapterTypes.Element[], property: string): string | undefined {
  const element = metas.find(candidate => attr(candidate, 'property') === property)
  return element ? text(attr(element, 'content')) : undefined
}

function parseRumbleDetail(body: string, item: { id: string; url?: string }): FeedItemBody | undefined {
  const video = videoTarget(item.url)
  if (!video || video.id !== item.id) return undefined
  const metas = elements(parse(body), 'meta')
  const stated = metaContent(metas, 'og:url')
  const description = metaContent(metas, 'og:description')
  if (!stated || URL.parse(stated)?.href !== video.url.href || !description) return undefined
  const content = description.slice(0, 8000)
  return { text: content, format: 'text', ...(description.length > 8000 && { truncated: true }) }
}

/** Discover's first native page of public media stories, identified by tapId; share links open creator profiles. */
export const wave5E03Routes: readonly FeedRoute[] = [
  {
    sourceName: 'Snapchat',
    flow: 'F1',
    url: DISCOVER,
    userAgent: DEFAULT_USER_AGENT,
    read: {
      origins: [SNAP],
      maxRequests: 1,
      async collect(fetcher) {
        const response = await fetcher(DISCOVER, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
        if (!response.ok) throw new Error(`Snapchat Discover returned HTTP ${response.status}`)
        return parseSnapchatDiscover(await response.text())
      },
    },
  },
]

/** Resource readers for batch e03. */
export const wave5E03Inputs: readonly (readonly [string, FeedInputAdapter])[] = []

/** Public Rumble video search. */
export const wave5E03SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [
  {
    sourceName: 'Rumble',
    flow: 'F1',
    accept: 'text/html',
    userAgent: DEFAULT_USER_AGENT,
    resolve(query) {
      const url = new URL('/search/video', RUMBLE)
      url.searchParams.set('q', searchQuery(query))
      return url
    },
    parse: parseRumbleSearch,
  },
]

/** Public description for a Rumble video retained from search. */
export const wave5E03DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [
  {
    sourceName: 'Rumble',
    accept: 'text/html',
    userAgent: DEFAULT_USER_AGENT,
    resolve: (item) => {
      const video = videoTarget(item.url)
      return video && video.id === item.id ? video.url : undefined
    },
    parse: parseRumbleDetail,
  },
]
