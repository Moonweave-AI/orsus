/** Public feeds for wave 3 group c19. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const MAX_ITEMS = 30
const APPINN_ORIGIN = 'https://meta.appinn.net'
const HUODONGXING_ORIGIN = 'https://www.huodongxing.com'
/** Discourse user action for a topic this account created. */
const DISCOURSE_NEW_TOPIC = 4
/** Query value the organizer page sends for its public event list. */
const HUODONGXING_PUBLIC_EVENT_LIST = '5'
const ORGANIZER_PAGE_SIZE = 10
const ORGANIZER_PAGES = 4
const APPINN_USER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/
const APPINN_SLUG = /^[A-Za-z0-9_-]{1,200}$/
const ORGANIZER_ID = /^[1-9][0-9]{5,14}$/
const GUMROAD_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const GUMROAD_PERMALINK = /^[a-z0-9]{1,64}$/
const GUMROAD_HOST = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.gumroad\.com$/
const GUMROAD_PUBLIC_ID = /^[A-Za-z0-9_-]{1,80}={0,2}$/
const GUMROAD_POST_SLUG = /^[a-z0-9][a-z0-9-]{0,254}$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function integer(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  return value
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

function iso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return undefined
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined
}

function dotNetDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const digits = /^\/Date\((\d+)(?:[+-]\d{4})?\)\/$/.exec(value)?.[1]
  if (digits === undefined) return undefined
  const millis = Number(digits)
  if (!Number.isSafeInteger(millis)) return undefined
  return new Date(millis).toISOString()
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function take(items: readonly ParsedFeedItem[]): ParsedFeedItem[] {
  const seen = new Set<string>()
  const kept: ParsedFeedItem[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    kept.push(item)
    if (kept.length === MAX_ITEMS) break
  }
  return kept
}

function appinnTopic(value: unknown): ParsedFeedItem | undefined {
  const topic = record(value)
  if (!topic || topic.pinned === true || topic.pinned_globally === true) return undefined
  const id = integer(topic.id)
  const title = text(topic.title)
  const slug = text(topic.slug)
  if (!id || !title || !slug || !APPINN_SLUG.test(slug)) return undefined
  const publishedAt = iso(topic.created_at)
  return { id: String(id), title, url: `${APPINN_ORIGIN}/t/${slug}/${id}`, ...(publishedAt ? { publishedAt } : {}) }
}

function parseAppinnWeekly(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Appinn weekly top'
  const topicList = record(record(readJson(body, message))?.topic_list)
  const topics = topicList?.topics
  if (topicList?.for_period !== 'weekly' || !Array.isArray(topics)) throw new Error(message)
  const items = take(topics.flatMap((topic) => {
    const item = appinnTopic(topic)
    return item ? [item] : []
  }))
  if (items.length === 0) throw new Error(message)
  return items
}

function appinnAction(value: unknown, username: string): ParsedFeedItem | undefined {
  const action = record(value)
  const id = integer(action?.topic_id)
  const title = text(action?.title)
  const slug = text(action?.slug)
  const actor = text(action?.acting_username)
  if (!action || action.action_type !== DISCOURSE_NEW_TOPIC || action.post_number !== 1 || !id || !title || !slug
    || !APPINN_SLUG.test(slug) || !actor || actor.toLowerCase() !== username.toLowerCase()) {
    return undefined
  }
  const publishedAt = iso(action.created_at)
  return { id: String(id), title, url: `${APPINN_ORIGIN}/t/${slug}/${id}`, ...(publishedAt ? { publishedAt } : {}) }
}

function parseAppinnAuthor(body: string, username: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Appinn topics'
  const actions = record(readJson(body, message))?.user_actions
  if (!Array.isArray(actions)) throw new Error(message)
  if (actions.length === 0) return []
  const items = take(actions.flatMap((action) => {
    const item = appinnAction(action, username)
    return item ? [item] : []
  }))
  if (items.length === 0) throw new Error(message)
  return items
}

function appinnAuthorUrl(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !APPINN_USER.test(input)) return undefined
  const url = new URL('/user_actions.json', APPINN_ORIGIN)
  url.searchParams.set('username', input)
  url.searchParams.set('filter', String(DISCOURSE_NEW_TOPIC))
  url.searchParams.set('offset', '0')
  return url
}

async function readAppinnAuthor(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const username = url.searchParams.get('username') ?? ''
  if (!APPINN_USER.test(username) || url.searchParams.get('filter') !== String(DISCOURSE_NEW_TOPIC) || url.pathname !== '/user_actions.json') {
    throw new Error('Invalid Appinn author')
  }
  const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Appinn returned HTTP ${response.status}`)
  return parseAppinnAuthor(await response.text(), username)
}

function includesOrganizer(value: unknown, organizer: string): boolean {
  const id = Number(organizer)
  return Array.isArray(value) && value.some(item => item === id)
}

function huodongxingEvent(value: unknown, organizer: string): ParsedFeedItem | undefined {
  const event = record(value)
  if (!event || event.IsPrivate === true) return undefined
  const id = integer(event.Id)
  const title = text(event.Title)
  if (!id || !title || !includesOrganizer(event.Organizers, organizer)) return undefined
  const publishedAt = dotNetDate(event.UpdateDate) ?? dotNetDate(event.CreateDate)
  return { id: String(id), title, url: `${HUODONGXING_ORIGIN}/event/${id}`, ...(publishedAt ? { publishedAt } : {}) }
}

function parseHuodongxingEvents(body: string, organizer: string): { items: readonly ParsedFeedItem[]; count: number } {
  const message = 'Invalid Huodongxing events'
  const events = readJson(body, message)
  if (!Array.isArray(events)) throw new Error(message)
  if (events.length === 0) return { items: [], count: 0 }
  const items = take(events.flatMap((event) => {
    const item = huodongxingEvent(event, organizer)
    return item ? [item] : []
  }))
  if (items.length === 0) throw new Error(message)
  return { items, count: events.length }
}

function huodongxingOrganizerUrl(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5') return undefined
  const selected = URL.parse(input)
  const organizer = selected && selected.origin === HUODONGXING_ORIGIN && !selected.search && !selected.hash
    && !selected.username && !selected.password ? /^\/org\/([0-9]+)\/?$/.exec(selected.pathname)?.[1] : input
  if (!organizer || !ORGANIZER_ID.test(organizer)) return undefined
  const url = new URL('/org/moreevents', HUODONGXING_ORIGIN)
  url.searchParams.set('oid', organizer)
  return url
}

async function readHuodongxingOrganizer(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const organizer = url.searchParams.get('oid') ?? ''
  if (!ORGANIZER_ID.test(organizer) || url.origin !== HUODONGXING_ORIGIN || url.pathname !== '/org/moreevents') throw new Error('Invalid Huodongxing organizer')
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 1; page <= ORGANIZER_PAGES; page++) {
    const response = await fetcher(new URL('/org/moreevents', HUODONGXING_ORIGIN), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        origin: HUODONGXING_ORIGIN,
        referer: `${HUODONGXING_ORIGIN}/org/${organizer}`,
        'user-agent': DEFAULT_USER_AGENT,
      },
      body: `oid=${organizer}&type=${HUODONGXING_PUBLIC_EVENT_LIST}&pi=${page}&ps=${ORGANIZER_PAGE_SIZE}&contentType=json`,
    })
    if (!response.ok) throw new Error(`Huodongxing returned HTTP ${response.status}`)
    const result = parseHuodongxingEvents(await response.text(), organizer)
    for (const item of result.items) if (!items.has(item.id)) items.set(item.id, item)
    if (result.count < ORGANIZER_PAGE_SIZE || items.size >= MAX_ITEMS) break
  }
  return take([...items.values()])
}

function gumroadHost(url: URL): string | undefined {
  const slug = GUMROAD_HOST.exec(url.hostname)?.[1]
  if (!slug || (url.pathname !== '/' && url.pathname !== '/posts') || url.protocol !== 'https:'
    || url.port || url.search || url.hash || url.username || url.password) return undefined
  return url.hostname
}

function gumroadCreatorUrl(input: string, flow: FeedFlow): URL | undefined {
  const [creator, tab, extra] = input.split('/')
  if (flow !== 'F5' || !creator || !GUMROAD_SLUG.test(creator) || extra !== undefined || (tab !== undefined && tab !== 'posts')) return undefined
  return new URL(`https://${creator}.gumroad.com/${tab ?? ''}`)
}

function gumroadPage(body: string, message: string): unknown {
  const encoded = /id="app" data-page="([^"]*)"/.exec(body)?.[1]
  if (!encoded) throw new Error(message)
  return readJson(decodeHtml(encoded), message)
}

function gumroadProduct(value: unknown, host: string): ParsedFeedItem | undefined {
  const product = record(value)
  const permalink = text(product?.permalink)
  const id = text(product?.id)
  const title = text(product?.name)
  const raw = text(product?.url)
  if (!product || !permalink || !title || !raw) return undefined
  const url = URL.parse(raw)
  if (!url || url.origin !== `https://${host}` || url.username || url.password) return undefined
  const standard = GUMROAD_PERMALINK.test(permalink) && url.pathname === `/l/${permalink}`
  const vanity = id && GUMROAD_PUBLIC_ID.test(id) && /^[A-Za-z0-9_-]{1,64}$/.test(permalink)
    && /^\/l\/[A-Za-z0-9_-]{1,100}$/.test(url.pathname)
  return standard || vanity ? { id: permalink, title, url: `${url.origin}${url.pathname}` } : undefined
}

function gumroadPost(value: unknown, host: string): ParsedFeedItem {
  const post = record(value)
  const id = text(post?.id)
  const title = text(post?.name)
  const slug = text(post?.slug)
  const publishedAt = iso(post?.published_at)
  if (!id || !GUMROAD_PUBLIC_ID.test(id) || !title || !slug || !GUMROAD_POST_SLUG.test(slug) || !publishedAt) {
    throw new Error('Invalid Gumroad profile post')
  }
  return { id: `post:${id}`, title, url: `https://${host}/p/${slug}`, publishedAt }
}

function parseGumroadCreator(body: string, host: string, postsOnly: boolean): readonly ParsedFeedItem[] {
  const message = 'Invalid Gumroad creator'
  const page = record(gumroadPage(body, message))
  if (!page || page.component !== 'Users/Show') throw new Error(message)
  const props = record(page.props)
  if (!props) throw new Error(message)
  const profile = record(props.creator_profile)
  if (!profile || profile.subdomain !== host) throw new Error(message)
  if (!Array.isArray(props.sections)) throw new Error(message)
  let foundProducts = false
  let foundPosts = false
  let sawProduct = false
  const products: ParsedFeedItem[] = []
  const posts: ParsedFeedItem[] = []
  for (const section of props.sections) {
    const entry = record(section)
    if (entry?.type === 'SellerProfilePostsSection') {
      foundPosts = true
      if (!Array.isArray(entry.posts)) throw new Error('Invalid Gumroad profile posts')
      for (const post of entry.posts) posts.push(gumroadPost(post, host))
    }
    if (!postsOnly && entry?.type === 'SellerProfileProductsSection') {
      foundProducts = true
      const rows = record(entry.search_results)?.products
      if (!Array.isArray(rows)) throw new Error('Invalid Gumroad products')
      if (rows.length > 0) sawProduct = true
      for (const product of rows) {
        const item = gumroadProduct(product, host)
        if (item) products.push(item)
      }
    }
  }
  if (!foundPosts && !foundProducts) throw new Error(message)
  if (sawProduct && products.length === 0) throw new Error('Invalid Gumroad products')
  return take([...products, ...posts])
}

async function readGumroadCreator(url: URL, get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  const host = gumroadHost(url)
  if (!host) throw new Error('Invalid Gumroad creator')
  return parseGumroadCreator(await get(new URL('/', url)), host, url.pathname === '/posts')
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  {
    sourceName: '小众软件社区',
    flow: 'F4',
    url: `${APPINN_ORIGIN}/top.json?period=weekly`,
    userAgent: DEFAULT_USER_AGENT,
    parse: parseAppinnWeekly,
  },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['小众软件社区', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: APPINN_ORIGIN, maxRequests: 1,
    resolve: appinnAuthorUrl, readFixed: readAppinnAuthor,
  }],
  ['活动行', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: HUODONGXING_ORIGIN, maxRequests: ORGANIZER_PAGES,
    resolve: huodongxingOrganizerUrl, readFixed: readHuodongxingOrganizer,
  }],
  ['Gumroad', {
    input: 'account', flows: ['F5'], format: 'json', maxRequests: 1,
    resolve: gumroadCreatorUrl, read: readGumroadCreator,
  }],
])
