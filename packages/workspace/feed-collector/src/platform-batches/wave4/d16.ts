/** Public Discourse topics, search, and post reads for the 小众软件 community. */
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const SOURCE = '小众软件社区'
const ORIGIN = 'https://meta.appinn.net'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function identity(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function searchResults(body: string): readonly ParsedFeedItem[] {
  const document = record(JSON.parse(body))
  const grouped = record(document?.grouped_search_result)
  if (grouped?.error || !Array.isArray(grouped?.post_ids) || !Array.isArray(document?.posts)) {
    throw new Error('Invalid Discourse search result')
  }
  if (!grouped.post_ids.length) return []
  if (!Array.isArray(document.topics)) throw new Error('Invalid Discourse search topics')

  const topics = new Map<string, string>()
  for (const value of document.topics) {
    const topic = record(value)
    const id = identity(topic?.id)
    const title = text(topic?.title)
    if (id && title) topics.set(id, title)
  }

  const posts = new Map<string, Record<string, unknown>>()
  for (const value of document.posts) {
    const post = record(value)
    const id = identity(post?.id)
    if (post && id) posts.set(id, post)
  }

  const result: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of grouped.post_ids) {
    const post = posts.get(identity(match) ?? '')
    const topic = identity(post?.topic_id)
    const number = identity(post?.post_number)
    if (!post || !topic || !number) throw new Error('Invalid Discourse search post')
    const title = topics.get(topic)
    if (!title) throw new Error('Invalid Discourse search topic')
    if (seen.has(topic)) continue
    seen.add(topic)
    const summary = text(post.blurb)
    const publishedAt = text(post.created_at)
    const path = number === '1' ? `/t/${topic}` : `/t/${topic}/${number}`
    result.push({ id: topic, title, url: new URL(path, ORIGIN).href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  return result
}

function postTarget(raw: string | undefined): { topic: string; post: string } | undefined {
  if (!raw || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.origin !== ORIGIN || url.username || url.password) return undefined
  if (url.search && !/^\?page=[1-9]\d{0,8}$/.test(url.search)) return undefined
  const path = /^\/t\/(?:[^/]*[^/\d][^/]*\/)?([1-9]\d{0,15})(?:\/([1-9]\d{0,15}))?\/?$/.exec(url.pathname)
  const topic = path?.[1]
  const post = path?.[2]
  if (!topic) return undefined
  const anchor = /^#post_([1-9]\d{0,15})$/.exec(url.hash)?.[1]
  if (url.hash && !anchor) return undefined
  if (anchor && post && anchor !== post) return undefined
  return { topic, post: post ?? anchor ?? '1' }
}

const LATEST_TOPICS = `${ORIGIN}/latest.rss`

/** Collect the forum's latest public topics in publisher order. */
export const wave4D16Routes: readonly FeedRoute[] = [{
  sourceName: SOURCE,
  flow: 'F3',
  url: LATEST_TOPICS,
  parse(body) {
    return parseFeed(body, LATEST_TOPICS).map((item) => {
      const target = postTarget(item.url)
      if (!target || target.post !== '1') throw new Error('Invalid Appinn topic feed')
      return { ...item, id: target.topic }
    })
  },
}]

/** Search the public 小众软件 forum through Discourse's ranked post search. */
export const wave4D16SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: SOURCE,
  flow: 'F3',
  resolve(query) {
    const url = new URL('/search.json', ORIGIN)
    url.searchParams.set('q', query)
    return url
  },
  parse: searchResults,
}]

/** Read the original post or the matched reply on the same fixed forum. */
export const wave4D16DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: SOURCE,
  resolve(item) {
    const target = postTarget(item.url)
    if (!target) return undefined
    const path = target.post === '1' ? `/t/${target.topic}.json` : `/t/${target.topic}/${target.post}.json`
    return new URL(path, ORIGIN)
  },
  parse(body, item) {
    const target = postTarget(item.url)
    if (!target) return undefined
    const document = record(JSON.parse(body))
    const posts = record(document?.post_stream)?.posts
    if (identity(document?.id) !== target.topic || !Array.isArray(posts)) return undefined
    for (const value of posts) {
      const post = record(value)
      if (identity(post?.topic_id) !== target.topic || identity(post?.post_number) !== target.post
        || post?.hidden === true || post?.deleted_at) continue
      const content = text(post?.cooked)
      return content ? { text: content, format: 'html' } : undefined
    }
    return undefined
  },
}]
