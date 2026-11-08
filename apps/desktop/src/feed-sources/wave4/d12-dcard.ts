/** Dcard’s account following stream and public post lists. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, record, text } from './d01-transport.ts'

const DCARD = 'https://www.dcard.tw'
const ACCOUNT = `${DCARD}/my/following`
const API = `${DCARD}/service/api/v2`
const BOARD = /^[a-z0-9][a-z0-9_-]{0,63}$/iu
const HANDLE = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
const AUTHOR_INPUT = String.raw`(?:@?(${HANDLE})|https://www\.dcard\.tw/(?:@|%40)(${HANDLE})/?)`
const AUTHOR_SELECTION = new RegExp(`^${AUTHOR_INPUT}$`, 'u')
const LIMIT = 30
const FOLLOWING_PAGES = 2

const actor: FeedPageActor = {
  url: ACCOUNT,
  async verifyActor(page) {
    const id = await page.evaluate(async (endpoint) => {
      const response = await fetch(endpoint, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { accept: 'application/json' }, signal: AbortSignal.timeout(4000),
      })
      if (response.status === 401) return null
      if (!response.ok) throw new Error('Dcard account identity unavailable')
      const member: unknown = await response.json()
      return member && typeof member === 'object' && 'id' in member ? member.id : undefined
    }, `${API}/me`)
    if (id === null) return null
    const accountId = typeof id === 'number' && decimal(id)
    if (!accountId) throw new Error('Invalid Dcard member identity')
    return accountId
  },
}

function post(value: unknown, scope: 'following' | 'public', board = '') {
  const row = record(value)
  const id = decimal(row.id)
  const alias = text(row.forumAlias)
  const title = text(row.title)
  if (!id || !title || board && alias !== board) throw new Error('Invalid Dcard post identity')
  const author = text(row.personaUid)
  const url = BOARD.test(alias) ? `${DCARD}/f/${alias}/p/${id}`
    : scope === 'following' && row.forumAlias == null && BOARD.test(author) ? `${DCARD}/@${author}/post/${id}` : undefined
  if (!url) throw new Error('Invalid Dcard post address')
  const date = text(row.createdAt)
  const publishedAt = Number.isFinite(Date.parse(date)) ? date : undefined
  const summary = text(row.excerpt)
  return { id, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

function pageKey(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\x00-\x20\x7f]/u.test(value)) {
    throw new Error('Invalid Dcard following cursor')
  }
  return value
}

const following: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const headers = { accept: 'application/json', 'cache-control': 'no-cache' }
  const head = await json(sessionFetch, `${API}/subscribeFeeding/head`, 'Dcard following', { headers })
  let cursor = pageKey(head.head)
  const visited = new Set<string>()
  const items = new Map<string, ReturnType<typeof post>>()
  for (let index = 0; index < FOLLOWING_PAGES && items.size < LIMIT; index++) {
    if (visited.has(cursor)) throw new Error('Repeated Dcard following cursor')
    visited.add(cursor)
    const url = new URL(`${API}/subscribeFeeding/page`)
    url.searchParams.set('pageKey', cursor)
    const result = await json(sessionFetch, url, 'Dcard following', { headers })
    if (!Array.isArray(result.widgets)) throw new Error('Invalid Dcard following page')
    const widgets: readonly unknown[] = result.widgets
    for (const widget of widgets) {
      const entry = record(widget)
      const keys = Object.keys(entry)
      if (keys.length !== 1) throw new Error('Invalid Dcard following widget')
      const kind = keys[0]
      if (kind !== 'post' && kind !== 'mercury') continue
      const row = record(kind === 'post' ? entry.post : record(entry.mercury).post)
      if (row.deleted === true) continue
      const item = post(row, 'following')
      if (!items.has(item.id)) items.set(item.id, item)
      if (items.size === LIMIT) break
    }
    if (result.nextKey == null) break
    cursor = pageKey(result.nextKey)
  }
  return [...items.values()]
}

function dcardPosts(scope: 'board' | 'popular'): LocalFeedReader {
  return async ({ args, sessionFetch }) => {
    if (!sessionFetch) throw new Error('Dcard requires a browser window')
    const board = scope === 'board' ? text(args.board) : ''
    if (scope === 'board' && !BOARD.test(board)) throw new Error('Invalid Dcard board')
    const path = board ? `/service/api/v2/forums/${board}/posts` : '/service/api/v2/posts'
    const url = new URL(path, DCARD)
    url.search = new URLSearchParams({ popular: String(scope === 'popular'), limit: String(LIMIT) }).toString()
    const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Dcard posts returned HTTP ${response.status}`)
    const value: unknown = await response.json()
    if (!Array.isArray(value) || value.length > LIMIT) throw new Error('Invalid Dcard post list')
    const items = new Map<string, ReturnType<typeof post>>()
    for (const entry of value) {
      const item = post(entry, 'public', board)
      if (!items.has(item.id)) items.set(item.id, item)
    }
    return [...items.values()]
  }
}

const authorPosts: LocalFeedReader = async ({ args, page }) => {
  const selection = AUTHOR_SELECTION.exec(text(args.account))
  const handle = selection?.[1] ?? selection?.[2]
  if (!page || !handle) throw new Error('Dcard requires a public creator handle or profile URL')
  await page.goto(`${DCARD}/@${handle}`)
  return page.evaluate(({ origin, handle, limit }) => {
    const current = new URL(location.href)
    const path = (url: URL) => url.pathname.replace(/^\/%40/u, '/@')
    const selected = `/@${handle}`
    if (current.origin !== origin || path(current) !== selected || current.search || current.hash) {
      throw new Error('Dcard returned a different creator profile')
    }
    const profile = [...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === `@${handle}`)
    if (!profile || !document.title.includes(`(@${handle})`)) throw new Error('Dcard creator profile unavailable')
    const items = new Map<string, { id: string; title: string; url: string }>()
    const post = new RegExp(`^${selected}/post/([1-9]\\d{0,15})$`, 'u')
    for (const anchor of document.querySelectorAll('a[href]')) {
      const href = URL.parse(anchor.getAttribute('href') ?? '', current)
      if (!href || href.origin !== origin || href.username || href.password) continue
      const id = post.exec(path(href))?.[1]
      const title = (anchor.closest('h2') ?? anchor.querySelector('h2'))?.textContent.trim()
      if (!id || !title || items.has(id)) continue
      items.set(id, { id, title, url: `${origin}${selected}/post/${id}` })
      if (items.size === limit) break
    }
    if (!items.size) throw new Error('Dcard creator wall posts unavailable')
    return [...items.values()]
  }, { origin: DCARD, handle, limit: LIMIT })
}

/** Reads the signed-in Following stream, public board and popular posts, and one public creator wall. */
export const dcardPublicFeeds = defineFeedSource('Dcard', DCARD, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: ACCOUNT, authPage: actor,
    networkOrigins: [DCARD], maxRequests: FOLLOWING_PAGES + 1, args: {}, read: following,
  },
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', origin: `${DCARD}/f`, networkOrigins: [DCARD], args: {},
    input: { kind: 'community', argument: 'board', pattern: '[A-Za-z0-9][A-Za-z0-9_-]{0,63}' },
    parameters: [{ name: 'board', required: true }], read: dcardPosts('board'),
  },
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', origin: `${DCARD}/f`, networkOrigins: [DCARD], args: {},
    read: dcardPosts('popular'),
  },
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'account', pattern: AUTHOR_INPUT },
    parameters: [{ name: 'account', required: true }], read: authorPosts,
  },
}, { loginUrl: ACCOUNT })
