/** Latest visible posts in a selected Nowcoder topic. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const WEB = 'https://www.nowcoder.com'
const API = 'https://gw-c.nowcoder.com'
const TOPIC = /^[a-f0-9]{32}$/i
const POST = /^[1-9][0-9]{0,19}$/
const DETAIL = '/api/sparta/subject/detail'
const NEWEST = '/api/sparta/subject/newest-content'
const PAGE_LIMIT = 2
const ITEM_LIMIT = 30

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function identity(value: unknown): string | undefined {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : undefined
}

function topicId(input: string): string | undefined {
  const url = URL.parse(input)
  const id = url
    ? url.origin === WEB && !url.username && !url.password && !url.search && !url.hash
      ? /^\/creation\/subject\/([^/]+)\/?$/.exec(url.pathname)?.[1]
      : undefined
    : input
  return id && TOPIC.test(id) ? id.toLowerCase() : undefined
}

function topicUrl(path: string, id: string, page?: number): URL {
  const url = new URL(path, API)
  url.searchParams.set('uuid', id)
  if (page !== undefined) url.searchParams.set('pageNo', String(page))
  return url
}

async function data(url: URL, fetcher: typeof fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Nowcoder topic returned HTTP ${response.status}`)
  const body = record(await response.json())
  if (body.success !== true || body.code !== 0) throw new Error('Invalid Nowcoder topic response')
  return record(body.data)
}

function parseItem(value: unknown): ParsedFeedItem | undefined {
  const row = record(value)
  const isDiscussion = row.contentType === 250
  if (!isDiscussion && row.contentType !== 74) return undefined
  const post = record(isDiscussion ? row.contentData : row.momentData)
  const postId = identity(post.id)
  const id = isDiscussion ? postId : text(post.uuid)
  if (!id || !postId || !POST.test(postId) || identity(row.contentId) !== postId || post.beMyOnly !== false
    || (isDiscussion ? post.entityType !== 8 : post.status !== 0 || !TOPIC.test(id))) return undefined
  const body = text(post.content)
  const title = text(post.title) ?? body?.slice(0, 160)
  if (!title) return undefined
  const published = isDiscussion ? post.createTime : post.createdAt
  const publishedAt = typeof published === 'number' && Number.isSafeInteger(published) && published >= 1_000_000_000_000
    && published < 10_000_000_000_000 ? new Date(published).toISOString() : undefined
  const richText = isDiscussion ? text(post.richText) : undefined
  const content = richText ? { text: richText, format: 'html' as const } : body ? { text: body, format: 'text' as const } : undefined
  const url = isDiscussion ? `${WEB}/discuss/${id}` : `${WEB}/feed/main/detail/${id}`
  return { id, title, url, ...(publishedAt && { publishedAt }), ...(content && { content }) }
}

/** Read up to two pages of the selected topic's newest public discussion posts and moments. */
export const nowcoderTopicUpdates: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'json', fixedOrigin: API, maxRequests: 1 + PAGE_LIMIT,
  resolve(input, flow) {
    const id = flow === 'F3' && topicId(input)
    return id ? topicUrl(DETAIL, id) : undefined
  },
  async readFixed(url, fetcher) {
    const id = url.searchParams.get('uuid')
    if (!id || !TOPIC.test(id) || url.href !== topicUrl(DETAIL, id).href) throw new Error('Invalid Nowcoder topic selection')
    const topic = await data(url, fetcher)
    if (topic.uuid !== id || !text(topic.content)) throw new Error('Unexpected Nowcoder topic identity')
    const items = new Map<string, ParsedFeedItem>()
    for (let page = 1; page <= PAGE_LIMIT; page++) {
      const result = await data(topicUrl(NEWEST, id, page), fetcher)
      const pages = result.totalPage
      if (!Array.isArray(result.records) || typeof pages !== 'number' || !Number.isSafeInteger(pages) || pages < 0) {
        throw new Error('Invalid Nowcoder topic page')
      }
      if (page === 1 && result.current === 0 && pages === 0 && result.records.length === 0) break
      if (result.current !== page || (result.records.length > 0 && page > pages)) throw new Error('Unexpected Nowcoder topic page')
      for (const value of result.records) {
        const item = parseItem(value)
        if (item && !items.has(item.id)) items.set(item.id, item)
        if (items.size >= ITEM_LIMIT) break
      }
      if (page >= pages || items.size >= ITEM_LIMIT) break
    }
    return [...items.values()]
  },
}
