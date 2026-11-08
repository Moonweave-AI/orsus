/** The current Gelonghui account's followed authors, themes, and their recent public updates. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.gelonghui.com'
const maxUpdatesPerKind = 2

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function nativeId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) ? id : undefined
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

function profiles(rows: readonly unknown[], kind: 'author' | 'theme') {
  const result = new Map<string, { id: string; title: string; url: string }>()
  for (const value of rows.slice(0, kind === 'author' ? 12 : 20)) {
    const row = object(value)
    const id = nativeId(row?.id)
    const title = text(kind === 'author' ? row?.nick : row?.name, 512)
    if (!id || !title || result.has(id)) continue
    result.set(id, kind === 'author' ? { id: `author:${id}`, title, url: `${origin}/user/${id}` } : { id, title, url: `${origin}/theme/${id}` })
  }
  if (rows.length && !result.size) throw new Error('Invalid Gelonghui follows')
  return result
}

async function updates(fetcher: typeof fetch, id: string, kind: 'author' | 'theme') {
  const url = kind === 'author' ? new URL('/api/community/dynamic/my-dynamics/v2', origin) : new URL(`/api/theme/${id}/discussion/list`, origin)
  url.search = new URLSearchParams(kind === 'author' ? { article: 'true', userId: id, count: '6' } : { page: '1', pageSize: '10' }).toString()
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Gelonghui updates returned HTTP ${response.status}`)
  const payload = object(await response.json())
  const rows = kind === 'author' ? payload?.result : object(payload?.result)?.list
  if (payload?.statusCode !== 200 || !Array.isArray(rows)) throw new Error('Invalid Gelonghui updates')
  return rows.slice(0, 10).flatMap((value) => {
    const row = object(value)
    const post = nativeId(row?.id)
    const title = text(row?.title, 512) || (kind === 'theme' ? text(row?.content, 160) : '')
    const time = row?.createTimestamp
    if (!post || !title || typeof time !== 'number' || !Number.isSafeInteger(time) || time < 1_000_000_000 || time > 9_999_999_999
      || row?.reviewStatus !== 'approved' || row.status !== 1) return []
    const article = kind === 'author'
    const path = article ? `/p/${post}` : `/community/post/${post}`
    if (article ? row.type !== 2 || nativeId(object(row.user)?.id) !== id
    || object(row.statistic)?.isPay !== false || row.route !== origin + path
      : row.type !== 1 || nativeId(object(row.themeInfo)?.id) !== id || object(row.statistic)?.isPay === true
        || (row.route !== origin + path && row.route !== 'https://m.gelonghui.com' + path)) return []
    return [{ id: article ? post : `discussion:${post}`, title, url: origin + path, publishedAt: new Date(time * 1000).toISOString() }]
  })
}

const readFollowing: LocalFeedReader = async ({ page, fetch }) => {
  if (!page) throw new Error('Gelonghui requires a browser session')
  const accountSnapshot = (rosters: boolean) => page.evaluate(async (readRosters) => {
    if (location.origin !== 'https://www.gelonghui.com' || location.pathname !== '/') return { state: 'invalid' } as const
    const object = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const member = (value: unknown, key: string): unknown =>
      value !== null && (typeof value === 'object' || typeof value === 'function') ? Reflect.get(value, key) : undefined
    let app: unknown = Reflect.get(globalThis, '$nuxt')
    for (let attempt = 0; typeof member(app, '$http') !== 'function' && attempt < 24; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 125))
      app = Reflect.get(globalThis, '$nuxt')
    }
    const http = member(app, '$http')
    if (typeof http !== 'function') return { state: 'invalid' } as const
    const request = async (url: string, params?: object) => {
      const payload: unknown = await Reflect.apply(http, app, [{ url, method: 'get', timeout: 3000, params }])
      return Array.isArray(payload) ? object(payload[1]) : undefined
    }
    const actor = await request('/api/user/get/v2')
    if (actor?.statusCode === 403 || actor?.statusCode === 401) return { state: 'logged-out' } as const
    const identity = object(actor?.result)?.id
    const account = typeof identity === 'string' || typeof identity === 'number' ? String(identity) : ''
    if (actor?.statusCode !== 200 || !/^[1-9]\d{0,15}$/.test(account)) return { state: 'invalid' } as const
    if (!readRosters) return { state: 'ready', account, authors: [], themes: [] } as const
    const [authors, themes] = await Promise.all([
      request('/api/friendships/followings/v2', { userId: account, page: 1, count: 12 }),
      request('/api/theme/follow/list/v1'),
    ])
    if (themes?.statusCode === 403 || themes?.statusCode === 401) return { state: 'logged-out' } as const
    if (authors?.statusCode !== 200 || themes?.statusCode !== 200 || !Array.isArray(authors.result) || !Array.isArray(themes.result)) {
      return { state: 'invalid' } as const
    }
    const authorRows: readonly unknown[] = authors.result
    const themeRows: readonly unknown[] = themes.result
    return { state: 'ready', account,
      authors: authorRows.slice(0, 12).map((value) => {
        const row = object(value)
        return { id: row?.id, nick: row?.nick }
      }),
      themes: themeRows.slice(0, 20).map((value) => {
        const row = object(value)
        return { id: row?.id, name: row?.name }
      }),
    } as const
  }, rosters)
  const snapshot = await accountSnapshot(true)
  if (snapshot.state === 'logged-out') throw new FeedAuthRequiredError()
  if (snapshot.state !== 'ready') throw new Error('Gelonghui follows unavailable')
  const authors = profiles(snapshot.authors, 'author')
  const themes = profiles(snapshot.themes, 'theme')
  const articles = new Map<string, Awaited<ReturnType<typeof updates>>[number]>()
  for (const id of [...authors.keys()].slice(0, maxUpdatesPerKind)) {
    for (const row of await updates(fetch, id, 'author')) articles.set(row.id, row)
  }
  for (const id of [...themes.keys()].slice(0, maxUpdatesPerKind)) {
    for (const row of await updates(fetch, id, 'theme')) articles.set(row.id, row)
  }
  const after = await accountSnapshot(false)
  if (after.state === 'logged-out' || (after.state === 'ready' && after.account !== snapshot.account)) throw new FeedAuthRequiredError()
  if (after.state !== 'ready') throw new Error('Gelonghui account unavailable')
  return [...authors.values(), ...themes.values(), ...[...articles.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))]
}

/** Read current follows and the latest public posts for the first two of each kind. */
export const gelongFollowingFeed = defineFeedSource('格隆汇', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: `${origin}/`, args: {},
    authStorage: { origin, names: ['accessToken'] }, networkOrigins: [origin], maxRequests: maxUpdatesPerKind * 2,
    fields: { publishedAt: 'publishedAt' }, read: readFollowing,
  },
}, { loginUrl: `${origin}/theme/list` })
