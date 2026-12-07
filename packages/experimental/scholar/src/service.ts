/**
 * `ctx.scholar`: validated, cached, rate-limited access to the scholarly sources.
 * @module @moonweaveai/cantilune-experimental-scholar/service
 */

import { createHash } from 'node:crypto'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { ResponseCache } from './cache.ts'
import type { ScholarSpec } from './config.ts'
import { ScholarError } from './errors.ts'
import { PoliteFetcher } from './fetcher.ts'
import { scholarCacheKey, type ScholarCacheKey, type ScholarOperation, type ScholarSource } from './ids.ts'
import { ADAPTERS, arxivArchiveUrl, isArxivId, type AdapterContext, type SearchFilters, type SourceAdapter } from './sources/index.ts'
import { latestDay } from './sources/common.ts'
import type {
  ScholarArchive,
  ScholarArxivSourceRequest,
  ScholarAuthorRequest,
  ScholarCachePayload,
  ScholarCacheStore,
  ScholarCitationsRequest,
  ScholarDailyRequest,
  ScholarLookupRequest,
  ScholarLookupResult,
  ScholarOpenAccessRequest,
  ScholarOpenAccessResult,
  ScholarPaper,
  ScholarSearchRequest,
  ScholarSearchResult,
  ScholarService,
  ScholarTransport,
  ScholarVenueRequest,
} from './types.ts'

/** Same-process dependencies of {@link ScholarServiceImpl}. */
export interface ScholarServiceOptions {
  /** Resolved settings. */
  readonly spec: ScholarSpec
  /** Network port. */
  readonly transport: ScholarTransport
  /** Response cache rows. */
  readonly store: ScholarCacheStore
  /** Time source for spacing, backoff, and cache freshness. */
  readonly clock: Clock
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const UTF8 = new TextDecoder('utf-8')

function invalid(message: string): ScholarError {
  return new ScholarError(message, 'SCHOLAR_INPUT_INVALID')
}

function requireDay(value: string, field: string): string {
  const parsed = Date.parse(`${value}T00:00:00Z`)
  // `Date.parse` rolls an impossible day such as 2020-02-31 into the next month, so the day must survive a round trip.
  if (!DAY.test(value) || Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw invalid(`"${field}" must be a calendar day as YYYY-MM-DD`)
  }
  return value
}

/**
 * Drop records dated after a cutoff or carrying no date.
 * @param papers - normalized records.
 * @param cutoff - `YYYY-MM-DD`, or `undefined` to keep everything.
 * @returns the kept records and the number removed.
 */
export function applyCutoff(
  papers: readonly ScholarPaper[],
  cutoff: string | undefined,
): { readonly papers: readonly ScholarPaper[]; readonly excluded: number } {
  if (cutoff === undefined) return { papers, excluded: 0 }
  const kept = papers.filter(paper => paper.publishedAt !== undefined && latestDay(paper.publishedAt) <= cutoff)
  return { papers: kept, excluded: papers.length - kept.length }
}

/** Most arXiv categories one search may name. */
const MAX_CATEGORIES = 20

/** Implementation behind `ctx.scholar`. */
export class ScholarServiceImpl implements ScholarService {
  readonly sources: readonly ScholarSource[]
  private readonly spec: ScholarSpec
  private readonly clock: Clock
  private readonly fetcher: PoliteFetcher
  private readonly cache: ResponseCache
  private readonly lifetime = new AbortController()
  private readonly admitted = new Set<Promise<unknown>>()

  /**
   * @param options - settings, transport, cache store, and clock.
   */
  constructor(options: ScholarServiceOptions) {
    this.spec = options.spec
    this.clock = options.clock
    this.sources = options.spec.enabledSources
    this.fetcher = new PoliteFetcher(options.spec, options.transport, options.clock)
    this.cache = new ResponseCache(options.store, options.clock, {
      ttlMs: options.spec.cacheTtlMs,
      maxEntries: options.spec.cacheMaxEntries,
    })
  }

  /**
   * Refuse later calls, abort waits and requests in flight, and wait until every admitted call has settled, so the cache
   * store can close afterwards without a call still writing to it.
   * @returns resolution once no call is running.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled([...this.admitted])
  }

  search(request: ScholarSearchRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor(request.source)
      const search = adapter.search
      if (search === undefined) throw this.unsupported(request.source, 'search')
      const filters = this.filtersOf(request)
      const filtered = Object.keys(filters).length > 0
      const query = request.query.trim()
      if (query === '' && !filtered) throw invalid('"query" must not be empty')
      const limit = this.limitOf(request.limit)
      const cutoff = this.cutoffOf(request.publishedBefore)
      const merged = this.join(signal)
      const fields: Record<string, string | number> = { query, limit }
      if (filters.categories !== undefined) fields['categories'] = [...filters.categories].sort().join(',')
      if (filters.submittedAfter !== undefined) fields['submittedAfter'] = filters.submittedAfter
      if (filters.submittedBefore !== undefined) fields['submittedBefore'] = filters.submittedBefore
      if (filters.sort !== undefined) fields['sort'] = filters.sort
      return await this.listed(adapter, 'search', fields, cutoff, async () => await search(this.contextFor(adapter, merged), query, limit, filters))
    })
  }

  lookup(request: ScholarLookupRequest, signal?: AbortSignal): Promise<ScholarLookupResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor(request.source)
      const lookup = adapter.lookup
      if (lookup === undefined) throw this.unsupported(request.source, 'lookup')
      const id = request.id.trim()
      if (id === '') throw invalid('"id" must not be empty')
      const cutoff = this.cutoffOf(request.publishedBefore)
      const merged = this.join(signal)
      const { payload, cached, retrievedAt } = await this.cached(scholarCacheKey(request.source, 'lookup', { id }), request.source, 'lookup', 'paper', async () => ({
        kind: 'paper',
        paper: await lookup(this.contextFor(adapter, merged), id),
      }))
      const { paper } = payload
      if (applyCutoff([paper], cutoff).excluded > 0) throw new ScholarError('record is undated or published after "publishedBefore"', 'SCHOLAR_NOT_FOUND', { source: request.source })
      return { source: request.source, paper, cached, retrievedAt }
    })
  }

  openAccess(request: ScholarOpenAccessRequest, signal?: AbortSignal): Promise<ScholarOpenAccessResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor('unpaywall')
      const openAccess = adapter.openAccess
      /* v8 ignore next -- the unpaywall adapter always defines `openAccess`. */
      if (openAccess === undefined) throw this.unsupported('unpaywall', 'open-access')
      const doi = request.doi.trim().toLowerCase()
      if (doi === '') throw invalid('"doi" must not be empty')
      const merged = this.join(signal)
      const { payload, cached, retrievedAt } = await this.cached(scholarCacheKey('unpaywall', 'open-access', { doi }), 'unpaywall', 'open-access', 'open-access', async () => ({
        kind: 'open-access',
        openAccess: await openAccess(this.contextFor(adapter, merged), doi),
      }))
      return { openAccess: payload.openAccess, cached, retrievedAt }
    })
  }

  dailyPapers(request: ScholarDailyRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor('huggingface')
      const daily = adapter.daily
      /* v8 ignore next -- the huggingface adapter always defines `daily`. */
      if (daily === undefined) throw this.unsupported('huggingface', 'daily')
      const date = request.date === undefined ? this.clock.now().toISOString().slice(0, 10) : requireDay(request.date, 'date')
      const limit = this.limitOf(request.limit)
      const merged = this.join(signal)
      return await this.listed(adapter, 'daily', { date, limit }, undefined, async () => await daily(this.contextFor(adapter, merged), date, limit))
    })
  }

  venuePapers(request: ScholarVenueRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor('openreview')
      const venue = adapter.venue
      /* v8 ignore next -- the openreview adapter always defines `venue`. */
      if (venue === undefined) throw this.unsupported('openreview', 'venue listing')
      const venueId = request.venueId.trim()
      if (venueId === '') throw invalid('"venueId" must not be empty')
      const limit = this.limitOf(request.limit)
      const cutoff = this.cutoffOf(request.publishedBefore)
      const merged = this.join(signal)
      return await this.listed(adapter, 'search', { list: 'venue', venueId, limit }, cutoff, async () => await venue(this.contextFor(adapter, merged), venueId, limit))
    })
  }

  authorPapers(request: ScholarAuthorRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor('semantic-scholar')
      const authorPapers = adapter.authorPapers
      /* v8 ignore next -- the semantic-scholar adapter always defines `authorPapers`. */
      if (authorPapers === undefined) throw this.unsupported('semantic-scholar', 'author listing')
      const authorId = request.authorId.trim()
      if (authorId === '') throw invalid('"authorId" must not be empty')
      const limit = this.limitOf(request.limit)
      const cutoff = this.cutoffOf(request.publishedBefore)
      const merged = this.join(signal)
      return await this.listed(adapter, 'search', { list: 'author', authorId, limit }, cutoff, async () => await authorPapers(this.contextFor(adapter, merged), authorId, limit))
    })
  }

  citations(request: ScholarCitationsRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor('semantic-scholar')
      const citations = adapter.citations
      /* v8 ignore next -- the semantic-scholar adapter always defines `citations`. */
      if (citations === undefined) throw this.unsupported('semantic-scholar', 'citation listing')
      const paperId = request.paperId.trim()
      if (paperId === '') throw invalid('"paperId" must not be empty')
      const direction = request.direction ?? 'citations'
      const limit = this.limitOf(request.limit)
      const cutoff = this.cutoffOf(request.publishedBefore)
      const merged = this.join(signal)
      return await this.listed(adapter, 'search', { list: direction, paperId, limit }, cutoff, async () => await citations(this.contextFor(adapter, merged), paperId, direction, limit))
    })
  }

  arxivSource(request: ScholarArxivSourceRequest, signal?: AbortSignal): Promise<ScholarArchive> {
    return this.guard(async () => {
      this.adapterFor('arxiv')
      const id = request.id.trim()
      if (!isArxivId(id)) throw invalid('"id" must be an arXiv identifier such as 1706.03762')
      const response = await this.fetcher.send({
        source: 'arxiv',
        url: arxivArchiveUrl(id),
        hosts: ADAPTERS.arxiv.hosts,
        maxBytes: this.spec.maxArchiveBytes,
        signal: this.join(signal),
      })
      this.expectOk('arxiv', response.status)
      return {
        id,
        bytes: response.body,
        contentType: response.headers['content-type'],
        sha256: createHash('sha256').update(response.body).digest('hex'),
        retrievedAt: this.clock.now().toISOString(),
      }
    })
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    if (this.lifetime.signal.aborted) throw new ScholarError('the scholar service is closed', 'SCHOLAR_CLOSED')
    const operation = run()
    this.admitted.add(operation)
    try {
      return await operation
    } finally {
      this.admitted.delete(operation)
    }
  }

  private join(signal: AbortSignal | undefined): AbortSignal {
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
  }

  private adapterFor(source: ScholarSource): SourceAdapter {
    if (!this.sources.includes(source)) throw new ScholarError(`${source} is not enabled in "enabledSources"`, 'SCHOLAR_SOURCE_DISABLED', { source })
    return ADAPTERS[source]
  }

  private unsupported(source: ScholarSource, operation: string): ScholarError {
    return new ScholarError(`${source} does not offer ${operation}`, 'SCHOLAR_OPERATION_UNSUPPORTED', { source })
  }

  private limitOf(requested: number | undefined): number {
    const limit = requested ?? this.spec.defaultLimit
    if (!Number.isInteger(limit) || limit < 1 || limit > this.spec.maxLimit) throw invalid(`"limit" must be an integer from 1 to ${this.spec.maxLimit}`)
    return limit
  }

  private cutoffOf(publishedBefore: string | undefined): string | undefined {
    return publishedBefore === undefined ? undefined : requireDay(publishedBefore, 'publishedBefore')
  }

  /**
   * Validate the arXiv-only search filters.
   * @returns the filters that were given, normalized; empty when none was.
   */
  private filtersOf(request: ScholarSearchRequest): SearchFilters {
    const { categories, submittedAfter, submittedBefore, sort } = request
    if (categories === undefined && submittedAfter === undefined && submittedBefore === undefined && sort === undefined) return {}
    if (request.source !== 'arxiv') throw invalid('"categories", "submittedAfter", "submittedBefore", and "sort" are offered by arxiv only')
    const after = submittedAfter === undefined ? undefined : requireDay(submittedAfter, 'submittedAfter')
    const before = submittedBefore === undefined ? undefined : requireDay(submittedBefore, 'submittedBefore')
    if (after !== undefined && before !== undefined && after > before) throw invalid('"submittedAfter" must not be later than "submittedBefore"')
    const unique = categories === undefined ? undefined : [...new Set(categories.map(category => category.trim()))]
    if (unique !== undefined && (unique.length === 0 || unique.length > MAX_CATEGORIES || unique.includes(''))) {
      throw invalid(`"categories" must name 1 to ${MAX_CATEGORIES} non-empty categories`)
    }
    return {
      ...unique === undefined ? {} : { categories: unique },
      ...after === undefined ? {} : { submittedAfter: after },
      ...before === undefined ? {} : { submittedBefore: before },
      ...sort === undefined ? {} : { sort },
    }
  }

  private contextFor(adapter: SourceAdapter, signal: AbortSignal): AdapterContext {
    return {
      contact: this.spec.contact,
      getText: async (url) => {
        const response = await this.fetcher.send({
          source: adapter.source,
          url,
          hosts: adapter.hosts,
          maxBytes: this.spec.maxResponseBytes,
          signal,
        })
        this.expectOk(adapter.source, response.status)
        return UTF8.decode(response.body)
      },
    }
  }

  private expectOk(source: ScholarSource, status: number): void {
    if (status >= 200 && status < 300) return
    if (status === 404) throw new ScholarError(`${source} has no such record`, 'SCHOLAR_NOT_FOUND', { source, status })
    throw new ScholarError(`${source} answered with status ${status}`, 'SCHOLAR_HTTP_ERROR', { source, status })
  }

  /** Cached list operation: records before the cutoff filter are cached, so one row serves every cutoff. */
  private async listed(
    adapter: SourceAdapter,
    operation: ScholarOperation,
    fields: Readonly<Record<string, string | number>>,
    cutoff: string | undefined,
    load: () => Promise<ScholarPaper[]>,
  ): Promise<ScholarSearchResult> {
    const { payload, cached, retrievedAt } = await this.cached(scholarCacheKey(adapter.source, operation, fields), adapter.source, operation, 'papers', async () => ({
      kind: 'papers',
      papers: await load(),
    }))
    return { source: adapter.source, ...applyCutoff(payload.papers, cutoff), cached, retrievedAt }
  }

  private async cached<K extends ScholarCachePayload['kind']>(
    key: ScholarCacheKey,
    source: ScholarSource,
    operation: ScholarOperation,
    kind: K,
    load: () => Promise<Extract<ScholarCachePayload, { kind: K }>>,
  ): Promise<{ readonly payload: Extract<ScholarCachePayload, { kind: K }>; readonly cached: boolean; readonly retrievedAt: string }> {
    const hit = await this.store(() => this.cache.read(key))
    // A row of another kind under this key is unreadable here; it is replaced by a fresh load.
    if (hit?.payload.kind === kind) {
      const payload = hit.payload as Extract<ScholarCachePayload, { kind: K }>
      return { payload, cached: true, retrievedAt: new Date(hit.storedAt).toISOString() }
    }
    const payload = await load()
    await this.store(() => this.cache.write(key, source, operation, payload))
    return { payload, cached: false, retrievedAt: this.clock.now().toISOString() }
  }

  /** Report a cache store failure as a typed error; the cause names the store failure and the message holds no row content. */
  private async store<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      throw new ScholarError('the response cache failed', 'SCHOLAR_CACHE_FAILED', { cause: error })
    }
  }
}
