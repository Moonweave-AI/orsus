/** Kaggle dataset forum topics and threaded comments from its public discussion service. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://www.kaggle.com'
const SERVICE = '/api/v1/discussions.DiscussionApiService/'
const DATASET = '([A-Za-z0-9][A-Za-z0-9_-]{0,80})/([A-Za-z0-9][A-Za-z0-9_-]{0,160})'
const RESOURCE = new RegExp(`^${DATASET}(?:/([1-9][0-9]{0,11}))?$`)
const TOPIC_PATH = new RegExp(`^/datasets/${DATASET}/discussion/([1-9][0-9]{0,11})$`)
const MAX_PAGES = 4
const PAGE_SIZE = 25
const ITEM_LIMIT = 100
const INVALID = 'Invalid Kaggle dataset discussion response'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INVALID)
  return Object.fromEntries(Object.entries(value))
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function identifier(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(INVALID)
  return String(value)
}

function date(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error(INVALID)
  return new Date(value).toISOString()
}

function topicItem(value: unknown, owner: string, dataset: string): ParsedFeedItem {
  const topic = object(value)
  const id = identifier(topic.id)
  const title = string(topic.title)
  const path = string(topic.url)
  const match = path && TOPIC_PATH.exec(path)
  if (!title || !match || match[1] !== owner || match[2] !== dataset || match[3] !== id) throw new Error(INVALID)
  const content = string(topic.content)
  return {
    id, title, url: `${ORIGIN}${path}`, publishedAt: date(topic.postDate),
    ...(content && { content: { text: content, format: 'html' } }),
  }
}

function resolve(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3') return undefined
  const matched = RESOURCE.exec(input)
  if (!matched?.[1] || !matched[2]) return undefined
  const [, owner, dataset, id] = matched
  const url = new URL(SERVICE + (id ? 'GetTopic' : 'ListDatasetTopics'), ORIGIN)
  url.searchParams.set('ownerSlug', owner)
  url.searchParams.set('datasetSlug', dataset)
  if (id) url.searchParams.set('id', id)
  return url
}

async function rpc(fetcher: typeof fetch, operation: string, parameters: object): Promise<Record<string, unknown>> {
  const response = await fetcher(new URL(SERVICE + operation, ORIGIN), {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: JSON.stringify(parameters),
  })
  if (!response.ok) throw new Error(`Kaggle returned HTTP ${response.status}`)
  return object(await response.json())
}

async function collectPages(
  fetcher: typeof fetch, operation: string, listKey: 'topics' | 'comments', input: object,
  add: (rows: readonly unknown[]) => boolean,
): Promise<void> {
  let pageToken: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = await rpc(fetcher, operation, { ...input, pageSize: PAGE_SIZE, ...(pageToken && { pageToken }) })
    // The API's protobuf JSON encoder may omit an empty repeated field.
    const rows = payload[listKey]
    if (rows !== undefined && !Array.isArray(rows)) throw new Error(INVALID)
    if (rows === undefined && Object.keys(payload).some(key => key !== 'totalCount' && key !== 'nextPageToken')) throw new Error(INVALID)
    if (add(rows ?? [])) return
    const next = payload.nextPageToken
    if (next === undefined || next === '') return
    if (typeof next !== 'string' || next.length > 2048 || seen.has(next)) throw new Error(INVALID)
    pageToken = next
    seen.add(next)
  }
}

function addComments(rows: readonly unknown[], topic: ParsedFeedItem, items: Map<string, ParsedFeedItem>): boolean {
  const stack: unknown[] = [...rows].reverse()
  while (stack.length) {
    const comment = object(stack.pop())
    const id = `comment-${identifier(comment.id)}`
    const content = string(comment.content)
    const author = string(comment.authorName)
    if (!content || !author) throw new Error(INVALID)
    if (!items.has(id)) {
      items.set(id, {
        id, title: `${author} · ${topic.title}`, ...(topic.url && { url: topic.url }), publishedAt: date(comment.postDate),
        content: { text: content, format: 'html' },
      })
    }
    if (items.size === ITEM_LIMIT) return true
    if (comment.replies !== undefined) {
      if (!Array.isArray(comment.replies)) throw new Error(INVALID)
      for (const reply of comment.replies.toReversed()) stack.push(reply)
    }
  }
  return false
}

async function readFixed(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const owner = url.searchParams.get('ownerSlug') ?? ''
  const dataset = url.searchParams.get('datasetSlug') ?? ''
  const id = url.searchParams.get('id')
  const expected = resolve(id ? `${owner}/${dataset}/${id}` : `${owner}/${dataset}`, 'F3')
  if (!expected || url.href !== expected.href) throw new Error(INVALID)
  const items = new Map<string, ParsedFeedItem>()
  if (id) {
    const topic = topicItem((await rpc(fetcher, 'GetTopic', { id: Number(id) })).topic, owner, dataset)
    if (topic.id !== id) throw new Error(INVALID)
    items.set(id, topic)
    await collectPages(fetcher, 'ListComments', 'comments', { topicId: Number(id) }, rows => addComments(rows, topic, items))
  } else {
    await collectPages(fetcher, 'ListDatasetTopics', 'topics', {
      ownerSlug: owner, datasetSlug: dataset, sortBy: 'TOPIC_LIST_SORT_BY_RECENT',
    }, (rows) => {
      for (const value of rows) {
        const topic = topicItem(value, owner, dataset)
        if (!items.has(topic.id)) items.set(topic.id, topic)
      }
      return items.size >= ITEM_LIMIT
    })
  }
  return [...items.values()].slice(0, ITEM_LIMIT)
}

/** Read topics for owner/dataset, or a topic and its comments for owner/dataset/topic-id. */
export const kaggleDiscussions: FeedInputAdapter = {
  input: 'query', flows: ['F3'], format: 'json', fixedOrigin: ORIGIN, maxRequests: MAX_PAGES + 1,
  resolve, readFixed,
}

function retainedTopic(item: Pick<ParsedFeedItem, 'id' | 'url'>) {
  const url = item.url && URL.parse(item.url)
  const match = url && url.origin === ORIGIN && !url.username && !url.password && TOPIC_PATH.exec(url.pathname)
  return match && match[3] === item.id ? match : undefined
}

/** Read the provider's complete topic body for a retained Kaggle discussion link. */
export const kaggleTopicDetail: NativeFeedDetailRoute = {
  sourceName: 'Kaggle',
  resolve(item, flow) {
    return flow === 'F3' && retainedTopic(item) ? new URL(SERVICE + 'GetTopic', ORIGIN) : undefined
  },
  postJson(item) {
    return retainedTopic(item) ? JSON.stringify({ id: Number(item.id) }) : undefined
  },
  parse(body, item) {
    const ref = retainedTopic(item)
    if (!ref?.[1] || !ref[2]) return undefined
    const topic = topicItem(object(JSON.parse(body)).topic, ref[1], ref[2])
    return topic.id === item.id ? topic.content : undefined
  },
}
