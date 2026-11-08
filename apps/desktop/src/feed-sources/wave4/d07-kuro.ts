/** Kuro's public topics and posts and signed-in Following feed. */
import { randomUUID } from 'node:crypto'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.kurobbs.com'
const API = 'https://api.kurobbs.com'
const GAME = 3
const TOPIC_ID = '[1-9][0-9]{0,15}'
const TOPIC_URL = `https://www\\.kurobbs\\.com/mc/topic/(${TOPIC_ID})`
const POST_URL = 'https://www\\.kurobbs\\.com/(mc|pns)/post/([1-9][0-9]{0,19})'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const AUTH_KEY = 'auth_token'
const VERSION = '3.3.3'
const fields = { publishedAt: 'publishedAt', summary: 'summary', content: 'content', contentFormat: 'text' } as const

interface Row {
  id: string
  title: string
  url: string
  publishedAt?: string
  summary?: string
  content?: string
}

interface WebClient {
  device: string
  distinct: string
  token?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function identity(value: unknown): string | undefined {
  const str = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return str && /^[1-9][0-9]{0,19}$/.test(str) ? str : undefined
}

function publicClient(): WebClient {
  const device = randomUUID().replaceAll('-', '')
  return { device, distinct: device }
}

async function api(fetch: typeof globalThis.fetch, path: string, params: Record<string, string>, client?: WebClient): Promise<unknown> {
  const url = new URL(path, API)
  const query = new URLSearchParams(params)
  if (!client) url.search = query.toString()
  const response = await fetch(url, client ? {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', source: 'h5', version: VERSION,
      devCode: client.device, distinct_id: client.distinct, ...(client.token && { token: client.token }) },
    body: query,
  } : { headers: { accept: 'application/json', version: VERSION } })
  if (client?.token && (response.status === 401 || response.status === 403)) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Kuro returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (client?.token && [220, 221, 222].some(code => code === payload?.code)) throw new FeedAuthRequiredError()
  if (payload?.code !== 200 || !('data' in payload)) throw new Error('Kuro rejected the read')
  return payload.data
}

function topic(raw: unknown): Row {
  const row = record(raw)
  const id = identity(row?.topicId)
  const title = text(row?.topicName)
  if (!id || !title || (row?.gameId !== undefined && row.gameId !== GAME)) throw new Error('Kuro returned an invalid topic')
  const summary = text(row?.remark)
  return { id, title, url: `${ORIGIN}/mc/topic/${id}`, ...(summary && { summary }) }
}

function topics(raw: unknown): Row[] {
  if (!Array.isArray(raw)) throw new Error('Kuro returned an invalid topic list')
  return [...new Map(raw.map((value) => {
    const row = topic(value)
    return [row.id, row] as const
  })).values()]
}

const hot: LocalFeedReader = async ({ fetch }) => topics(await api(fetch, '/forum/app/topic/hotlist', {
  gameId: String(GAME), type: '4', pageIndex: '1', pageSize: '20',
}))

const recommendations: LocalFeedReader = async ({ fetch }) => {
  const client = publicClient()
  const items = new Map<string, Row>()
  for (const [gameId, forumId] of [[GAME, 9], [2, 2]] as const) {
    const data = record(await api(fetch, '/forum/list', {
      gameId: String(gameId), forumId: String(forumId), pageIndex: '1', pageSize: '20', searchType: '3',
    }, client))
    if (!Array.isArray(data?.postList)) throw new Error('Kuro returned an invalid recommendation list')
    for (const raw of data.postList) {
      const post = record(raw)
      const item = post?.gameId === gameId ? listedPost(post) : undefined
      if (item && !items.has(item.id)) items.set(item.id, item)
    }
  }
  return [...items.values()]
}

const search: LocalFeedReader = async ({ fetch, args }) => {
  const keyword = text(args.input)
  if (!keyword || !new RegExp(`^${QUERY}$`).test(keyword)) throw new Error('Invalid Kuro search query')
  const params = { keyword, gameId: String(GAME), pageIndex: '1', pageSize: '20' }
  const matches = topics(await api(fetch, '/forum/app/topic/searchTopic', params))
  const data = record(await api(fetch, '/forum/search/v2/join', { ...params, searchType: '1' }, publicClient()))
  const posts = record(data?.post)?.postList
  if (!Array.isArray(posts)) throw new Error('Kuro returned an invalid post search')
  const distinct = new Map(matches.map(row => [row.id, row]))
  for (const raw of posts) {
    if (record(raw)?.gameId !== GAME) continue
    const post = listedPost(raw)
    if (post && !distinct.has(post.id)) distinct.set(post.id, post)
  }
  return [...distinct.values()]
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const detail: LocalFeedReader = async ({ fetch, args }) => {
  const url = text(args.input)
  const postTarget = url && new RegExp(`^${POST_URL}$`).exec(url)
  if (postTarget?.[2]) {
    const gameId = postTarget[1] === 'mc' ? GAME : 2
    const id = postTarget[2]
    const data = record(await api(fetch, '/forum/getPostDetail', { postId: id, gameId: String(gameId) }, publicClient()))
    const post = record(data?.postDetail)
    const parts = Array.isArray(post?.postContent) ? post.postContent : []
    const title = text(post?.postTitle) ?? parts.map(part => text(record(part)?.content)).find(Boolean)?.slice(0, 100)
    if (!post || identity(post.id) !== id || post.gameId !== gameId || !title) throw new Error('Kuro returned a different post')
    const content = text(post.postNewH5Content) ?? text(post.postH5Content)
    const publishedAt = date(post.createTimestamp)
    return [{ id, title, url, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
  }
  const id = url && new RegExp(`^${TOPIC_URL}$`).exec(url)?.[1]
  if (!id) throw new Error('Invalid Kuro topic ID')
  const item = topic(await api(fetch, '/forum/app/topic/detail', { gameId: String(GAME), topicId: id }))
  if (item.id !== id) throw new Error('Kuro returned a different topic')
  return [{ ...item, ...(item.summary && { content: escapeHtml(item.summary) }) }]
}

function date(value: unknown): string | undefined {
  const stamp = typeof value === 'string' && /^\d{13}$/.test(value) ? Number(value) : value
  return typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp >= 1_000_000_000_000 && stamp < 10_000_000_000_000
    ? new Date(stamp).toISOString() : undefined
}

function listedPost(value: unknown): Row | undefined {
  const row = record(value)
  const game = row?.gameId === GAME ? 'mc' : row?.gameId === 2 ? 'pns' : undefined
  const id = identity(row?.postId)
  const summary = text(row?.postContent)?.replace(/<\/?em>/g, '')
  const title = text(row?.postTitle) ?? summary?.slice(0, 100)
  if (!row || !game || !id || !title) return undefined
  const publishedAt = date(row.createTimestamp ?? row.publishTime)
  return { id, title, url: `${ORIGIN}/${game}/post/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

const following: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const client = await page.evaluate(({ origin, key }) => {
    if (location.origin !== origin) return null
    const token = localStorage.getItem(key)
    const device = localStorage.getItem('dc')
    const distinct = localStorage.getItem('distinct_id') || device
    return token && device && distinct ? { token, device, distinct } : null
  }, { origin: ORIGIN, key: AUTH_KEY })
  if (!client || client.token.length > 4096 || /[\r\n\0]/.test(client.token)
    || !/^[A-Za-z0-9]{16,128}$/.test(client.device) || !/^[A-Za-z0-9-]{8,128}$/.test(client.distinct)) throw new FeedAuthRequiredError()
  const items = new Map<string, Row>()
  for (let pageIndex = 1; pageIndex <= 2; pageIndex++) {
    const data = record(await api(sessionFetch, '/forum/dynamic/list', { pageIndex: String(pageIndex), pageSize: '10' }, client))
    if (!Array.isArray(data?.dynamic)) throw new Error('Kuro returned an invalid following list')
    let valid = 0
    for (const entry of data.dynamic) {
      const post = listedPost(entry)
      if (!post) continue
      valid++
      if (!items.has(post.id)) items.set(post.id, post)
    }
    if (data.dynamic.length && !valid) throw new Error('Kuro returned no recognizable followed posts')
    if (data.dynamic.length < 10) break
  }
  return [...items.values()]
}

const publicCommand = { driver: 'local', browser: false, args: {}, networkOrigins: [API], fields } as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

/** Source descriptor with public Wuthering Waves topic and post reads and account following updates. */
export const kuroCommunityFeed = defineFeedSource('库街区', ORIGIN, {
  F1: { ...publicCommand, read: recommendations, maxRequests: 2 },
  F2: {
    driver: 'local', browser: true, origin: ORIGIN, authentication: 'required',
    authStorage: { origin: ORIGIN, names: [AUTH_KEY] }, networkOrigins: [API], maxRequests: 2,
    args: {}, fields, read: following,
  },
  F4: { ...publicCommand, read: hot },
}, {
  loginUrl: `${ORIGIN}/mc/follows-list`,
  search: { flow: 'F4', command: {
    ...publicCommand, read: search, maxRequests: 2, parameters: [{ name: 'input', required: true }],
    input: { kind: 'query', argument: 'input', pattern: QUERY },
  } },
  detail: { input: 'url', command: {
    ...publicCommand, read: detail, parameters: [{ name: 'input', required: true }], fields: { ...fields, contentFormat: 'html' },
    input: { kind: 'url', argument: 'input', pattern: `${TOPIC_URL}|${POST_URL}` },
  } },
})
