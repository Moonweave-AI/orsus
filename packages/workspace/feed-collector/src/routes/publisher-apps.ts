/** Public feeds for publisher-selected accounts and publications. */
import type { FeedInputAdapter } from '../input-routes.ts'
import { parseFeed } from '../parse.ts'
import type { ParsedFeedItem } from '../types.ts'

const TUMBLR_API_KEY = 'jXEKg45EriP62z0zSUEWHNMMtRtZuO384nXnCd9zLk1yaDWBva'
const TUMBLR_TAG = /^[A-Za-z0-9][A-Za-z0-9 -]{0,40}$/

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function plain(value: string): string {
  return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function parseTumblrTag(body: string): readonly ParsedFeedItem[] {
  const trimmed = body.trimStart()
  if (!trimmed.startsWith('{')) return parseFeed(body, 'https://www.tumblr.com/rss')
  const payload: unknown = JSON.parse(trimmed)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid Tumblr tag posts')
  const meta = 'meta' in payload && payload.meta && typeof payload.meta === 'object' ? payload.meta : undefined
  const status = meta && 'status' in meta ? meta.status : undefined
  const response = 'response' in payload ? payload.response : undefined
  if (status !== 200 || !Array.isArray(response)) throw new Error('Invalid Tumblr tag posts')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const posts: readonly unknown[] = response
  for (const raw of posts) {
    if (items.length >= 30 || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const value = raw as Record<string, unknown>
    const id = text('id_string' in value ? value.id_string : undefined)
    const link = text('post_url' in value ? value.post_url : undefined)
    const parsed = link ? URL.parse(link) : undefined
    const title = text('title' in value ? value.title : undefined)
      ?? text('summary' in value ? value.summary : undefined)
      ?? (typeof value.body === 'string' ? plain(value.body).slice(0, 120) : undefined)
    if (!id || !title || !parsed || parsed.protocol !== 'https:' || seen.has(id)) continue
    seen.add(id)
    const published = text('date' in value ? value.date : undefined)
    const parsedDate = published ? new Date(published) : undefined
    const publishedAt = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : undefined
    items.push({ id, title: title.slice(0, 512), url: parsed.href, ...(publishedAt && { publishedAt }) })
  }
  if (items.length === 0) throw new Error('Invalid Tumblr tag posts')
  return items
}

function account(input: string, host: string, path: string): URL | undefined {
  const name = input.toLowerCase()
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) return undefined
  return new URL(`https://${name}.${host}/${path}`)
}

/** Native public publication feeds, keyed by catalog name. */
export const publisherAppInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Substack', { input: 'account', flows: ['F5'], format: 'xml', resolve: (input, flow) => flow === 'F5' ? account(input, 'substack.com', 'feed') : undefined }],
  ['Tumblr博客', {
    input: 'account', inputByFlow: { F3: 'query' }, flows: ['F3', 'F5'], format: 'xml', parse: parseTumblrTag,
    resolve(input, flow) {
      if (flow === 'F5') return account(input, 'tumblr.com', 'rss')
      if (flow !== 'F3' || !TUMBLR_TAG.test(input)) return undefined
      const url = new URL('https://api.tumblr.com/v2/tagged')
      url.searchParams.set('tag', input)
      url.searchParams.set('api_key', TUMBLR_API_KEY)
      return url
    },
  }],
  ['Tumblr', { input: 'account', flows: ['F5'], format: 'xml', resolve: (input, flow) => flow === 'F5' ? account(input, 'tumblr.com', 'rss') : undefined }],
  ['Medium', { input: 'account', flows: ['F5'], format: 'xml', resolve(input, flow) {
    if (flow !== 'F5' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(input)) return undefined
    return new URL(`/feed/${input}`, 'https://medium.com')
  } }],
])
