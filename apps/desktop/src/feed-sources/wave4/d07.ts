/** Native read-only music, podcast, and Bangumi adapters. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { ximalayaColumnFeed } from './d03.ts'
import { ximalayaHistoryCommand } from './d07-ximalaya-history.ts'
import { xiaoyuzhouFeed } from './d07-xiaoyuzhou.ts'
import { haoyouFollowingCommand } from './d07-haoyou.ts'
import { kuroCommunityFeed } from './d07-kuro.ts'
import { kugouLibraryCommand } from './d07-kugou-library.ts'
import { keylolAccountFeed } from './d07-keylol.ts'
import { moegirlCategoryFeed } from './d07-moegirl.ts'
import { miyousheAccountFeed } from './d07-miyoushe.ts'
import { neteaseAccountFeed } from './d07-netease.ts'
import { sklandCommunityFeed } from './d07-skland.ts'
import { tapFavoritesCommand, tapFollowingCommand } from './d07-taptap.ts'

const APPLE = 'https://podcasts.apple.com'
const APPLE_API = 'https://itunes.apple.com'
const BANGUMI = 'https://bangumi.tv'
const BANGUMI_API = 'https://api.bgm.tv'
const BANGUMI_NEXT = 'https://next.bgm.tv'
const HAOYOU = 'https://www.3839.com'
const HAOYOU_DETAIL = 'https://www\\.3839\\.com/a/([1-9][0-9]{0,8})\\.htm'
const KUGOU = 'https://www.kugou.com'
const KUGOU_MOBILE = 'https://m.kugou.com'
const KUGOU_SEARCH = 'https://songsearch.kugou.com'
const KUGOU_SONG = 'https://(?:www|m)\\.kugou\\.com/mixsong/([a-z0-9]{1,16})\\.html'
const KUGOU_HASH = 'https://www\\.kugou\\.com/song/#hash=([0-9A-Fa-f]{32})(?:&album_id=([1-9][0-9]{0,15}))?'
const QINGTING = 'https://www.qtfm.cn'
const QINGTING_ACCOUNT = 'https://webbff.qtfm.cn'
const QINGTING_USER = 'https://user.qtfm.cn'
const QQ = 'https://y.qq.com'
const QQ_API = 'https://u.y.qq.com'
const QQ_COLLECTIONS = 'https://c.y.qq.com'
const TAPTAP = 'https://www.taptap.cn'
const TAP_CLIENT = 'V=1&PN=WebApp&VN=0.1.0&LANG=zh_CN&PLT=PC'
const Q = '[^\\u0000-\\u001f\\u007f]{1,120}'
const NUMBER = '[1-9][0-9]{0,15}'
const NUMERIC_ID = /^[1-9][0-9]{0,15}$/
const MID = '[a-zA-Z0-9]{1,32}'
const SONG_MID = /^[a-zA-Z0-9]{1,32}$/
const QQ_DETAIL = `https://y\\.qq\\.com/n/ryqq/(?:songDetail|albumDetail)/${MID}`
const limit = 20
const fields = { publishedAt: 'publishedAt', summary: 'summary', content: 'content', contentFormat: 'text' } as const

interface Row {
  id: string
  title: string
  url: string
  publishedAt?: string
  summary?: string
  content?: string
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function list(value: unknown, service: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${service} returned an invalid list`)
  return value
}

function string(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim() || undefined
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) value = String(value)
  return typeof value === 'string' && NUMERIC_ID.test(value) ? value : undefined
}

function unix(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 9_999_999_999) return undefined
  return new Date(value * 1000).toISOString()
}

function date(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return undefined
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined
}

function distinct(items: readonly Row[]): Row[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

function query(args: Readonly<Record<string, unknown>>): string {
  const input = string(args.input)
  if (!input || !new RegExp(`^${Q}$`).test(input)) throw new Error('Invalid feed search query')
  return input
}

function identity(args: Readonly<Record<string, unknown>>, pattern: string): string {
  const input = args.input
  if (typeof input !== 'string' || !new RegExp(`^(?:${pattern})$`).test(input)) throw new Error('Invalid feed resource')
  return input
}

function endpoint(origin: string, path: string, params: Record<string, string> = {}): URL {
  const url = new URL(path, origin)
  url.search = new URLSearchParams(params).toString()
  return url
}

async function json(fetch: typeof globalThis.fetch, url: URL | string, init: RequestInit = {}, authenticated = false): Promise<unknown> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  headers.set('user-agent', DEFAULT_USER_AGENT)
  const response = await fetch(url, { ...init, headers })
  if (authenticated && (response.status === 401 || response.status === 403)) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Feed provider returned HTTP ${response.status}`)
  return response.json()
}

function publicCommand(
  origin: string | readonly string[],
  kind: 'account' | 'channel' | 'query' | 'url',
  pattern: string,
  read: LocalFeedReader,
  maxRequests = 1,
): FeedCommand {
  return {
    driver: 'local', browser: false, args: {}, networkOrigins: typeof origin === 'string' ? [origin] : origin, maxRequests, fields,
    parameters: [{ name: 'input', required: true }], input: { kind, argument: 'input', pattern }, read,
  }
}

function appleItem(raw: unknown): Row {
  const row = object(raw)
  const id = digits(row?.trackId)
  const title = string(row?.trackName)
  const url = URL.parse(string(row?.trackViewUrl) ?? '')
  if (!row || !id || !title || !url || url.origin !== APPLE || url.username || url.password
    || !/^\/[a-z]{2}\/podcast\/[^/]+\/id[1-9]\d+$/.test(url.pathname)
    || (row.kind !== 'podcast' && row.kind !== 'podcast-episode')
    || (row.kind === 'podcast' ? !url.pathname.endsWith(`/id${id}`) : url.searchParams.get('i') !== id)) {
    throw new Error('Apple Podcasts returned an invalid result')
  }
  const publishedAt = date(row.releaseDate)
  const feed = row.kind === 'podcast' ? URL.parse(string(row.feedUrl) ?? '') : null
  const publisherRss = feed?.protocol === 'https:' && !feed.username && !feed.password && !feed.port && !feed.hash ? feed.href : undefined
  const summary = [string(row.shortDescription), ...(publisherRss ? [`发行者 RSS：${publisherRss}`] : [])].filter(Boolean).join('\n')
  url.search = row.kind === 'podcast-episode' ? `i=${id}` : ''
  url.hash = ''
  return { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

function appleResults(value: unknown): readonly unknown[] {
  const payload = object(value)
  const results = list(payload?.results, 'Apple Podcasts')
  if (payload?.resultCount !== results.length) throw new Error('Apple Podcasts returned an incomplete result')
  return results
}

const searchApple: LocalFeedReader = async ({ fetch, args }) => {
  const url = endpoint(APPLE_API, '/search', { term: query(args), country: 'CN', media: 'podcast', entity: 'podcast', limit: String(limit) })
  return distinct(appleResults(await json(fetch, url)).map(appleItem))
}

const APPLE_DETAIL = `https://podcasts\\.apple\\.com/[a-z]{2}/podcast/[a-zA-Z0-9_~!$&'()*+,;=:@%.\\-]{1,900}/id${NUMBER}(?:\\?i=${NUMBER}(?:&uo=4)?|\\?uo=4)?`

function appleIdentity(url: URL): string | undefined {
  return digits(url.searchParams.get('i') ?? /\/id([0-9]+)$/.exec(url.pathname)?.[1])
}

const readApple: LocalFeedReader = async ({ fetch, args }) => {
  const url = new URL(identity(args, APPLE_DETAIL))
  const id = appleIdentity(url)
  const episode = url.searchParams.has('i')
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Apple Podcasts returned HTTP ${response.status}`)
  const body = await response.text()
  const pattern = episode ? /<script id=schema:episode type="application\/ld\+json">([\s\S]*?)<\/script>/
    : /<script id=schema:show type="application\/ld\+json">([\s\S]*?)<\/script>/
  const state = pattern.exec(body)?.[1]
  const row = object(state ? JSON.parse(state) : undefined)
  const canonical = URL.parse(string(row?.url) ?? '')
  const title = string(row?.name)
  if (!id || !row || row['@type'] !== (episode ? 'PodcastEpisode' : 'CreativeWorkSeries') || !title
    || !canonical || canonical.origin !== APPLE || canonical.username || canonical.password || appleIdentity(canonical) !== id) {
    throw new Error('Apple Podcasts returned an invalid resource')
  }
  const content = string(row.description)
  const publishedAt = date(row.datePublished)
  return [{ id, title, url: canonical.href, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
}

const BANGUMI_DETAIL = 'https://(?:bangumi\\.tv|bgm\\.tv|chii\\.in|next\\.bgm\\.tv)/(?:subject|blog)/' + NUMBER
const BANGUMI_USER = '[A-Za-z0-9_-]{1,64}'

function bangumiSubject(raw: unknown, detail = false): Row {
  const row = object(raw)
  const id = digits(row?.id)
  const title = string(row?.name_cn) ?? string(row?.name)
  if (!row || !id || !title) throw new Error('Bangumi returned an invalid subject')
  const summary = string(row.summary)
  return { id, title, url: `${BANGUMI}/subject/${id}`, ...(summary && { summary, ...(detail && { content: summary }) }) }
}

function bangumiBlog(raw: unknown): Row {
  const row = object(raw)
  const id = digits(row?.id)
  const title = string(row?.title)
  if (!row || !id || !title) throw new Error('Bangumi returned an invalid blog entry')
  const publishedAt = unix(row.createdAt)
  const summary = string(row.summary)
  const content = string(row.content)
  return { id: `blog:${id}`, title, url: `${BANGUMI}/blog/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }), ...(content && { content }) }
}

function bangumiActivity(raw: unknown, username: string): Row {
  const row = object(raw)
  const id = digits(row?.id)
  const memo = object(row?.memo)
  const publishedAt = unix(row?.createdAt)
  if (!id || !row || !memo || !publishedAt || !Number.isSafeInteger(row.cat) || !Number.isSafeInteger(row.type)) {
    throw new Error('Bangumi returned an invalid timeline event')
  }
  const status = object(memo.status)
  const entry = Array.isArray(memo.subject) ? object(memo.subject[0]) : undefined
  const subject = object(entry?.subject) ?? object(object(object(memo.progress)?.single)?.subject)
    ?? object(object(memo.wiki)?.subject)
  const content = string(status?.tsukkomi) ?? string(status?.sign) ?? string(entry?.comment)
  const title = content ?? string(subject?.nameCN) ?? string(subject?.name) ?? string(object(memo.blog)?.title) ?? `Bangumi #${id}`
  return { id: `timeline:${id}`, title, url: `${BANGUMI}/user/${username}/timeline/status/${id}`, publishedAt, ...(content && { content }) }
}

const readBangumiAccount: LocalFeedReader = async ({ fetch, args }) => {
  const username = identity(args, BANGUMI_USER)
  const resource = `/p1/users/${username}`
  const blogs = object(await json(fetch, endpoint(BANGUMI_NEXT, `${resource}/blogs`, { limit: String(limit) })))
  const timeline = await json(fetch, endpoint(BANGUMI_NEXT, `${resource}/timeline`, { limit: String(limit) }))
  const items = [
    ...list(blogs?.data, 'Bangumi blogs').map(bangumiBlog),
    ...list(timeline, 'Bangumi timeline').map(row => bangumiActivity(row, username)),
  ]
  return distinct(items).sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

const readBangumiFriends: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const friends = new Map<string, string>()
  const friendLimit = 100
  let largerFriendsTotal: number | undefined
  for (let offset = 0; offset < 3 * friendLimit; offset += friendLimit) {
    const url = endpoint(BANGUMI_NEXT, '/p1/friends', { limit: String(friendLimit), offset: String(offset) })
    const payload = object(await json(sessionFetch, url, {}, true))
    const rows = list(payload?.data, 'Bangumi friends')
    const total = payload?.total
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || rows.length > friendLimit
      || (rows.length === 0 && total > offset)) throw new Error('Bangumi returned an invalid friends page')
    for (const raw of rows) {
      const friend = object(raw)
      const user = object(friend?.user)
      const id = digits(user?.id)
      const username = string(user?.username)
      if (!id || !username || !new RegExp(`^${BANGUMI_USER}$`).test(username)) throw new Error('Bangumi returned an invalid friend')
      friends.set(id, username)
    }
    if (total > 3 * friendLimit) {
      largerFriendsTotal = total
      break
    }
    if (offset + rows.length >= total) break
    if (rows.length < friendLimit) throw new Error('Bangumi returned an incomplete friends page')
  }
  // Bangumi substitutes the site-wide inbox when the account has no friends.
  if (!friends.size) return []
  const self = largerFriendsTotal === undefined ? undefined
    : digits(object(await json(sessionFetch, `${BANGUMI_NEXT}/p1/me`, {}, true))?.id)
  if (largerFriendsTotal !== undefined && !self) throw new FeedAuthRequiredError()
  const items: Row[] = []
  let until: string | undefined
  for (let page = 0; page < 2; page++) {
    const url = endpoint(BANGUMI_NEXT, '/p1/timeline', { mode: 'friends', limit: String(limit), ...(until && { until }) })
    const timeline = list(await json(sessionFetch, url, {}, true), 'Bangumi friends timeline')
    for (const raw of timeline) {
      const row = object(raw)
      const uid = digits(row?.uid)
      if (!uid) throw new Error('Bangumi returned an invalid timeline author')
      if (uid === self) continue
      const author = object(row?.user)
      const username = friends.get(uid) ?? (self && digits(author?.id) === uid ? string(author?.username) : undefined)
      if (self && (!username || !new RegExp(`^${BANGUMI_USER}$`).test(username))) throw new Error('Bangumi returned an invalid friend timeline author')
      if (username) items.push(bangumiActivity(row, username))
    }
    if (timeline.length < limit) break
    const next = digits(object(timeline.at(-1))?.id)
    if (!next || (until && BigInt(next) >= BigInt(until))) throw new Error('Bangumi returned an invalid timeline continuation')
    until = next
  }
  if (largerFriendsTotal !== undefined) {
    const url = endpoint(BANGUMI_NEXT, '/p1/friends', { limit: '1', offset: '0' })
    const current = object(await json(sessionFetch, url, {}, true))
    if (current?.total !== largerFriendsTotal) throw new Error('Bangumi friends changed during the timeline read')
  }
  return distinct(items)
}

const searchBangumi: LocalFeedReader = async ({ fetch, args }) => {
  const result = await json(fetch, endpoint(BANGUMI_API, '/v0/search/subjects', { limit: String(limit) }), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keyword: query(args), sort: 'match' }),
  })
  return distinct(list(object(result)?.data, 'Bangumi subjects').map(item => bangumiSubject(item)))
}

const readBangumi: LocalFeedReader = async ({ fetch, args }) => {
  const path = new URL(identity(args, BANGUMI_DETAIL)).pathname
  const id = path.split('/').at(-1)
  const blog = path.startsWith('/blog/')
  const raw = await json(fetch, blog ? `${BANGUMI_NEXT}/p1${path.replace('/blog/', '/blogs/')}` : `${BANGUMI_API}/v0${path.replace('/subject/', '/subjects/')}`)
  if (digits(object(raw)?.id) !== id) throw new Error('Bangumi returned a different resource')
  return [blog ? bangumiBlog(raw) : bangumiSubject(raw, true)]
}

function qqTrack(raw: unknown, playedAt?: string): Row {
  const row = object(raw)
  const mid = string(row?.mid)
  const title = string(row?.name) ?? string(row?.title)
  if (!row || !mid || !SONG_MID.test(mid) || !title) throw new Error('QQ Music returned an invalid song')
  const summary = Array.isArray(row.singer) ? row.singer.map(artist => string(object(artist)?.name)).filter(Boolean).join(' / ') : undefined
  const publishedAt = playedAt ?? date(row.time_public)
  return { id: mid, title, url: `${QQ}/n/ryqq/songDetail/${mid}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

const searchKugou: LocalFeedReader = async ({ fetch, args }) => {
  const url = endpoint(KUGOU_SEARCH, '/song_search_v2', {
    keyword: query(args), page: '1', pagesize: String(limit), platform: 'WebFilter', appid: '1014',
  })
  const payload = object(await json(fetch, url))
  if (payload?.status !== 1 || payload.error_code !== 0) throw new Error('Kugou rejected the search')
  return distinct(list(object(payload.data)?.lists, 'Kugou songs').map((raw) => {
    const row = object(raw)
    const id = digits(row?.MixSongID)
    const title = string(row?.SongName)
    const hash = string(row?.FileHash)
    if (!id || !title || !hash || !/^[0-9A-F]{32}$/i.test(hash)) throw new Error('Kugou returned an invalid song')
    const album = digits(row?.AlbumID)
    const summary = string(row?.SingerName)
    const publishedAt = date(row?.PublishDate)
    const fragment = new URLSearchParams({ hash, ...(album && { album_id: album }) })
    const encoded = string(row?.EMixSongID)
    const link = encoded && /^[a-z0-9]{1,16}$/.test(encoded) ? `${KUGOU}/mixsong/${encoded}.html` : `${KUGOU}/song/#${fragment.toString()}`
    return { id, title, url: link, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
  }))
}

const readKugou: LocalFeedReader = async ({ fetch, args }) => {
  const url = identity(args, `${KUGOU_SONG}|${KUGOU_HASH}`)
  const encoded = new RegExp(`^${KUGOU_SONG}$`).exec(url)?.[1]
  if (!encoded) {
    const hashMatch = new RegExp(`^${KUGOU_HASH}$`).exec(url)
    const hash = hashMatch?.[1]
    const album = hashMatch?.[2]
    if (!hash) throw new Error('Invalid Kugou track URL')
    const metadata = object(await json(fetch, endpoint(KUGOU_MOBILE, '/app/i/getSongInfo.php', {
      cmd: 'playInfo', hash, ...(album && { album_id: album }),
    })))
    const id = digits(metadata?.album_audio_id)
    const title = string(metadata?.songName)
    const artist = string(metadata?.author_name)
    if (!id || !title || !artist || string(metadata?.hash)?.toUpperCase() !== hash.toUpperCase()
      || (album && digits(metadata?.albumid) !== album)) throw new Error('Kugou returned a different track')
    return [{ id, title, url, summary: `歌手：${artist}` }]
  }
  const response = await fetch(`${KUGOU}/mixsong/${encoded}.html`)
  if (!response.ok) throw new Error(`Kugou returned HTTP ${response.status}`)
  const html = await response.text()
  const data = /\bvar dataFromSmarty\s*=\s*(\[[^\n]*?\])\s*,\s*\/\//.exec(html)?.[1]
  const track = data ? object(list(JSON.parse(data), 'Kugou track')[0]) : undefined
  const id = digits(track?.mixsongid)
  const title = string(track?.song_name)
  const artist = string(track?.author_name)
  if (!track || !id || !title || !artist || track.encode_album_audio_id !== encoded) throw new Error('Kugou returned a different track')
  const albumMarkup = /<p\b[^>]*\bclass="albumName\s+fl"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1]
  const album = albumMarkup && htmlText(/<a\b[^>]*>([^<>]+)<\/a>/.exec(albumMarkup)?.[1] ?? '')
  const duration = track.timelength
  const summary = [`歌手：${artist}`, ...(album ? [`专辑：${album}`] : []),
    ...(typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0 ? [`时长：${Math.round(duration / 1000)} 秒`] : [])]
  return [{ id, title, url, summary: summary.join('\n') }]
}

async function qingtingState(fetch: typeof globalThis.fetch, url: string): Promise<Record<string, unknown> | undefined> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Qingting returned HTTP ${response.status}`)
  const html = await response.text()
  const state = /window\.__initStores=(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(html)?.[1]
  return object(state ? JSON.parse(state) : undefined)
}

const searchQingting: LocalFeedReader = async ({ fetch, args }) => {
  const keyword = query(args)
  const state = await qingtingState(fetch, `${QINGTING}/search/channel_ondemand/${encodeURIComponent(keyword)}/`)
  const store = object(state?.SearchStore)
  if (store?.keyword !== keyword || store.isLoaded !== true || !Number.isSafeInteger(store.numFound)) {
    throw new Error('Qingting returned an invalid search response')
  }
  return distinct(list(store.channelList, 'Qingting albums').map((raw) => {
    const row = object(raw)
    const id = digits(row?.id)
    const title = string(row?.title)
    if (!id || !title || row?.type !== 'channel_ondemand') throw new Error('Qingting returned an invalid album')
    const summary = string(row.description)
    return { id, title, url: `${QINGTING}/channels/${id}/`, ...(summary && { summary }) }
  }))
}

const QINGTING_DETAIL = `https://www\\.qtfm\\.cn/(?:channels/${NUMBER}(?:/programs/${NUMBER})?|radios/${NUMBER})/?`

const readQingting: LocalFeedReader = async ({ fetch, args }) => {
  const url = identity(args, QINGTING_DETAIL)
  const [, kind, channelId, , programId] = new URL(url).pathname.split('/')
  const state = await qingtingState(fetch, url)
  const radio = kind === 'radios'
  const store = object(radio ? state?.RadioStore : programId ? state?.ProgramStore : state?.AlbumStore)
  const row = object(programId ? store?.program : store?.album)
  const id = programId || channelId
  const title = string(row?.title) ?? string(row?.name)
  const matches = radio ? store?.cid === id && store?.radio === true && row?.type === 'channel_live' && !!digits(row.id)
    : digits(row?.id) === id && (!programId || digits(row?.channel_id) === channelId)
  if (!id || !row || !matches || !title) {
    throw new Error('Qingting returned an invalid resource')
  }
  const content = string(row.desc)
  return [{ id, title, url, ...(content && { content }) }]
}

function qingtingLegacyId(item: { id: string; url?: string }): string | undefined {
  if (!item.url || !new RegExp(`^(?:${QINGTING_DETAIL})$`).test(item.url)) return undefined
  const [, kind, channel, , program] = new URL(item.url).pathname.split('/')
  const collectionId = `${kind}:${channel}`
  const matches = !program && item.id === collectionId || item.id === `history:${collectionId}${program ? ':' + program : ''}`
  return matches ? program ?? channel : undefined
}

/** Read the publisher's unexpired browser grant without exposing it to the Host or renderer.
 * @param page - Current first-party Qingting document.
 * @returns Private account/token pair, or null when the document has no current grant.
 */
export async function qingtingAccount(page: Pick<IPage, 'evaluate'>) {
  const stored: unknown = await page.evaluate((origin) => {
    if (location.origin !== origin) return null
    const values: Record<string, string> = {}
    for (const name of ['uat', 'accessToken']) {
      const raw = localStorage.getItem(name)
      if (!raw) return null
      let value: unknown
      try { value = JSON.parse(raw) }
      catch (error) { if (error instanceof SyntaxError) return null; throw error }
      if (typeof value === 'string') values[name] = value
      else {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null
        const row = Object.fromEntries(Object.entries(value))
        if (typeof row.value !== 'string' || typeof row.expire !== 'number' || Date.now() / 1000 >= row.expire) return null
        values[name] = row.value
      }
    }
    const qingting_id = values.uat, access_token = values.accessToken
    return qingting_id && access_token ? { qingting_id, access_token } : null
  }, QINGTING)
  const session = object(stored)
  const account = string(session?.qingting_id), token = string(session?.access_token)
  if (!account || !/^[A-Za-z0-9_-]{1,64}$/.test(account) || !token || token.length > 4096) return null
  return { qingting_id: account, access_token: token }
}

/** Verify the native browser grant before collecting the account's Qingting library or subscribed album. */
export const qingtingActor: FeedPageActor = {
  url: `${QINGTING}/user/`,
  async verifyActor(page) {
    const account = await qingtingAccount(page)
    if (!account) return null
    const verified: unknown = await page.evaluate(async ({ origin, account }) => {
      const url = new URL('/u2/api/v4/user/check_mobile_bind', origin)
      url.search = new URLSearchParams(account).toString()
      const response = await fetch(url, { credentials: 'include', redirect: 'error', headers: { accept: 'application/json' } })
      if (response.status === 401 || response.status === 403) return null
      if (!response.ok) throw new Error(`Qingting account verification returned HTTP ${response.status}`)
      const value: unknown = await response.json()
      return value
    }, { origin: QINGTING_USER, account })
    const payload = object(verified)
    if (verified === null || payload?.errorno === 10010) return null
    if (payload?.errorno !== 0 || typeof object(payload.data)?.mobile_binded !== 'boolean') {
      throw new Error('Qingting could not verify the signed-in account')
    }
    const current = await qingtingAccount(page)
    return current?.qingting_id === account.qingting_id && current.access_token === account.access_token ? account.qingting_id : null
  },
}

function qingtingFavorites(value: unknown): Row[] {
  const payload = object(value)
  if (!payload || (payload.errcode !== undefined && payload.errcode !== 0)
    || (!Array.isArray(payload.favProgram) && !Array.isArray(payload.favRadio))) {
    throw new Error('Qingting returned an invalid favorites collection')
  }
  const groups = [
    { rows: payload.favProgram, path: 'channels' },
    { rows: payload.favRadio, path: 'radios' },
  ]
  const items: Row[] = []
  for (const group of groups) {
    if (group.rows === undefined) continue
    for (const raw of list(group.rows, 'Qingting favorites')) {
      const row = object(raw)
      const id = digits(row?.id)
      const title = string(row?.name)
      if (!id || !title) throw new Error('Qingting returned an invalid favorite')
      items.push({ id: `${group.path}:${id}`, title, url: `${QINGTING}/${group.path}/${id}/` })
    }
  }
  return items
}

function qingtingHistory(value: unknown): Row[] {
  return list(value, 'Qingting listening history').map((raw) => {
    const row = object(raw)
    const channel = digits(row?.cid)
    const title = string(row?.cname)
    const episode = row?.ctype === 1 ? digits(row.pid) : undefined
    if (!channel || !title || (row?.ctype !== 0 && row?.ctype !== 1)) {
      throw new Error('Qingting returned an invalid listening history entry')
    }
    const path = row.ctype === 1 ? 'channels' : 'radios'
    const episodeName = row.ctype === 1 ? string(row.pname) : undefined
    const url = episode ? `${QINGTING}/channels/${channel}/programs/${episode}/` : `${QINGTING}/${path}/${channel}/`
    const summary = episodeName ? `收听历史 · ${title}` : '收听历史'
    return { id: `history:${path}:${channel}${episode ? ':' + episode : ''}`, title: episodeName ?? title, url, summary }
  })
}

const readQingtingLibrary: LocalFeedReader = async ({ page, sessionFetch, actor }) => {
  if (!page || !sessionFetch || !actor) throw new FeedAuthRequiredError()
  const account = await qingtingAccount(page)
  if (!account || account.qingting_id !== actor) throw new FeedAuthRequiredError()
  const request = async (path: string) => {
    const payload = await json(sessionFetch, endpoint(QINGTING_ACCOUNT, path, account), {}, true)
    const error = object(payload)?.errcode
    if (error === 401 || error === 403) throw new FeedAuthRequiredError()
    return payload
  }
  const history = qingtingHistory(await request('/www/listenhistory'))
  const favorites = qingtingFavorites(await request('/www/favchannel'))
  const current = await qingtingAccount(page)
  if (current?.qingting_id !== account.qingting_id || current.access_token !== account.access_token) throw new FeedAuthRequiredError()
  return distinct([...history, ...favorites])
}

function htmlText(markup: string): string | undefined {
  return string(markup.replace(/<[^>]*>/g, '').replace(/&(amp|quot|lt|gt|#39);/g, (entity) => {
    switch (entity) {
      case '&amp;': return '&'
      case '&quot;': return '"'
      case '&lt;': return '<'
      case '&gt;': return '>'
      case '&#39;': return "'"
      default: return entity
    }
  }))
}

const searchHaoyou: LocalFeedReader = async ({ fetch, args }) => {
  const url = endpoint(HAOYOU, '/app/hykb_web/index.php', { m: 'search', ac: 'searchjson' })
  const payload = object(await json(fetch, url, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ p: '1', word: query(args) }),
  }))
  if (typeof payload?.result !== 'string') throw new Error('Haoyou Kuaibao rejected game search')
  if (!payload.result.trim()) return []
  const items: Row[] = []
  const pattern = /<a href="(?:https:)?\/\/www\.3839\.com\/a\/([1-9]\d{0,8})\.htm"[^>]*>\s*<span class="sp-name">([\s\S]*?)<\/span>/g
  for (const match of payload.result.matchAll(pattern)) {
    const id = match[1]
    const title = htmlText(match[2] ?? '')
    if (id && title) items.push({ id, title, url: `${HAOYOU}/a/${id}.htm` })
  }
  if (!items.length) throw new Error('Haoyou Kuaibao returned an invalid game list')
  return distinct(items)
}

const readHaoyou: LocalFeedReader = async ({ fetch, args }) => {
  const url = identity(args, HAOYOU_DETAIL)
  const id = new RegExp(`^${HAOYOU_DETAIL}$`).exec(url)?.[1]
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Haoyou Kuaibao returned HTTP ${response.status}`)
  const body = await response.text()
  const returnedId = /'game_id':\s*([1-9]\d{0,8}),/.exec(body)?.[1]
  const title = htmlText(/<title>\s*([^<]+?)下载[_-]/.exec(body)?.[1] ?? '')
  const content = string(/<div class="game-intro js_text">([\s\S]*?)<\/div>\s*<div class="game-dev\b/.exec(body)?.[1])
  if (!id || id !== returnedId || !title || !content) throw new Error('Haoyou Kuaibao returned an invalid game page')
  return [{ id, title, url, content }]
}

async function qqRequest(
  fetch: typeof globalThis.fetch, key: string, module: string, method: string, param: Record<string, unknown>,
  comm?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const payload = { ...(comm && { comm }), [key]: { module, method, param } }
  const response = object(await json(fetch, `${QQ_API}/cgi-bin/musicu.fcg`, {
    method: 'POST', headers: { 'content-type': 'application/json', referer: `${QQ}/` }, body: JSON.stringify(payload),
  }, Boolean(comm?.authst)))
  const block = object(response?.[key])
  const result = object(block?.data)
  const codes = [response?.code, block?.code, result?.code ?? 0, result?.subcode ?? 0]
  if (comm?.authst && codes.some(code => code === 1000 || code === 301)) throw new FeedAuthRequiredError()
  if (codes.some(code => code !== 0) || !result) throw new Error('QQ Music rejected the request')
  return result
}

const searchQq: LocalFeedReader = async ({ fetch, args }) => {
  const module = 'music.search.SearchCgiService'
  const result = await qqRequest(fetch, module, module, 'DoSearchForQQMusicDesktop', {
    query: query(args), search_type: 0, page_num: 1, num_per_page: limit,
  })
  return distinct(list(object(object(result.body)?.song)?.list, 'QQ Music search').map(item => qqTrack(item)))
}

const readQq: LocalFeedReader = async ({ fetch, args }) => {
  const path = new URL(identity(args, QQ_DETAIL)).pathname
  const mid = path.split('/').at(-1) ?? ''
  if (path.startsWith('/n/ryqq/albumDetail/')) {
    const result = await qqRequest(fetch, 'album', 'music.musichallAlbum.AlbumInfoServer', 'GetAlbumDetail', { albumMId: mid }, { ct: 24, cv: 0 })
    const album = qqAlbum(result.basicInfo)
    if (album.id !== mid) throw new Error('QQ Music returned a different album')
    const content = string(object(result.basicInfo)?.desc)
    return [{ ...album, ...(content && { content }) }]
  }
  const result = await qqRequest(fetch, 'songinfo', 'music.pf_song_detail_svr', 'get_song_detail_yqq', { song_mid: mid }, { ct: 24, cv: 0 })
  const item = qqTrack(result.track_info)
  if (item.id !== mid) throw new Error('QQ Music returned a different song')
  const intro = object(object(result.info)?.intro)?.content
  const content = Array.isArray(intro) ? intro.map(value => string(object(value)?.value)).filter(Boolean).join('\n') : undefined
  return [{ ...item, ...(content && { content }) }]
}

function qqAlbum(raw: unknown): Row {
  const row = object(raw)
  const id = string(row?.albumMid)
  const title = string(row?.albumName)
  if (!id || !SONG_MID.test(id) || !title) throw new Error('QQ Music returned an invalid album')
  const publishedAt = date(row?.publishDate)
  return { id, title, url: `${QQ}/n/ryqq/albumDetail/${id}`, ...(publishedAt && { publishedAt }) }
}

async function qqArtistAlbums(fetch: typeof globalThis.fetch, singerMid: string, num: number): Promise<Row[]> {
  const result = await qqRequest(fetch, 'albums', 'music.musichallAlbum.AlbumListServer', 'GetAlbumList', {
    singerMid, order: 0, begin: 0, num,
  }, { ct: 24, cv: 0 })
  if (result.singerMid !== singerMid) throw new Error('QQ Music returned albums for a different singer')
  return distinct(list(result.albumList, 'QQ Music artist albums').map(qqAlbum))
}

const readQqArtist: LocalFeedReader = ({ fetch, args }) => qqArtistAlbums(fetch, identity(args, MID), limit)

function qqToken(value: string): number {
  let hash = 5381
  for (let index = 0; index < value.length; index++) hash = (33 * hash + value.charCodeAt(index)) | 0
  return hash & 0x7fffffff
}

async function qqIdentity(page: Parameters<LocalFeedReader>[0]['page']) {
  if (!page) throw new FeedAuthRequiredError()
  const cookies = new Map((await page.getCookies({ url: QQ })).map(cookie => [cookie.name, cookie.value]))
  const loginType = cookies.get('login_type')
  const rawUin = loginType === '2' ? cookies.get('wxuin') ?? cookies.get('uin') : cookies.get('uin') ?? cookies.get('qqmusic_uin')
  const uin = rawUin?.replace(/^o?0*/, '')
  const authst = cookies.get('qm_keyst') ?? cookies.get('qqmusic_key') ?? cookies.get('music_key')
  if (!uin || !digits(uin) || !authst) throw new FeedAuthRequiredError()
  const comm = {
    uin, authst, format: 'json', ct: 24, cv: 4747474, platform: 'yqq.json',
    g_tk: qqToken(cookies.get('skey') ?? authst),
    g_tk_new_20200303: qqToken(cookies.get('qqmusic_key') ?? cookies.get('p_skey') ?? cookies.get('skey') ?? authst),
    inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, needNewCode: 1,
  }
  return { uin, authst, comm }
}

const readQqFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const { comm } = await qqIdentity(page)
  const followed = await qqRequest(sessionFetch, 'singers', 'music.concern.RelationList', 'GetFollowSingerList', {
    From: 0, Size: 12, HostUin: '',
  }, comm)
  const singers = distinct(list(followed.List, 'QQ Music followed singers').slice(0, 12).map((raw) => {
    const row = object(raw)
    const id = string(row?.singerMid) ?? string(row?.MID)
    const title = string(row?.singerName) ?? string(row?.Name)
    if (!id || !SONG_MID.test(id) || !title) throw new Error('QQ Music returned an invalid followed singer')
    return { id, title, url: `${QQ}/n/ryqq/singer/${id}`, summary: '关注歌手' }
  }))
  const latest = await Promise.all(singers.slice(0, 3).map(async (singer) => {
    const album = (await qqArtistAlbums(sessionFetch, singer.id, 1))[0]
    return album ? [{ ...album, summary: `关注歌手 · ${singer.title}` }] : []
  }))
  const releases = distinct(latest.flat()).sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
  return [...releases, ...singers.map(singer => ({ ...singer, id: `singer:${singer.id}` }))]
}

function shanghaiDay(ms: number): string {
  return new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

const readQqDaily: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const { comm, uin, authst } = await qqIdentity(page)
  const day = shanghaiDay(Date.now())
  const feed = await qqRequest(sessionFetch, 'recommend', 'music.recommend.RecommendFeed', 'get_recommend_feed', {
    direction: 0, page: 1, v_cache: [], v_uniq: [], s_num: 0,
  }, comm)
  if (feed.retcode !== 0) throw new Error('QQ Music rejected daily recommendations')
  const cards = list(feed.v_shelf, 'QQ Music recommendation sections')
    .flatMap(section => list(object(section)?.v_niche, 'QQ Music recommendation groups'))
    .flatMap(group => list(object(group)?.v_card, 'QQ Music recommendation cards'))
    .map(object).filter(card => card?.subtype === 510)
  const card = cards[0]
  const id = digits(card?.id)
  const time = unix(card?.time)
  if (cards.length !== 1 || !id || !Number.isSafeInteger(Number(id)) || !time || shanghaiDay(Date.parse(time)) !== day) {
    throw new Error('QQ Music returned no current personal daily playlist')
  }
  const playlist = await qqRequest(sessionFetch, 'playlist', 'music.srfDissInfo.DissInfo', 'CgiGetDiss', {
    disstid: Number(id), dirid: 0, song_begin: 0, song_num: 30, tag: true, userinfo: true, orderlist: true, onlysonglist: false,
  }, { uin, authst, format: 'json', ct: 19, cv: 0 })
  if (shanghaiDay(Date.now()) !== day || digits(object(playlist.dirinfo)?.id) !== id) throw new Error('QQ Music returned a stale daily playlist')
  const rows = list(playlist.songlist, 'QQ Music daily songs')
  if (playlist.total_song_num !== rows.length || rows.length === 0 || rows.length > 30) throw new Error('QQ Music returned an incomplete daily playlist')
  return distinct(rows.map(raw => qqTrack(object(raw)?.track_info ?? raw)))
}

const readQqLibrary: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const { comm, uin, authst } = await qqIdentity(page)
  const result = await qqRequest(sessionFetch, 'recent', 'music.musicasset.PlayRecentlyRead', 'GetPlayRecentlyInfo', {
    requestCnt: 2500, type: 2, updateTime: 0, lastTime: 0,
  }, comm)
  const history = list(object(result.data)?.songList, 'QQ Music recent playback').slice(0, 12).map((value) => {
    const row = object(value)
    const playedAt = unix(row?.lastTime)
    if (!playedAt) throw new Error('QQ Music returned an invalid playback time')
    const song = qqTrack(row?.track, playedAt)
    return { ...song, id: `played:${song.id}`, summary: '最近播放' }
  })
  const liked = await qqRequest(sessionFetch, 'liked', 'music.srfDissInfo.DissInfo', 'CgiGetDiss', {
    disstid: 0, dirid: 201, song_begin: 0, song_num: 12, tag: true, userinfo: true, orderlist: true, onlysonglist: false,
  }, { uin, authst, format: 'json', ct: 19, cv: 0 })
  const likes = list(liked.songlist, 'QQ Music liked songs').slice(0, 12).map((value) => {
    const song = qqTrack(object(value)?.track_info ?? value)
    return { ...song, id: `liked:${song.id}`, summary: '我喜欢' }
  })
  const url = endpoint(QQ_COLLECTIONS, '/fav/fcgi-bin/fcg_get_profile_order_asset.fcg', {
    ct: '20', cid: '205360956', userid: uin, reqtype: '3', sin: '0', ein: '5',
  })
  const collections = object(await json(sessionFetch, url, {}, true))
  if (collections?.code === -1 && collections.subcode === -2) throw new FeedAuthRequiredError()
  if (collections?.code !== 0 || (collections.subcode !== undefined && collections.subcode !== 0)) {
    throw new Error('QQ Music rejected collected playlists')
  }
  const playlists = list(object(collections.data)?.cdlist, 'QQ Music collected playlists').slice(0, 6).map((value) => {
    const row = object(value)
    const id = digits(row?.dissid)
    const title = string(row?.dissname)
    if (!id || !title) throw new Error('QQ Music returned an invalid collected playlist')
    return { id: `playlist:${id}`, title, url: `${QQ}/n/ryqq/playlist/${id}`, summary: '收藏歌单' }
  })
  return distinct([...history, ...likes, ...playlists])
}

async function tapData(fetch: typeof globalThis.fetch, path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const raw = object(await json(fetch, endpoint(TAPTAP, path, { ...params, 'X-UA': TAP_CLIENT })))
  const data = object(raw?.data)
  if (raw?.success !== true || !data) throw new Error('TapTap rejected the request')
  return data
}

function tapApp(raw: unknown): Row {
  const row = object(raw)
  const id = digits(row?.id)
  const title = string(row?.title)
  if (!row || !id || !title) throw new Error('TapTap returned an invalid game')
  return { id, title, url: `${TAPTAP}/app/${id}` }
}

const searchTap: LocalFeedReader = async ({ fetch, args }) => {
  const result = await tapData(fetch, '/webapiv2/app-search/v1/by-keyword', {
    kw: query(args), from: '0', limit: String(limit),
  })
  return distinct(list(result.list, 'TapTap games').map(tapApp))
}

const readTap: LocalFeedReader = async ({ fetch, args }) => {
  const id = identity(args, NUMBER)
  const result = await tapData(fetch, '/webapiv2/app/v6/detail', { id })
  const item = tapApp(result.app)
  if (item.id !== id) throw new Error('TapTap returned a different game')
  const content = string(object(object(result.app)?.description)?.text)
  return [{ ...item, ...(content && { content }) }]
}

const { loginUrl: ximalayaLogin, search: ximalayaSearch, detail: ximalayaDetail } = ximalayaColumnFeed
const { F2: ximalayaSubscriptions, F6: ximalayaLikes } = ximalayaColumnFeed.commands
if (!ximalayaSubscriptions || !ximalayaLikes || !ximalayaLogin || !ximalayaSearch || !ximalayaDetail) throw new Error('Missing Ximalaya operation')
const qqSession = { driver: 'local', browser: true, origin: QQ, authentication: 'required',
  authCookies: { url: QQ, names: [['qm_keyst', 'qqmusic_key', 'music_key'], ['uin', 'qqmusic_uin', 'wxuin']] },
  args: {}, fields,
} as const

/**
 * Read-only group commands and item operations.
 * Ximalaya F6 reads favorites, and QQ Music F6 reads recent plays, liked songs, and saved playlists.
 */
export const wave4D07Feeds: readonly OpenCliFeedDescriptor[] = [
  moegirlCategoryFeed,
  miyousheAccountFeed,
  neteaseAccountFeed,
  defineFeedSource('Apple Podcasts中文内容', APPLE, {}, {
    search: { flow: 'F4', command: publicCommand(APPLE_API, 'query', Q, searchApple) },
    detail: { input: 'url', command: publicCommand(APPLE, 'url', APPLE_DETAIL, readApple) },
  }),
  defineFeedSource('Bangumi番组计划', BANGUMI_NEXT, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: BANGUMI_NEXT,
      authCookies: { url: BANGUMI_NEXT, names: [['chiiNextSessionID', 'chii_auth']] },
      networkOrigins: [BANGUMI_NEXT], args: {}, maxRequests: 5, fields, read: readBangumiFriends,
    },
    F5: publicCommand(BANGUMI_NEXT, 'account', BANGUMI_USER, readBangumiAccount, 2),
  }, {
    loginUrl: `${BANGUMI_NEXT}/login`,
    search: { flow: 'F4', command: publicCommand(BANGUMI_API, 'query', Q, searchBangumi) },
    detail: { input: 'url', command: publicCommand([BANGUMI_API, BANGUMI_NEXT], 'url', BANGUMI_DETAIL, readBangumi) },
  }),
  defineFeedSource('酷狗音乐', KUGOU, { F6: kugouLibraryCommand }, {
    loginUrl: `${KUGOU}/`,
    search: { flow: 'F4', command: publicCommand(KUGOU_SEARCH, 'query', Q, searchKugou) },
    detail: { input: 'url', command: publicCommand([KUGOU, KUGOU_MOBILE], 'url', `${KUGOU_SONG}|${KUGOU_HASH}`, readKugou) },
  }),
  defineFeedSource('好游快爆', HAOYOU, { F2: haoyouFollowingCommand }, {
    loginUrl: `${HAOYOU}/`,
    search: { flow: 'F5', command: publicCommand(HAOYOU, 'query', Q, searchHaoyou) },
    detail: { input: 'url', command: { ...publicCommand(HAOYOU, 'url', HAOYOU_DETAIL, readHaoyou), fields: { ...fields, contentFormat: 'html' } } },
  }),
  defineFeedSource('蜻蜓FM', QINGTING, {
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: QINGTING,
      authPage: qingtingActor,
      args: {}, fields, networkOrigins: [QINGTING_ACCOUNT, QINGTING_USER], maxRequests: 2, read: readQingtingLibrary,
    },
  }, {
    loginUrl: `${QINGTING}/user/`,
    search: { flow: 'F4', command: publicCommand(QINGTING, 'query', Q, searchQingting) },
    detail: { input: 'url', legacyId: qingtingLegacyId, command: publicCommand(QINGTING, 'url', QINGTING_DETAIL, readQingting) },
  }),
  defineFeedSource('QQ音乐', QQ, {
    F1: { ...qqSession, networkOrigins: [QQ_API], maxRequests: 2, read: readQqDaily },
    F2: { ...qqSession, networkOrigins: [QQ_API], maxRequests: 4, read: readQqFollowing },
    F5: publicCommand(QQ_API, 'account', MID, readQqArtist),
    F6: { ...qqSession, networkOrigins: [QQ_API, QQ_COLLECTIONS], maxRequests: 3, read: readQqLibrary },
  }, {
    search: { flow: 'F4', command: publicCommand(QQ_API, 'query', Q, searchQq) },
    detail: { input: 'url', command: publicCommand(QQ_API, 'url', QQ_DETAIL, readQq) },
  }),
  defineFeedSource('TapTap', TAPTAP, { F2: tapFollowingCommand, F6: tapFavoritesCommand }, {
    loginUrl: `${TAPTAP}/auth/login`,
    search: { flow: 'F4', command: publicCommand(TAPTAP, 'query', Q, searchTap) },
    detail: { input: 'id', command: { ...publicCommand(TAPTAP, 'channel', NUMBER, readTap), fields: { ...fields, contentFormat: 'html' } } },
  }),
  defineFeedSource('喜马拉雅', ximalayaColumnFeed.origin, {
    F2: ximalayaSubscriptions, F6: ximalayaHistoryCommand,
  }, {
    loginUrl: ximalayaLogin, search: ximalayaSearch, detail: ximalayaDetail,
  }),
  xiaoyuzhouFeed,
  kuroCommunityFeed,
  keylolAccountFeed,
  sklandCommunityFeed,
]
