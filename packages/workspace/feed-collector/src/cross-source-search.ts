/** Free cross-source live discovery and deduplication across public indexes and web search. */
import { createHash } from 'node:crypto'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { WebRuntime } from '@moonweaveai/cantilune-web'
import { buildExcerpt, enrichFeedItem, safeMediaUrl } from './media-extract.ts'
import {
  queryArxiv, queryBilibili, queryGitHub, queryHackerNews, queryReddit, queryWikipedia,
  resolveDiscoverySourceId, searchSiteLive, type LiveSourceRecord,
} from './source-live-search.ts'
import type { FeedItemRef, FeedMediaType, FeedSearchHit, FeedSourceId, ParsedFeedItem } from './types.ts'

/**
 * Normalize an item URL for cross-source deduplication by stripping fragments, trailing slashes, and tracking query parameters.
 * @param raw - Item URL.
 * @returns Canonical dedup key, or undefined when the URL is absent or invalid.
 */
export function canonicalItemUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const parsed = URL.parse(raw)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return undefined
  parsed.hash = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^(?:utm_|fbclid$|gclid$|ref$|spm$|from$)/i.test(key)) parsed.searchParams.delete(key)
  }
  const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname
  const query = parsed.searchParams.toString()
  return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${pathname}${query ? `?${query}` : ''}`
}

/**
 * Compute a simple relevance score for a feed item against normalized query terms.
 * @param item - Candidate item.
 * @param terms - Lowercased query tokens.
 * @returns Non-negative relevance score (higher is better).
 */
export function scoreFeedItem(item: Omit<ParsedFeedItem, 'content'>, terms: readonly string[]): number {
  if (terms.length === 0) return 1
  const title = item.title.normalize('NFKC').toLowerCase()
  const meta = [item.author, item.sourceName, ...(item.tags ?? [])].filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  const summary = [item.excerpt, item.summary].filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  const body = (item.bodyText ?? '').normalize('NFKC').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 10
    if (meta.includes(term)) score += 5
    if (summary.includes(term)) score += 3
    if (body.includes(term)) score += 1
  }
  return score
}

/**
 * Deduplicate and rank cross-source search hits by canonical URL, metadata richness, relevance, and recency.
 * @param hits - Combined local, live, and discovery hits.
 * @param query - Original user search query.
 * @param mediaType - Optional media filter.
 * @param limit - Maximum number of hits to return.
 * @returns Deduplicated, ranked hits and truncation flag.
 */
export function mergeAndRankCrossSourceHits(
  hits: readonly FeedSearchHit[],
  query: string,
  mediaType: FeedMediaType | undefined,
  limit: number,
): { items: FeedSearchHit[]; truncated: boolean } {
  const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean)
  const richness = (hit: FeedSearchHit): number =>
    (hit.origin === undefined ? 4 : hit.origin === 'live' ? 2 : 0)
    + (hit.item.coverUrl ? 2 : 0)
    + (hit.item.excerpt ? 2 : 0)
    + (hit.item.author ? 1 : 0)
    + (hit.item.bodyText ? 2 : 0)

  const byKey = new Map<string, FeedSearchHit>()
  for (const hit of hits) {
    const effectiveType = hit.item.mediaType ?? 'article'
    if (mediaType !== undefined && effectiveType !== mediaType) continue
    const key = canonicalItemUrl(hit.item.url) ?? hit.ref
    const existing = byKey.get(key)
    if (!existing || richness(hit) > richness(existing)) {
      byKey.set(key, hit)
    }
  }

  const timestamp = (hit: FeedSearchHit): number => {
    const published = Date.parse(hit.item.publishedAt ?? '')
    return Number.isFinite(published) ? published : Date.parse(hit.fetchedAt) || 0
  }

  const ranked = [...byKey.values()].sort((left, right) => {
    const scoreDiff = scoreFeedItem(right.item, terms) - scoreFeedItem(left.item, terms)
    if (scoreDiff !== 0) return scoreDiff
    const timeDiff = timestamp(right) - timestamp(left)
    if (timeDiff !== 0) return timeDiff
    return left.ref.localeCompare(right.ref)
  })
  return {
    items: ranked.slice(0, limit),
    truncated: ranked.length > limit,
  }
}

async function queryWebFallback(
  web: Pick<WebRuntime, 'search'> | undefined,
  query: string,
  perSource: number,
  signal: AbortSignal,
): Promise<LiveSourceRecord | null> {
  if (!web) return null
  const answer = await web.search({ query, queryOnly: true, maxResults: perSource }, signal)
  const items: ParsedFeedItem[] = []
  for (const row of answer.sources) {
    const url = safeMediaUrl(row.url)
    if (!url) continue
    const host = URL.parse(url)?.hostname.replace(/^www\./, '')
    const excerpt = buildExcerpt(row.snippet)
    items.push(enrichFeedItem({
      id: url,
      title: row.title?.trim().slice(0, 512) || url,
      url,
      ...(row.publishedAt && { publishedAt: row.publishedAt.slice(0, 64) }),
      ...(excerpt && { summary: excerpt, excerpt }),
      ...(host && { sourceName: host }),
    }, { sourceName: host }))
  }
  return items.length > 0 ? { source: resolveDiscoverySourceId('Web'), sourceName: 'Web', items } : null
}

/**
 * Concurrently query free public discovery APIs (HN, GitHub, arXiv, Bilibili, Reddit, Wikipedia, and web/RSS fallback).
 * @param options - Query, per-source limit, abort signal, timeout, optional web runtime, and fetch implementation.
 * @returns Discovery records and whether any upstream source failed or timed out.
 */
export async function searchPublicDiscovery(options: {
  query: string
  limit: number
  signal: AbortSignal
  timeoutMs: number
  web?: Pick<WebRuntime, 'search'> | undefined
  fetchImpl?: typeof fetch | undefined
}): Promise<{ records: LiveSourceRecord[]; partial: boolean }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const perSource = Math.max(3, Math.min(10, Math.ceil(options.limit / 2)))
  const perSourceTimeout = Math.min(options.timeoutMs, 4500)
  const run = async (
    task: (signal: AbortSignal) => Promise<LiveSourceRecord | null>,
  ): Promise<{ ok: boolean; value: LiveSourceRecord | null }> => {
    try {
      const taskSignal = AbortSignal.any([options.signal, AbortSignal.timeout(perSourceTimeout)])
      const value = await task(taskSignal)
      return { ok: true, value }
    } catch (error) {
      // Individual discovery failures degrade gracefully so remaining sources still return results.
      void error
      return { ok: false, value: null }
    }
  }

  const settled = await Promise.all([
    run(sig => queryHackerNews(fetchImpl, options.query, perSource, sig)),
    run(sig => queryGitHub(fetchImpl, options.query, perSource, sig)),
    run(sig => queryArxiv(fetchImpl, options.query, perSource, sig)),
    run(sig => queryBilibili(fetchImpl, options.query, perSource, sig)),
    run(sig => queryReddit(fetchImpl, options.query, perSource, sig)),
    run(sig => queryWikipedia(fetchImpl, options.query, perSource, sig)),
    ...(options.web ? [run(sig => queryWebFallback(options.web, options.query, perSource, sig))] : []),
  ])

  const records = settled.flatMap(entry => entry.value ? [entry.value] : [])
  let partial = settled.some(entry => !entry.ok)
  if (records.length === 0) {
    const fallback = await searchSiteLive({
      sourceName: 'Web',
      query: options.query,
      limit: perSource,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      web: options.web,
      fetchImpl,
    })
    if (fallback.items.length > 0) {
      records.push({ source: resolveDiscoverySourceId('Web'), sourceName: 'Web', items: fallback.items })
      partial = false
    } else if (fallback.partial) {
      partial = true
    }
  }
  return { records, partial }
}

/**
 * Create a deterministic reference for a discovery item.
 * @param source - Source identifier.
 * @param item - Normalized item.
 * @returns Branded opaque item reference.
 */
export function discoveryItemRef(source: FeedSourceId, item: ParsedFeedItem): FeedItemRef {
  return brandString<FeedItemRef>(createHash('sha256').update(JSON.stringify(['discovery', source, item.id, item.url ?? null])).digest('hex'))
}
