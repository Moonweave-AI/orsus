/** Read the current Miyoushe web actor's followed posts, favorites, and browsing history. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, decimal, json, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://www.miyoushe.com'
const API = 'https://bbs-api.miyoushe.com'
const TIMELINE = `${ORIGIN}/ys/timeline`
const PROFILE = `${API}/user/wapi/getUserFullInfo`
const HISTORY = `${API}/painter/api/history/list?offset=`
const GAMES: Readonly<Record<string, string>> = {
  '1': 'bh3', '2': 'ys', '3': 'bh2', '4': 'wd', '5': 'dby', '6': 'sr', '8': 'zzz', '9': 'hna', '10': 'planet',
}
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ARTICLE = `https://www\\.miyoushe\\.com/(${Object.values(GAMES).join('|')})/article/([1-9][0-9]{0,30})`

const actor: FeedPageActor = {
  url: TIMELINE,
  async verifyActor(page) {
    const result = await page.evaluate(async (endpoint) => {
      const response = await fetch(endpoint, { headers: { accept: 'application/json' }, credentials: 'include', redirect: 'error' })
      if (response.status === 401) return { code: -100 }
      if (!response.ok) throw new Error('Miyoushe actor response is unavailable')
      const payload: unknown = await response.json()
      if (!payload || typeof payload !== 'object' || !('retcode' in payload)) throw new Error('Invalid Miyoushe actor response')
      const data = 'data' in payload ? payload.data : null
      const profile = data && typeof data === 'object' && 'user_info' in data ? data.user_info : null
      const uid = profile && typeof profile === 'object' && 'uid' in profile ? profile.uid : undefined
      return { code: payload.retcode, uid }
    }, PROFILE)
    if (result.code === -100) return null
    const id = decimal(result.uid)
    if (result.code !== 0 || !id) throw new Error('Miyoushe returned an invalid actor')
    return id
  },
}

async function read(fetch: typeof globalThis.fetch, url: string, referer?: string): Promise<Record<string, unknown>> {
  const payload = await json(fetch, url, 'Miyoushe', { headers: { accept: 'application/json', ...(referer && { referer }) } })
  if (payload.retcode === -100) throw new FeedAuthRequiredError()
  if (payload.retcode !== 0) throw new Error('Miyoushe rejected the account read')
  return record(payload.data)
}

function postItem(post: Record<string, unknown>) {
  const id = decimal(post.post_id)
  const title = text(post.subject)
  const game = GAMES[decimal(post.game_id)]
  if (!id || !title || !game) return undefined
  const milliseconds = Number(post.created_at) > 10_000_000_000
  const publishedAt = date(post.created_at, milliseconds ? 1 : 1000)
  return { id, title, url: `${ORIGIN}/${game}/article/${id}`, ...(publishedAt && { publishedAt }) }
}

function posts(data: Record<string, unknown>) {
  const rows = list(data.list, 'Miyoushe posts')
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  for (const row of rows) {
    const item = postItem(record(record(row).post))
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  if (rows.length && !items.size) throw new Error('Miyoushe returned no recognizable posts')
  return [...items.values()]
}

const following: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  return posts(await read(sessionFetch, `${API}/painter/wapi/timeline/list?gids=2&size=20&offset=`))
}

async function account(sessionFetch: typeof fetch): Promise<string> {
  const uid = decimal(record((await read(sessionFetch, PROFILE)).user_info).uid)
  if (!uid) throw new Error('Miyoushe returned an invalid signed-in actor')
  return uid
}

function history(data: Record<string, unknown>) {
  if (typeof data.status !== 'boolean') throw new Error('Miyoushe returned invalid browsing history status')
  const rows = list(data.list, 'Miyoushe browsing history').slice(0, 10)
  const items = new Map<string, { id: string; title: string; url?: string; summary: string; publishedAt: string; content?: string }>()
  for (const raw of rows) {
    const row = record(raw)
    const identity = record(row.id)
    const target = decimal(identity.item_id)
    const type = text(identity.item_type).toLowerCase()
    const stamp = decimal(row.view_at)
    const publishedAt = date(stamp, Number(stamp) > 10_000_000_000 ? 1 : 1000)
    if (!target || !publishedAt || (type !== 'post' && type !== 'instant')) throw new Error('Miyoushe returned an invalid history event')
    if (row.is_deleted === true) continue
    const id = `view:${type}:${target}:${stamp}`
    if (type === 'post') {
      const item = postItem(record(record(row.post).post))
      if (item?.id !== target) throw new Error('Miyoushe returned a different viewed post')
      items.set(id, { ...item, id, summary: '浏览历史 · 帖子', publishedAt })
    } else {
      const instant = record(record(row.instant).instant)
      if (decimal(instant.id) !== target) throw new Error('Miyoushe returned a different viewed update')
      const content = text(instant.content)
      items.set(id, { id, title: content.slice(0, 120) || '动态', summary: '浏览历史 · 动态', publishedAt,
        ...(content && { content }) })
    }
  }
  return [...items.values()]
}

const library: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const uid = await account(sessionFetch)
  const url = new URL('/post/wapi/userFavouritePost', API)
  url.search = new URLSearchParams({ size: '20', uid, offset: '' }).toString()
  const [saved, viewed] = await Promise.all([read(sessionFetch, url.href), read(sessionFetch, HISTORY)])
  if (await account(sessionFetch) !== uid) throw new FeedAuthRequiredError()
  return [...posts(saved).slice(0, 20), ...history(viewed)]
}

const searchPosts: LocalFeedReader = async ({ fetch, args }) => {
  const keyword = text(args.input)
  if (!new RegExp(`^${QUERY}$`).test(keyword)) throw new Error('Invalid Miyoushe search query')
  const params = new URLSearchParams({ keyword, size: '20' })
  return posts(await read(fetch, `${API}/painter/wapi/searchPosts?${params}`, TIMELINE)).slice(0, 20)
}

const detailPost: LocalFeedReader = async ({ fetch, args }) => {
  const input = text(args.input)
  const match = new RegExp(`^${ARTICLE}$`).exec(input)
  const game = match?.[1]
  const id = match?.[2]
  const gids = Object.entries(GAMES).find(([, value]) => value === game)?.[0]
  if (!id || !gids) throw new Error('Invalid Miyoushe article URL')
  const params = new URLSearchParams({ post_id: id, gids })
  const raw = record(record(await read(fetch, `${API}/post/wapi/getPostFull?${params}`, input)).post)
  const post = record(raw.post)
  const item = postItem(post)
  if (item?.id !== id || item.url !== input) throw new Error('Miyoushe returned a different article')
  const content = text(post.content)
  return [{ ...item, ...(content && { content }) }]
}

const publicCommand = {
  driver: 'local', browser: false, args: {}, networkOrigins: [API], maxRequests: 1,
  fields: { publishedAt: 'publishedAt', content: 'content', contentFormat: 'html' },
  parameters: [{ name: 'input', required: true }],
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

const session = {
  driver: 'local', browser: true, authentication: 'required', authPage: actor, origin: TIMELINE,
  networkOrigins: [API], args: {}, fields: { publishedAt: 'publishedAt' },
} as const

/** The signed-in actor's following and library, with public post search and article bodies. */
export const miyousheAccountFeed = defineFeedSource('米游社', ORIGIN, {
  F2: { ...session, read: following },
  F6: { ...session, read: library, maxRequests: 4, fields: { ...session.fields, summary: 'summary', content: 'content', contentFormat: 'text' } },
}, {
  loginUrl: TIMELINE,
  search: { flow: 'F4', command: { ...publicCommand, input: { kind: 'query', argument: 'input', pattern: QUERY }, read: searchPosts } },
  detail: { input: 'url', command: { ...publicCommand, input: { kind: 'url', argument: 'input', pattern: ARTICLE }, read: detailPost } },
})
