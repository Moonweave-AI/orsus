/** Public LOFTER recommendations and full text for an identified published post. */
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const origin = 'https://api.lofter.com'
const webOrigin = 'https://www.lofter.com'
const postPath = /^\/post\/(([0-9a-f]{1,8})_([0-9a-f]{1,13}))\/?$/
const blogHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.lofter\.com$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function postUrl(value: unknown): { url: URL; id: string; permalink: string; blogId: string; blogDomain: string } | undefined {
  const url = URL.parse(text(value))
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return undefined
  const shared = url.origin === webOrigin && url.pathname.startsWith('/front/blog/post/')
  if (!shared && !blogHost.test(url.hostname)) return undefined
  const [, permalink, blogHex, postHex] = postPath.exec(shared ? url.pathname.slice('/front/blog'.length) : url.pathname) ?? []
  if (!permalink || !blogHex || !postHex) return undefined
  const id = Number.parseInt(postHex, 16)
  const blogId = String(Number.parseInt(blogHex, 16))
  if (!Number.isSafeInteger(id) || id < 1 || blogId === '0') return undefined
  return {
    url: new URL(url.pathname.replace(/\/$/, ''), url.origin), id: String(id), permalink, blogId,
    blogDomain: shared ? `_blogid_${blogId}.lofter.com` : url.hostname,
  }
}

function fragmentText(value: unknown): string {
  const parts: string[] = []
  const nodes: DefaultTreeAdapterTypes.Node[] = [parseFragment(text(value))]
  while (nodes.length) {
    const node = nodes.pop()
    if (!node) break
    if ('tagName' in node && ['script', 'style'].includes(node.tagName)) continue
    if ('value' in node) parts.push(node.value)
    if ('childNodes' in node) nodes.push(...node.childNodes.toReversed())
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function itemFromPost(post: Record<string, unknown>, id: string, url: URL): ParsedFeedItem | undefined {
  const summary = fragmentText(post.digest).slice(0, 512)
  const title = text(post.title) || summary.slice(0, 200) || (Array.isArray(post.tagList) && text(post.tagList[0]))
  if (!title) return undefined
  const date = typeof post.publishTime === 'number' && post.publishTime > 0 ? new Date(post.publishTime) : undefined
  const publishedAt = date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined
  return { id, title, url: url.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

function recommendations(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const entries = record(payload.data).list
  if (payload.code !== 0 || !Array.isArray(entries)) throw new Error('Invalid LOFTER recommendations')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of entries) {
    const entry = record(value)
    const post = record(record(entry.postData).postView)
    const blog = record(entry.blogInfo)
    const target = postUrl(post.postPageUrl)
    if (!target || target.id !== String(post.id) || target.url.hostname !== text(blog.blogName).toLowerCase() + '.lofter.com'
      || target.url.pathname !== '/post/' + text(post.permalink) || items.has(target.id)) continue
    const item = itemFromPost(post, target.id, target.url)
    if (item) items.set(item.id, item)
  }
  if (!items.size) throw new Error('LOFTER returned no verified recommendations')
  return [...items.values()]
}

function publiclyReadable(post: Record<string, unknown>): boolean {
  return post.isPublished === true && post.allowView === 0 && post.needPay === false
    && post.payViewPost === false && post.fansVipPrivate === 0 && post.fansVipPost === 0
}

/** Read the platform's public Discover recommendation list. */
export const lofterRecommendationRoutes: readonly FeedRoute[] = [{
  sourceName: 'LOFTER', flow: 'F1', url: origin + '/recommend/exploreRecom.json?offset=0', parse: recommendations,
}]

/** Search for published posts with an exact LOFTER tag. */
export const lofterTagSearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: 'LOFTER', flow: 'F3',
  resolve(query) {
    const tag = query.trim()
    if (!tag || tag.length > 64 || /[\u0000-\u001f\u007f]/u.test(tag)) throw new Error('Invalid LOFTER tag')
    const url = new URL('/oldapi/tagPosts.api', origin)
    url.search = new URLSearchParams({ method: 'newTagSearch', type: 'new', tag, offset: '0', limit: '20', firstpermalink: 'null' }).toString()
    return url
  },
  postJson: () => '{}',
  parse(body) {
    const payload = record(JSON.parse(body))
    const response = record(payload.response)
    if (record(payload.meta).status !== 200 || response.type !== 'new' || !Array.isArray(response.items)) {
      throw new Error('Invalid LOFTER tag results')
    }
    const items = new Map<string, ParsedFeedItem>()
    for (const value of response.items) {
      const post = record(record(value).post)
      const permalink = text(post.permalink)
      if (!postPath.test('/post/' + permalink) || !publiclyReadable(post)) continue
      const target = postUrl(webOrigin + '/front/blog/post/' + permalink)
      if (!target || target.id !== String(post.id) || target.blogId !== String(post.blogId) || items.has(target.id)) continue
      const item = itemFromPost(post, target.id, target.url)
      if (item) items.set(item.id, item)
    }
    if (response.items.length && !items.size) throw new Error('LOFTER returned no verified tag results')
    return [...items.values()]
  },
}]

/** Read the original text of a published, publicly readable LOFTER post. */
export const lofterDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'LOFTER',
  resolve(item) {
    const target = postUrl(item.url)
    if (!target || target.id !== item.id) return undefined
    const url = new URL('/oldapi/post/detail.api', origin)
    url.search = new URLSearchParams({
      blogdomain: target.blogDomain, postid: target.id, supportposttypes: '1,2,3,4,5,6',
      checkpwd: '1', offset: '0', requestType: '0', postdigestnew: '1', needgetpoststat: '1',
    }).toString()
    return url
  },
  postJson: () => '{}',
  parse(body, item) {
    const payload = record(JSON.parse(body))
    const posts = record(payload.response).posts
    if (record(payload.meta).status !== 200 || !Array.isArray(posts)) return undefined
    const retained = postUrl(item.url)
    const post = record(record(posts[0]).post)
    const returned = postUrl(post.blogPageUrl)
    if (!retained || retained.id !== item.id || !returned || returned.id !== item.id || retained.permalink !== returned.permalink
      || String(post.id) !== item.id || !publiclyReadable(post)) return undefined
    if (retained.blogDomain === retained.url.hostname
      ? retained.url.href !== returned.url.href
      : String(post.blogId) !== retained.blogId) return undefined
    const content = fragmentText(post.content)
    return content ? { text: content, format: 'text' } : undefined
  },
}]
