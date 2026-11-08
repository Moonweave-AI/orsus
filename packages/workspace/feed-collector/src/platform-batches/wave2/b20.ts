/** Public feeds for wave 2 group b20. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import { NOSTR_ORIGIN } from '../../routes/nostr-native.ts'

const IDENTIFIER = DEFAULT_USER_AGENT
const PIXELFED_ORIGIN = 'https://pixelfed.social'
const ANGELLIST_ORIGIN = 'https://q8bht0jl.api.sanity.io'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function plain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const collapsed = value.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return collapsed || undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return undefined
  return url.href
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1_000_000_000 || value > 2_000_000_000) return undefined
  return new Date(value * 1000).toISOString()
}

function nostrEvent(event: Record<string, unknown> | undefined): ParsedFeedItem[] {
  if (!event || event.kind !== 1) return []
  const id = typeof event.id === 'string' && /^[0-9a-f]{64}$/.test(event.id) ? event.id : undefined
  const title = plain(event.content)
  if (!id || !title) return []
  const publishedAt = unixTime(event.created_at)
  return [{ id, title, url: `https://njump.me/${id}`, ...(publishedAt && { publishedAt }) }]
}

function parseNostrNotes(body: string): readonly ParsedFeedItem[] {
  const notes = record(JSON.parse(body))?.notes
  if (!Array.isArray(notes)) throw new Error('Invalid Nostr notes')
  return notes.flatMap(item => nostrEvent(record(record(item)?.event)))
}

function parseNostrEvents(body: string): readonly ParsedFeedItem[] {
  const events = record(JSON.parse(body))?.events
  if (!Array.isArray(events)) throw new Error('Invalid Nostr profile notes')
  return events.flatMap(item => nostrEvent(record(item)))
}

function profileName(profile: Record<string, unknown>): string | undefined {
  return text(profile.preferred_name) || text(profile.name) || text(profile.display_name)
}

function parseNostrProfiles(body: string): readonly ParsedFeedItem[] {
  const profiles = record(JSON.parse(body))?.profiles
  if (!Array.isArray(profiles)) throw new Error('Invalid Nostr follows')
  return profiles.flatMap((item): ParsedFeedItem[] => {
    const profile = record(item)
    const id = profile && typeof profile.pubkey === 'string' && /^[0-9a-f]{64}$/.test(profile.pubkey) ? profile.pubkey : undefined
    const title = profile ? profileName(profile) : undefined
    if (!id || !title) return []
    return [{ id, title, url: `https://njump.me/p/${id}` }]
  })
}

function nostrKey(input: string): string | undefined {
  if (/^[0-9a-fA-F]{64}$/.test(input)) return input.toLowerCase()
  if (/^npub1[02-9ac-hj-np-z]{58}$/.test(input)) return input
  return undefined
}

async function nostrJson(
  fetcher: typeof fetch,
  url: URL,
  init?: { method?: string; body?: string; headers?: Record<string, string> },
): Promise<string> {
  const response = await fetcher(url, {
    ...(init?.method && { method: init.method }),
    ...(init?.body && { body: init.body }),
    headers: { Accept: 'application/json', ...init?.headers },
  })
  if (!response.ok) throw new Error(`Nostr returned HTTP ${response.status}`)
  return response.text()
}

async function readNostr(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const body = await nostrJson(fetcher, url)
  if (url.pathname.endsWith('/notes')) return parseNostrEvents(body)
  const pubkeys = record(record(JSON.parse(body))?.follows)?.pubkeys
  if (!Array.isArray(pubkeys)) throw new Error('Invalid Nostr follows')
  const ids = pubkeys.flatMap(item => typeof item === 'string' && /^[0-9a-f]{64}$/.test(item) ? [item] : []).slice(0, 20)
  if (ids.length === 0) return []
  const profiles = await nostrJson(fetcher, new URL('/v1/profiles/metadata', NOSTR_ORIGIN), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pubkeys: ids }),
  })
  return parseNostrProfiles(profiles)
}

function pixelfedStatus(value: unknown): ParsedFeedItem[] {
  const status = record(value)
  const id = status && typeof status.id === 'string' && /^[0-9]{1,24}$/.test(status.id) ? status.id : undefined
  if (!status || !id || status.sensitive === true) return []
  const title = plain(status.content_text) || plain(status.content)
  if (!title) return []
  const url = httpsUrl(status.url)
  const publishedAt = text(status.created_at)
  return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
}

function parsePixelfedPosts(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Pixelfed posts')
  return payload.flatMap(item => pixelfedStatus(item))
}

function parsePixelfedTag(body: string): readonly ParsedFeedItem[] {
  const tags = record(JSON.parse(body))?.tags
  if (!Array.isArray(tags)) throw new Error('Invalid Pixelfed tag')
  return tags.flatMap(item => pixelfedStatus(record(item)?.status))
}

function angelListUrl(type: 'blogPost' | 'report', order: 'publishedAt' | '_updatedAt'): string {
  const url = new URL('/v2021-10-21/data/query/production', ANGELLIST_ORIGIN)
  url.searchParams.set('query', `*[_type=="${type}"]|order(${order} desc)[0...20]{_id,title,"slug":slug.current,publishedAt,_updatedAt}`)
  return url.href
}

function parseAngelList(body: string): readonly ParsedFeedItem[] {
  const result = record(JSON.parse(body))?.result
  if (!Array.isArray(result)) throw new Error('Invalid AngelList documents')
  return result.flatMap((item): ParsedFeedItem[] => {
    const document = record(item)
    const id = document && typeof document._id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(document._id)
      ? document._id
      : undefined
    const slug = document && typeof document.slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(document.slug) ? document.slug : undefined
    const title = document ? text(document.title) : undefined
    if (!id || !slug || !title) return []
    const publishedAt = text(document?.publishedAt) || text(document?._updatedAt)
    return [{ id, title, url: `https://www.angellist.com/blog/${slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

function pixelfedAccount(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(input) || input.includes('..')) return undefined
  return new URL(`https://pixelfed.social/users/${input}.atom`)
}

function nostrAccount(input: string, flow: FeedFlow): URL | undefined {
  const id = nostrKey(input)
  if (!id || (flow !== 'F2' && flow !== 'F5')) return undefined
  if (flow === 'F5') return new URL(`/v1/profiles/${id}/notes?limit=20`, NOSTR_ORIGIN)
  return new URL(`/v1/social/${id}?follows_limit=20&followers_limit=0`, NOSTR_ORIGIN)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Nostr', flow: 'F3', userAgent: IDENTIFIER, url: `${NOSTR_ORIGIN}/v1/hashtags/nostr/notes?limit=20`, parse: parseNostrNotes },
  { sourceName: 'Nostr', flow: 'F4', userAgent: IDENTIFIER, url: `${NOSTR_ORIGIN}/v1/notes/trending?limit=20`, parse: parseNostrNotes },
  { sourceName: 'Pixelfed', flow: 'F3', userAgent: IDENTIFIER, url: `${PIXELFED_ORIGIN}/api/v2/discover/tag?hashtag=analogphotography&page=1`, parse: parsePixelfedTag },
  { sourceName: 'Pixelfed', flow: 'F4', userAgent: IDENTIFIER, url: `${PIXELFED_ORIGIN}/api/pixelfed/v2/discover/posts/trending?range=daily`, parse: parsePixelfedPosts },
  { sourceName: 'AngelList Venture', flow: 'F4', userAgent: IDENTIFIER, url: angelListUrl('report', '_updatedAt'), parse: parseAngelList },
  { sourceName: 'AngelList Venture', flow: 'F5', userAgent: IDENTIFIER, url: angelListUrl('blogPost', 'publishedAt'), parse: parseAngelList },
  { sourceName: 'Glassdoor', flow: 'F5', userAgent: IDENTIFIER, url: 'https://www.glassdoor.com/blog/feed/' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Nostr', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: NOSTR_ORIGIN, maxRequests: 2,
    resolve: nostrAccount,
    readFixed: readNostr,
  }],
  ['Pixelfed', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: PIXELFED_ORIGIN,
    resolve: pixelfedAccount,
  }],
])
