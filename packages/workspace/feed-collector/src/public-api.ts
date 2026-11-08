/** Anonymous public platform API routes. */
import type { FeedFlow, FeedIndexProvider, FeedItemBody, FeedSearchHit, ParsedFeedItem } from './types.ts'
import { wave1A03NativeDetail, wave1A03NativeSearch } from './platform-batches/wave1/a03.ts'
import { ckanNativeDetail, ckanNativeSearch } from './platform-batches/wave1/a08.ts'
import { anilistNativeDetail, anilistNativeSearch } from './platform-batches/wave1/a15.ts'
import { modrinthNativeDetail, modrinthNativeSearch } from './platform-batches/wave1/a16.ts'
import { gogNativeDetail, gogNativeSearch } from './platform-batches/wave2/b08.ts'
import { disqusThreadDetail } from './platform-batches/wave1/a18.ts'
import { nugetNativeDetail, nugetNativeSearch } from './platform-batches/wave1/a14.ts'
import { wave4DetailRoutes, wave4SearchRoutes } from './platform-batches/wave4/registry.ts'
import { wave5DetailRoutes, wave5SearchRoutes } from './platform-batches/wave5/registry.ts'
import { wave6DetailRoutes, wave6SearchRoutes } from './platform-batches/wave6/registry.ts'
import { wave7DetailRoutes, wave7SearchRoutes } from './platform-batches/wave7/registry.ts'
import { parseBluesky } from './routes/bluesky-public.ts'
import { chinesePublisherDetail, chinesePublisherSearch } from './routes/china-publishers.ts'
import { chineseJobDetail, chineseJobSearch } from './routes/china-jobs.ts'
import { federatedFixedDetails, federatedInstanceDetails, federatedSearchRoutes } from './routes/federated-native.ts'
import { forumNativeDetail, forumNativeSearch } from './routes/forum-native.ts'
import { repositoryNativeDetail, repositoryNativeSearch } from './routes/repository-native.ts'
import { techCrunchNativeSearch } from './routes/techcrunch.ts'
import { nostrNativeDetail, nostrNativeSearch } from './routes/nostr-native.ts'
import { coinGeckoNativeDetail, coinGeckoNativeSearch } from './routes/market-api.ts'
import { pinterestDetail } from './routes/pinterest-native.ts'
import { ssrnCrossrefDetail, ssrnCrossrefSearch } from './platform-batches/wave4/d10-ssrn.ts'

type SameOriginRead = (target: URL, postJson?: string) => Promise<string>
type InstanceFeedTransport<Result, Args extends unknown[]> = {
  instance: true
  maxRequests?: number
  /** Media ranges for the adapter's anonymous instance requests. Omit for the transport default. */
  accept?: string
} & (
  | { parse(body: string, ...args: Args): Result; read?: never }
  | { read(url: URL, request: SameOriginRead, ...args: Args): Promise<Result>; parse?: never }
)

/** Public provider search and the source flow assigned to its results. */
export interface NativeFeedSearchRoute {
  sourceName: string
  flow: FeedFlow
  instance?: never
  userAgent?: string
  /** Media types accepted by this fixed provider request. Omit for the transport default. */
  accept?: string
  alternateAddressOnReset?: true
  /** Resolve a query on the adapter's trusted provider origin. */
  resolve(query: string): URL
  postJson?(query: string): string
  /** Run a bounded chain of anonymous requests to the resolved provider origin. */
  read?: { maxRequests: number; get(url: URL, fetcher: typeof fetch, query: string): Promise<string> }
  /** Parse provider results. The Host supplies the submitted query for responses that need query validation. */
  parse(body: string, query?: string): readonly ParsedFeedItem[]
}

/** One provider detail operation for a retained item's validated identity. */
export interface NativeFeedDetailRoute {
  sourceName: string
  instance?: never
  /** Declare abstract or summary coverage. Omit when the parser returns the item's body. */
  coverage?: 'summary'
  userAgent?: string
  /** Media types accepted by this fixed provider request. Omit for the transport default. */
  accept?: string
  /** Byte range for a detail parser that can read a complete field from a document prefix. */
  range?: `bytes=0-${number}`
  alternateAddressOnReset?: true
  resolve(item: FeedSearchHit['item'], flow: FeedFlow): URL | undefined
  postJson?(item: FeedSearchHit['item']): string | undefined
  /** Resolve the provider-required Referer for this retained item. Omit when the request needs none.
   * @param item - Retained item whose validated identity selected this detail route.
   * @returns The referring page sent in the existing anonymous detail request.
   */
  referer?(item: FeedSearchHit['item']): URL | string
  /** Run an anonymous request chain on the resolved provider origin within the shared detail deadline and byte limits. */
  read?: {
    maxRequests: number
    /** Read the provider payload using only the Host's bounded, same-origin transport.
     * @param url - Validated initial provider URL for this retained item.
     * @param fetcher - Transport enforcing the declared request count and existing detail limits.
     * @param item - Retained identity that the reader and parser must bind to the response.
     * @returns Provider payload passed to this route's parser.
     */
    get(url: URL, fetcher: typeof fetch, item: FeedSearchHit['item']): Promise<string>
  }
  /** Provider encoding when the detail endpoint serves a legacy character set. */
  encoding?: 'gbk'
  /** Prefer the Desktop document reader for the declared public or retained signed-in access. */
  desktopPreferred?: 'anonymous' | 'signed-in'
  /** Allow the existing authorized Desktop reader after this provider returns no body.
   * @param body - Provider response received for the retained item.
   * @param item - Retained item whose native detail request matched.
   * @returns Whether the Desktop can render this item type.
   */
  desktopFallbackOnMissingBody?(body: string, item: FeedSearchHit['item']): boolean
  parse(body: string, item: FeedSearchHit['item']): FeedItemBody | undefined
}

/** Public search of a caller-selected instance using bounded, same-origin reads. */
export type InstanceFeedSearchRoute = {
  sourceName: string
  flow: FeedFlow
  /** Resolve a query relative to the validated site selection. */
  resolve(query: string, instance: URL): URL | undefined
} & InstanceFeedTransport<readonly ParsedFeedItem[], [query: string]>

/** Public detail lookup within the instance that supplied the retained item. */
export type InstanceFeedDetailRoute = {
  sourceName: string
  /** Declare abstract or summary coverage. Omit when the reader returns the item's body. */
  coverage?: 'summary'
  /** Resolve a detail URL using the retained instance selector when required. */
  resolve(item: FeedSearchHit['item'], flow: FeedFlow, instance: URL): URL | undefined
} & InstanceFeedTransport<FeedItemBody | undefined, [item: FeedSearchHit['item']]>

/** Search operation selected by the collector. */
export type RegisteredNativeFeedSearchRoute = NativeFeedSearchRoute | InstanceFeedSearchRoute
/** Detail operation selected by the collector. */
export type RegisteredNativeFeedDetailRoute = NativeFeedDetailRoute | InstanceFeedDetailRoute

/** Anonymous search of source records held by an external index. */
export interface IndexedFeedSearchRoute extends NativeFeedSearchRoute {
  indexProvider: FeedIndexProvider
}

/** Summary of an exact source record from an external index. */
export interface IndexedFeedDetailRoute extends NativeFeedDetailRoute {
  indexProvider: FeedIndexProvider
  coverage: 'summary'
}

/** External index searches stay separate from source-native searches. */
export const indexedFeedSearchRoutes: readonly IndexedFeedSearchRoute[] = [ssrnCrossrefSearch]

/** External index summaries stay separate from source-native reads. */
export const indexedFeedDetailRoutes: readonly IndexedFeedDetailRoute[] = [ssrnCrossrefDetail]

/** Registered public detail operations. */
export const nativeFeedDetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [{
  sourceName: 'Hacker News',
  resolve(item) {
    return /^\d{1,16}$/.test(item.id) ? new URL(`https://hacker-news.firebaseio.com/v0/item/${item.id}.json`) : undefined
  },
  parse(body, item) {
    const value = object(JSON.parse(body))
    if (String(value.id) !== item.id || value.deleted || value.dead || typeof value.text !== 'string' || !value.text.trim()) return undefined
    return { text: value.text, format: 'html' }
  },
}, ...wave1A03NativeDetail, ...ckanNativeDetail, anilistNativeDetail, modrinthNativeDetail, gogNativeDetail,
nugetNativeDetail, nostrNativeDetail, ...repositoryNativeDetail, ...forumNativeDetail, disqusThreadDetail, ...chinesePublisherDetail,
...chineseJobDetail, ...federatedFixedDetails, ...federatedInstanceDetails,
...wave4DetailRoutes.filter(route => route.sourceName !== 'Yelp' && route.sourceName !== '老虎社区'),
...wave5DetailRoutes, ...wave6DetailRoutes, ...wave7DetailRoutes, coinGeckoNativeDetail, pinterestDetail]

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

export { parseBluesky } from './routes/bluesky-public.ts'

function parseHackerNews(body: string): readonly ParsedFeedItem[] {
  const hits = object(JSON.parse(body)).hits
  if (!Array.isArray(hits)) throw new Error('Invalid Hacker News feed')
  return hits.flatMap((value): ParsedFeedItem[] => {
    const hit = object(value)
    if (typeof hit.objectID !== 'string' || !/^\d+$/.test(hit.objectID) || typeof hit.title !== 'string' || !hit.title.trim()) return []
    const id = hit.objectID
    const publishedAt = typeof hit.created_at === 'string' ? hit.created_at : undefined
    const content = typeof hit.story_text === 'string' && hit.story_text
      ? { text: hit.story_text, format: 'html' as const }
      : undefined
    return [{ id, title: hit.title.trim(), url: `https://news.ycombinator.com/item?id=${id}`, ...(publishedAt && { publishedAt }), ...(content && { content }) }]
  })
}

/** Public full-text search independent of the source's preset streams. */
export const nativeFeedSearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [{
  sourceName: 'Hacker News',
  flow: 'F4',
  resolve(query) {
    const url = new URL('https://hn.algolia.com/api/v1/search')
    url.search = new URLSearchParams({ query, tags: 'story', hitsPerPage: '30' }).toString()
    return url
  },
  parse: parseHackerNews,
}, ...wave1A03NativeSearch, ...ckanNativeSearch, anilistNativeSearch, modrinthNativeSearch, gogNativeSearch,
nugetNativeSearch, nostrNativeSearch, ...repositoryNativeSearch, ...forumNativeSearch, techCrunchNativeSearch,
...chinesePublisherSearch, ...chineseJobSearch, ...federatedSearchRoutes, ...wave4SearchRoutes, ...wave5SearchRoutes,
...wave6SearchRoutes, ...wave7SearchRoutes, coinGeckoNativeSearch]

/** Public feeds that can be collected without credentials. */
export const publicApiRoutes: readonly { sourceName: string; flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6'; url: string; parse(body: string): readonly ParsedFeedItem[] }[] = [
  { sourceName: 'Hacker News', flow: 'F4', url: 'https://hn.algolia.com/api/v1/search?tags=front_page', parse: parseHackerNews },
  { sourceName: 'Bluesky', flow: 'F5', url: 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=bsky.app', parse: parseBluesky },
]
