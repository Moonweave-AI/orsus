/** Civitai Home recommendations, following, and bookmarks through its signed-in web application. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://civitai.com'
const PAGE_SIZE = 25
const MAX_PAGES = 4
const UPDATE_LIMIT = 10
const HOME_BLOCK_LIMIT = 4
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const INVALID = 'Invalid Civitai account response'
const authCookies = {
  url: ORIGIN,
  names: [['__Host-civ-token', '__Secure-civ-token', 'civ-token', '__Secure-civitai-token', 'civitai-token']],
  verifyActor,
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INVALID)
  return Object.fromEntries(Object.entries(value))
}

function positiveId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(INVALID)
  return value
}

async function json(fetcher: typeof fetch, url: URL): Promise<unknown> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Civitai returned HTTP ${response.status}`)
  return response.json()
}

async function identity(fetcher: typeof fetch, origin = ORIGIN): Promise<{ id: number; username: string }> {
  const value = object(await json(fetcher, new URL('/api/v1/me', origin)))
  const { username } = value
  if (typeof username !== 'string' || !USERNAME.test(username)) throw new Error(INVALID)
  return { id: positiveId(value.id), username }
}

async function verifyActor(fetcher: typeof fetch, origin: string): Promise<string> {
  return String((await identity(fetcher, origin)).id)
}

function publishedDate(value: unknown): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}

async function query(fetcher: typeof fetch, procedure: string, input: object): Promise<unknown> {
  const url = new URL(`/api/trpc/${procedure}`, ORIGIN)
  url.searchParams.set('input', JSON.stringify({ json: input }))
  const payload = object(await json(fetcher, url))
  return object(object(payload.result).data).json
}

const following: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const account = await identity(sessionFetch)
  const creators = new Map<number, { id: number; title: string; url: string; summary: string }>()
  let fullyListed = false
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = object(await query(sessionFetch, 'user.getList', { username: account.username, type: 'following', page, limit: PAGE_SIZE }))
    if (!Array.isArray(result.items) || result.currentPage !== page || typeof result.totalPages !== 'number'
      || !Number.isSafeInteger(result.totalPages) || result.totalPages < 0
      || (result.totalPages === 0 && (page !== 1 || result.items.length !== 0))) throw new Error(INVALID)
    for (const value of result.items) {
      const row = object(value)
      if (row.deletedAt) continue
      const id = positiveId(row.id)
      const title = row.username
      if (typeof title !== 'string' || !USERNAME.test(title)) throw new Error(INVALID)
      if (!creators.has(id)) creators.set(id, {
        id, title, url: `${ORIGIN}/user/${encodeURIComponent(title)}`, summary: 'Civitai · followed creator',
      })
    }
    if (page >= result.totalPages) {
      fullyListed = true
      break
    }
  }
  const updates = new Map<number, { id: string; title: string; url: string; summary: string; publishedAt?: string }>()
  if (creators.size) {
    const payload = object(await query(sessionFetch, 'model.getAll', { followed: true, sort: 'Newest', period: 'AllTime', limit: UPDATE_LIMIT }))
    if (!Array.isArray(payload.items)) throw new Error(INVALID)
    for (const value of payload.items) {
      const model = object(value)
      const creator = creators.get(positiveId(object(model.user).id))
      if (!creator) {
        if (fullyListed) throw new Error('Unexpected creator in Civitai followed model updates')
        continue
      }
      const id = positiveId(model.id)
      if (typeof model.name !== 'string' || !model.name.trim()) throw new Error(INVALID)
      const publishedAt = publishedDate(model.lastVersionAt)
      updates.set(id, {
        id: `model-${id}`, title: model.name.trim(), url: `${ORIGIN}/models/${id}`,
        summary: `Civitai · followed model update by ${creator.title}`, ...(publishedAt && { publishedAt }),
      })
      if (updates.size >= UPDATE_LIMIT) break
    }
  }
  if ((await identity(sessionFetch)).id !== account.id) throw new FeedAuthRequiredError()
  return [...updates.values(), ...creators.values()]
}

async function readCollection(fetcher: typeof fetch, collectionId: number, type: 'model' | 'article', maxPages: number) {
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const result = object(await query(fetcher, 'collection.getAllCollectionItems', {
      collectionId, limit: PAGE_SIZE, ...(cursor && { cursor }),
    }))
    if (!Array.isArray(result.collectionItems)) throw new Error(INVALID)
    for (const value of result.collectionItems) {
      const row = object(value)
      if (row.type !== type) throw new Error(INVALID)
      const data = object(row.data)
      const numericId = positiveId(data.id)
      const id = `${type}-${numericId}`
      const title = type === 'model' ? data.name : data.title
      if (typeof title !== 'string' || !title.trim()) throw new Error(INVALID)
      const publishedAt = publishedDate(row.createdAt)
      if (!items.has(id)) items.set(id, {
        id, title: title.trim(), url: `${ORIGIN}/${type}s/${numericId}`, ...(publishedAt && { publishedAt }),
      })
    }
    const next = result.nextCursor
    if (next === undefined || next === null) break
    if (typeof next !== 'string' || !next || next.length > 2048 || cursors.has(next)) throw new Error(INVALID)
    cursor = next
    cursors.add(next)
  }
  return [...items.values()]
}

const bookmarks: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const account = await identity(sessionFetch)
  const values = await query(sessionFetch, 'collection.getAllUser', { contributingOnly: false })
  if (!Array.isArray(values)) throw new Error(INVALID)
  const collections = new Map<'model' | 'article', number>()
  for (const value of values) {
    const row = object(value)
    if (row.mode !== 'Bookmark' || row.userId !== account.id) continue
    const type = row.type === 'Model' ? 'model' : row.type === 'Article' ? 'article' : undefined
    if (!type) continue
    if (collections.has(type)) throw new Error(INVALID)
    collections.set(type, positiveId(row.id))
  }
  const pages = await Promise.all([...collections].map(([type, id]) => readCollection(sessionFetch, id, type, MAX_PAGES)))
  if ((await identity(sessionFetch)).id !== account.id) throw new FeedAuthRequiredError()
  return pages.flat().sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
}

const featuredHome: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const account = await identity(sessionFetch)
  const blocks = await query(sessionFetch, 'homeBlock.getHomeBlocks', {})
  if (!Array.isArray(blocks)) throw new Error('Invalid Civitai Home block list')
  const featured = new Map<number, number>()
  for (const value of blocks) {
    const block = object(value)
    if (block.type !== 'FeaturedModelVersion') continue
    if (block.userId !== -1 && (block.userId !== account.id || object(block.source).userId !== -1)) {
      throw new Error('Unexpected Civitai featured Home block owner')
    }
    const id = positiveId(block.id)
    if (featured.has(id)) throw new Error('Duplicate Civitai featured Home block')
    featured.set(id, block.userId)
  }
  if (!featured.size || featured.size > HOME_BLOCK_LIMIT) throw new Error('Civitai featured Home blocks unavailable')
  const items = new Map<string, { id: string; title: string; url: string; summary: string; publishedAt?: string }>()
  for (const [blockId, blockOwner] of featured) {
    const block = object(await query(sessionFetch, 'homeBlock.getHomeBlock', { id: blockId }))
    if (block.id !== blockId || block.userId !== blockOwner || block.type !== 'FeaturedModelVersion' || !Array.isArray(block.featuredModels)) {
      throw new Error('Unexpected Civitai featured Home block')
    }
    for (const value of block.featuredModels) {
      const model = object(value)
      const numericId = positiveId(model.id)
      if (typeof model.name !== 'string' || !model.name.trim()) throw new Error('Invalid Civitai featured model')
      const id = `model-${numericId}`
      const publishedAt = publishedDate(model.lastVersionAt)
      if (!items.has(id)) items.set(id, {
        id, title: model.name.trim(), url: `${ORIGIN}/models/${numericId}`, summary: 'Civitai · Featured Models',
        ...(publishedAt && { publishedAt }),
      })
    }
  }
  if ((await identity(sessionFetch)).id !== account.id) throw new FeedAuthRequiredError()
  return [...items.values()]
}

/** Civitai’s provider-featured Home models, followed creators, and existing bookmark collections. */
export const civitaiAccountFeeds = defineFeedSource('Civitai', ORIGIN, {
  F1: {
    driver: 'local', browser: true, args: {}, origin: `${ORIGIN}/home`, authentication: 'required', authCookies,
    maxRequests: 3 + HOME_BLOCK_LIMIT, read: featuredHome,
  },
  F2: {
    driver: 'local', browser: true, args: {}, authentication: 'required', authCookies,
    maxRequests: 3 + MAX_PAGES, fields: { summary: 'summary', publishedAt: 'publishedAt' }, read: following,
  },
  F6: {
    driver: 'local', browser: true, args: {}, authentication: 'required', authCookies,
    maxRequests: 3 + MAX_PAGES * 2, fields: { publishedAt: 'publishedAt' }, read: bookmarks,
  },
}, { loginUrl: `${ORIGIN}/login` })
