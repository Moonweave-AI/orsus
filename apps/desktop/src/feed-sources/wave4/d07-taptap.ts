/** Retained-session reads of TapTap followed users, favorites, and browsing history. */
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, decimal } from './d01-transport.ts'

const ORIGIN = 'https://www.taptap.cn'
const FOLLOWING = '/webapiv2/feed/v7/list-with-user'
const FAVORITES = '/webapiv2/favorite/v2/by-me'
const HISTORY = '/webapiv2/history/v2/list-with-user'
const ACCOUNT = '/webapiv2/account-profile/v1/me'
const CLIENT = 'V=1&PN=WebApp&VN=0.1.0&LANG=zh_CN&PLT=PC'

interface TapItem {
  id: string
  title: string
  url?: string
  publishedAt?: string
  summary?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function followedMoment(row: Record<string, unknown> | undefined): TapItem | undefined {
  if (row?.type !== 'moment') return undefined
  const item = momentItem(record(row.moment))
  return item && row.identification === `moment:${item.id}` ? item : undefined
}

function momentItem(moment: Record<string, unknown> | undefined): TapItem | undefined {
  const id = decimal(moment?.id_str)
  const topic = record(moment?.topic)
  const summary = text(topic?.summary)
  const repost = text(record(record(moment?.repost)?.contents)?.raw_text)
  const title = text(topic?.title) ?? repost?.slice(0, 120) ?? summary?.slice(0, 120) ?? text(record(moment?.sharing)?.title)
  if (!id || !title) return undefined
  const stamp = moment?.publish_time || moment?.created_time
  const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 && stamp < 10_000_000_000
    ? new Date(stamp * 1000).toISOString() : undefined
  return { id, title, url: `${ORIGIN}/moment/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

function savedMoment(row: Record<string, unknown> | undefined): TapItem | undefined {
  const offline = record(row?.offline)
  if (offline?.can_view === false) {
    const id = decimal(offline.id_str ?? record(row?.moment)?.id_str)
    const title = text(offline.title)
    return id && title ? { id: `saved:moment:${id}`, title, summary: '已下架的收藏帖子' } : undefined
  }
  const item = momentItem(record(row?.moment))
  return item && { ...item, id: `saved:moment:${item.id}`, summary: item.summary ? `收藏帖子 · ${item.summary}` : '收藏帖子' }
}

function savedCollection(row: Record<string, unknown> | undefined): TapItem | undefined {
  const collection = record(row?.collection)
  const id = decimal(collection?.id_str ?? collection?.id)
  const owner = decimal(collection?.user_id)
  const title = text(collection?.name)
  if (!id || !title) return undefined
  return { id: `saved:collection:${id}`, title, summary: '收藏合集', ...(owner && { url: `${ORIGIN}/user/${owner}/collections/${id}` }) }
}

function savedHashtag(row: Record<string, unknown> | undefined): TapItem | undefined {
  const hashtag = record(row?.hashtag)
  const title = text(hashtag?.title)
  if (!title || title.length > 200 || title === '.' || title === '..') return undefined
  const slug = encodeURIComponent(title)
  const id = decimal(hashtag?.id_str ?? hashtag?.id) || slug
  return { id: `saved:hashtag:${id}`, title, url: `${ORIGIN}/hashtag/${slug}`, summary: '收藏话题' }
}

function savedEvent(row: Record<string, unknown> | undefined): TapItem | undefined {
  const event = record(row?.event)
  const id = decimal(event?.id_str ?? event?.id)
  const title = text(event?.title)
  const url = URL.parse(text(event?.web_url) ?? '', ORIGIN)
  if (!id || !title) return undefined
  return { id: `saved:event:${id}`, title, summary: '收藏活动',
    ...(url?.origin === ORIGIN && !url.username && !url.password && /^\/events?\//.test(url.pathname) && { url: url.href }) }
}

function historyItem(row: Record<string, unknown> | undefined, type: 'app' | 'moment'): TapItem | undefined {
  const entity = record(row?.[type])
  const offline = record(row?.offline_card)
  const target = type === 'app' ? savedGame(row) : momentItem(entity)
  const offlineId = decimal(type === 'app' ? offline?.id : offline?.id_str)
  const entityId = target?.id ?? offlineId
  const title = target?.title ?? text(offline?.title)
  const stamp = decimal(row?.time)
  const publishedAt = date(stamp, 1000)
  if (!entityId || !title || !publishedAt) return undefined
  const id = `view:${type}:${entityId}:${stamp}`
  const summary = type === 'app' ? '浏览历史 · 游戏' : '浏览历史 · 帖子'
  return { id, title, publishedAt, summary, ...(target?.url && entity?.can_view !== false && { url: target.url }) }
}

function savedGame(row: Record<string, unknown> | undefined): TapItem | undefined {
  const app = record(row?.app)
  const offline = record(row?.offline)
  const rawId = app?.id ?? offline?.id_str
  const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : text(rawId)
  const title = text(app?.title ?? offline?.title)
  if (!id || !/^[1-9]\d{0,15}$/.test(id) || !title) return undefined
  if (app) return { id, title, url: `${ORIGIN}/app/${id}` }
  return record(offline?.params)?.app_id === id ? { id, title, summary: '已下架的收藏游戏' } : undefined
}

function continuation(value: unknown, path: string, scope: Record<string, string>): URL | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const url = typeof value === 'string' && value.length <= 2048 ? URL.parse(value, ORIGIN) : null
  if (!url || url.origin !== ORIGIN || url.pathname !== path || url.username || url.password || url.hash
    || Object.entries(scope).some(([key, expected]) => {
      const values = url.searchParams.getAll(key)
      return values.length !== 1 || values[0] !== expected
    })) {
    throw new Error('TapTap returned an invalid account list continuation')
  }
  return url
}

async function readAccountList(
  sessionFetch: Parameters<LocalFeedReader>[0]['sessionFetch'],
  path: string, scope: Record<string, string>,
  parse: (row: Record<string, unknown> | undefined) => TapItem | undefined,
  pages = 2,
): Promise<TapItem[]> {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  let url: URL | undefined = new URL(path, ORIGIN)
  url.search = new URLSearchParams({ ...scope, [path === HISTORY ? 'from_cursor' : 'from']: '0', limit: '10' }).toString()
  const items = new Map<string, TapItem>()
  for (let page = 0; url && page < pages; page++) {
    const data = await accountData(sessionFetch, url)
    if (!Array.isArray(data.list)) throw new Error('TapTap rejected the account list')
    const rows = data.list.map(raw => parse(record(raw))).filter(item => item !== undefined)
    if (data.list.length && !rows.length) throw new Error('TapTap returned no recognizable account items')
    for (const item of rows) if (!items.has(item.id)) items.set(item.id, item)
    if (page + 1 === pages) break
    const next = continuation(data.next_page, path, scope)
    next?.searchParams.set('X-UA', CLIENT)
    url = next?.href === url.href ? undefined : next
  }
  return [...items.values()]
}

async function accountData(sessionFetch: typeof fetch, url: URL): Promise<Record<string, unknown>> {
  url.searchParams.set('X-UA', CLIENT)
  const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`TapTap returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const data = record(payload?.data)
  if (data?.error === 'access_denied') throw new FeedAuthRequiredError()
  if (payload?.success !== true || !data) throw new Error('TapTap rejected the account read')
  return data
}

async function verifyActor(sessionFetch: typeof fetch): Promise<string> {
  const account = await accountData(sessionFetch, new URL(ACCOUNT, ORIGIN))
  const actor = decimal(account.id_str ?? account.id)
  if (!actor) throw new Error('TapTap returned an invalid account identity')
  return actor
}

const accountCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: ORIGIN,
  authCookies: { url: ORIGIN, names: ['user_id'] },
  networkOrigins: [ORIGIN], maxRequests: 2, args: {},
  fields: { summary: 'summary', publishedAt: 'publishedAt' },
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

const readFollowing: LocalFeedReader = ({ sessionFetch }) =>
  readAccountList(sessionFetch, FOLLOWING, { type: 'follow', sub_type: 'follow_from_user' }, followedMoment)

const readLibrary: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await verifyActor(sessionFetch)
  const groups = await Promise.all([
    readAccountList(sessionFetch, FAVORITES, { type: 'app' }, savedGame),
    readAccountList(sessionFetch, FAVORITES, { type: 'moment' }, savedMoment, 1),
    readAccountList(sessionFetch, FAVORITES, { type: 'collection' }, savedCollection, 1),
    readAccountList(sessionFetch, FAVORITES, { type: 'hashtag' }, savedHashtag, 1),
    readAccountList(sessionFetch, FAVORITES, { type: 'event' }, savedEvent, 1),
    readAccountList(sessionFetch, HISTORY, { type: 'app' }, row => historyItem(row, 'app'), 1),
    readAccountList(sessionFetch, HISTORY, { type: 'moment' }, row => historyItem(row, 'moment'), 1),
  ])
  if (await verifyActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  // The shared item limit applies after this reader; give each nonempty tab a share.
  return Array.from({ length: Math.max(...groups.map(rows => rows.length)) }, (_, index) =>
    groups.flatMap(rows => rows[index] ? [rows[index]] : [])).flat()
}

/** Latest forum posts from the current TapTap account's followed users. */
export const tapFollowingCommand = {
  ...accountCommand,
  read: readFollowing,
} satisfies FeedCommand

/** Current TapTap favorites tabs and native game and post browsing history. */
export const tapFavoritesCommand = {
  ...accountCommand,
  authCookies: { ...accountCommand.authCookies, verifyActor },
  maxRequests: 10,
  read: readLibrary,
} satisfies FeedCommand
