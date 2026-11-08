/** Public feeds for wave 3 group c14. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const KAGGLE_ORIGIN = 'https://www.kaggle.com'
const KAGGLE_DATASETS = '/api/v1/datasets/list'
const KAGGLE_TOPICS = '/api/v1/discussions.DiscussionApiService/ListDatasetTopics'
const TOPIC_PAGE_SIZE = 20
const KAGGLE_HOTTEST = `${KAGGLE_ORIGIN}${KAGGLE_DATASETS}?sortBy=hottest&page=1`
const KAGGLE_PART = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/
const DATASET_REF = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/[A-Za-z0-9][A-Za-z0-9_-]{0,160}$/
const TOPIC_PATH = /^\/datasets\/([A-Za-z0-9][A-Za-z0-9_-]{0,80})\/([A-Za-z0-9][A-Za-z0-9_-]{0,160})\/discussion\/([1-9]\d{0,11})$/

function fields(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function wholeId(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  return String(value)
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message, { cause: error })
    throw error
  }
}

function utcInstant(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value)
  if (!match?.[1]) return undefined
  const fraction = match[2] ? `.${match[2].slice(0, 3).padEnd(3, '0')}` : ''
  const parsed = Date.parse(`${match[1]}${fraction}Z`)
  if (Number.isNaN(parsed)) return undefined
  return new Date(parsed).toISOString()
}

function parseKaggleDatasets(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Kaggle datasets'
  const rows = readJson(body, message)
  if (!Array.isArray(rows)) throw new Error(message)
  const seen = new Set<string>()
  const items = rows.flatMap((value): ParsedFeedItem[] => {
    const row = fields(value)
    const id = wholeId(row?.id)
    const title = text(row?.title)
    const ref = text(row?.ref)
    const publishedAt = utcInstant(row?.lastUpdated)
    if (!row || !id || !title || !ref || !DATASET_REF.test(ref) || !publishedAt || seen.has(id)) return []
    const url = `${KAGGLE_ORIGIN}/datasets/${ref}`
    const given = text(row.urlNullable)
    if (given && given !== url) return []
    seen.add(id)
    return [{ id, title, url, publishedAt }]
  })
  if (items.length === 0) throw new Error(message)
  return items
}

function parseKaggleTopics(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Kaggle dataset topics'
  const topics = fields(readJson(body, message))?.topics
  if (!Array.isArray(topics)) throw new Error(message)
  const seen = new Set<string>()
  const items = topics.flatMap((value): ParsedFeedItem[] => {
    const topic = fields(value)
    const id = wholeId(topic?.id)
    const title = text(topic?.title)
    const path = text(topic?.url)
    const publishedAt = utcInstant(topic?.postDate)
    const match = path ? TOPIC_PATH.exec(path) : undefined
    if (!topic || !id || !title || !publishedAt || !match || match[3] !== id || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `${KAGGLE_ORIGIN}${path}`, publishedAt }]
  })
  if (items.length === 0) throw new Error(message)
  return items
}

function kaggleResource(input: string, flow: FeedFlow): URL | undefined {
  if (flow === 'F5' && KAGGLE_PART.test(input)) {
    const url = new URL(KAGGLE_DATASETS, KAGGLE_ORIGIN)
    url.searchParams.set('sortBy', 'updated')
    url.searchParams.set('page', '1')
    url.searchParams.set('user', input)
    return url
  }
  if (flow !== 'F3') return undefined
  const slash = input.indexOf('/')
  if (slash <= 0 || slash !== input.lastIndexOf('/')) return undefined
  const owner = input.slice(0, slash)
  const slug = input.slice(slash + 1)
  if (!KAGGLE_PART.test(owner) || !KAGGLE_PART.test(slug)) return undefined
  const url = new URL(KAGGLE_TOPICS, KAGGLE_ORIGIN)
  url.searchParams.set('ownerSlug', owner)
  url.searchParams.set('datasetSlug', slug)
  return url
}

const userAgent = DEFAULT_USER_AGENT

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Kaggle', flow: 'F4', url: KAGGLE_HOTTEST, userAgent, parse: parseKaggleDatasets },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Kaggle', {
    input: 'query',
    flows: ['F3', 'F5'],
    format: 'json',
    fixedOrigin: KAGGLE_ORIGIN,
    resolve: kaggleResource,
    async readFixed(url, fetcher) {
      if (url.origin !== KAGGLE_ORIGIN) throw new Error('Invalid Kaggle resource')
      if (url.pathname === KAGGLE_DATASETS && url.searchParams.get('sortBy') === 'updated') {
        const user = url.searchParams.get('user')
        if (!user || !KAGGLE_PART.test(user)) throw new Error('Invalid Kaggle resource')
        const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': userAgent } })
        return parseKaggleDatasets(await response.text())
      }
      if (url.pathname !== KAGGLE_TOPICS) throw new Error('Invalid Kaggle resource')
      const owner = url.searchParams.get('ownerSlug')
      const slug = url.searchParams.get('datasetSlug')
      if (!owner || !slug || !KAGGLE_PART.test(owner) || !KAGGLE_PART.test(slug)) throw new Error('Invalid Kaggle resource')
      const endpoint = new URL(KAGGLE_TOPICS, KAGGLE_ORIGIN)
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': userAgent },
        body: JSON.stringify({
          ownerSlug: owner, datasetSlug: slug, sortBy: 'TOPIC_LIST_SORT_BY_RECENT', pageSize: TOPIC_PAGE_SIZE,
        }),
      })
      return parseKaggleTopics(await response.text())
    },
  }],
])
