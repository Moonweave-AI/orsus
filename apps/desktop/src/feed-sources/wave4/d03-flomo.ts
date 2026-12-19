/** Signed-in Flomo memo and revision reads using the platform web session. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const FLOMO = 'https://v.flomoapp.com'
const FLOMO_API = 'https://flomoapp.com'
const SLUG = /^[A-Za-z0-9_-]{1,128}$/
const REVISION_LIMIT = 100
const SEARCH_LIMIT = 8
const UPDATE_LIMIT = 30
type MemoOperation = 'detail' | 'versions' | 'identity' | 'updates'
const MAX_BODY_BYTES = 512 * 1024

const accountRead = {
  driver: 'local', browser: true, authentication: 'required', origin: `${FLOMO}/mine/`,
  authStorage: { origin: FLOMO, names: ['me'] },
  args: {},
} satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function signedUrl(slug: string, operation: MemoOperation): URL {
  const path = operation === 'identity' ? '/api/v1/user/me'
    : operation === 'updates' ? '/api/v1/memo/latest_updated_desc'
      : operation === 'versions' ? `/api/v2/memo/${slug}/versions` : `/api/v1/memo/${slug}`
  const url = new URL(path, FLOMO_API)
  // The publisher signs the public web request parameters separately from the account token.
  const params = new URLSearchParams({
    api_key: 'flomo_web', app_version: '4.0', platform: 'web',
    supports_video: '1', timestamp: String(Math.floor(Date.now() / 1000)), webp: '1',
    ...(operation === 'updates' && { tz: '8:0' }),
  })
  params.sort()
  const signingInput = [...params].map(([key, value]) => `${key}=${value}`).join('&')
  const signature = createHash('md5').update(`${signingInput}dbbc3dd73364b4084c3a69346e0ce2b2`).digest('hex')
  params.set('sign', signature)
  url.search = params.toString()
  return url
}

async function readMemoApi(page: IPage, slug: string, operation: MemoOperation): Promise<unknown> {
  const result = await page.evaluate(async ({ url, origin, api, limit, operation }) => {
    if (location.origin !== origin || new URL(url).origin !== api) throw new Error('Unexpected Flomo browser origin')
    if (location.pathname === '/login') return { status: 401 }
    let state: unknown
    try {
      state = JSON.parse(localStorage.getItem('me') ?? 'null')
    } catch (_storageError) {
      // Blocked storage or malformed Flomo session JSON resolves to HTTP 401.
      return { status: 401 }
    }
    const token = state && typeof state === 'object' && 'access_token' in state ? state.access_token : undefined
    if (typeof token !== 'string' || !token || token.length > 8192) return { status: 401 }
    const response = await fetch(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok || !response.body) return { status: response.status }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let size = 0
    let text = ''
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > limit) throw new Error('Flomo response too large')
        text += decoder.decode(part.value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    const value: unknown = JSON.parse(text + decoder.decode())
    if (operation === 'identity' && value && typeof value === 'object' && 'code' in value && 'data' in value) {
      return { status: response.status, value: { code: value.code, data: !!value.data } }
    }
    return { status: response.status, value }
  }, { url: signedUrl(slug, operation).href, origin: FLOMO, api: FLOMO_API, limit: MAX_BODY_BYTES, operation })
  if (result.status === 401) throw new FeedAuthRequiredError()
  if (!('value' in result)) throw new Error(`Flomo returned HTTP ${result.status}`)
  const payload = record(result.value)
  if (payload?.code === -10) throw new FeedAuthRequiredError()
  if (payload?.code !== 0 || !Object.hasOwn(payload, 'data')) throw new Error('Flomo memo is unavailable')
  return payload.data
}

function memoUrl(slug: string): string {
  return `${FLOMO}/mine/?memo_id=${slug}`
}

function memoSlug(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  const slug = url?.searchParams.get('memo_id')
  if (!url || url.origin !== FLOMO || url.pathname !== '/mine/' || url.username || url.password || !slug || !SLUG.test(slug)) {
    throw new Error('Invalid Flomo memo URL')
  }
  return slug
}

function memoTitle(html: string, slug: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || slug
}

async function readMemoItem(page: IPage, slug: string) {
  const memo = record(await readMemoApi(page, slug, 'detail'))
  if (memo?.slug !== slug || typeof memo.content !== 'string' || !memo.content.trim() || memo.deleted_at || memo.deleted_at_long) {
    throw new Error('Invalid or inaccessible Flomo memo')
  }
  return { id: slug, title: memoTitle(memo.content, slug), url: memoUrl(slug), content: { format: 'html' as const, text: memo.content.trim() } }
}

const readMemo: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.id !== 'string' || !SLUG.test(args.id)) throw new Error('Invalid Flomo memo')
  return [await readMemoItem(page, args.id)]
}

const searchMemos: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query.length > 200) throw new Error('Invalid Flomo memo search')
  const target = new URL('/mine', FLOMO)
  target.search = new URLSearchParams({ source: 'search', query }).toString()
  await page.goto(target.href)
  if (await readMemoApi(page, '', 'identity') !== true) throw new FeedAuthRequiredError()
  const selector = '.memos-list > .memo[data-slug]'
  const emptySelector = '.memos-list > .empty'
  await page.wait({ selector: `${selector}, ${emptySelector}` })
  const slugs = await page.evaluate(({ origin, query, selector, emptySelector, limit }) => {
    const url = new URL(location.href)
    if (url.origin !== origin || !/^\/mine\/?$/.test(url.pathname)
      || url.searchParams.get('source') !== 'search' || url.searchParams.get('query') !== query) {
      throw new Error('Flomo did not open the requested search')
    }
    const list = [...document.querySelectorAll(selector)].slice(0, limit).map(node => node.getAttribute('data-slug'))
    if (!list.length && !document.querySelector(emptySelector)) throw new Error('Missing Flomo memo search result')
    return list
  }, { origin: FLOMO, query, selector, emptySelector, limit: SEARCH_LIMIT })
  const found = new Set<string>()
  for (const slug of slugs) {
    if (!slug || !SLUG.test(slug)) throw new Error('Invalid Flomo memo search result')
    found.add(slug)
  }
  // The search page indexes cached notes. Resolve each ID through the current account before returning it.
  return Promise.all([...found].map(slug => readMemoItem(page, slug)))
}

function flomoTimestamp(value: unknown): number {
  if (typeof value !== 'string') return NaN
  // The web request selects UTC+8 for timestamps without an offset.
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? Date.parse(`${value.replace(' ', 'T')}+08:00`) : Date.parse(value)
}

const readUpdates: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Flomo updates require a browser page')
  const data = await readMemoApi(page, '', 'updates')
  if (!Array.isArray(data)) throw new Error('Invalid Flomo memo updates')
  const items = new Map<string, {
    id: string
    title: string
    url: string
    publishedAt: string
    content?: { format: 'html'; text: string }
  }>()
  for (const row of data) {
    const memo = record(row)
    const id = memo?.slug
    if (typeof id !== 'string' || !SLUG.test(id) || !memo) throw new Error('Invalid Flomo memo update')
    if (memo.deleted_at || memo.deleted_at_long) continue
    const updated = memo.updated_at_long
    const timestamp = typeof updated === 'number' && Number.isSafeInteger(updated) && updated >= 1e9 && updated < 1e10
      ? updated * 1000 : flomoTimestamp(memo.updated_at)
    if (!Number.isFinite(timestamp) || typeof memo.content !== 'string') throw new Error('Invalid Flomo memo update')
    const html = memo.content.trim()
    const publishedAt = new Date(timestamp).toISOString()
    const previous = items.get(id)
    if (previous && previous.publishedAt >= publishedAt) continue
    items.set(id, {
      id, title: memoTitle(html, id), url: memoUrl(id), publishedAt,
      ...(html && { content: { format: 'html', text: html } }),
    })
  }
  return [...items.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, UPDATE_LIMIT)
}

const readVersions: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Flomo versions require a browser page')
  const slug = memoSlug(args.url)
  const data = await readMemoApi(page, slug, 'versions')
  if (!Array.isArray(data)) throw new Error('Invalid Flomo memo versions')
  const results = new Map<string, {
    id: string
    title: string
    url: string
    publishedAt: string
    content?: { format: 'html'; text: string }
  }>()
  for (const value of data.slice(0, REVISION_LIMIT)) {
    const version = record(value)
    const revision = version?.revision_id
    const revisionId = typeof revision === 'number' || typeof revision === 'string' ? String(revision) : ''
    const time = version?.snapshot_at ?? version?.created_at2
    const timestamp = flomoTimestamp(time)
    if (!version || !SLUG.test(revisionId) || !Number.isFinite(timestamp)) throw new Error('Invalid Flomo memo version')
    const id = `${slug}:revision:${revisionId}`
    if (results.has(id)) continue
    const publishedAt = new Date(timestamp).toISOString()
    const html = version.can_restore !== false && typeof version.old_value === 'string' ? version.old_value.trim() : ''
    results.set(id, {
      id, title: html ? memoTitle(html, slug) : publishedAt, url: memoUrl(slug), publishedAt,
      ...(html && { content: { format: 'html', text: html } }),
    })
  }
  return [...results.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
}

/** Flomo's private memo updates, selected memo versions, search, and detail. */
export const flomoFeed = defineFeedSource('Flomo', FLOMO, {
  F5: { ...accountRead, read: readUpdates },
  F6: {
    ...accountRead,
    parameters: [{ name: 'url', required: true }],
    input: { kind: 'url', argument: 'url', pattern: 'https://v\\.flomoapp\\.com/mine/\\?memo_id=[A-Za-z0-9_-]{1,128}' },
    read: readVersions,
  },
}, {
  loginUrl: `${FLOMO}/login`,
  search: {
    flow: 'F6',
    command: {
      ...accountRead,
      parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '.{1,200}' },
      read: searchMemos,
    },
  },
  detail: {
    input: 'id',
    command: {
      ...accountRead,
      parameters: [{ name: 'id', required: true }],
      input: { kind: 'url', argument: 'id', pattern: '[A-Za-z0-9_-]{1,128}' },
      read: readMemo,
    },
  },
})
