/** Public feeds for wave 2 group b04. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const XIMALAYA_ALBUMS = 'https://www.ximalaya.com/revision/category/v2/albums?category=youshengshu&pageNum=1&pageSize=20'
const XIMALAYA_MOST_PLAYED = 'https://www.ximalaya.com/revision/category/v2/albums?category=youshengshu&sort=3&pageNum=1&pageSize=20'
const GAMERSKY_NEWS = 'https://db2.gamersky.com/LabelJsonpAjax.aspx?jsondata=%7B%22type%22%3A%22updatenodelabel%22%2C%22isCache%22%3Atrue%2C%22cacheTime%22%3A60%2C%22nodeId%22%3A%2211007%22%2C%22page%22%3A1%2C%22pageSize%22%3A20%7D'
const GAMERSKY_CLUB = 'https://club.gamersky.com'
const GAMERSKY_PC_FORUM = 116
const NETEASE_RECOMMENDED = 'https://music.163.com/api/personalized/playlist?limit=20'
const NETEASE_CHINESE = 'https://music.163.com/api/playlist/list?cat=%E5%8D%8E%E8%AF%AD&order=hot&limit=20'
const NETEASE_HOT_SONGS = 'https://music.163.com/api/playlist/detail?id=3778678'
const NETEASE_NEW_ALBUMS = 'https://music.163.com/api/album/new?area=ALL&limit=20&offset=0'
const AUR_ORIGIN = 'https://aur.archlinux.org'
const AUR_NEWEST = `${AUR_ORIGIN}/rss/`
const FDROID_DATA = 'https://gitlab.com/fdroid/fdroiddata/-/commits/master.atom'
const ECONOMIST_LEADERS = 'https://www.economist.com/leaders/rss.xml'

const ALBUM_ID = /^[1-9][0-9]{0,12}$/
const AUR_NAME = /^[a-z0-9][a-z0-9+_.-]{0,63}$/
const AUR_VERSION = /^(?:\d+:)?[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/
const FDROID_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/
const NICO_TAG = /^[\p{L}\p{N}][\p{L}\p{N} ._+\-・]{0,40}$/u
const NICO_VIDEO = /^[a-z]{2}[0-9]{1,12}$/
const FLARUM_USER = /^\/u\/([A-Za-z0-9_-]{1,30})$/
const FLARUM_TAG = /^\/t\/([a-z0-9]+(?:-[a-z0-9]+){0,8})$/
const FLARUM_SLUG = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/
const GAMERSKY_ARTICLE = /^https:\/\/www\.gamersky\.com\/[a-z]+\/\d{6}\/(\d{1,12})\.shtml$/
const GAMERSKY_COMMUNITY = /^\/(forum|topic)\/([1-9]\d{0,8})\/?$/

interface GamerskyCommunity {
  readonly kind: 'forum' | 'topic'
  readonly id: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function json(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && ALBUM_ID.test(value)) return value
  return undefined
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function unixSeconds(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000 || value > 10_000_000_000) return undefined
  return new Date(value * 1000).toISOString()
}

function decodeText(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

function route(sourceName: string, flow: FeedFlow, url: string, parse?: FeedRoute['parse']): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, ...(parse && { parse }) }
}

/** 有声书 album lists. Rows without a numeric album id or title are dropped. */
function parseXimalayaAlbums(body: string): readonly ParsedFeedItem[] {
  const data = record(record(json(body, 'Invalid Ximalaya albums'))?.data)
  const albums = data?.albums
  if (!data || !Array.isArray(albums)) throw new Error('Invalid Ximalaya albums')
  return albums.flatMap((value): ParsedFeedItem[] => {
    const album = record(value)
    const id = positiveId(album?.albumId)
    const title = text(album?.albumTitle)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.ximalaya.com/album/${id}` }]
  })
}

/** Episodes of one album. Rows without a track id or title are dropped. */
function parseXimalayaTracks(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Ximalaya tracks'))
  const list = record(payload?.data)?.list
  if (!payload || payload.ret !== 0 || !Array.isArray(list)) throw new Error('Invalid Ximalaya tracks')
  return list.flatMap((value): ParsedFeedItem[] => {
    const track = record(value)
    const id = positiveId(track?.trackId)
    const title = text(track?.title)
    if (!id || !title) return []
    const publishedAt = millis(track?.createdAt)
    return [{ id, title, url: `https://www.ximalaya.com/sound/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseNeteasePlaylists(body: string, key: 'result' | 'playlists'): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Netease playlists'))
  const list = payload?.[key]
  if (!payload || (key === 'result' && payload.code !== 200) || !Array.isArray(list)) throw new Error('Invalid Netease playlists')
  return list.flatMap((value): ParsedFeedItem[] => {
    const playlist = record(value)
    const id = positiveId(playlist?.id)
    const title = text(playlist?.name)
    if (!id || !title) return []
    const publishedAt = millis(playlist?.updateTime) ?? millis(playlist?.trackNumberUpdateTime)
    return [{ id, title, url: `https://music.163.com/playlist?id=${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Tracks on the public hot-song chart. Rows without a song id or title are dropped. */
function parseNeteaseChart(body: string): readonly ParsedFeedItem[] {
  const tracks = record(record(json(body, 'Invalid Netease chart'))?.result)?.tracks
  if (!Array.isArray(tracks)) throw new Error('Invalid Netease chart')
  return tracks.flatMap((value): ParsedFeedItem[] => {
    const song = record(value)
    const id = positiveId(song?.id)
    const title = text(song?.name)
    if (!id || !title) return []
    const publishedAt = millis(song?.publishTime)
    return [{ id, title, url: `https://music.163.com/song?id=${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Newly released albums. Rows without an album id or title are dropped. */
function parseNeteaseAlbums(body: string): readonly ParsedFeedItem[] {
  const albums = record(json(body, 'Invalid Netease albums'))?.albums
  if (!Array.isArray(albums)) throw new Error('Invalid Netease albums')
  return albums.flatMap((value): ParsedFeedItem[] => {
    const album = record(value)
    const id = positiveId(album?.id)
    const title = text(album?.name)
    if (!id || !title) return []
    const publishedAt = millis(album?.publishTime)
    return [{ id, title, url: `https://music.163.com/album?id=${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** JSONP article lists. Rows whose link is not a Gamersky article are dropped. */
function parseGamersky(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('Invalid Gamersky articles')
  const payload = record(json(body.slice(start, end + 1), 'Invalid Gamersky articles'))
  const html = payload?.body
  if (!payload || payload.status !== 'ok' || typeof html !== 'string') throw new Error('Invalid Gamersky articles')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of html.matchAll(/<a class="tt" href="(https:\/\/www\.gamersky\.com\/[^"]+)"[^>]*title="([^"]*)"/g)) {
    const href = match[1]
    const id = href ? GAMERSKY_ARTICLE.exec(href)?.[1] : undefined
    const title = match[2] ? decodeText(match[2]) : ''
    if (!href || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: href })
  }
  return items
}

function gamerskyCommunityUrl(community: GamerskyCommunity): URL {
  const url = new URL('/club/api/getclubcontent', GAMERSKY_CLUB)
  url.searchParams.set('jsondata', JSON.stringify({
    topicId: community.kind === 'topic' ? community.id : 0,
    contentType: 0, sort: 1, pageIndex: 1,
    clubId: community.kind === 'forum' ? community.id : 0,
    excludeIds: '', picCount: 3,
  }))
  return url
}

function gamerskyCommunityInput(input: string): GamerskyCommunity | undefined {
  const candidate = /^[1-9]\d{0,8}$/.test(input) ? new URL(`/forum/${input}`, GAMERSKY_CLUB) : URL.parse(input)
  if (!candidate || candidate.origin !== GAMERSKY_CLUB || candidate.username || candidate.password || candidate.search
    || candidate.hash) return undefined
  const match = GAMERSKY_COMMUNITY.exec(candidate.pathname)
  const kind = match?.[1]
  if ((kind !== 'forum' && kind !== 'topic') || !match?.[2]) return undefined
  return { kind, id: Number(match[2]) }
}

function parseGamerskyCommunity(body: string, community: GamerskyCommunity): readonly ParsedFeedItem[] {
  const message = 'Invalid Gamersky community posts'
  const document = body.trim().replace(/^\(([\s\S]+)\);?$/, '$1')
  const payload = record(json(document, message))
  if (payload?.status !== 'ok' || typeof payload.body !== 'string') throw new Error(message)
  const data = record(json(payload.body, message))
  const rows = data?.clubContextInfos
  if (!Array.isArray(rows) || typeof data?.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0) throw new Error(message)
  if (rows.length === 0 && data.total > 0) throw new Error(message)
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const id = positiveId(row?.clubContextId)
    const clubId = row?.clubId
    if (!row || !id || typeof clubId !== 'number' || !Number.isSafeInteger(clubId) || clubId < 0 || items.has(id)) continue
    const matchingTopic = row.topicId === community.id
      || (Array.isArray(row.topics) && row.topics.some(value => record(value)?.topicId === community.id))
    if (community.kind === 'forum' ? clubId !== community.id : !matchingTopic) continue
    const summary = text(row.content)
    const title = text(row.title) ?? summary?.slice(0, 100)
    if (!title) continue
    const stamp = text(row.createTime)?.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/)
    const time = stamp ? Date.parse(`${stamp[1]}T${stamp[2]}:00+08:00`) : NaN
    const publishedAt = Number.isFinite(time) ? new Date(time).toISOString() : undefined
    const url = positiveId(row.gameId) ? `https://ku.gamersky.com/review/activity/${id}`
      : `${GAMERSKY_CLUB}/activity/${id}?club=${clubId}`
    items.set(id, { id, title, url, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  if (rows.length > 0 && items.size === 0) throw new Error(message)
  return [...items.values()]
}

const gamerskyDefaultCommunity: GamerskyCommunity = { kind: 'forum', id: GAMERSKY_PC_FORUM }

/** Snapshot search hits. Rows without a video id or title are dropped. */
function parseNicoSnapshot(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Niconico videos'))
  const meta = record(payload?.meta)
  const videos = payload?.data
  if (!payload || meta?.status !== 200 || !Array.isArray(videos)) throw new Error('Invalid Niconico videos')
  return videos.flatMap((value): ParsedFeedItem[] => {
    const video = record(value)
    const id = text(video?.contentId)
    const title = text(video?.title)
    if (!id || !NICO_VIDEO.test(id) || !title) return []
    const publishedAt = text(video?.startTime)
    return [{ id, title, url: `https://www.nicovideo.jp/watch/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function aurRows(body: string, type: 'search' | 'multiinfo'): readonly unknown[] {
  const payload = record(json(body, 'Invalid AUR package'))
  if (payload?.version !== 5 || payload.type !== type || !Array.isArray(payload.results)) throw new Error('Invalid AUR package')
  return payload.results
}

/** Current metadata for a selected AUR package. */
function parseAurInfo(body: string): readonly ParsedFeedItem[] {
  return aurItems(aurRows(body, 'multiinfo'))
}

function aurItems(results: readonly unknown[]): readonly ParsedFeedItem[] {
  return results.flatMap((value): ParsedFeedItem[] => {
    const pkg = record(value)
    const name = text(pkg?.Name)
    const version = text(pkg?.Version)
    if (!name || !AUR_NAME.test(name) || !version || !AUR_VERSION.test(version)) return []
    const publishedAt = unixSeconds(pkg?.LastModified)
    const summary = text(pkg?.Description)
    return [{
      id: `${name}:${version}`,
      title: `${name} ${version}`,
      url: `https://aur.archlinux.org/packages/${name}`,
      ...(publishedAt && { publishedAt }),
      ...(summary && { summary }),
    }]
  })
}

/** Search public AUR package names and descriptions through RPC v5. */
export const aurNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'AUR', flow: 'F2', accept: 'application/json',
  resolve(query) {
    if (query.length < 2) throw new Error('AUR searches require at least two characters')
    const url = new URL('/rpc', AUR_ORIGIN)
    url.search = new URLSearchParams({ v: '5', type: 'search', by: 'name-desc', arg: query }).toString()
    return url
  },
  parse: body => aurItems(aurRows(body, 'search').slice(0, 20)),
}

function aurName(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = item.url && URL.parse(item.url)
  const name = url && /^\/packages\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  if (!url || (url.origin !== AUR_ORIGIN && url.origin !== 'http://aur.archlinux.org') || url.username || url.password || url.search || url.hash
    || !name || !AUR_NAME.test(name)) return undefined
  // AUR's RSS uses HTTP links and names followed by an epoch for its item IDs.
  if (item.id.startsWith(`${name}:`) && AUR_VERSION.test(item.id.slice(name.length + 1))) return name
  if (item.id.startsWith(`${name}-`) && /^\d{10}$/.test(item.id.slice(name.length + 1))) return name
}

/** Look up the current public AUR metadata for the package named by a retained item. */
export const aurNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'AUR', coverage: 'summary', accept: 'application/json',
  resolve(item) {
    const name = aurName(item)
    if (!name) return undefined
    const url = new URL('/rpc/v5/info', AUR_ORIGIN)
    url.searchParams.set('arg[]', name)
    return url
  },
  parse(body, item) {
    const name = aurName(item)
    const rows = aurRows(body, 'multiinfo')
    const row = rows.length === 1 && record(rows[0])
    if (!name || !row || row.Name !== name || typeof row.Version !== 'string' || !AUR_VERSION.test(row.Version)) return undefined
    const labels: readonly (readonly [string, unknown])[] = [['License', row.License], ['Dependencies', row.Depends], ['Optional dependencies', row.OptDepends]]
    const fields = [
      `Current package: ${name} ${row.Version}`, text(row.Description), text(row.URL),
      ...labels.flatMap(([label, values]) => Array.isArray(values) && values.length > 0
        ? [`${label}: ${values.filter(value => typeof value === 'string').join(', ')}`] : []),
    ]
    return { text: fields.filter(Boolean).join('\n\n'), format: 'text' }
  },
}

/** Published versions of one F-Droid application. Rows without a version are dropped. */
function parseFdroidVersions(body: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid F-Droid versions'))
  const packages = payload?.packages
  const name = text(payload?.packageName)
  if (!payload || !name || name.length > 120 || !FDROID_NAME.test(name) || name.includes('..') || !Array.isArray(packages)) {
    throw new Error('Invalid F-Droid versions')
  }
  return packages.flatMap((value): ParsedFeedItem[] => {
    const version = record(value)
    const versionName = text(version?.versionName)
    const versionCode = positiveId(version?.versionCode)
    if (!versionName || !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,40}$/.test(versionName) || !versionCode) return []
    return [{ id: versionCode, title: `${name} ${versionName}`, url: `https://f-droid.org/packages/${name}` }]
  })
}

function httpsSite(input: string): URL | undefined {
  const site = URL.parse(input)
  if (!site || site.protocol !== 'https:' || site.username || site.password || site.port || site.search || site.hash) return undefined
  return site
}

function flarumPath(input: string): { origin: string; path: string } | undefined {
  const site = httpsSite(input)
  if (!site) return undefined
  const path = site.pathname.replace(/\/+$/, '') || '/'
  return { origin: site.origin, path }
}

function flarumDiscussions(origin: string, flow: FeedFlow, path: string): URL | undefined {
  const url = new URL('/api/discussions', origin)
  url.searchParams.set('page[limit]', '20')
  const tag = FLARUM_TAG.exec(path)
  if (path === '/' && flow === 'F3') return url
  if (path === '/' && flow === 'F4') {
    url.searchParams.set('sort', '-commentCount')
    return url
  }
  if (flow === 'F3' && tag?.[1]) {
    url.searchParams.set('filter[tag]', tag[1])
    return url
  }
  const user = FLARUM_USER.exec(path)
  if (flow === 'F5' && user?.[1]) {
    url.searchParams.set('filter[author]', user[1])
    return url
  }
  return undefined
}

function flarumResolve(input: string, flow: FeedFlow): URL | undefined {
  const site = flarumPath(input)
  if (!site || (flow !== 'F3' && flow !== 'F4' && flow !== 'F5')) return undefined
  if (site.path === '/' && flow === 'F5') {
    const posts = new URL('/api/posts', site.origin)
    posts.searchParams.set('page[limit]', '20')
    return posts
  }
  return flarumDiscussions(site.origin, flow, site.path)
}

function flarumSlug(value: unknown): string | undefined {
  const slug = text(value)
  if (!slug || slug.length > 120 || !FLARUM_SLUG.test(slug)) return undefined
  return slug
}

function parseFlarumDiscussions(body: string, origin: string): readonly ParsedFeedItem[] {
  const data = record(json(body, 'Invalid Flarum discussions'))?.data
  if (!Array.isArray(data)) throw new Error('Invalid Flarum discussions')
  return data.flatMap((value): ParsedFeedItem[] => {
    const discussion = record(value)
    const attributes = record(discussion?.attributes)
    const id = text(discussion?.id)
    const title = text(attributes?.title)
    const slug = flarumSlug(attributes?.slug)
    if (!id || !ALBUM_ID.test(id) || !title || !slug) return []
    const publishedAt = text(attributes?.lastPostedAt) ?? text(attributes?.createdAt)
    return [{ id, title, url: `${origin}/d/${slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseFlarumPosts(body: string, origin: string): readonly ParsedFeedItem[] {
  const payload = record(json(body, 'Invalid Flarum posts'))
  const data = payload?.data
  if (!payload || !Array.isArray(data)) throw new Error('Invalid Flarum posts')
  const discussions = new Map<string, { title: string; slug: string }>()
  if (Array.isArray(payload.included)) {
    for (const value of payload.included) {
      const included = record(value)
      const attributes = record(included?.attributes)
      const id = text(included?.id)
      const title = text(attributes?.title)
      const slug = flarumSlug(attributes?.slug)
      if (included?.type === 'discussions' && id && title && slug) discussions.set(id, { title, slug })
    }
  }
  return data.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const attributes = record(post?.attributes)
    const id = text(post?.id)
    const number = positiveId(attributes?.number)
    const parentId = discussionId(post)
    const discussion = parentId ? discussions.get(parentId) : undefined
    if (!id || !ALBUM_ID.test(id) || !number || !discussion) return []
    const publishedAt = text(attributes?.createdAt)
    return [{ id, title: discussion.title, url: `${origin}/d/${discussion.slug}/${number}`, ...(publishedAt && { publishedAt }) }]
  })
}

function discussionId(post: Record<string, unknown> | undefined): string | undefined {
  return text(record(record(record(post?.relationships)?.discussion)?.data)?.id)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('喜马拉雅', 'F1', XIMALAYA_ALBUMS, parseXimalayaAlbums),
  route('喜马拉雅', 'F4', XIMALAYA_MOST_PLAYED, parseXimalayaAlbums),
  route('网易云音乐', 'F1', NETEASE_RECOMMENDED, body => parseNeteasePlaylists(body, 'result')),
  route('网易云音乐', 'F3', NETEASE_CHINESE, body => parseNeteasePlaylists(body, 'playlists')),
  route('网易云音乐', 'F4', NETEASE_HOT_SONGS, parseNeteaseChart),
  route('网易云音乐', 'F5', NETEASE_NEW_ALBUMS, parseNeteaseAlbums),
  route('游民星空', 'F3', gamerskyCommunityUrl(gamerskyDefaultCommunity).href, body => parseGamerskyCommunity(body, gamerskyDefaultCommunity)),
  route('游民星空', 'F5', GAMERSKY_NEWS, parseGamersky),
  route('AUR', 'F5', AUR_NEWEST),
  route('F-Droid', 'F5', FDROID_DATA),
  route('The Economist', 'F4', ECONOMIST_LEADERS),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['游民星空', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: GAMERSKY_CLUB,
    resolve(input, flow) {
      const community = flow === 'F3' && gamerskyCommunityInput(input)
      return community ? gamerskyCommunityUrl(community) : undefined
    },
    async readFixed(url, fetcher) {
      const payload = record(json(url.searchParams.get('jsondata') ?? '', 'Invalid Gamersky community'))
      const kind = payload?.clubId === 0 ? 'topic' : 'forum'
      const id = payload?.[kind === 'forum' ? 'clubId' : 'topicId']
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid Gamersky community')
      const community = { kind, id } as const
      if (url.href !== gamerskyCommunityUrl(community).href) throw new Error('Invalid Gamersky community')
      const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Gamersky returned HTTP ${response.status}`)
      return parseGamerskyCommunity(await response.text(), community)
    },
  }],
  ['喜马拉雅', {
    input: 'channel', flows: ['F5'], format: 'json', fixedOrigin: 'https://mobile.ximalaya.com', parse: parseXimalayaTracks,
    resolve(input, flow) {
      if (flow !== 'F5' || !ALBUM_ID.test(input)) return undefined
      const url = new URL('/mobile/v1/album/track', 'https://mobile.ximalaya.com')
      url.searchParams.set('albumId', input)
      url.searchParams.set('pageId', '1')
      url.searchParams.set('pageSize', '20')
      return url
    },
  }],
  ['Flarum论坛通用', {
    input: 'site', flows: ['F3', 'F4', 'F5'], format: 'json',
    resolve: flarumResolve,
    async read(url, get) {
      const body = await get(url)
      return url.pathname === '/api/posts' ? parseFlarumPosts(body, url.origin) : parseFlarumDiscussions(body, url.origin)
    },
  }],
  ['Niconico', {
    input: 'query', flows: ['F3'], format: 'json', fixedOrigin: 'https://snapshot.search.nicovideo.jp', parse: parseNicoSnapshot,
    resolve(input, flow) {
      if (flow !== 'F3' || !NICO_TAG.test(input)) return undefined
      const url = new URL('/api/v2/snapshot/video/contents/search', 'https://snapshot.search.nicovideo.jp')
      url.searchParams.set('q', input)
      url.searchParams.set('targets', 'tagsExact')
      url.searchParams.set('fields', 'contentId,title,startTime')
      url.searchParams.set('_sort', '-startTime')
      url.searchParams.set('_limit', '20')
      url.searchParams.set('_context', 'cantilune')
      return url
    },
  }],
  ['AUR', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://aur.archlinux.org', parse: parseAurInfo,
    resolve(input, flow) {
      if (flow !== 'F2' || !AUR_NAME.test(input)) return undefined
      return new URL(`https://aur.archlinux.org/rpc/v5/info?arg[]=${input}`)
    },
  }],
  ['F-Droid', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://f-droid.org', parse: parseFdroidVersions,
    resolve(input, flow) {
      if (flow !== 'F2' || input.length > 120 || !FDROID_NAME.test(input) || input.includes('..')) return undefined
      return new URL(`https://f-droid.org/api/v1/packages/${input}`)
    },
  }],
])
