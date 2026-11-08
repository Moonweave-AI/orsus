/** Public Snapchat profile publications, hashtag rankings, Spotlight search, and item captions. */
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const SNAP = 'https://www.snapchat.com'
const USER = /^[A-Za-z][A-Za-z0-9_.-]{1,29}$/
const SPOTLIGHT = /^[A-Za-z0-9_-]{32,128}$/
const HIGHLIGHT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PROFILE_PATH = /^\/@([A-Za-z][A-Za-z0-9_.-]{1,29})$/
const SPOTLIGHT_PATH = /^\/@([A-Za-z][A-Za-z0-9_.-]{1,29})\/spotlight\/([A-Za-z0-9_-]{32,128})\/?$/
const TAG = /^[\p{L}\p{M}\p{N}_]{1,64}$/u

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function profileItems(body: string, username: string): readonly ParsedFeedItem[] {
  const marker = '<script id="__NEXT_DATA__" type="application/json">'
  const start = body.indexOf(marker)
  const end = start < 0 ? -1 : body.indexOf('</script>', start)
  if (end < 0) throw new Error('Invalid Snapchat profile page')
  const page = record(record(record(JSON.parse(body.slice(start + marker.length, end)))?.props)?.pageProps)
  const identity = record(page?.userProfile)
  const profile = record(identity?.publicProfileInfo)
  if (identity?.$case !== 'publicProfileInfo' || text(profile?.username)?.toLowerCase() !== username
    || !Array.isArray(page?.curatedHighlights) || !Array.isArray(page.spotlightHighlights) || !Array.isArray(page.spotlightStoryMetadata)) {
    throw new Error('Invalid Snapchat public profile publications')
  }
  const metadata = new Map<string, Record<string, unknown>>()
  for (const value of page.spotlightStoryMetadata) {
    const row = record(value)
    const link = text(record(row?.oneLinkParams)?.deepLinkUrl)
    const url = link && URL.parse(link)
    const id = url && url.origin === SNAP && !url.username && !url.password
      && /^\/spotlight\/([A-Za-z0-9_-]{32,128})$/.exec(url.pathname)?.[1]
    if (id && row) metadata.set(id, row)
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of page.spotlightHighlights) {
    const row = record(value)
    const id = text(record(row?.storyId)?.value)
    if (row?.storyType !== 15 || !id || !SPOTLIGHT.test(id) || items.has(id)) continue
    const details = metadata.get(id)
    const video = record(details?.videoMetadata)
    const creator = record(record(video?.creator)?.personCreator)
    if (text(creator?.username)?.toLowerCase() !== username) continue
    const content = text(details?.description)
    const title = text(video?.name) ?? content ?? `@${username} Spotlight`
    const stamp = text(video?.uploadDateMs)
    const publishedAt = stamp && /^\d{13}$/.test(stamp) ? new Date(Number(stamp)).toISOString() : undefined
    items.set(id, {
      id, title, url: `${SNAP}/@${username}/spotlight/${id}`,
      ...(publishedAt && { publishedAt }), ...(content && { content: { text: content, format: 'text' } }),
    })
  }
  for (const value of page.curatedHighlights) {
    const row = record(value)
    const id = text(record(row?.highlightId)?.value)
    const title = text(record(row?.storyTitle)?.value)
    if (row?.storyType === 3 && id && HIGHLIGHT.test(id) && title && !items.has(id)) {
      items.set(id, { id, title, url: `${SNAP}/@${username}/highlight/${id}` })
    }
  }
  return [...items.values()]
}

function hashtag(url: URL | null): string | undefined {
  if (url?.origin !== SNAP || url.username || url.password || url.search || url.hash) return undefined
  const segment = /^\/tag\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  const tag = segment && decodeURIComponent(segment)
  return tag && TAG.test(tag) ? tag.toLowerCase() : undefined
}

function hashtagItems(body: string, tag: string): readonly ParsedFeedItem[] {
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(body)]
  const canonicals: string[] = []
  const states: string[] = []
  const visible = new Set<string>()
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (defaultTreeAdapter.isElementNode(node)) {
      if (node.tagName === 'link' && node.attrs.some(attr => attr.name === 'rel' && attr.value === 'canonical')) {
        canonicals.push(node.attrs.find(attr => attr.name === 'href')?.value ?? '')
      }
      if (node.tagName === 'script' && node.attrs.some(attr => attr.name === 'id' && attr.value === '__NEXT_DATA__')
        && node.attrs.some(attr => attr.name === 'type' && attr.value === 'application/json')) {
        states.push(node.childNodes.map(child => defaultTreeAdapter.isTextNode(child) ? child.value : '').join(''))
      }
      if (node.tagName === 'a' && node.parentNode && defaultTreeAdapter.isElementNode(node.parentNode)
        && node.parentNode.attrs.some(attr => attr.name === 'data-testid' && attr.value === 'spotlight-media')) {
        const href = node.attrs.find(attr => attr.name === 'href')?.value
        const url = href && spotlightUrl(URL.parse(href, SNAP)?.href ?? '')
        if (url) visible.add(url.href)
      }
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (child) pending.push(child)
      }
    }
  }
  const [canonical] = canonicals
  const [raw] = states
  if (canonicals.length !== 1 || canonical === undefined || hashtag(URL.parse(canonical)) !== tag
    || states.length !== 1 || raw === undefined) {
    throw new Error('Unexpected Snapchat hashtag page')
  }
  const state = record(JSON.parse(raw))
  const query = record(state?.query)
  const page = record(record(state?.props)?.pageProps)
  if (state?.page !== '/tag/[tagID]' || text(query?.tagID)?.toLowerCase() !== tag
    || text(page?.hashtag)?.toLowerCase() !== tag || !Array.isArray(page?.spotlights)) {
    throw new Error('Invalid Snapchat hashtag Spotlights')
  }
  const cards = new Map<string, { views: bigint; item: ParsedFeedItem }>()
  for (const value of page.spotlights) {
    const row = record(value)
    const card = record(row?.card)
    const story = record(card?.singleSnapStoryCard)
    if (card?.$case !== 'singleSnapStoryCard' || !Array.isArray(story?.snaps) || story.snaps.length !== 1) continue
    const snap = record(story.snaps[0])
    const id = text(snap?.rawSnapId)
    const creator = record(snap?.creatorInfo)
    const user = text(creator?.userName)
    const views = text(record(story.engagementStats)?.viewCount)
    if (!id || !SPOTLIGHT.test(id) || !user || !USER.test(user) || !views || !/^\d{1,20}$/.test(views)
      || row?.isPlaceholder === true || snap?.sponsor != null) continue
    const url = `${SNAP}/@${user}/spotlight/${id}`
    const caption = text(record(snap?.snapDescription)?.text)
    const title = caption ?? text(creator?.displayName) ?? `@${user} Spotlight`
    const stamp = text(snap?.creationTimestampMs)
    const publishedAt = stamp && /^\d{13}$/.test(stamp) ? new Date(Number(stamp)).toISOString() : undefined
    cards.set(url, {
      views: BigInt(views), item: { id, title, url, ...(caption && { summary: caption }), ...(publishedAt && { publishedAt }) },
    })
  }
  const items = new Map<string, ParsedFeedItem>()
  let previous: bigint | undefined
  // The public hashtag client displays the cards in descending view-count order.
  for (const href of visible) {
    const card = cards.get(href)
    if (!card || items.has(card.item.id)) continue
    if (previous !== undefined && card.views > previous) throw new Error('Snapchat hashtag Spotlight ranking changed')
    previous = card.views
    items.set(card.item.id, card.item)
  }
  if (page.spotlights.length && !items.size) throw new Error('Missing Snapchat hashtag Spotlight cards')
  return [...items.values()]
}

/** Public creator Stories and Spotlight items and the selected hashtag's native Spotlight ranking. */
export const snapchatPublicInputs: FeedInputAdapter = {
  input: 'account', inputByFlow: { F4: 'channel' }, flows: ['F4', 'F5'], format: 'json', fixedOrigin: SNAP,
  resolve(input, flow) {
    if (flow === 'F4') {
      const tag = input.replace(/^#/, '')
      return TAG.test(tag) ? new URL('/tag/' + encodeURIComponent(tag), SNAP) : undefined
    }
    return flow === 'F5' && USER.test(input) ? new URL(`/@${input.toLowerCase()}`, SNAP) : undefined
  },
  async readFixed(url, fetcher) {
    const user = url.origin === SNAP && !url.username && !url.password && !url.search && !url.hash
      ? PROFILE_PATH.exec(url.pathname)?.[1] : undefined
    const tag = hashtag(url)
    const selection = tag ? { kind: 'hashtag' as const, value: tag } : user ? { kind: 'profile' as const, value: user } : undefined
    if (!selection) throw new Error('Invalid Snapchat resource')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Snapchat public ${selection.kind} returned HTTP ${response.status}`)
    const body = await response.text()
    return selection.kind === 'hashtag' ? hashtagItems(body, selection.value) : profileItems(body, selection.value)
  },
}

function spotlightUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (url?.origin !== SNAP || url.username || url.password || !SPOTLIGHT_PATH.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), SNAP)
}

function explorePath(query: string): string {
  return '/explore/' + encodeURIComponent(query.trim().replaceAll('-', '--').replace(/\s+/gu, '-'))
}

function readExplore(body: string, query: string): Record<string, unknown> {
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(body)]
  const chunks: string[] = []
  const canonical: string[] = []
  const marker = 'self.__next_f.push('
  while (pending.length) {
    const node = pending.pop()
    if (node === undefined) break
    if (defaultTreeAdapter.isElementNode(node)) {
      if (node.tagName === 'link' && node.attrs.some(attr => attr.name === 'rel' && attr.value === 'canonical')) {
        canonical.push(node.attrs.find(attr => attr.name === 'href')?.value ?? '')
      }
      if (node.tagName === 'script') {
        const source = node.childNodes.map(child => defaultTreeAdapter.isTextNode(child) ? child.value : '').join('')
        if (source.startsWith(marker + '[1,') && source.endsWith(')')) {
          const segment: unknown = JSON.parse(source.slice(marker.length, -1))
          if (Array.isArray(segment) && segment[0] === 1 && typeof segment[1] === 'string') chunks.push(segment[1])
        }
      }
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes.toReversed()) pending.push(child)
    }
  }
  const normalize = (value: string) => value.trim().replace(/\s+/gu, ' ').toLowerCase()
  const canonicalUrl = canonical[0]
  const path = canonical.length === 1 && canonicalUrl !== undefined && URL.parse(canonicalUrl)
  if (!path || path.origin !== SNAP || path.username || path.password || path.search || path.hash
    || normalize(decodeURIComponent(path.pathname)) !== normalize(decodeURIComponent(explorePath(query)))) {
    throw new Error('Unexpected Snapchat search page')
  }
  const results = chunks.join('').split('\n').flatMap((line) => {
    const prefix = /^[0-9a-f]+:(?=\[)/.exec(line)
    if (!prefix || !line.includes('"initialTab":"spotlight"')) return []
    const component: unknown = JSON.parse(line.slice(prefix[0].length))
    const props = Array.isArray(component) && component[0] === '$' ? record(component[3]) : undefined
    const data = record(props?.data)
    const reportedQuery = text(data?.query)
    return props?.initialTab === 'spotlight' && data && reportedQuery
      && normalize(reportedQuery) === normalize(query) ? [data] : []
  })
  const result = results[0]
  if (results.length !== 1 || result === undefined) throw new Error('Missing Snapchat Spotlight search response')
  return result
}

/** Native web search from the selected Spotlight results tab. */
export const snapchatSpotlightSearch: NativeFeedSearchRoute = {
  sourceName: 'Snapchat', flow: 'F5', accept: 'text/html',
  resolve: query => new URL(explorePath(query) + '/spotlight', SNAP),
  parse(body, query) {
    if (!query?.trim()) throw new Error('Missing Snapchat search query')
    const result = readExplore(body, query)
    if (result.outcome !== 'success') throw new Error('Snapchat search unavailable')
    if (!Array.isArray(result.sections)) throw new Error('Invalid Snapchat search results')
    const sections = result.sections.map(record).filter(section => section?.kind === 'spotlight')
    if (sections.length === 0) return []
    if (sections.length !== 1 || !Array.isArray(sections[0]?.items)) throw new Error('Invalid Snapchat Spotlight search section')
    const items = new Map<string, ParsedFeedItem>()
    for (const value of sections[0].items) {
      const row = record(value)
      const id = text(row?.snapId)
      const href = text(row?.href)
      const url = href && spotlightUrl(URL.parse(href, SNAP)?.href ?? '')
      const title = text(row?.title)
      if (row?.source !== 'search' || !id || id !== row.id || !url || SPOTLIGHT_PATH.exec(url.pathname)?.[2] !== id || !title
        || items.has(id)) continue
      const caption = text(row.rawCaption)
      const summary = caption && caption !== '$undefined' ? caption : text(row.description)
      items.set(id, { id, title, url: url.href, ...(summary && { summary }) })
    }
    if (sections[0].items.length && !items.size) throw new Error('Snapchat search did not return identifiable Spotlights')
    return [...items.values()]
  },
}

/** Reads the creator's visible caption from the exact retained public Spotlight. */
export const snapchatSpotlightDetail: NativeFeedDetailRoute = {
  sourceName: 'Snapchat',
  resolve(item) {
    const url = item.url && spotlightUrl(item.url)
    return url && SPOTLIGHT_PATH.exec(url.pathname)?.[2] === item.id ? url : undefined
  },
  parse(body, item) {
    const retained = item.url && spotlightUrl(item.url)
    if (!retained || SPOTLIGHT_PATH.exec(retained.pathname)?.[2] !== item.id) return undefined
    const pending: DefaultTreeAdapterTypes.Node[] = [parse(body)]
    let canonical: URL | undefined
    let caption: string | undefined
    while (pending.length) {
      const node = pending.pop()
      if (node === undefined) break
      if (defaultTreeAdapter.isElementNode(node)) {
        if (node.tagName === 'link' && node.attrs.some(attr => attr.name === 'rel' && attr.value === 'canonical')) {
          canonical = spotlightUrl(node.attrs.find(attr => attr.name === 'href')?.value ?? '')
        }
        if (node.attrs.some(attr => attr.name === 'data-testid' && attr.value === 'spotlight-caption')) caption = serialize(node).trim()
      }
      if ('childNodes' in node) {
        for (const child of node.childNodes) pending.push(child)
      }
    }
    return canonical?.href === retained.href && caption ? { text: caption, format: 'html' } : undefined
  },
}
