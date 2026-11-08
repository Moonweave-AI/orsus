/** Public title, post, and video operations from platform pages. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const PLEX = 'https://watch.plex.tv'
const PLEX_PATH = /^\/(movie|show)\/([a-z0-9][a-z0-9-]{0,150})$/
const PLEX_SEASON = /^(\/show\/[a-z0-9][a-z0-9-]{0,150})\/season\/([1-9][0-9]{0,2})$/
const PLEX_EPISODE = /^(\/show\/[a-z0-9][a-z0-9-]{0,150}\/season\/[1-9][0-9]{0,2})\/episode\/([1-9][0-9]{0,3})$/
const PLEX_ID = /^(?:plex:\/\/(movie|show)\/)?([a-f0-9]{24})$/
const PLURK = 'https://www.plurk.com'
const PLURK_USER = /^[a-z0-9_]{2,32}$/
const LEMON8 = 'https://www.lemon8-app.com'
const LEMON8_PATH = /^\/@([A-Za-z0-9_](?:[A-Za-z0-9._]{0,29}[A-Za-z0-9_])?)\/([1-9]\d{15,19})$/
const THREADS = 'https://www.threads.com'
const THREADS_USER = /^[A-Za-z0-9_][A-Za-z0-9_.]{0,29}$/
const THREADS_CODE = /^[A-Za-z0-9_-]{6,20}$/
const THREADS_POST_PATH = /^\/@([A-Za-z0-9_][A-Za-z0-9_.]{0,29})\/post\/([A-Za-z0-9_-]{6,20})$/
const TIKTOK = 'https://www.tiktok.com'
const TIKTOK_WEBCAST = 'https://webcast.tiktok.com'
const TIKTOK_LIVE_USER = /^\/@([a-z0-9_.]{2,24})$/
const TIKTOK_LIVE_ID = /^[1-9][0-9]{11,24}$/
const FACEBOOK = 'https://www.facebook.com'
const FACEBOOK_PAGE = /^[A-Za-z0-9.]{2,100}$/
const FACEBOOK_ID = /^[1-9][0-9]{0,23}$/
const ITEM_LIMIT = 20

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function* nodes(root: Node): Iterable<Node> {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (node === undefined) break
    yield node
    if ('childNodes' in node) {
      for (const child of node.childNodes.toReversed()) pending.push(child)
    }
  }
}

function* elements(root: Node, tag: string): Iterable<Element> {
  for (const node of nodes(root)) {
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === tag) yield node
  }
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function directText(node: Element): string {
  return node.childNodes.flatMap(child => defaultTreeAdapter.isTextNode(child) ? [child.value] : []).join('')
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function tiktokPageState(url: URL, fetcher: typeof fetch, scriptId: string): Promise<Record<string, unknown> | undefined> {
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`TikTok LIVE returned HTTP ${response.status}`)
  const script = [...elements(parse(await response.text()), 'script')].find(node => attr(node, 'id') === scriptId)
  if (!script) throw new Error('TikTok LIVE page data unavailable')
  return record(JSON.parse(directText(script)))
}

/** Live room metadata and visible LIVE Events from the selected public TikTok creator. */
export const tiktokLiveAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: TIKTOK, maxRequests: 2,
  resolve(input, flow) {
    const path = `/@${input.toLowerCase()}`
    return flow === 'F5' && TIKTOK_LIVE_USER.test(path) && !/^\/@\.+$/.test(path) ? new URL(path, TIKTOK) : undefined
  },
  async readFixed(url, fetcher) {
    const author = TIKTOK_LIVE_USER.exec(url.pathname)?.[1]
    if (!author) throw new Error('Invalid TikTok LIVE creator')
    const profileState = await tiktokPageState(url, fetcher, '__UNIVERSAL_DATA_FOR_REHYDRATION__')
    const detail = record(record(profileState?.__DEFAULT_SCOPE__)?.['webapp.user-detail'])
    const user = record(record(detail?.userInfo)?.user)
    if (detail?.statusCode !== 0 || user?.privateAccount !== false || !/^[1-9][0-9]{0,24}$/.test(text(user.id) ?? '')
      || text(user.uniqueId)?.toLowerCase() !== author
      || !Array.isArray(user.eventList) || typeof user.roomId !== 'string') throw new Error('Invalid TikTok LIVE profile')
    const items = new Map<string, ParsedFeedItem>()
    if (user.roomId) {
      if (!TIKTOK_LIVE_ID.test(user.roomId)) throw new Error('Invalid TikTok LIVE room ID')
      const roomUrl = new URL(`/@${author}/live`, TIKTOK)
      const roomState = await tiktokPageState(roomUrl, fetcher, 'SIGI_STATE')
      const info = record(record(roomState?.LiveRoom)?.liveRoomUserInfo)
      const owner = record(info?.user)
      const room = record(info?.liveRoom)
      if (owner?.roomId !== user.roomId || owner.id !== user.id
        || text(owner.uniqueId)?.toLowerCase() !== author || (room?.status !== 2 && room?.status !== 4)) {
        throw new Error('TikTok LIVE room identity or status changed')
      }
      if (room.status === 2) {
        const title = text(room.title)
        const start = Number(room.startTime)
        if (!title || !Number.isSafeInteger(start) || start <= 0 || start > 8.64e12) throw new Error('Invalid TikTok LIVE room')
        const id = `room:${user.roomId}`
        items.set(id, { id, title: title.slice(0, 512), url: roomUrl.href, publishedAt: new Date(start * 1000).toISOString() })
      }
    }
    for (const value of user.eventList) {
      if (items.size === ITEM_LIMIT) break
      const event = record(value)
      const eventId = text(event?.id)
      const title = text(event?.title)
      if (!eventId || !TIKTOK_LIVE_ID.test(eventId) || !title) throw new Error('Invalid TikTok LIVE Event')
      const id = `event:${eventId}`
      const description = text(event?.desc)
      items.set(id, {
        id, title: title.slice(0, 512), url: `${TIKTOK}/live/event/${eventId}`,
        ...(description && { content: { text: description, format: 'text' } }),
      })
    }
    return [...items.values()]
  },
}

/** Public LIVE query results from TikTok's Explore room search. */
export const tiktokLiveSearch: NativeFeedSearchRoute = {
  sourceName: 'TikTok Live', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/api/search/live/full/', TIKTOK)
    url.search = new URLSearchParams({ keyword: query, offset: '0', count: '12', search_id: '', aid: '1988' }).toString()
    return url
  },
  parse(body) {
    const response = record(JSON.parse(body))
    if (response?.status_code !== 0 || !Array.isArray(response.data)) throw new Error('TikTok LIVE search unavailable')
    const items = new Map<string, ParsedFeedItem>()
    for (const value of response.data) {
      const raw = text(record(record(value)?.live_info)?.raw_data)
      if (!raw) continue
      const room = record(JSON.parse(raw))
      const roomId = text(room?.id_str)
      const owner = record(room?.owner)
      const path = '/@' + (text(owner?.display_id)?.toLowerCase() ?? '')
      const title = text(room?.title)
      if (room?.status !== 2 || room.is_gated_room === true || record(room.age_restricted)?.restricted === true
        || !roomId || !TIKTOK_LIVE_ID.test(roomId) || !title || !TIKTOK_LIVE_USER.test(path) || /^\/@\.+$/.test(path)) continue
      const id = `room:${roomId}`
      if (items.has(id)) continue
      const start = room.start_time
      const publishedAt = typeof start === 'number' && Number.isSafeInteger(start) && start > 0 && start <= 8.64e12
        ? new Date(start * 1000).toISOString() : undefined
      items.set(id, { id, title, url: TIKTOK + path + '/live', ...(publishedAt && { publishedAt }) })
    }
    return [...items.values()]
  },
}

function tiktokRoomTarget(item: { id: string; url?: string }): { roomId: string; handle: string } | undefined {
  const roomId = item.id.startsWith('room:') && item.id.slice(5)
  const url = item.url && URL.parse(item.url)
  if (!roomId || !TIKTOK_LIVE_ID.test(roomId) || !url || url.origin !== TIKTOK || url.username || url.password
    || url.search || url.hash || !url.pathname.endsWith('/live')) return undefined
  const handle = TIKTOK_LIVE_USER.exec(url.pathname.slice(0, -5))?.[1]
  return handle && !/^\.+$/.test(handle) ? { roomId, handle } : undefined
}

/** Public metadata for the exact active room retained by search or a creator feed. */
export const tiktokLiveDetail: NativeFeedDetailRoute = {
  sourceName: 'TikTok Live', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item) {
    const target = tiktokRoomTarget(item)
    if (!target) return undefined
    const url = new URL('/webcast/room/info/', TIKTOK_WEBCAST)
    url.search = new URLSearchParams({ aid: '1988', room_id: target.roomId }).toString()
    return url
  },
  parse(body, item) {
    const target = tiktokRoomTarget(item)
    if (!target) return undefined
    const response = record(JSON.parse(body))
    const room = record(response?.data)
    const owner = record(room?.owner)
    if (response?.status_code !== 0 || room?.id_str !== target.roomId || room.status !== 2
      || text(owner?.display_id)?.toLowerCase() !== target.handle
      || typeof room.owner_user_id_str !== 'string' || room.owner_user_id_str !== owner?.id_str
      || room.is_gated_room !== false || room.secret_room_access !== false || room.live_sub_only !== 0
      || record(room.age_restricted)?.restricted !== false) return undefined
    const title = text(room.title)
    const introduction = text(room.introduction)
    return title ? { text: introduction && introduction !== title ? `${title}\n\n${introduction}` : title, format: 'text' } : undefined
  },
}

function plexPath(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = URL.parse(value, PLEX)
  return url?.origin === PLEX && !url.username && !url.password && PLEX_PATH.test(url.pathname) ? url.pathname : undefined
}

function plexEpisode(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = URL.parse(value, PLEX)
  return url?.origin === PLEX && !url.username && !url.password && PLEX_EPISODE.test(url.pathname) ? url.pathname : undefined
}

function plexCanonical(document: Node): string | undefined {
  const link = [...elements(document, 'link')].find(node => attr(node, 'rel') === 'canonical')
  return link && attr(link, 'href')
}

function plexNumberedLinks(document: Node, section: 'seasons' | 'episodes', pattern: RegExp, parent: string): Map<number, { path: string; title: string }> {
  const root = [...elements(document, 'div')].find(node => attr(node, 'data-testid') === section && attr(node, 'data-id') === section)
  if (!root) throw new Error(`Missing Plex ${section} list`)
  const links = new Map<number, { path: string; title: string }>()
  for (const link of elements(root, 'a')) {
    const url = URL.parse(attr(link, 'href') ?? '', PLEX)
    const match = url?.origin === PLEX && !url.username && !url.password ? pattern.exec(url.pathname) : null
    const title = text(attr(link, 'aria-label'))
    if (!match || match[1] !== parent || !title || !url) continue
    links.set(Number(match[2]), { path: url.pathname, title: title.slice(0, 512) })
  }
  return links
}

/** Bounded catalogue update feed for a selected Plex show slug. */
export const plexShowUpdates: FeedInputAdapter = {
  input: 'channel', flows: ['F5'], format: 'json', fixedOrigin: PLEX, maxRequests: 3,
  resolve(input, flow) {
    return flow === 'F5' && /^[a-z0-9][a-z0-9-]{0,150}$/.test(input) ? new URL(`/show/${input}`, PLEX) : undefined
  },
  async readFixed(url, fetcher) {
    const read = async (target: URL) => {
      const response = await fetcher(target, { headers: { accept: 'text/html' } })
      if (!response.ok) throw new Error(`Plex programme page returned HTTP ${response.status}`)
      const document = parse(await response.text())
      if (plexCanonical(document) !== target.href) throw new Error('Plex programme identity does not match')
      return document
    }
    const document = await read(url)
    const seasons = [...plexNumberedLinks(document, 'seasons', PLEX_SEASON, url.pathname)].sort(([left], [right]) => right - left).slice(0, 2)
    const items: ParsedFeedItem[] = []
    for (const [, season] of seasons) {
      const episodes = [...plexNumberedLinks(await read(new URL(season.path, PLEX)), 'episodes', PLEX_EPISODE, season.path)]
        .sort(([left], [right]) => right - left)
      for (const [, episode] of episodes) {
        items.push({ id: episode.path, title: episode.title, url: `${PLEX}${episode.path}` })
        if (items.length === ITEM_LIMIT) return items
      }
    }
    return items
  },
}

/** Public Plex movie and TV title search, excluding people, services and other catalog entities. */
export const plexSearch: NativeFeedSearchRoute = {
  sourceName: 'Plex Discover', flow: 'F5', accept: 'text/html',
  resolve(query) {
    const url = new URL('/search', PLEX)
    url.searchParams.set('query', query)
    return url
  },
  parse(body, requestedQuery) {
    const document = parse(body)
    const canonical = [...elements(document, 'link')].find(link => attr(link, 'rel') === 'canonical')
    if (!canonical || attr(canonical, 'href') !== `${PLEX}/search`) throw new Error('Invalid Plex search page')
    const input = [...elements(document, 'input')].find(node => attr(node, 'type') === 'search' && attr(node, 'name') === 'query')
    const query = input && text(attr(input, 'value'))
    if (!query || (requestedQuery !== undefined && query !== requestedQuery.trim())) throw new Error('Missing or mismatched Plex search query')
    // The server streams the result main separately from the search form.
    const mains = [...elements(document, 'main')]
    const cards = mains.flatMap(node => [...elements(node, 'li')].filter(row => attr(row, 'data-testid') === 'searchResult'))
    if (!cards.length && !mains.some(main => [...elements(main, 'span')]
      .some(node => directText(node).trim() === `No results found for "${query}"`))) {
      throw new Error('Missing Plex search results')
    }
    const items = new Map<string, ParsedFeedItem>()
    for (const card of cards) {
      const link = card.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'a')
      if (!link || !defaultTreeAdapter.isElementNode(link)) continue
      const id = plexPath(attr(link, 'href'))
      const title = text(attr(link, 'aria-label'))
      if (!id || !title || items.has(id)) continue
      items.set(id, { id, title, url: `${PLEX}${id}` })
      if (items.size === ITEM_LIMIT) break
    }
    return [...items.values()]
  },
}

/** Full public synopsis for the retained Plex movie or show. */
export const plexDetail: NativeFeedDetailRoute = {
  sourceName: 'Plex Discover', accept: 'text/html',
  resolve(item) {
    const episode = plexEpisode(item.url)
    if (episode) return item.id === episode ? new URL(episode, PLEX) : undefined
    const path = plexPath(item.url)
    const id = PLEX_ID.exec(item.id)
    return path && (item.id === path || (id && (!id[1] || id[1] === PLEX_PATH.exec(path)?.[1]))) ? new URL(path, PLEX) : undefined
  },
  parse(body, item) {
    const episode = plexEpisode(item.url)
    const expected = episode ?? plexPath(item.url)
    const path = expected && PLEX_PATH.exec(expected)
    if ((!episode && !path) || (episode && episode !== item.id)) return undefined
    const document = parse(body)
    if (plexCanonical(document) !== `${PLEX}${expected}`) return undefined
    if (path && item.id !== expected) {
      const id = PLEX_ID.exec(item.id)
      if (!id || (id[1] && id[1] !== path[1])) return undefined
      // The page's watchlist control identifies the same title by both slug and rating key.
      const identity = `\\"key\\":\\"/library/metadata/${id[2]}\\",\\"ratingKey\\":\\"${id[2]}\\",\\"slug\\":\\"${path[2]}\\"`
      if (![...elements(document, 'script')].some(node => directText(node).includes(identity))) return undefined
    }
    const schema = episode ? 'TVEpisode' : path?.[1] === 'movie' ? 'Movie' : 'TVSeries'
    for (const script of elements(document, 'script')) {
      if (attr(script, 'type') !== 'application/ld+json') continue
      const payload = record(JSON.parse(directText(script)))
      const graph = payload?.['@graph']
      if (payload?.['@context'] !== 'https://schema.org' || !Array.isArray(graph)) continue
      const titles = graph.map(record).filter(node => node?.['@type'] === schema)
      if (titles.length !== 1) continue
      const synopsis = text(titles[0]?.description)
      if (synopsis) return { text: synopsis, format: 'text' }
    }
    return undefined
  },
}

function plurkId(value: string): number | undefined {
  if (!/^[1-9]\d{0,15}$/.test(value)) return undefined
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : undefined
}

function plurkContent(post: Record<string, unknown> | undefined): string | undefined {
  return post?.plurk_type === 0 && post.limited_to === null ? text(post.content_raw) : undefined
}

function plurkRows(rows: readonly unknown[], owner?: number): readonly ParsedFeedItem[] {
  const items = new Map<number, ParsedFeedItem>()
  for (const value of rows) {
    const post = record(value)
    if (owner !== undefined && (post?.owner_id !== owner || post.user_id !== owner || post.replurker_id != null)) continue
    const id = typeof post?.plurk_id === 'number' ? plurkId(String(post.plurk_id)) : undefined
    const content = plurkContent(post)
    const title = content?.split(/\r?\n/, 1)[0]?.slice(0, 512)
    if (!id || !content || !title || items.has(id)) continue
    const timestamp = typeof post?.posted === 'string' ? Date.parse(post.posted) : Number.NaN
    const publishedAt = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
    items.set(id, { id: String(id), title, url: `${PLURK}/p/${id.toString(36)}`,
      content: { text: content, format: 'text' }, ...(publishedAt && { publishedAt }) })
    if (items.size === ITEM_LIMIT) break
  }
  return [...items.values()]
}

function plurkEmbeddedJson(value: string): unknown {
  // Plurk embeds Date constructors for these JSON fields.
  return JSON.parse(value.replace(/("(?:date_of_birth|last_edited|posted)":\s*)new Date\(("[^"\r\n]*")\)/g, '$1$2'))
}

/** Public original posts from the selected Plurk profile's first timeline page. */
export const plurkAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: PLURK,
  resolve(input, flow) {
    const author = input.toLowerCase()
    return flow === 'F5' && PLURK_USER.test(author) ? new URL(`/${author}`, PLURK) : undefined
  },
  async readFixed(url, fetcher) {
    const author = url.pathname.slice(1)
    if (!PLURK_USER.test(author)) throw new Error('Invalid Plurk profile')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Plurk profile returned HTTP ${response.status}`)
    const document = parse(await response.text())
    let profileJson: string | undefined
    let postsJson: string | undefined
    for (const script of elements(document, 'script')) {
      const scriptText = directText(script)
      profileJson ??= /^var GLOBAL\s*=\s*(\{[^\r\n]+\});?\s*$/m.exec(scriptText)?.[1]
      postsJson ??= /^PUBLIC_PLURKS\s*=\s*(\[[^\r\n]*\]);\s*$/m.exec(scriptText)?.[1]
      if (profileJson && postsJson) break
    }
    if (profileJson && postsJson) {
      const profile = record(plurkEmbeddedJson(profileJson))
      const pageUser = record(profile?.page_user)
      const owner = typeof pageUser?.id === 'number' ? plurkId(String(pageUser.id)) : undefined
      const posts = plurkEmbeddedJson(postsJson)
      if (owner && profile?.session_user === null && text(pageUser?.nick_name)?.toLowerCase() === author && Array.isArray(posts)) {
        return plurkRows(posts, owner)
      }
    }
    throw new Error('Plurk profile or public timeline could not be verified')
  },
}

/** Public keyword results from the same endpoint used by Plurk's web search. */
export const plurkSearch: NativeFeedSearchRoute = {
  sourceName: 'Plurk', flow: 'F3', accept: 'application/json',
  resolve(query) {
    const url = new URL('/Search/search2', PLURK)
    url.search = new URLSearchParams({ query, start_date: '', end_date: '' }).toString()
    return url
  },
  parse(body) {
    const payload = record(JSON.parse(body))
    if (!Array.isArray(payload?.plurks)) throw new Error('Invalid Plurk search results')
    return plurkRows(payload.plurks)
  },
}

/** Original Plurk post body from the retained public permalink; replies are excluded. */
export const plurkDetail: NativeFeedDetailRoute = {
  sourceName: 'Plurk', accept: 'text/html',
  resolve(item) {
    const id = plurkId(item.id)
    if (!id) return undefined
    const url = new URL(`/p/${id.toString(36)}`, PLURK)
    return !item.url || item.url === url.href ? url : undefined
  },
  parse(body, item) {
    const id = plurkId(item.id)
    if (!id) return undefined
    const document = parse(body)
    const canonical = [...elements(document, 'meta')].find(node => attr(node, 'property') === 'og:url')
    if (!canonical || attr(canonical, 'content') !== `${PLURK}/p/${id.toString(36)}`) return undefined
    for (const script of elements(document, 'script')) {
      const assignment = /^\s*plurk\s*=\s*(\{[^\r\n]+\});\s*$/.exec(directText(script))
      if (!assignment?.[1]) continue
      const post = record(plurkEmbeddedJson(assignment[1]))
      const content = post?.plurk_id === id && plurkContent(post)
      if (content) return { text: content, format: 'text' }
    }
    return undefined
  },
}

function lemonArticle(item: { id: string; url?: string }): URL | undefined {
  if (!item.url) return undefined
  const url = URL.parse(item.url)
  const id = url && LEMON8_PATH.exec(url.pathname)?.[2]
  if (url?.origin !== LEMON8 || url.username || url.password || id !== item.id) return undefined
  const article = new URL(url.pathname, LEMON8)
  article.searchParams.set('region', 'us')
  return article
}

/** Original Lemon8 article body, excluding related posts, replies and extracted image text. */
export const lemonDetail: NativeFeedDetailRoute = {
  sourceName: 'Lemon8', accept: 'text/html',
  resolve: lemonArticle,
  parse(body, item) {
    const url = lemonArticle(item)
    if (!url) return undefined
    const document = parse(body)
    const script = [...elements(document, 'script')].find(node => attr(node, 'data-ttark') === '__remixContext'
      && attr(node, 'type') === 'application/json')
    if (!script) return undefined
    const encoded = directText(script).trim()
    const payload = record(JSON.parse(encoded.startsWith('%7B') ? decodeURIComponent(encoded) : encoded))
    const loader = record(record(payload?.state)?.loaderData)
    const route = record(loader?.['routes/$user_link_name_.$article_id'])
    const article = record(route?.[`$ArticleDetail+${item.id}`])
    const identity = record(route?.['$SEOCurrentTraffic'])
    const author = record(article?.author)?.linkName
    const content = text(article?.content)
    return article?.groupId === item.id && identity?.canonicalUrl === url.pathname && article.seoBan === 0
      && author === LEMON8_PATH.exec(url.pathname)?.[1] && content ? { text: content, format: 'html' } : undefined
  },
}

type ThreadsQuery = 'ProfileThreadsTabDirect' | 'SearchResults' | 'PostPageTarget'

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function* relayData(document: Node, prefix: string): Iterable<Record<string, unknown>> {
  for (const script of elements(document, 'script')) {
    if (attr(script, 'type') !== 'application/json' || attr(script, 'data-sjs') === undefined) continue
    const source = directText(script)
    if (!source.includes(prefix)) continue
    const payload = record(JSON.parse(source))
    for (const raw of array(payload?.require)) {
      const scheduled = array(raw)
      if (scheduled[0] !== 'ScheduledServerJS' || scheduled[1] !== 'handle') continue
      for (const arg of array(scheduled[3])) {
        const bbox = record(record(arg)?.__bbox)
        for (const entry of array(bbox?.require)) {
          const relay = array(entry)
          const [key, wrapper] = array(relay[3])
          if (typeof relay[0] !== 'string' || !/^RelayPrefetchedStreamCache(?:@[a-f0-9]{32})?$/.test(relay[0])
            || relay[1] !== 'next' || typeof key !== 'string' || !key.startsWith(prefix)) continue
          const data = record(record(record(record(wrapper)?.__bbox)?.result)?.data)
          if (data) yield data
        }
      }
    }
  }
}

function threadsData(document: Node, operation: ThreadsQuery): Record<string, unknown> | undefined {
  for (const data of relayData(document, `adp_Barcelona${operation}QueryRelayPreloader_`)) return data
  return undefined
}

function threadsPost(value: unknown): ParsedFeedItem | undefined {
  const post = record(value)
  const code = text(post?.code)
  const user = record(post?.user)
  const handle = text(user?.username)
  const info = record(post?.text_post_app_info)
  if (!code || !THREADS_CODE.test(code) || !handle || !THREADS_USER.test(handle) || user?.is_private === true
    || !info || info.is_post_unavailable === true) return undefined
  const content = text(record(post?.caption)?.text)
  const taken = post?.taken_at
  const publishedAt = typeof taken === 'number' && Number.isSafeInteger(taken) && taken > 0 && taken < 1e10
    ? new Date(taken * 1000).toISOString() : undefined
  return { id: code, title: content?.split(/\r?\n/, 1)[0]?.slice(0, 512) || `@${handle}`, url: `${THREADS}/@${handle.toLowerCase()}/post/${code}`,
    ...(content && { content: { text: content, format: 'text' } }), ...(publishedAt && { publishedAt }) }
}

function threadsRows(edges: unknown, author?: string): readonly ParsedFeedItem[] {
  if (!Array.isArray(edges)) throw new Error('Missing Threads post results')
  const items = new Map<string, ParsedFeedItem>()
  for (const edge of edges) {
    const node = record(record(edge)?.node)
    const thread = author === undefined ? record(node?.thread) : node
    const values = array(thread?.thread_items)
    // The first item is the search hit; subsequent items may be previews of replies.
    for (const value of author === undefined ? values.slice(0, 1) : values) {
      const post = record(record(value)?.post)
      if (author !== undefined && (text(record(post?.user)?.username)?.toLowerCase() !== author
        || record(post?.text_post_app_info)?.is_reply === true)) continue
      const item = threadsPost(post)
      if (!item || items.has(item.id)) continue
      items.set(item.id, item)
      if (items.size === ITEM_LIMIT) return [...items.values()]
    }
  }
  return [...items.values()]
}

/** Public author posts from the selected Threads profile's own Threads tab. */
export const threadsAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: THREADS,
  resolve(input, flow) {
    const author = input.toLowerCase()
    return flow === 'F5' && THREADS_USER.test(author) ? new URL(`/@${author}`, THREADS) : undefined
  },
  async readFixed(url, fetcher) {
    const author = url.pathname.slice(2)
    if (!url.pathname.startsWith('/@') || !THREADS_USER.test(author)) throw new Error('Invalid Threads profile')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Threads profile returned HTTP ${response.status}`)
    const document = parse(await response.text())
    const canonical = [...elements(document, 'link')].find(link => attr(link, 'rel') === 'canonical')
    if (!canonical || attr(canonical, 'href')?.toLowerCase() !== url.href.toLowerCase()) throw new Error('Threads profile identity does not match')
    return threadsRows(record(threadsData(document, 'ProfileThreadsTabDirect')?.mediaData)?.edges, author)
  },
}

/** Ranked post results from Threads' public keyword search page. */
export const threadsSearch: NativeFeedSearchRoute = {
  sourceName: 'Threads', flow: 'F5', accept: 'text/html',
  resolve(query) {
    const url = new URL('/search', THREADS)
    url.search = new URLSearchParams({ q: query, serp_type: 'default' }).toString()
    return url
  },
  parse: body => threadsRows(record(threadsData(parse(body), 'SearchResults')?.searchResults)?.edges),
}

/** Text of the retained Threads post; related posts and reply previews are excluded. */
export const threadsDetail: NativeFeedDetailRoute = {
  sourceName: 'Threads', accept: 'text/html',
  resolve(item) {
    const url = item.url && URL.parse(item.url)
    if (!url || url.origin !== THREADS || url.username || url.password
      || THREADS_POST_PATH.exec(url.pathname)?.[2] !== item.id) return undefined
    return new URL(url.pathname, THREADS)
  },
  parse(body, item) {
    const document = parse(body)
    const post = threadsPost(threadsData(document, 'PostPageTarget')?.media)
    return post?.id === item.id && post.url === item.url ? post.content : undefined
  },
}

function facebookVideoUrl(value: unknown, id: string, page?: string): URL | undefined {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.origin !== FACEBOOK || url.username || url.password) return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  const pageVideo = parts[0] && FACEBOOK_PAGE.test(parts[0]) && (page === undefined || parts[0].toLowerCase() === page)
    && parts[1] === 'videos' && parts.length >= 3 && parts.at(-1) === id
  const reel = parts.length === 2 && parts[0] === 'reel' && parts[1] === id
  if ((pageVideo || reel) && !url.pathname.startsWith('//')) return new URL(url.pathname, FACEBOOK)
  return url.pathname === '/watch/' && url.searchParams.get('v') === id ? new URL(`/watch/?v=${id}`, FACEBOOK) : undefined
}

/** Facebook Watch's provider-ordered public Popular videos section, without the separate Reels section.
 * @param body - Public Watch HTML containing native Relay section data.
 * @returns Identifiable Popular video cards in native section order.
 */
export function facebookPopularVideos(body: string): readonly ParsedFeedItem[] {
  const document = parse(body)
  for (const data of relayData(document, 'adp_CometVideoHomeLOEHomeRootQueryRelayPreloader_')) {
    const home = record(data.video_home_www_logged_out_home)
    const sections = array(record(home?.video_home_sections)?.edges)
    for (const edge of sections) {
      const node = record(record(edge)?.node)
      const renderer = record(node?.section_renderer)
      const section = record(renderer?.section)
      if (node?.section_type_name !== 'WWW_LOE_POPULAR_VIDEOS'
        || renderer?.__typename !== 'VideoHomeWWWLOEHomePaginatedGridSectionRenderer'
        || section?.section_type_name !== 'WWW_LOE_POPULAR_VIDEOS'
        || !text(record(record(section.section_header)?.message)?.text)) continue
      const cards = array(record(section.section_components)?.edges)
      const items = new Map<string, ParsedFeedItem>()
      for (const value of cards) {
        const card = record(record(value)?.node)
        const unit = record(card?.feed_unit)
        if (card?.__typename !== 'VideoHomeFeedUnitSectionComponent' || unit?.__typename !== 'Story') continue
        for (const attachment of array(unit.attachments)) {
          const video = record(record(attachment)?.media)
          const id = text(video?.id)
          if (video?.__typename !== 'Video' || !id || !FACEBOOK_ID.test(id) || items.has(id)) continue
          const target = facebookVideoUrl(video.canonical_uri_with_fallback, id)
          const content = text(record(video.savable_description)?.text)
          const title = (text(video.name) ?? content ?? text(record(video.owner)?.name))?.split(/\r?\n/, 1)[0]?.slice(0, 512)
          if (!target || !title) continue
          const timestamp = video.created_time
          const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp < 1e10
            ? new Date(timestamp * 1000).toISOString() : undefined
          items.set(id, { id, title, url: target.href, ...(content && { content: { text: content, format: 'text' } }), ...(publishedAt && { publishedAt }) })
          if (items.size === ITEM_LIMIT) return [...items.values()]
        }
      }
      if (items.size) return [...items.values()]
    }
  }
  throw new Error('Missing Facebook Watch Popular videos')
}

/** The selected public Facebook Reel's caption, excluding adjacent recommendations and replies. */
export const facebookWatchDetail: NativeFeedDetailRoute = {
  sourceName: 'Facebook Watch', accept: 'text/html',
  resolve(item) {
    if (!item.url || !FACEBOOK_ID.test(item.id)) return undefined
    const url = URL.parse(item.url)
    if (!url || url.origin !== FACEBOOK || url.username || url.password
      || !new RegExp(`^/reel/${item.id}/?$`).test(url.pathname)) return undefined
    return new URL(`/reel/${item.id}/`, FACEBOOK)
  },
  parse(body, item) {
    if (!FACEBOOK_ID.test(item.id)) return undefined
    for (const data of relayData(parse(body), 'adp_FBReelsRootWithEntrypointQueryRelayPreloader_')) {
      const root = record(data.video)
      const story = record(root?.creation_story)
      const short = record(story?.short_form_video_context)
      const video = record(short?.video)
      const canonical = facebookVideoUrl(short?.shareable_url, item.id)
      const content = text(record(story?.message)?.text)
      if (root?.id === item.id && video?.id === item.id && video.__typename === 'Video' && canonical && content) {
        return { text: content, format: 'text' }
      }
    }
    return undefined
  },
}

/** The selected Facebook Page's recent public Videos, including its video posts published as Reels. */
export const facebookPageVideos: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: FACEBOOK,
  resolve(input, flow) {
    return flow === 'F5' && FACEBOOK_PAGE.test(input) && input !== '..' ? new URL(`/${input}/videos/`, FACEBOOK) : undefined
  },
  async readFixed(url, fetcher) {
    const handle = /^\/([A-Za-z0-9.]{2,100})\/videos\/$/.exec(url.pathname)?.[1]?.toLowerCase()
    if (!handle) throw new Error('Invalid Facebook Page identity')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Facebook Page Videos returned HTTP ${response.status}`)
    const document = parse(await response.text())
    const link = [...elements(document, 'link')].find(node => attr(node, 'rel') === 'canonical')
    const canonical = link && URL.parse(attr(link, 'href') ?? '')
    const page = canonical?.origin === FACEBOOK && !canonical.username && !canonical.password
      ? /^\/([A-Za-z0-9.]{2,100})\/?$/.exec(canonical.pathname)?.[1]?.toLowerCase() : undefined
    if (!page || (!FACEBOOK_ID.test(handle) && page !== handle)) throw new Error('Facebook Page Videos identity does not match')
    const items = new Map<string, ParsedFeedItem>()
    let found = false
    for (const data of relayData(document, 'adp_CometProfilePlusVideosRootQueryRelayPreloader_')) {
      const pageId = text(data.id)
      const edges = record(data.latest_videos)?.edges
      if (!pageId || !FACEBOOK_ID.test(pageId) || !Array.isArray(edges) || (FACEBOOK_ID.test(handle) && pageId !== handle)) continue
      found = true
      for (const edge of edges) {
        const video = record(record(edge)?.node)
        const id = text(video?.id)
        const owner = record(video?.owner)
        if (!id || !FACEBOOK_ID.test(id) || items.has(id) || video?.is_split_ownership_video === true
          || (owner?.delegate_page_id !== pageId && (owner?.__typename !== 'Page' || owner.id !== pageId))) continue
        const target = facebookVideoUrl(video?.canonical_uri_with_fallback, id, page)
        const content = text(record(record(video?.creation_story)?.message)?.text)
        const title = (text(record(video?.savable_title)?.text) ?? content)?.split(/\r?\n/, 1)[0]?.slice(0, 512)
        if (!target || !title) continue
        const timestamp = video?.publish_time
        const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp < 1e10
          ? new Date(timestamp * 1000).toISOString() : undefined
        items.set(id, { id, title, url: target.href, ...(content && { content: { text: content, format: 'text' } }), ...(publishedAt && { publishedAt }) })
        if (items.size === ITEM_LIMIT) return [...items.values()]
      }
    }
    if (!found) throw new Error('Missing Facebook Page latest videos')
    return [...items.values()]
  },
}
