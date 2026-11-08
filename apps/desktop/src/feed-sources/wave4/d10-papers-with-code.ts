/** The Papers with Code successor's signed-in Following feed. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const PWC = 'https://paperswithcode.co'
const FOLLOWING = `${PWC}/api/v1/me/following`
const PAPER = /^\/paper\/(?:[1-9]\d{0,14}|\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?)$/
const KEY = /^(?:paper:[1-9]\d{0,14}|arxiv:\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?)$/
const PAGE_SIZE = 20
const MAX_PAGES = 4

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

async function verifyActor(fetcher: typeof fetch, origin: string): Promise<string> {
  const response = await fetcher(new URL('/api/v1/auth/me', origin), { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Papers with Code returned HTTP ${response.status}`)
  const { hf_subject: subject } = record(await response.json())
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 256) {
    throw new Error('Invalid Papers with Code account identity')
  }
  return subject
}

const following: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await verifyActor(sessionFetch, PWC)
  const limit = typeof args.limit === 'number' ? args.limit : PAGE_SIZE
  const items = new Map<string, { id: string; title: string; url: string; publishedAt: string; summary: string }>()
  for (let page = 0; page < MAX_PAGES && items.size < limit; page++) {
    const url = new URL(FOLLOWING)
    url.search = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) }).toString()
    const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Papers with Code returned HTTP ${response.status}`)
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new Error('Invalid Papers with Code Following')
    for (const value of rows) {
      const row = record(value)
      const { paper_key: key, title, published, summary } = row
      const path = typeof row.url === 'string' ? row.url : ''
      if (typeof key !== 'string' || !KEY.test(key) || !PAPER.test(path) || path !== `/paper/${key.split(':')[1]}`
        || typeof title !== 'string' || !title.trim() || typeof published !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(published)
        || typeof summary !== 'string') throw new Error('Invalid Papers with Code Following item')
      items.set(key, { id: key, title: title.trim(), url: PWC + path, publishedAt: published,
        summary: ['Papers with Code · Hugging Face successor · Following', summary.trim()].filter(Boolean).join('\n\n') })
    }
    if (rows.length < PAGE_SIZE) break
  }
  if (actor !== await verifyActor(sessionFetch, PWC)) throw new Error('Papers with Code account changed')
  return [...items.values()].slice(0, limit)
}

/** Retain the first-party OAuth session for native Following reads. */
export const papersWithCodeAccount = defineFeedSource('Papers with Code', PWC, {
  F2: {
    driver: 'local', browser: true, args: {}, parameters: [{ name: 'limit' }],
    authentication: 'required', authCookies: { url: PWC, names: [['pwc_shared_session', 'pwc_session']], verifyActor },
    maxRequests: MAX_PAGES + 2, fields: { publishedAt: 'publishedAt', summary: 'summary' }, read: following,
  },
}, { loginUrl: `${PWC}/api/v1/auth/hf/login` })
