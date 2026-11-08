/** Yuque's signed-in collections and document browsing history. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.yuque.com'
const ACTOR = '/api/mine'
const MARKS = '/api/mine/marks'
const RECENTS = '/api/recent/list'
const PAGE_SIZE = 20
const SLUG = /^[\w-]{1,160}$/u

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Yuque response record')
  return Object.fromEntries(Object.entries(value))
}

function identifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return typeof value === 'string' && /^[1-9]\d{0,19}$/u.test(value) ? value : undefined
}

function slug(value: unknown): string {
  if (typeof value !== 'string' || !SLUG.test(value)) throw new Error('Invalid Yuque document path')
  return value
}

function title(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid Yuque title')
  return value.trim()
}

async function readData(fetcher: typeof fetch, path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
  const url = new URL(path, ORIGIN)
  if (params) url.search = new URLSearchParams(params).toString()
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Yuque returned HTTP ${response.status}`)
  const payload: unknown = await response.json()
  const envelope = record(payload)
  if (envelope.status === 401 || envelope.status === 403) throw new FeedAuthRequiredError()
  if (typeof envelope.status === 'number' && envelope.status >= 400) throw new Error('Yuque request failed')
  return record(envelope.data)
}

async function verifyActor(fetcher: typeof fetch, origin: string): Promise<string> {
  if (origin !== ORIGIN) throw new FeedAuthRequiredError()
  const actor = await readData(fetcher, ACTOR)
  const id = identifier(actor.id)
  if (!id || typeof actor.login !== 'string' || !SLUG.test(actor.login)) throw new FeedAuthRequiredError()
  return id
}

function rows(payload: Record<string, unknown>, field: 'actions' | 'list'): readonly unknown[] {
  const list: unknown = payload[field]
  if (!Array.isArray(list) || list.length > PAGE_SIZE) throw new Error('Invalid Yuque collection list')
  return list
}

function savedItems(payload: Record<string, unknown>) {
  return rows(payload, 'actions').flatMap((value) => {
    const action = record(value)
    if (typeof action.target_type !== 'string') throw new Error('Invalid Yuque collection target type')
    if (action.target_type !== 'Book' && action.target_type !== 'Doc') return []
    const target = record(action.target)
    const group = slug(record(action.target_group).login)
    const path = action.target_type === 'Book'
      ? `${group}/${slug(target.slug)}`
      : `${group}/${slug(record(action.target_book).slug)}/${slug(target.slug)}`
    const id = identifier(action.id)
    if (!id) throw new Error('Invalid Yuque collection item ID')
    return [{ id: `favorite:${id}`, title: title(action.target_type === 'Book' ? target.name : target.title), url: `${ORIGIN}/${path}` }]
  })
}

function recentItems(payload: Record<string, unknown>) {
  return rows(payload, 'list').map((value) => {
    const doc = record(value)
    const id = identifier(doc.id)
    if (!id) throw new Error('Invalid Yuque history document ID')
    const book = record(doc.book)
    const owner = record(book.user)
    return {
      id: `recent:${id}`, title: title(doc.title),
      url: `${ORIGIN}/${slug(owner.login)}/${slug(book.slug)}/${slug(doc.slug)}`,
    }
  })
}

const readLibrary: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await verifyActor(sessionFetch, ORIGIN)
  const page = { offset: '0', limit: String(PAGE_SIZE) }
  const saved = savedItems(await readData(sessionFetch, MARKS, { ...page, type: 'all' }))
  const recent = recentItems(await readData(sessionFetch, RECENTS, { ...page, type: 'Doc', action: 'View' }))
  if (await verifyActor(sessionFetch, ORIGIN) !== actor) throw new FeedAuthRequiredError()
  return [...saved, ...recent]
}

/** Yuque F6 reads saved documents and knowledge bases plus the account's browsed documents. */
export const yuqueLibraryFeeds = [defineFeedSource('语雀知识库更新', ORIGIN, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {},
    // An inert provider page keeps collection out of the account's browsing history.
    origin: `${ORIGIN}/robots.txt`,
    authCookies: { url: ORIGIN, names: ['_yuque_session'], verifyActor },
    networkOrigins: [ORIGIN],
    maxRequests: 4,
    read: readLibrary,
  },
}, { loginUrl: `${ORIGIN}/login` })]
