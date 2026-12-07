/** Desktop session feeds for wave 2 group b14. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { fanboxCreatorRequest, fanboxCreatorSummary } from '../wave6/fanbox-creator-summary.ts'

const feedFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const CREATOR_ID = /^[a-z0-9][a-z0-9-]{0,40}$/
const POST_ID = /^[1-9][0-9]{0,19}$/
const PUBLISHED = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}/
const FANBOX = 'https://www.fanbox.cc'
const FANBOX_API = 'https://api.fanbox.cc'
const FANBOX_POST_PATH = /^\/posts\/([1-9][0-9]{0,19})\/?$/

interface FeedRow {
  id: string
  title: string
  url: string
  publishedAt?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return raw || undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function postId(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
  return typeof value === 'string' && POST_ID.test(value) ? value : undefined
}

function fanboxHeaders(): HeadersInit {
  return { Origin: 'https://www.fanbox.cc', accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT }
}

function fanboxPosts(body: string): FeedRow[] {
  const payload = record(readJson(body, 'Invalid Fanbox posts'))
  if (!payload || typeof payload.error === 'string') throw new Error('Invalid Fanbox posts')
  const posts = Array.isArray(payload.body) ? payload.body : record(payload.body)?.posts
  if (!Array.isArray(posts)) throw new Error('Invalid Fanbox posts')
  return posts.flatMap(value => fanboxPost(record(value)) ?? []).slice(0, 20)
}

function fanboxPost(post: Record<string, unknown> | undefined): FeedRow | undefined {
  const id = postId(post?.id)
  const creatorId = text(post?.creatorId)
  const title = text(post?.title)
  if (!id || !creatorId || !CREATOR_ID.test(creatorId) || !title) return undefined
  const publishedAt = text(post?.publishedDatetime)
  return {
    id, title, url: `https://${creatorId}.fanbox.cc/posts/${id}`,
    ...(publishedAt && PUBLISHED.test(publishedAt) && { publishedAt }),
  }
}

function fanboxCreators(body: string): FeedRow[] {
  const creators = record(record(readJson(body, 'Invalid Fanbox recommendations'))?.body)?.creators
  if (!Array.isArray(creators)) throw new Error('Invalid Fanbox recommendations')
  return creators.flatMap((value): FeedRow[] => {
    const creator = record(value)
    const id = text(creator?.creatorId)
    const title = text(record(creator?.user)?.name)
    if (!id || !CREATOR_ID.test(id) || !title) return []
    return [{ id, title, url: `https://${id}.fanbox.cc/` }]
  }).slice(0, 20)
}

async function readFanboxRecommended({ fetch }: { fetch: typeof globalThis.fetch }): Promise<FeedRow[]> {
  const response = await fetch('https://api.fanbox.cc/creator.listRecommended', { headers: fanboxHeaders() })
  if (!response.ok) throw new Error(`Fanbox returned HTTP ${response.status}`)
  return fanboxCreators(await response.text())
}

async function readFanboxCreator(
  { args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch },
): Promise<FeedRow[]> {
  const creatorId = args.creatorId
  if (typeof creatorId !== 'string' || !CREATOR_ID.test(creatorId)) throw new Error('Invalid Fanbox creator')
  const response = await fetch(`https://api.fanbox.cc/post.listCreator?creatorId=${creatorId}&limit=20`, { headers: fanboxHeaders() })
  if (!response.ok) throw new Error(`Fanbox returned HTTP ${response.status}`)
  return fanboxPosts(await response.text())
}

async function fanboxIdentity(sessionFetch: typeof fetch): Promise<string> {
  const response = await sessionFetch(`${FANBOX}/`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Fanbox returned HTTP ${response.status}`)
  const html = await response.text()
  const meta = /<meta\b(?=[^>]*\bname=["']metadata["'])[^>]*\bcontent=(["'])(.*?)\1[^>]*>/is.exec(html)?.[2]
  if (!meta) throw new Error('Invalid Fanbox account page')
  const decoded = meta.replaceAll('&quot;', '"').replace(/&apos;|&#(?:39|x27);/gi, "'")
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  const payload = record(readJson(decoded, 'Invalid Fanbox account page'))
  const user = record(record(payload?.context)?.user)
  if (user?.userId === null) throw new FeedAuthRequiredError()
  const id = postId(user?.userId)
  if (!id || payload?.apiUrl !== FANBOX_API) throw new Error('Invalid Fanbox account')
  return id
}

const readFanboxSupporting: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Fanbox supporting posts require a browser session')
  const actor = await fanboxIdentity(sessionFetch)
  const response = await sessionFetch(`${FANBOX_API}/post.listSupporting?limit=20`, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Fanbox returned HTTP ${response.status}`)
  const posts = fanboxPosts(await response.text())
  if (await fanboxIdentity(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return posts
}

async function fanboxPublicRequest(fetch: typeof globalThis.fetch, method: 'post.listTagged' | 'post.info',
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = new URL(method, FANBOX_API)
  url.search = new URLSearchParams(params).toString()
  const response = await fetch(url, { headers: fanboxHeaders() })
  if (!response.ok) throw new Error(`Fanbox returned HTTP ${response.status}`)
  const payload = record(readJson(await response.text(), 'Invalid Fanbox response'))
  const body = record(payload?.body)
  if (!body || payload?.error !== undefined) throw new Error('Invalid Fanbox response')
  return body
}

const searchFanboxTag: LocalFeedReader = async ({ args, fetch }) => {
  const tag = typeof args.tag === 'string' ? args.tag.trim() : ''
  if (!tag || tag.length > 100 || /[\r\n]/.test(tag)) throw new Error('Select one Fanbox post tag')
  const result = await fanboxPublicRequest(fetch, 'post.listTagged', { tag })
  if (!Array.isArray(result.items)) throw new Error('Invalid Fanbox tagged posts')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of result.items) {
    const post = record(value)
    if (post?.hasAdultContent !== false) continue
    if (!Array.isArray(post.tags) || !post.tags.includes(tag)) throw new Error('Fanbox returned a post outside the selected tag')
    const item = fanboxPost(post)
    if (!item) throw new Error('Invalid Fanbox tagged post')
    if (!items.has(item.id)) items.set(item.id, item)
    if (items.size === 20) break
  }
  return [...items.values()]
}

const readFanboxPost: LocalFeedReader = async ({ args, fetch }) => {
  const link = typeof args.post === 'string' ? URL.parse(args.post) : undefined
  const id = link && FANBOX_POST_PATH.exec(link.pathname)?.[1]
  const creator = link && /^([a-z0-9][a-z0-9-]{0,40})\.fanbox\.cc$/.exec(link.hostname)?.[1]
  if (!link || link.protocol !== 'https:' || link.port || link.username || link.password || link.search || link.hash || !creator || (!id && link.pathname !== '/')) {
    throw new Error('Invalid Fanbox post URL')
  }
  if (link.pathname === '/') {
    const profile = await fanboxCreatorRequest(fetch, 'creator.get', new URLSearchParams({ creatorId: creator }))
    const summary = fanboxCreatorSummary(profile)
    if (!summary || record(profile)?.creatorId !== creator) throw new Error('Fanbox returned a different creator')
    return [{ ...summary, summary: summary.summary ?? summary.title }]
  }
  if (!id) throw new Error('Invalid Fanbox post URL')
  const result = await fanboxPublicRequest(fetch, 'post.info', { postId: id })
  const post = record(result.post)
  const item = fanboxPost(post)
  if (!item || !post || item.id !== id || post.creatorId !== creator) throw new Error('Fanbox returned a different post')
  if (post.hasAdultContent !== false) return []
  const excerpt = typeof post.excerpt === 'string' ? post.excerpt.trim() : ''
  const body = post.isRestricted === false && post.feeRequired === 0 ? record(post.body) : undefined
  if (!body) return excerpt ? [{ ...item, summary: excerpt }] : []
  const paragraphs = Array.isArray(body.blocks) ? body.blocks.map(record) : undefined
  const actualText = paragraphs
    ? paragraphs.flatMap(block => block?.type === 'p' && typeof block.text === 'string' ? [block.text] : []).join('\n\n').trim()
    : typeof body.text === 'string' ? body.text.trim() : ''
  if (!actualText) return excerpt ? [{ ...item, summary: excerpt }] : []
  const textOnly = post.type === 'text' || (post.type === 'article' && paragraphs?.every(block => block?.type === 'p'))
  return [{ ...item, ...(textOnly ? { content: { text: actualText, format: 'text' } } : { summary: actualText }) }]
}

function kuroEvents(body: string): FeedRow[] {
  const payload = record(readJson(body, 'Invalid Kuro events'))
  const list = record(payload?.data)?.list
  if (payload?.code !== 200 || !Array.isArray(list)) throw new Error('Invalid Kuro events')
  return list.flatMap((value): FeedRow[] => {
    const event = record(value)
    const rawId = event?.postId
    const id = typeof rawId === 'string' && POST_ID.test(rawId) ? rawId : ''
    const title = text(event?.postTitle)
    const slug = event?.gameId === 3 ? 'mc' : undefined
    if (!id || !title || !slug) return []
    const publishedAt = typeof event?.publishTime === 'number' && Number.isSafeInteger(event.publishTime) && event.publishTime >= 1_000_000_000_000
      ? new Date(event.publishTime).toISOString() : undefined
    return [{ id, title, url: `https://www.kurobbs.com/${slug}/post/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

async function readKuroEvents(
  { args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch },
): Promise<FeedRow[]> {
  if (args.gameId !== '3') throw new Error('Invalid Kuro game')
  const response = await fetch('https://api.kurobbs.com/forum/companyEvent/findEventList', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    body: 'pageIndex=1&pageSize=20&gameId=3',
  })
  if (!response.ok) throw new Error(`Kuro returned HTTP ${response.status}`)
  return kuroEvents(await response.text())
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Fanbox', FANBOX, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: FANBOX,
      authCookies: { url: FANBOX, names: ['FANBOXSESSID'], verifyActor: fanboxIdentity },
      args: {}, networkOrigins: [FANBOX, FANBOX_API], maxRequests: 3, fields: feedFields,
      read: readFanboxSupporting,
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://api.fanbox.cc'], maxRequests: 1, fields: feedFields,
      read: readFanboxRecommended,
    },
    F5: {
      driver: 'local', browser: false, args: { limit: 20 }, networkOrigins: ['https://api.fanbox.cc'], maxRequests: 1,
      parameters: [{ name: 'creatorId', required: true }],
      input: { kind: 'account', argument: 'creatorId', pattern: '[a-z0-9][a-z0-9-]{0,40}' },
      fields: feedFields,
      read: readFanboxCreator,
    },
  }, {
    search: { flow: 'F4', command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [FANBOX_API], maxRequests: 1,
      input: { kind: 'query', argument: 'tag', pattern: '[^\\r\\n]{1,100}' },
      parameters: [{ name: 'tag', required: true }], read: searchFanboxTag,
    } },
    detail: { input: 'url', command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [FANBOX_API], maxRequests: 1,
      input: { kind: 'url', argument: 'post', pattern: 'https://[a-z0-9-]{1,41}\\.fanbox\\.cc/(?:posts/[1-9][0-9]{0,19}/?)?' },
      parameters: [{ name: 'post', required: true }], read: readFanboxPost,
    } },
  }),
  defineFeedSource('库街区', 'https://www.kurobbs.com', {
    F5: {
      driver: 'local', browser: false, args: { gameId: '3' }, networkOrigins: ['https://api.kurobbs.com'], maxRequests: 1, fields: feedFields,
      read: readKuroEvents,
    },
  }),
]
