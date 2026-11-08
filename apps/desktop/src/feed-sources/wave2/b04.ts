/** Desktop session feeds for wave 2 group b04. */
import { defineFeedSource, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { instructablesFollowing } from './b04-instructables.ts'

const feedFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const NICO_HEADERS = { 'X-Frontend-Id': '6', 'X-Frontend-Version': '0' }
const NICO_RANKING = 'https://nvapi.nicovideo.jp/v1/ranking/genre/all?term=24h'
const INSTRUCTABLES_HOME = 'https://www.instructables.com/'
const INSTRUCTABLES_SEARCH = 'https://www.instructables.com/api_proxy/search/collections/projects/documents/search'
const XIMALAYA_SUBSCRIPTIONS = 'https://mobile.ximalaya.com/subscribe/v1/subscribe/albums?pageId=1&pageSize=20'
const NETEASE_FOLLOWS = 'https://music.163.com/api/artist/sublist?limit=20&offset=0'
const NETEASE_LIKES = 'https://music.163.com/api/song/like/get'
const AUR_VOTES = 'https://aur.archlinux.org/packages?O=0&SeB=nd&SB=v&SO=d&PP=20'
const GAMERSKY_NEWS = 'https://www.gamersky.com/news/'
const ARTICLE = /https:\/\/www\.gamersky\.com\/[a-z]+\/\d{6}\/(\d{1,12})\.shtml/
const PACKAGE_NAME = /^[a-z0-9][a-z0-9+_.-]{0,63}$/
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/
const PROJECT_ID = /^[A-Za-z0-9]{8,32}$/
const PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,160}$/
const SEARCH_KEY = /^[A-Za-z0-9+/=_-]{20,300}$/
const USER_ID = /^[1-9][0-9]{0,15}$/
const VIDEO_ID = /^[a-z]{2}[0-9]{1,12}$/

interface FeedRow {
  id: string
  title: string
  url?: string
  publishedAt?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) return value
  return undefined
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function json(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

async function httpText(fetch: typeof globalThis.fetch, url: string, message: string, init?: RequestInit): Promise<string> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return response.text()
}

function gamerskyHot(html: string): FeedRow[] {
  const start = html.indexOf('热门话题')
  if (start < 0) throw new Error('Invalid Gamersky hot topics')
  const next = html.indexOf('class="MidRtit', start + '热门话题'.length)
  const section = html.slice(start, next > start ? next : start + 20_000)
  const seen = new Set<string>()
  const rows: FeedRow[] = []
  for (const match of section.matchAll(/<a href="(https:\/\/www\.gamersky\.com\/[^"]+)" title="([^"]*)"/g)) {
    const href = match[1]
    const id = href ? ARTICLE.exec(href)?.[1] : undefined
    const title = text(match[2])
    if (!href || !id || !title || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, title, url: href })
  }
  return rows
}

function aurVotes(html: string): FeedRow[] {
  const body = html.slice(html.indexOf('<tbody'))
  if (!body.startsWith('<tbody')) throw new Error('Invalid AUR package ranking')
  return body.split('<tr>').flatMap((row): FeedRow[] => {
    const link = /<a href="\/packages\/([a-z0-9][a-z0-9+_.-]{0,63})">\s*([^<]*?)\s*<\/a>/.exec(row)
    const name = link?.[1]
    if (!link || !name || !PACKAGE_NAME.test(name)) return []
    const version = /<td>\s*([^<]+?)\s*<\/td>/.exec(row.slice(link.index + link[0].length))?.[1]?.trim()
    const title = version && VERSION.test(version) ? `${name} ${version}` : name
    return [{ id: name, title, url: `https://aur.archlinux.org/packages/${name}` }]
  })
}

function nicoStatus(value: unknown): void {
  const status = record(record(value)?.meta)?.status
  if (typeof status === 'number' && status !== 200) throw new Error(`Niconico returned HTTP ${status}`)
}

function nicoVideo(value: unknown): FeedRow[] {
  const video = record(record(value)?.essential) ?? record(value)
  const id = text(video?.id)
  const title = text(video?.title)
  if (!id || !VIDEO_ID.test(id) || !title) return []
  const publishedAt = text(video?.registeredAt)
  return [{ id, title, url: `https://www.nicovideo.jp/watch/${id}`, ...(publishedAt && { publishedAt }) }]
}

function nicoItems(value: unknown, message: string): unknown[] {
  nicoStatus(value)
  const items = record(record(value)?.data)?.items
  if (!Array.isArray(items)) throw new Error(message)
  return items
}

function nicoWatchLater(value: unknown): FeedRow[] {
  nicoStatus(value)
  const items = record(record(record(value)?.data)?.watchLater)?.items
  if (!Array.isArray(items)) throw new Error('Invalid Niconico Watch Later')
  const seen = new Set<string>()
  return items.slice(0, 20).flatMap((value) => {
    const row = record(value)
    const [video] = nicoVideo(row?.video)
    if (!video || (row?.watchId !== undefined && row.watchId !== video.id) || seen.has(video.id)) return []
    seen.add(video.id)
    return [video]
  })
}

function instructablesKey(html: string): string {
  const match = /"typesenseProxy":"([^"]+)","typesenseApiKey":"([^"]+)"/.exec(html)
  if (!match || match[1] !== '/api_proxy/search' || !match[2] || !SEARCH_KEY.test(match[2])) {
    throw new Error('Invalid Instructables search configuration')
  }
  return match[2]
}

function instructablesProjects(value: unknown): FeedRow[] {
  const hits = record(value)?.hits
  if (!Array.isArray(hits)) throw new Error('Invalid Instructables projects')
  return hits.flatMap((hit): FeedRow[] => {
    const project = record(record(hit)?.document)
    const id = text(project?.id)
    const title = text(project?.title)
    const slug = text(project?.urlString)
    if (!id || !PROJECT_ID.test(id) || !title || !slug || !PROJECT_SLUG.test(slug)) return []
    const publishedAt = millis(project?.publishDate)
    return [{ id, title, url: `https://www.instructables.com/${slug}/`, ...(publishedAt && { publishedAt }) }]
  })
}

function codeOf(payload: Record<string, unknown> | undefined): number {
  return typeof payload?.code === 'number' ? payload.code : 0
}

function ximalayaSubscriptions(value: unknown): FeedRow[] {
  const payload = record(value)
  const ret = payload?.ret
  if (typeof ret !== 'number' || ret !== 0) throw new Error(`Ximalaya returned ret ${typeof ret === 'number' ? ret : 0}`)
  const list = record(payload?.data)?.list
  if (!Array.isArray(list)) throw new Error('Invalid Ximalaya subscriptions')
  return list.flatMap((item): FeedRow[] => {
    const album = record(item)
    const id = digits(album?.albumId)
    const title = text(album?.title) ?? text(album?.albumTitle)
    if (!id || !title) return []
    const publishedAt = millis(album?.lastUptrackAt)
    return [{ id, title, url: `https://www.ximalaya.com/album/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function neteaseArtists(value: unknown): FeedRow[] {
  const payload = record(value)
  if (!payload || payload.code !== 200) throw new Error(`Netease returned code ${codeOf(payload)}`)
  if (!Array.isArray(payload.data)) throw new Error('Invalid Netease followed artists')
  return payload.data.flatMap((item): FeedRow[] => {
    const artist = record(item)
    const id = digits(artist?.id)
    const title = text(artist?.name)
    if (!id || !title) return []
    return [{ id, title, url: `https://music.163.com/artist?id=${id}` }]
  })
}

function neteaseSongs(value: unknown): FeedRow[] {
  const songs = record(value)?.songs
  if (!Array.isArray(songs)) throw new Error('Invalid Netease songs')
  return songs.flatMap((item): FeedRow[] => {
    const song = record(item)
    const id = digits(song?.id)
    const title = text(song?.name)
    if (!id || !title) return []
    const publishedAt = millis(song?.publishTime)
    return [{ id, title, url: `https://music.163.com/song?id=${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

const readNeteaseLikes: LocalFeedReader = async ({ page, fetch }) => {
  if (!page) throw new Error('Netease liked songs require a signed-in page')
  const liked = record(await page.fetchJson(NETEASE_LIKES))
  if (!liked || liked.code !== 200) throw new Error(`Netease returned code ${codeOf(liked)}`)
  if (!Array.isArray(liked.ids)) throw new Error('Invalid Netease liked songs')
  const ids = liked.ids.flatMap((id) => {
    const value = digits(id)
    return value ? [value] : []
  }).slice(0, 20)
  if (!ids.length) return []
  const url = new URL('https://music.163.com/api/song/detail')
  url.searchParams.set('ids', `[${ids.join(',')}]`)
  return neteaseSongs(json(await httpText(fetch, url.href, 'Netease'), 'Invalid Netease songs'))
}

async function readInstructables(
  { args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch },
): Promise<FeedRow[]> {
  const sort = args.sort
  const filter = args.filter
  if (sort !== 'views:desc' && sort !== 'publishDate:desc') throw new Error('Invalid Instructables sort')
  if (filter !== '' && filter !== 'primaryClassification:=circuits') throw new Error('Invalid Instructables section')
  const html = await httpText(fetch, INSTRUCTABLES_HOME, 'Instructables')
  const key = instructablesKey(html)
  const url = new URL(INSTRUCTABLES_SEARCH)
  url.searchParams.set('q', '*')
  url.searchParams.set('query_by', 'title')
  url.searchParams.set('sort_by', sort)
  url.searchParams.set('per_page', '20')
  if (filter) url.searchParams.set('filter_by', filter)
  const body = await httpText(fetch, url.href, 'Instructables', { headers: { 'x-typesense-api-key': key } })
  return instructablesProjects(json(body, 'Invalid Instructables projects'))
}

async function readNicoUser(
  { args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch },
): Promise<FeedRow[]> {
  const id = typeof args.id === 'string' || typeof args.id === 'number' ? String(args.id) : ''
  if (!USER_ID.test(id)) throw new Error('Invalid Niconico user')
  const url = `https://nvapi.nicovideo.jp/v2/users/${id}/videos?sortKey=registeredAt&sortOrder=desc&pageSize=20&page=1`
  const body = await httpText(fetch, url, 'Niconico', { headers: NICO_HEADERS })
  return nicoItems(json(body, 'Invalid Niconico videos'), 'Invalid Niconico videos').flatMap(nicoVideo)
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('喜马拉雅', 'https://www.ximalaya.com', {
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://mobile.ximalaya.com'], maxRequests: 1, fields: feedFields,
      read: async ({ page }) => {
        if (!page) throw new Error('Ximalaya subscriptions require a signed-in page')
        return ximalayaSubscriptions(await page.fetchJson(XIMALAYA_SUBSCRIPTIONS))
      },
    },
  }),
  defineFeedSource('网易云音乐', 'https://music.163.com', {
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://music.163.com'], maxRequests: 1, fields: feedFields,
      read: async ({ page }) => {
        if (!page) throw new Error('Netease followed artists require a signed-in page')
        return neteaseArtists(await page.fetchJson(NETEASE_FOLLOWS))
      },
    },
    F6: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://music.163.com'], maxRequests: 2, fields: feedFields,
      read: readNeteaseLikes,
    },
  }),
  defineFeedSource('游民星空', 'https://www.gamersky.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.gamersky.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => gamerskyHot(await httpText(fetch, GAMERSKY_NEWS, 'Gamersky')),
    },
  }),
  defineFeedSource('Niconico', 'https://www.nicovideo.jp', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://nvapi.nicovideo.jp'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => nicoItems(json(await httpText(fetch, NICO_RANKING, 'Niconico', { headers: NICO_HEADERS }), 'Invalid Niconico ranking'), 'Invalid Niconico ranking').flatMap(nicoVideo),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://nvapi.nicovideo.jp'], maxRequests: 1, fields: feedFields,
      parameters: [{ name: 'id', required: true }],
      input: { kind: 'account', argument: 'id', pattern: '[1-9][0-9]{0,15}' },
      read: readNicoUser,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: 'https://www.nicovideo.jp/my/watch-later',
      authCookies: { url: 'https://nvapi.nicovideo.jp', names: ['user_session'] },
      networkOrigins: ['https://nvapi.nicovideo.jp'], maxRequests: 1, fields: feedFields,
      read: async ({ page }) => {
        if (!page) throw new Error('Niconico Watch Later requires a signed-in page')
        return nicoWatchLater(await page.fetchJson(
          'https://nvapi.nicovideo.jp/v1/users/me/watch-later?sortKey=addedAt&sortOrder=desc&pageSize=20&page=1', { headers: NICO_HEADERS },
        ))
      },
    },
  }),
  defineFeedSource('AUR', 'https://aur.archlinux.org', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://aur.archlinux.org'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => aurVotes(await httpText(fetch, AUR_VOTES, 'AUR')),
    },
  }),
  defineFeedSource('Instructables', 'https://www.instructables.com', {
    F2: instructablesFollowing,
    F3: {
      driver: 'local', browser: false, args: { sort: 'publishDate:desc', filter: 'primaryClassification:=circuits' },
      networkOrigins: ['https://www.instructables.com'], maxRequests: 2, fields: feedFields,
      read: readInstructables,
    },
    F4: {
      driver: 'local', browser: false, args: { sort: 'views:desc', filter: '' },
      networkOrigins: ['https://www.instructables.com'], maxRequests: 2, fields: feedFields,
      read: readInstructables,
    },
    F5: {
      driver: 'local', browser: false, args: { sort: 'publishDate:desc', filter: '' },
      networkOrigins: ['https://www.instructables.com'], maxRequests: 2, fields: feedFields,
      read: readInstructables,
    },
  }, { loginUrl: 'https://www.instructables.com/account/login' }),
]
