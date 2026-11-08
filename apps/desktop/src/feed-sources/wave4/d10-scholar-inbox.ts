/** Scholar Inbox's digest, email subscription, weekly popular papers, and selected collections. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const WEB = 'https://www.scholar-inbox.com'
const API = 'https://api.scholar-inbox.com'
const ACTOR = '/api/session_info'
const DIGEST = '/api/'
const SETTINGS = '/api/settings'
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
const COLLECTION_INDEX = '/api/get_all_user_collections'
const COLLECTION_PAPERS = '/api/get_collections'
const COLLECTION_LIMIT = 5
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

type Paper = { id: string; title: string; url: string; summary: string; publishedAt?: string }

function object(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function identifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) && value !== '0') return value
  return undefined
}

async function request(fetcher: typeof fetch, origin: string, path: string, body?: string): Promise<Record<string, unknown>> {
  const response = await fetcher(new URL(path, origin), body === undefined
    ? { headers: { accept: 'application/json' } }
    : { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok && response.status !== 403) throw new Error(`Scholar Inbox returned HTTP ${response.status}`)
  const payload = object(await response.json())
  if (response.status === 403) {
    if (payload?.error === 'Invalid session' || payload?.error === 'Authentication required') throw new FeedAuthRequiredError()
    throw new Error('Scholar Inbox returned HTTP 403')
  }
  if (!payload) throw new Error('Invalid Scholar Inbox response')
  return payload
}

async function actor(fetcher: typeof fetch, origin: string): Promise<string> {
  const payload = await request(fetcher, origin, ACTOR)
  const id = identifier(payload.user_id)
  if (payload.is_logged_in !== true || !id) throw new FeedAuthRequiredError()
  return id
}

function paperUrl(row: Record<string, unknown>): string | undefined {
  const file = text(row.cache_file_name)?.replace(/\.pdf$/i, '')
  if (file && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,239}$/.test(file)) return `${WEB}/paper/${file}`
  const arxiv = text(row.arxiv_id)
  if (arxiv && /^(?:[a-z][a-z.-]*\/\d{7}|\d{4}\.\d{4,5})(?:v[1-9]\d*)?$/i.test(arxiv)) {
    return `https://arxiv.org/abs/${arxiv}`
  }
  const doi = text(row.arxives_doi)
  if (doi && /^10\.\d{4,9}\/[A-Z0-9_.;():/+-]{1,220}$/i.test(doi)) {
    return `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`
  }
  return undefined
}

function paper(value: unknown, summary: string): Paper | undefined {
  const row = object(value)
  if (!row) return undefined
  const id = identifier(row.paper_id)
  const title = text(row.title)
  const url = paperUrl(row)
  if (!id || !title || !url) return undefined
  const publishedAt = typeof row.publication_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.publication_date)
    && Number.isFinite(Date.parse(row.publication_date)) ? row.publication_date : undefined
  return { id, title, url, summary, ...(publishedAt && { publishedAt }) }
}

function limit(args: Readonly<Record<string, unknown>>): number {
  return typeof args.limit === 'number' && Number.isSafeInteger(args.limit) && args.limit > 0
    ? Math.min(args.limit, MAX_LIMIT) : DEFAULT_LIMIT
}

function papers(rows: readonly unknown[], summary: string, count: number): Paper[] {
  const items = new Map<string, Paper>()
  for (const row of rows) {
    const item = paper(row, summary)
    if (item && !items.has(item.id)) items.set(item.id, item)
    if (items.size >= count) break
  }
  if (rows.length && !items.size) throw new Error('No readable Scholar Inbox papers')
  return [...items.values()]
}

function digest(section: 'digest_df' | 'trending', summary: string): LocalFeedReader {
  return async ({ sessionFetch, args }) => {
    if (!sessionFetch) throw new FeedAuthRequiredError()
    const id = await actor(sessionFetch, API)
    const payload = await request(sessionFetch, API, DIGEST)
    const rows = payload[section]
    if (payload.success !== true || !Array.isArray(rows)) throw new Error('Invalid Scholar Inbox digest')
    const items = papers(rows, summary, limit(args))
    if (await actor(sessionFetch, API) !== id) throw new FeedAuthRequiredError()
    return items
  }
}

const subscription: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actorId = await actor(sessionFetch, API)
  const settings = await request(sessionFetch, API, SETTINGS)
  const flags = settings.digest_flags
  const unsubscribed = settings.unsubscribed
  if (settings.success !== true || identifier(settings.user_id) !== actorId
    || (typeof unsubscribed !== 'boolean' && unsubscribed !== 0 && unsubscribed !== 1)
    || !Array.isArray(flags) || flags.length !== WEEKDAYS.length
    || !flags.every(flag => typeof flag === 'boolean' || flag === 0 || flag === 1)) {
    throw new Error('Invalid Scholar Inbox digest subscription')
  }
  const days = WEEKDAYS.filter((_, index) => flags[index] === true || flags[index] === 1)
  const items = !unsubscribed && days.length
    ? await subscribedPapers(sessionFetch, days, limit(args)) : []
  if (await actor(sessionFetch, API) !== actorId) throw new FeedAuthRequiredError()
  return items
}

async function subscribedPapers(fetcher: typeof fetch, days: readonly string[], count: number): Promise<Paper[]> {
  const { success, digest_df: rows, first_paper_id_below_decision_boundary: cutoff } = await request(fetcher, API, DIGEST)
  if (success !== true || !Array.isArray(rows)) throw new Error('Invalid Scholar Inbox subscription digest')
  const cutoffId = identifier(cutoff)
  if (cutoff !== null && !cutoffId) throw new Error('Invalid Scholar Inbox recommendation boundary')
  const boundary = cutoffId ? rows.findIndex(row => identifier(object(row)?.paper_id) === cutoffId) : rows.length
  if (boundary < 0) throw new Error('Invalid Scholar Inbox recommendation boundary')
  return papers(rows.slice(0, boundary), `Scholar Inbox · active subscription digest · delivery weekdays: ${days.join(', ')}`, count)
}

const collections: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actorId = await actor(sessionFetch, API)
  const { collections: entries } = await request(sessionFetch, API, COLLECTION_INDEX)
  if (!Array.isArray(entries)) throw new Error('Invalid Scholar Inbox collection list')
  const selected = new Map<string, { id: string | number; name: string }>()
  for (const entry of entries) {
    const row = object(entry)
    if (row?.selected !== true) continue
    const key = identifier(row.id)
    const name = text(row.label) ?? text(row.name)
    if (!key || !name || (typeof row.id !== 'string' && typeof row.id !== 'number')) throw new Error('Invalid selected Scholar Inbox collection')
    selected.set(key, { id: row.id, name })
    if (selected.size >= COLLECTION_LIMIT) break
  }
  const items: Paper[] = []
  if (selected.size) {
    const body = JSON.stringify({ collection_ids: [...selected.values()].map(entry => entry.id) })
    const data = await request(sessionFetch, API, COLLECTION_PAPERS, body)
    if (data.success !== true || !Array.isArray(data.collections) || data.collections.length !== selected.size) {
      throw new Error('Invalid Scholar Inbox collection papers')
    }
    const count = limit(args)
    for (const value of data.collections) {
      const row = object(value)
      const key = identifier(row?.id)
      const collection = key ? selected.get(key) : undefined
      if (!key || !collection || !Array.isArray(row?.papers)) throw new Error('Unexpected Scholar Inbox collection')
      selected.delete(key)
      if (items.length >= count) continue
      const result = papers(row.papers, `Scholar Inbox · ${collection.name}`, count - items.length)
      items.push(...result.map(item => ({ ...item, id: `${key}:${item.id}` })))
    }
  }
  if (await actor(sessionFetch, API) !== actorId) throw new FeedAuthRequiredError()
  return items
}

const common = {
  driver: 'local', browser: true, authentication: 'required', args: {},
  networkOrigins: [API], authCookies: { url: API, names: ['session'], verifyActor: actor },
  fields: { summary: 'summary', publishedAt: 'publishedAt' },
  parameters: [{ name: 'limit' }],
} as const

/** The Scholar Inbox pages requiring a signed-in provider session. */
export const scholarInboxAccountFeeds = defineFeedSource('Scholar Inbox', WEB, {
  F1: {
    ...common, origin: `${WEB}/digest`, maxRequests: 3,
    read: digest('digest_df', 'Scholar Inbox · personalized digest'),
  },
  F2: {
    ...common, origin: `${WEB}/digest`, maxRequests: 4,
    read: subscription,
  },
  F4: {
    ...common, origin: `${WEB}/digest`, maxRequests: 3,
    read: digest('trending', 'Scholar Inbox · most read in your categories over the past week'),
  },
  F6: {
    ...common, origin: `${WEB}/collections`, maxRequests: 4, read: collections,
  },
}, { loginUrl: `${WEB}/login` })
