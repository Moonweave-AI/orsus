/** Public feeds for wave 2 group b18. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const hackerOnePrograms = JSON.stringify({
  query: 'query { teams(first: 20, secure_order_by: {launched_at: {_direction: DESC}}) { edges { node { handle name url } } } }',
})
const productboardPortal = 'https://portal.productboard.com/pb/1-productboard-portal'
const fantiaFanclub = /^[1-9]\d{0,8}$/
const hackerOneHandle = /^[a-z0-9][a-z0-9_-]{0,63}$/
const hackerOneReport = /^https:\/\/hackerone\.com\/reports\/[1-9]\d{0,15}$/
const snapStoryId = /^[A-Za-z0-9_-]{1,64}$/
const snapUsername = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const BLIND_ORIGIN = 'https://www.teamblind.com'
const blindPost = /^[a-z0-9]+(?:-[a-z0-9]+){2,40}$/
const blindChannel = /^[a-z0-9]+(?:-[a-z0-9]+){0,12}$/
const portalId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const portalSlug = /^[0-9]{1,8}-[a-z0-9]+(?:-[a-z0-9]+)*$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function jsonDocument(body: string, invalid: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(invalid, { cause: error })
  }
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) return value
  return undefined
}

function stamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length < 10 || trimmed.length > 64 || /[\u0000-\u001f]/.test(trimmed)) return undefined
  return trimmed
}

function codePoint(value: string, radix: number): string {
  const code = radix === 16 ? Number.parseInt(value, 16) : Number(value)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => codePoint(digits, 10) || _)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => codePoint(hex, 16) || _)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function httpsUrl(value: string, hostname: string): string | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  if (url.hostname !== hostname && !url.hostname.endsWith(`.${hostname}`)) return undefined
  return url.href
}

function embeddedObject(body: string, marker: string, invalid: string): unknown {
  const markerAt = body.indexOf(marker)
  const start = markerAt < 0 ? -1 : body.indexOf('{', markerAt)
  if (start < 0) throw new Error(invalid)
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < body.length; index += 1) {
    const char = body[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return jsonDocument(body.slice(start, index + 1), invalid)
    }
  }
  throw new Error(invalid)
}

function route(sourceName: string, flow: FeedFlow, url: string, parse: (body: string) => readonly ParsedFeedItem[],
  postJson?: string): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, parse, ...(postJson && { postJson }) }
}

/** Discover stories. Rows without a public profile username are dropped. */
function parseSnapchatDiscover(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Snapchat discover'
  const marker = '<script id="__NEXT_DATA__" type="application/json">'
  const start = body.indexOf(marker)
  const end = start < 0 ? -1 : body.indexOf('</script>', start)
  if (end < 0) throw new Error(invalid)
  const apollo = record(record(record(jsonDocument(body.slice(start + marker.length, end), invalid))?.props)?.pageProps)?.initialApollo
  const state = record(record(apollo)?.state)
  const root = record(state?.ROOT_QUERY)
  if (!state || !root) throw new Error(invalid)
  const feedKey = Object.keys(root).find(key => key.startsWith('discoverFeed('))
  const stories = record(feedKey ? root[feedKey] : undefined)?.stories
  if (!Array.isArray(stories)) throw new Error(invalid)
  return stories.flatMap((value): ParsedFeedItem[] => {
    const ref = text(record(value)?.__ref)
    const story = ref ? record(state[ref]) : undefined
    const id = text(story?.id)
    const creator = record(story?.creator)
    const username = text(creator?.username)
    const title = text(story?.title) ?? text(creator?.title)
    if (!story || !id || !snapStoryId.test(id) || !username || !snapUsername.test(username) || !title) return []
    const publishedAt = snapTime(story.publishedTimeInSec)
    return [{ id, title, url: `https://www.snapchat.com/@${username}`, ...(publishedAt && { publishedAt }) }]
  })
}

function snapTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const milliseconds = value >= 100_000_000_000 ? value : value * 1000
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** Popular or newest Blind posts. Rows with a blank title are dropped. */
function parseBlindPosts(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('data-testid="article-preview-card"')) throw new Error('Invalid Blind posts')
  const seen = new Set<string>()
  return [...body.matchAll(/href="\/post\/([a-z0-9]+(?:-[a-z0-9]+){2,40})"><span class="sr-only">([^<]*)<\/span>/g)]
    .flatMap((match): ParsedFeedItem[] => {
      const id = match[1]
      const title = text(decodeHtml(match[2] ?? ''))
      if (!id || !blindPost.test(id) || !title || seen.has(id)) return []
      seen.add(id)
      return [{ id, title, url: `https://www.teamblind.com/post/${id}` }]
    })
}

/** Channels in Blind's shared site navigation. Blank names are dropped. */
function parseBlindChannels(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('data-testid="side-nav-channel"')) throw new Error('Invalid Blind channels')
  const seen = new Set<string>()
  return [...body.matchAll(new RegExp(
    String.raw`href="\/channels\/([a-z0-9]+(?:-[a-z0-9]+){0,12})"[\s\S]{0,900}?data-testid="side-nav-chan`
    + String.raw`nel"[\s\S]{0,600}?<span class="block overflow-hidden text-ellipsis whitespace-nowrap"[^>]*`
    + String.raw`>([^<]*)<\/span>`,
    'g',
  ))]
    .flatMap((match): ParsedFeedItem[] => {
      const id = match[1]
      const title = text(decodeHtml(match[2] ?? ''))
      if (!id || !blindChannel.test(id) || !title || seen.has(id)) return []
      seen.add(id)
      return [{ id, title, url: `${BLIND_ORIGIN}/channels/${id}` }]
    })
}

function fantiaPosts(values: unknown[]): readonly ParsedFeedItem[] {
  return values.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = positiveId(post?.id)
    const title = text(post?.title)
    if (!post || !id || !title) return []
    const publishedAt = stamp(post.posted_at)
    return [{ id, title, url: `https://fantia.jp/posts/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Public ranking posts with stable identities. */
function parseFantiaPosts(body: string, invalid: string): readonly ParsedFeedItem[] {
  const posts = record(jsonDocument(body, invalid))?.posts
  if (!Array.isArray(posts)) throw new Error(invalid)
  return fantiaPosts(posts)
}

async function readFantiaFanclub(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const id = /^\/api\/v1\/fanclubs\/([1-9]\d*)$/.exec(url.pathname)?.[1]
  if (!id || !fantiaFanclub.test(id)) throw new Error('Invalid Fantia fanclub')
  const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error('Fantia fanclub unavailable')
  const fanclub = record(record(jsonDocument(await response.text(), 'Invalid Fantia fanclub'))?.fanclub)
  if (positiveId(fanclub?.id) !== id || !Array.isArray(fanclub?.recent_posts)) throw new Error('Invalid Fantia fanclub')
  return fantiaPosts(fanclub.recent_posts.filter(post => record(post)?.is_publish_open === true))
}

function okxTime(value: unknown): string | undefined {
  const digits = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof digits !== 'string' || !/^\d{10,13}$/.test(digits)) return undefined
  const milliseconds = digits.length <= 10 ? Number(digits) * 1000 : Number(digits)
  if (!Number.isSafeInteger(milliseconds)) return undefined
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** One OKX announcement page. Rows without an OKX article URL are dropped. */
function parseOkxAnnouncements(body: string, invalid: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, invalid))
  const details = record(Array.isArray(payload?.data) ? payload.data[0] : undefined)?.details
  if (payload?.code !== '0' || !Array.isArray(details)) throw new Error(invalid)
  return details.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const title = text(entry?.title)
    const url = typeof entry?.url === 'string' ? httpsUrl(entry.url, 'okx.com') : undefined
    if (!entry || !title || !url) return []
    const publishedAt = okxTime(entry.pTime)
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Disclosed Hacktivity reports. Rows without a public report URL are dropped. */
function parseHackerOneReports(body: string, invalid: string): readonly ParsedFeedItem[] {
  const data = record(jsonDocument(body, invalid))?.data
  if (!Array.isArray(data)) throw new Error(invalid)
  return data.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const attributes = record(entry?.attributes)
    const id = positiveId(entry?.id)
    const title = text(attributes?.title)
    const url = typeof attributes?.url === 'string' && hackerOneReport.test(attributes.url) ? attributes.url : undefined
    if (!entry || !attributes || !id || !title || url !== `https://hackerone.com/reports/${id}`) return []
    const publishedAt = stamp(attributes.disclosed_at)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Public programs ordered by launch. Rows without a program URL are dropped. */
function parseHackerOnePrograms(body: string): readonly ParsedFeedItem[] {
  const edges = record(record(record(jsonDocument(body, 'Invalid HackerOne programs'))?.data)?.teams)?.edges
  if (!Array.isArray(edges)) throw new Error('Invalid HackerOne programs')
  return edges.flatMap((value): ParsedFeedItem[] => {
    const node = record(record(value)?.node)
    const handle = text(node?.handle)
    const title = text(node?.name)
    const url = typeof node?.url === 'string' ? node.url : undefined
    if (!node || !handle || !hackerOneHandle.test(handle) || !title || url !== `https://hackerone.com/${handle}`) return []
    return [{ id: handle, title, url }]
  })
}

function portalDocument(body: string, invalid: string): Record<string, unknown> {
  const payload = record(embeddedObject(body, 'window.pbData = ', invalid))
  if (!payload) throw new Error(invalid)
  return payload
}

function portalCard(value: unknown): { id: string; title: string; slug: string; publishedAt?: string } | undefined {
  const card = record(value)
  const id = text(card?.id)
  const title = text(card?.name)
  const slug = text(card?.slug)
  if (!card || !id || !portalId.test(id) || !title || !slug || !portalSlug.test(slug)) return undefined
  const publishedAt = stamp(card.updatedAt)
  return { id, title, slug, ...(publishedAt && { publishedAt }) }
}

/** Public roadmap cards. Rows without a portal slug are dropped. */
function parseProductboardCards(body: string): readonly ParsedFeedItem[] {
  const cards = portalDocument(body, 'Invalid Productboard roadmap').portalCards
  if (!Array.isArray(cards)) throw new Error('Invalid Productboard roadmap')
  return cards.flatMap((value): ParsedFeedItem[] => {
    const card = portalCard(value)
    if (!card) return []
    return [{ id: card.id, title: card.title, url: `${productboardPortal}/c/${card.slug}`, ...(card.publishedAt && { publishedAt: card.publishedAt }) }]
  })
}

/** Posted updates on roadmap cards. Updates whose card is absent are dropped. */
function parseProductboardUpdates(body: string): readonly ParsedFeedItem[] {
  const payload = portalDocument(body, 'Invalid Productboard updates')
  if (!Array.isArray(payload.portalCards) || !Array.isArray(payload.portalCardUpdates)) throw new Error('Invalid Productboard updates')
  const cards = new Map<string, NonNullable<ReturnType<typeof portalCard>>>()
  for (const value of payload.portalCards) {
    const card = portalCard(value)
    if (card) cards.set(card.id, card)
  }
  return payload.portalCardUpdates.flatMap((value): ParsedFeedItem[] => {
    const update = record(value)
    const id = text(update?.id)
    const cardId = text(update?.portalCardId)
    const card = cardId ? cards.get(cardId) : undefined
    if (!update || !id || !portalId.test(id) || !card) return []
    const publishedAt = stamp(update.createdAt)
    return [{ id, title: card.title, url: `${productboardPortal}/c/${card.slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('Snapchat', 'F1', 'https://www.snapchat.com/discover', parseSnapchatDiscover),
  route('Blind', 'F3', `${BLIND_ORIGIN}/`, parseBlindChannels),
  route('Blind', 'F4', 'https://www.teamblind.com/?sort=pop', parseBlindPosts),
  route('Blind', 'F5', 'https://www.teamblind.com/?sort=id', parseBlindPosts),
  route('Fantia', 'F4', 'https://fantia.jp/api/v1/ranking/posts?brand_type=0&category=&per_page=30&period=daily&kind=point&rating_type=all', body => parseFantiaPosts(body, 'Invalid Fantia ranking')),
  route('OKX Feed', 'F1', 'https://www.okx.com/api/v5/support/announcements?page=1', body => parseOkxAnnouncements(body, 'Invalid OKX announcements')),
  route('OKX Feed', 'F4', 'https://www.okx.com/api/v5/support/announcements?annType=announcements-new-listings&page=1', body => parseOkxAnnouncements(body, 'Invalid OKX listings')),
  route('OKX Feed', 'F5', 'https://www.okx.com/api/v5/support/announcements?annType=trading-updates-us-aus&page=1', body => parseOkxAnnouncements(body, 'Invalid OKX trading updates')),
  route('HackerOne公开披露', 'F3', 'https://hackerone.com/graphql', parseHackerOnePrograms, hackerOnePrograms),
  route('HackerOne公开披露', 'F4', 'https://api.hackerone.com/v1/hackers/hacktivity?page[size]=25&queryString=disclosed:true&sort=-votes', body => parseHackerOneReports(body, 'Invalid HackerOne ranking')),
  route('HackerOne公开披露', 'F5', 'https://api.hackerone.com/v1/hackers/hacktivity?page[size]=25&queryString=disclosed:true&sort=-latest_disclosable_activity_at', body => parseHackerOneReports(body, 'Invalid HackerOne disclosures')),
  route('Productboard公开Roadmap', 'F2', productboardPortal, parseProductboardCards),
  route('Productboard公开Roadmap', 'F5', productboardPortal, parseProductboardUpdates),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['Blind', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: BLIND_ORIGIN,
    resolve(input, flow) {
      if (flow !== 'F3') return undefined
      const url = URL.parse(input)
      if (url && (url.origin !== BLIND_ORIGIN || url.username || url.password || url.search || url.hash)) return undefined
      const slug = url ? /^\/channels\/([^/]+)\/?$/.exec(url.pathname)?.[1] : input
      return slug && blindChannel.test(slug) ? new URL(`/channels/${slug}`, BLIND_ORIGIN) : undefined
    },
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      if (!response.ok) throw new Error(`Blind channel returned HTTP ${response.status}`)
      const body = await response.text()
      const canonical = /<link\b[^>]*\brel="canonical"[^>]*\bhref="([^"]+)"/i.exec(body)?.[1]
      if (canonical !== url.href || !body.includes('data-testid="channel-top-card-name"')) throw new Error('Invalid Blind channel')
      return parseBlindPosts(body)
    },
  }],
  ['Fantia', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://fantia.jp',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !fantiaFanclub.test(input)) return undefined
      return new URL(`https://fantia.jp/api/v1/fanclubs/${input}`)
    },
    readFixed: readFantiaFanclub,
  }],
])
