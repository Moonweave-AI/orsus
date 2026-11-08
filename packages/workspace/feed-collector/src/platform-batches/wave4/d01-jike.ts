/** Public Jike circle and creator posts with retained original-post reads. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const origin = 'https://m.okjike.com'
const postId = /^[a-f0-9]{24}$/i
const username = /^[A-Za-z0-9_-]{1,80}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function pageData(body: string): Record<string, unknown> {
  const state = /<script id="__NEXT_DATA__" type="application\/json">([^<]*)<\/script>/i.exec(body)?.[1]
  if (!state) throw new Error('Jike public page data is unavailable')
  return record(record(record(JSON.parse(state)).props).pageProps)
}

function parseJikePage(body: string, route: 'topics' | 'users', selected: string): readonly ParsedFeedItem[] {
  const data = pageData(body)
  const topic = route === 'topics'
  const actual = text(topic ? record(data.topic).id : record(data.user).username)
  if (actual.toLowerCase() !== selected.toLowerCase() || !Array.isArray(data.posts)) {
    throw new Error('Jike did not return the selected circle or creator')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of data.posts.slice(0, 30)) {
    const item = record(value)
    const id = text(item.id)
    const path = item.type === 'ORIGINAL_POST' ? 'originalPost' : item.type === 'REPOST' ? 'repost' : undefined
    const owner = text(topic ? record(item.topic).id : record(item.user).username)
    if (item.status !== 'NORMAL' || owner.toLowerCase() !== actual.toLowerCase() || !postId.test(id) || !path) continue
    const target = record(item.target)
    const content = [text(item.content), target.status === 'NORMAL' ? text(target.content) : ''].filter(Boolean).join('\n\n')
    const title = content.split('\n')[0]?.slice(0, 200) || text(record(item.user).screenName) || id
    const time = Date.parse(text(item.createdAt))
    items.set(id, {
      id, title, url: 'https://web.okjike.com/' + path + '/' + id,
      ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
      ...(content && { content: { text: content, format: 'text' } }),
    })
  }
  if (!items.size && data.posts.length) throw new Error('Jike public page has no matching posts')
  return [...items.values()]
}

function originalPost(value: string): { url: URL; id: string } | undefined {
  const url = URL.parse(value)
  const id = url?.origin === origin && !url.username && !url.password
    ? /^\/originalPosts\/([a-f0-9]{24})\/?$/.exec(url.pathname)?.[1] : undefined
  return id ? { id, url: new URL('/originalPosts/' + id, origin) } : undefined
}

/** No verified native hot-post feed is registered for Jike. */
export const jikeDailyRoutes: readonly FeedRoute[] = []

/** Read an exact original post retained before the editorial-selection feed was removed. */
export const jikePublicDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '即刻',
  accept: 'text/html',
  resolve(item, flow) {
    const selected = flow === 'F4' ? originalPost(item.url ?? '') : undefined
    return selected?.id === item.id ? selected.url : undefined
  },
  parse(body, item) {
    const post = record(pageData(body).post)
    const content = text(post.content)
    if (post.id !== item.id || post.type !== 'ORIGINAL_POST' || post.status !== 'NORMAL' || post.isSuppressed === true || !content) return undefined
    return { text: content, format: 'text' }
  },
}]

/** Read first-party public circle and creator posts with resource identity checks. */
export const jikePublicInputs: readonly (readonly [string, FeedInputAdapter])[] = [['即刻', {
  input: 'account', flows: ['F3', 'F5'], inputByFlow: { F3: 'community' },
  format: 'xml', fixedOrigin: origin, maxRequests: 1,
  resolve(input, flow) {
    if (flow === 'F3' && postId.test(input)) return new URL('/topics/' + input.toLowerCase(), origin)
    if (flow === 'F5' && username.test(input)) return new URL('/users/' + input, origin)
    return undefined
  },
  async readFixed(url, fetcher) {
    const [, route, selected] = url.pathname.split('/')
    if (url.origin !== origin || !selected || (route !== 'topics' && route !== 'users')) {
      throw new Error('Invalid Jike public resource')
    }
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Jike public page returned HTTP ${response.status}`)
    return parseJikePage(await response.text(), route, selected)
  },
}]]
