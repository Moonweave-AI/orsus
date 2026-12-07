/** Public site search and the transient, source-bound references it issues. */
import { createHash } from 'node:crypto'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { WebRuntime } from '@moonweaveai/cantilune-web'
import { resolvePublicAddresses, type HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { publicWebSite, type PublicWebSite } from './public-web-sites.ts'
import { publicArticleOrigin, readPublicArticle, readPublicWebArticle } from './public-article-reader.ts'
import type { FeedItemBody, FeedItemRef, FeedItemResult, FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSourceId } from './types.ts'

interface RetainedWebHit {
  hit: FeedSearchHit & { origin: 'web' }
  page: URL
  title?: RegExp
  name: string
  bytes: number
}

const TRACKING_QUERY_RE = /^(?:utm_|fbclid$|gclid$|ref$|spm$|from$|feature$|si$)/i
const ALLOWED_CONTENT_PARAMS = new Set(['v', 'id', 'p', 'bvid', 'aid', 'cid', 'item', 'post', 'story', 'article', 'abstract_id'])

function acceptedPage(site: PublicWebSite, value: string, title: string | undefined): URL | undefined {
  if (value.length > 2048) return undefined
  const url = URL.parse(value)
  if (url?.origin !== site.url.origin || url.username || url.password
    || !url.pathname.startsWith(site.url.pathname)
    || (site.path && !site.path.test(url.pathname)) || (site.title && !site.title.test(title?.trim() ?? ''))) return undefined
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_QUERY_RE.test(key)) {
      url.searchParams.delete(key)
    } else if (!ALLOWED_CONTENT_PARAMS.has(key.toLowerCase())) {
      // Reject credential-bearing or arbitrary query strings outside known public content identifiers.
      return undefined
    }
  }
  if (url.pathname === '/' && !url.search) return undefined
  url.hash = ''
  return url
}

function matchesSearchWords(words: readonly string[], indexedText: string): boolean {
  if (words.length <= 2) {
    return words.every((word) => {
      if (indexedText.includes(word)) return true
      // For multi-character CJK phrases, accept matching 2-character bigrams.
      if (/[\u4e00-\u9fff]{3,}/.test(word)) {
        for (let i = 0; i < word.length - 1; i++) {
          if (indexedText.includes(word.slice(i, i + 2))) return true
        }
      }
      return false
    })
  }
  const matched = words.filter(word => indexedText.includes(word)).length
  return matched >= Math.ceil(words.length * 0.6)
}

const missingProviderCodes = new Set(['WEB_PROVIDER_CONFIGURED_MISSING', 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE', 'WEB_PROVIDER_UNAVAILABLE'])

/** Retain only source-scoped public search metadata and read pages through the anonymous HTTP provider. */
export class PublicWebSearch {
  private readonly retained = new Map<FeedItemRef, RetainedWebHit>()
  private bytes = 0

  /**
   * @param fetchPage - Anonymous HTTP provider enforcing pinned public DNS and same-origin redirects.
   * @param limits - Existing Feed request and retention limits.
   * @param engines - SearXNG engines selected for public site queries.
   */
  constructor(private readonly fetchPage: Pick<HttpFetchProvider, 'fetch'>, private readonly limits: {
    maxBytes: number
    maxItems: number
    timeoutMs: number
  }, private readonly engines: readonly string[] | undefined) {}

  /**
   * Search the public index of one selected site. The provider receives only the submitted terms and this site's scope.
   * @param web - Existing web service hosting the bundled provider.
   * @param name - Catalog source name.
   * @param request - Explicit public web request; flow filters cannot cross into web search.
   * @param signal - Caller and collector cancellation signal.
   * @param stillAuthorized - Revalidate the initiating owner before external dispatch and before returning results.
   * @returns Verified site links, an explicit missing-provider result, or a classified failure.
   */
  async search(web: Pick<WebRuntime, 'search'> | undefined, name: string, request: FeedSearchRequest, signal: AbortSignal,
    stillAuthorized?: () => Promise<boolean>): Promise<FeedSearchResult> {
    const { source } = request
    const limit = request.limit ?? this.limits.maxItems
    const terms = request.query.normalize('NFKC').trim().replace(/\s+/gu, ' ')
    const words = terms.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu)
    // Prevent web-engine selectors and operators from modifying the public site query.
    if (source === undefined || request.flow !== undefined || !words || request.query.length > 512
      || /[:!\p{C}]/u.test(terms) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { status: 'failed' }
    const site = publicWebSite(name, request.resource)
    if (!site) return { status: 'unavailable', reason: 'web-site' }
    if (!web) return { status: 'unavailable', reason: 'web-provider' }
    const cancellation = AbortSignal.any([signal, AbortSignal.timeout(this.limits.timeoutMs)])
    if (request.resource !== undefined) {
      try {
        await resolvePublicAddresses(site.url.hostname, cancellation)
      } catch (error) {
        void error
        return { status: 'unavailable', reason: 'web-site' }
      }
    }
    if (stillAuthorized && !await stillAuthorized()) return { status: 'unavailable' }
    try {
      cancellation.throwIfAborted()
      const requested = Math.min(limit, this.limits.maxItems)
      const query = [`site:${site.url.hostname}${site.url.pathname === '/' ? '' : site.url.pathname}`, site.indexQualifier, terms]
        .filter(Boolean).join(' ')
      const answer = await web.search({ query,
        queryOnly: true, maxResults: requested, ...(this.engines && { engines: this.engines }) }, cancellation, { provider: 'searxng' })
      cancellation.throwIfAborted()
      if (stillAuthorized && !await stillAuthorized()) return { status: 'unavailable' }
      const fetchedAt = new Date().toISOString()
      const items: FeedSearchHit[] = []
      let responseBytes = 128
      let truncated = answer.truncated
      const seen = new Set<string>()
      for (const row of answer.sources) {
        const page = acceptedPage(site, row.url, row.title)
        if (!page || seen.has(page.href)) continue
        // Some indexes return nearby site pages when none matches the query.
        const indexedText = [row.title, row.snippet, page.pathname, page.search].join(' ').normalize('NFKC').toLowerCase()
        if (!matchesSearchWords(words, indexedText)) continue
        seen.add(page.href)
        const item = {
          id: page.href,
          title: row.title?.trim().slice(0, 512) || page.href,
          url: page.href,
          ...(row.publishedAt && { publishedAt: row.publishedAt.slice(0, 64) }),
          ...(row.snippet && { summary: row.snippet.slice(0, 1024) }),
        }
        const ref = brandString<FeedItemRef>(createHash('sha256')
          .update(JSON.stringify(['web', source, site.url.href, item])).digest('hex'))
        const hit = { source, origin: 'web' as const, item: { ...item, ref }, ref, fetchedAt }
        const bytes = Buffer.byteLength(JSON.stringify([hit, site.url.href, name]))
        if (responseBytes + bytes > this.limits.maxBytes) { truncated = true; break }
        responseBytes += bytes
        this.retain({ hit, name, page, ...(site.title && { title: site.title }), bytes })
        items.push(hit)
      }
      if (items.length === 0 && answer.partial) return { status: 'failed', reason: 'web-upstream' }
      return { status: 'ok', mode: 'web', items, truncated, ...(answer.partial && { partial: true }) }
    } catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string' && missingProviderCodes.has(error.code)) {
        return { status: 'unavailable', reason: 'web-provider' }
      }
      return { status: 'failed', reason: 'web-upstream' }
    }
  }

  /**
   * Test for a retained reference before account-specific access checks.
   * @param ref - Opaque item revision.
   * @param source - Optional exact source filter.
   * @returns Whether the reference belongs to this public search cache.
   */
  has(ref: FeedItemRef, source?: FeedSourceId): boolean {
    const entry = this.retained.get(ref)
    return entry !== undefined && (source === undefined || entry.hit.source === source)
  }

  /**
   * Read the retained page without contacting the search index or any authenticated adapter.
   * @param ref - Opaque item revision returned by search.
   * @param signal - Caller and collector cancellation signal.
   * @param scope - Required catalog source for model reads.
   * @param allowFetch - Whether the collector has capacity for another network read.
   * @param bound - Existing UTF-8 item limit.
   * @returns A page excerpt, an index snippet, or unavailable content when neither can be used.
   */
  async read(ref: FeedItemRef, signal: AbortSignal, scope: FeedSourceId | undefined, allowFetch: boolean,
    bound: (body: FeedItemBody) => FeedItemBody): Promise<FeedItemResult> {
    const entry = this.retained.get(ref)
    if (!entry || (scope !== undefined && entry.hit.source !== scope)) return { status: 'unavailable' }
    const fallback: Extract<FeedItemResult, { status: 'ok' }>['content'] = entry.hit.item.summary
      ? { kind: 'summary', origin: 'web-index', ...bound({ text: entry.hit.item.summary, format: 'text' }) } : { kind: 'unavailable' }
    const url = entry.page
    let content = fallback
    if (allowFetch) {
      try {
        const cancellation = AbortSignal.any([signal, AbortSignal.timeout(this.limits.timeoutMs)])
        const fetchPage = (target: URL) => this.fetchPage.fetch({ url: target.href }, cancellation)
        const body = publicArticleOrigin(entry.name) === url.origin
          ? await readPublicArticle(entry.name, url.href, fetchPage)
          : await readPublicWebArticle(url, fetchPage, entry.title)
        if (body) content = { kind: 'summary', origin: 'public-article', ...bound(body) }
      } catch (error) {
        void error
        // The index snippet is still available when the anonymous page cannot be read.
      }
    }
    signal.throwIfAborted()
    if (!this.has(ref, scope)) return { status: 'unavailable' }
    return { status: 'ok', hit: entry.hit, content }
  }

  private retain(entry: RetainedWebHit): void {
    this.remove(entry.hit.ref)
    for (const ref of this.retained.keys()) {
      if (this.bytes + entry.bytes <= this.limits.maxBytes) break
      this.remove(ref)
    }
    this.retained.set(entry.hit.ref, entry)
    this.bytes += entry.bytes
  }

  private remove(ref: FeedItemRef): void {
    const entry = this.retained.get(ref)
    if (!entry) return
    this.retained.delete(ref)
    this.bytes -= entry.bytes
  }
}
