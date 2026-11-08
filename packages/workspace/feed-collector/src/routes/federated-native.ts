/** Public native operations on Mastodon and Pleroma-compatible instances. */
import type { InstanceFeedDetailRoute, InstanceFeedSearchRoute, NativeFeedDetailRoute } from '../public-api.ts'
import type { FeedItemBody, FeedSearchHit, ParsedFeedItem } from '../types.ts'
import { parseMastodonStatuses } from './mastodon-account.ts'
import { vivaldiObjectEndpoint, vivaldiPublicObject } from './vivaldi-activitypub.ts'

const FOSSTODON = 'https://fosstodon.org'
const SOYKAF = 'https://pleroma.soykaf.com'
const MISSKEY = 'https://misskey.io'
const PIXELFED = 'https://pixelfed.social'
const MASTODON_PERMALINK = /^\/@[A-Za-z0-9_]+\/([1-9][0-9]{0,24})\/?$/
const PLEROMA_ID = /^[A-Za-z0-9]{1,64}$/
const MISSKEY_ID = /^[a-zA-Z0-9]{1,32}$/
const PIXELFED_ID = /^[1-9][0-9]{0,23}$/
const PIXELFED_PERMALINK = /^\/p\/[A-Za-z0-9_.-]+\/([1-9][0-9]{0,23})\/?$/
const ACTIVITY_JSON = 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"'
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function itemUrl(value: string | undefined): URL | undefined {
  const url = value && URL.parse(value)
  if (url && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash) return url
}

function mastodonStatusUrl(item: FeedSearchHit['item'], origin: string): URL | undefined {
  const url = itemUrl(item.url)
  if (!url || url.origin !== origin || item.id !== url.href) return undefined
  const id = MASTODON_PERMALINK.exec(url.pathname)?.[1]
  return id ? new URL(`/api/v1/statuses/${id}`, origin) : undefined
}

function mastodonDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const url = itemUrl(item.url)
  const id = url && MASTODON_PERMALINK.exec(url.pathname)?.[1]
  const status = object(JSON.parse(body))
  if (!id || status.id !== id || status.reblog) return undefined
  const parsed = parseMastodonStatuses([status], 'public')[0]
  return parsed?.url === item.url ? parsed?.content : undefined
}

function pleromaSearch(body: string): readonly ParsedFeedItem[] {
  const statuses = object(JSON.parse(body)).statuses
  if (!Array.isArray(statuses)) throw new Error('Invalid Pleroma status search')
  return statuses.flatMap((value: unknown) => {
    const status = object(value)
    if (status.visibility !== 'public' || status.reblog || typeof status.id !== 'string' || !PLEROMA_ID.test(status.id)) return []
    const parsed = parseMastodonStatuses([status], 'public')[0]
    if (!parsed?.content || !itemUrl(parsed.url)) return []
    const { content: _content, ...item } = parsed
    return [{ ...item, id: status.id }]
  })
}

function pleromaDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const status = object(JSON.parse(body))
  if (status.id !== item.id || status.visibility !== 'public' || status.reblog) return undefined
  const parsed = parseMastodonStatuses([status], 'public')[0]
  return parsed?.url === item.url ? parsed?.content : undefined
}

function misskeyNote(value: unknown): { id: string; text: string; publishedAt?: string } | undefined {
  const note = object(value)
  if (typeof note.id !== 'string' || !MISSKEY_ID.test(note.id) || note.visibility !== 'public'
    || note.cw || note.isHidden === true || typeof note.text !== 'string' || !note.text.trim()) return undefined
  const publishedAt = typeof note.createdAt === 'string' ? note.createdAt : undefined
  return { id: note.id, text: note.text, ...(publishedAt && { publishedAt }) }
}

function misskeySearch(body: string, origin: string): readonly ParsedFeedItem[] {
  const notes: unknown = JSON.parse(body)
  if (!Array.isArray(notes)) throw new Error('Invalid Misskey note search')
  return notes.flatMap((value: unknown) => {
    const note = misskeyNote(value)
    if (!note) return []
    const { id, text, publishedAt } = note
    return [{ id, title: text.trim().slice(0, 250), url: new URL(`/notes/${id}`, origin).href, ...(publishedAt && { publishedAt }) }]
  })
}

function misskeyDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  const note = misskeyNote(JSON.parse(body))
  return note?.id === item.id ? { text: note.text, format: 'text' } : undefined
}

function misskeyShow(item: FeedSearchHit['item'], origin: string): URL | undefined {
  if (!MISSKEY_ID.test(item.id) || item.url !== `${origin}/notes/${item.id}`) return undefined
  return new URL('/api/notes/show', origin)
}

function activityDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  return activityBody(object(JSON.parse(body)), item)
}

function activityBody(post: Record<string, unknown>, item: FeedSearchHit['item']): FeedItemBody | undefined {
  if (post.id !== item.id || (post.type !== 'Note' && post.type !== 'Article')
    || post.sensitive === true || (typeof post.summary === 'string' && post.summary.trim())
    || typeof post.content !== 'string' || !post.content.trim()) return undefined
  const audiences: unknown[] = Array.isArray(post.to) ? post.to : [post.to]
  if (!audiences.some(target => target === PUBLIC || target === 'as:Public' || target === 'Public')) return undefined
  const url = itemUrl(item.url)
  if (!url || (post.url ?? post.id) !== url.href) return undefined
  return { text: post.content, format: 'html' }
}

function activityObject(url: URL, body: string): readonly ParsedFeedItem[] {
  const post = object(JSON.parse(body))
  const canonical = itemUrl(typeof post.url === 'string' ? post.url : url.href)
  if (!canonical || canonical.origin !== url.origin) return []
  const identity = { id: url.href, url: canonical.href, title: '' }
  const content = activityBody(post, identity)
  if (!content) return []
  const heading = typeof post.name === 'string' && post.name.trim() ? post.name : content.text
  const title = heading.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250) || canonical.href
  const publishedAt = typeof post.published === 'string' ? post.published : undefined
  return [{ ...identity, title, ...(publishedAt && { publishedAt }) }]
}

const pleromaSearchRoute: InstanceFeedSearchRoute = {
  sourceName: 'Pleroma Akkoma', flow: 'F3', instance: true, accept: 'application/json',
  resolve(query, site) {
    if (site.pathname !== '/') return undefined
    const url = new URL('/api/v2/search', site)
    url.search = new URLSearchParams({ q: query, type: 'statuses', resolve: 'false', limit: '20' }).toString()
    return url
  },
  parse: pleromaSearch,
}

const misskeySearchBody = (query: string) => JSON.stringify({ query, limit: 20 })

function pixelfedTag(query: string): string | undefined {
  const tag = query.replace(/^#/, '')
  return /^[\p{L}\p{M}\p{N}_]{1,100}$/u.test(tag) ? tag : undefined
}

function pixelfedSearch(body: string, tag: string, origin: string): readonly ParsedFeedItem[] {
  const result = object(JSON.parse(body))
  const label = object(result.hashtag).name
  if (typeof label !== 'string' || label.toLowerCase() !== tag.toLowerCase() || !Array.isArray(result.tags)) {
    throw new Error('Invalid Pixelfed hashtag response')
  }
  return result.tags.flatMap((value: unknown) => {
    const post = object(object(value).status)
    if (post.visibility !== 'public' || post.reblog || typeof post.id !== 'string' || !PIXELFED_ID.test(post.id)) return []
    const item = parseMastodonStatuses([post], 'public')[0]
    if (!item) return []
    const url = itemUrl(item.url)
    if (!url) return []
    if (url.origin !== origin) return [{ ...item, id: post.id }]
    if (PIXELFED_PERMALINK.exec(url.pathname)?.[1] !== post.id) return []
    const { content: _content, ...metadata } = item
    return [{ ...metadata, id: post.id }]
  })
}

/** Native public post search on explicitly selected compatible instances. */
export const federatedSearchRoutes: readonly InstanceFeedSearchRoute[] = [pleromaSearchRoute, {
  sourceName: 'Misskey', flow: 'F3', instance: true, accept: 'application/json',
  resolve: (_query, site) => site.pathname === '/' ? new URL('/api/notes/search', site) : undefined,
  async read(url, request, query) { return misskeySearch(await request(url, misskeySearchBody(query)), url.origin) },
}, {
  sourceName: 'Pixelfed', flow: 'F3', instance: true, accept: 'application/json',
  resolve(query, site) {
    const tag = pixelfedTag(query)
    if (site.pathname !== '/' || !tag) return undefined
    const url = new URL('/api/v2/discover/tag', site)
    url.search = new URLSearchParams({ hashtag: tag, page: '1' }).toString()
    return url
  },
  async read(url, request, query) {
    const tag = pixelfedTag(query)
    if (!tag) throw new Error('Invalid Pixelfed hashtag')
    return pixelfedSearch(await request(url), tag, url.origin)
  },
}, {
  sourceName: 'ActivityPub实例', flow: 'F5', instance: true, accept: ACTIVITY_JSON,
  resolve(query, site) {
    const target = itemUrl(query)
    return target?.origin === site.origin && target.pathname !== '/' ? target : undefined
  },
  async read(url, request) {
    const endpoint = vivaldiObjectEndpoint(url)
    if (!endpoint) return activityObject(url, await request(url))
    const item = vivaldiPublicObject(await request(endpoint), url)
    return item ? [item] : []
  },
}]

function pixelfedObjectUrl(item: FeedSearchHit['item'], origin: string): URL | undefined {
  const url = itemUrl(item.url)
  const id = url && PIXELFED_PERMALINK.exec(url.pathname)?.[1]
  return url?.origin === origin && id && (item.id === id || item.id === url.href) ? url : undefined
}

function pixelfedDetail(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined {
  return item.url ? activityDetail(body, { ...item, id: item.url }) : undefined
}

/** Exact native detail for public posts on a retained, explicitly selected instance. */
export const federatedInstanceDetails: readonly InstanceFeedDetailRoute[] = [{
  sourceName: 'Mastodon', instance: true, accept: 'application/json',
  resolve: (item, flow, site) => flow === 'F5' ? mastodonStatusUrl(item, site.origin) : undefined,
  parse: mastodonDetail,
}, {
  sourceName: 'Pleroma Akkoma', instance: true, accept: 'application/json',
  resolve(item, flow, site) {
    return flow === 'F3' && site.pathname === '/' && itemUrl(item.url) && PLEROMA_ID.test(item.id)
      ? new URL(`/api/v1/statuses/${item.id}`, site)
      : undefined
  },
  parse: pleromaDetail,
}, {
  sourceName: 'Misskey', instance: true, accept: 'application/json',
  resolve: (item, flow, site) => flow === 'F3' && site.pathname === '/' ? misskeyShow(item, site.origin) : undefined,
  async read(url, request, item) { return misskeyDetail(await request(url, JSON.stringify({ noteId: item.id })), item) },
}, {
  sourceName: 'ActivityPub实例', instance: true, accept: ACTIVITY_JSON,
  resolve(item, flow, site) {
    if (flow !== 'F5') return undefined
    const url = itemUrl(item.id)
    return url?.origin === site.origin && url.pathname !== '/' ? vivaldiObjectEndpoint(url) ?? url : undefined
  },
  parse(body, item) {
    const object = itemUrl(item.id)
    if (!object || !vivaldiObjectEndpoint(object)) return activityDetail(body, item)
    const post = vivaldiPublicObject(body, object)
    return post && post.url === item.url ? post.content : undefined
  },
}, {
  sourceName: 'Pixelfed', instance: true, accept: ACTIVITY_JSON,
  resolve: (item, flow, site) => flow === 'F3' && site.pathname === '/' ? pixelfedObjectUrl(item, site.origin) : undefined,
  parse: pixelfedDetail,
}]

/** Exact native detail for the bundled instances' retained local timeline items. */
export const federatedFixedDetails: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Mastodon', accept: 'application/json',
  resolve: (item, flow) => flow === 'F3' ? mastodonStatusUrl(item, FOSSTODON) : undefined,
  parse: mastodonDetail,
}, {
  sourceName: 'Pleroma Akkoma', accept: 'application/json',
  resolve(item, flow) {
    return flow === 'F3' && PLEROMA_ID.test(item.id) && item.url === `${SOYKAF}/notice/${item.id}`
      ? new URL(`/api/v1/statuses/${item.id}`, SOYKAF)
      : undefined
  },
  parse: pleromaDetail,
}, {
  sourceName: 'Misskey', accept: 'application/json',
  resolve: item => misskeyShow(item, MISSKEY),
  postJson: item => JSON.stringify({ noteId: item.id }),
  parse: misskeyDetail,
}, {
  sourceName: 'Pixelfed', accept: ACTIVITY_JSON,
  resolve: item => pixelfedObjectUrl(item, PIXELFED),
  parse: pixelfedDetail,
}]
