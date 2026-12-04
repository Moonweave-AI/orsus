/**
 * `ctx.scholar`: validated, cached, rate-limited access to the scholarly sources.
 * @module @moonweaveai/dsh-experimental-scholar/service
 */

import { createHash } from 'node:crypto'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ResponseCache } from './cache.ts'
import type { ScholarSpec } from './config.ts'
import { ScholarError } from './errors.ts'
import { PoliteFetcher } from './fetcher.ts'
import { scholarCacheKey, type ScholarCacheKey, type ScholarOperation, type ScholarSource } from './ids.ts'
import { ADAPTERS, arxivArchiveUrl, isArxivId, type AdapterContext, type SourceAdapter } from './sources/index.ts'
import { latestDay } from './sources/common.ts'
import type {
  ScholarArchive,
  ScholarArxivSourceRequest,
  ScholarCachePayload,
  ScholarCacheStore,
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

/** Implementation behind `ctx.scholar`. */
export class ScholarServiceImpl implements ScholarService {
  readonly sources: readonly ScholarSource[]
  private readonly spec: ScholarSpec
  private readonly clock: Clock
  private readonly fetcher: PoliteFetcher
  private readonly cache: ResponseCache
  private readonly lifetime = new AbortController()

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
   * Refuse later calls and abort waits and requests in flight.
   * @returns resolution once the service is closed.
   */
  dispose(): Promise<void> {
    this.lifetime.abort()
    return Promise.resolve()
  }

  search(request: ScholarSearchRequest, signal?: AbortSignal): Promise<ScholarSearchResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor(request.source)
      const search = adapter.search
      if (search === undefined) throw this.unsupported(request.source, 'search')
      const query = request.query.trim()
      if (query === '') throw invalid('"query" must not be empty')
      const limit = this.limitOf(request.limit)
      const cutoff = request.publishedBefore === undefined ? undefined : requireDay(request.publishedBefore, 'publishedBefore')
      const merged = this.join(signal)
      const { payload, cached } = await this.cached(scholarCacheKey(request.source, 'search', { query, limit }), request.source, 'search', 'papers', async () => ({
        kind: 'papers',
        papers: await search(this.contextFor(adapter, merged), query, limit),
      }))
      return { source: request.source, ...applyCutoff(payload.papers, cutoff), cached }
    })
  }

  lookup(request: ScholarLookupRequest, signal?: AbortSignal): Promise<ScholarLookupResult> {
    return this.guard(async () => {
      const adapter = this.adapterFor(request.source)
      const lookup = adapter.lookup
      if (lookup === undefined) throw this.unsupported(request.source, 'lookup')
      const id = request.id.trim()
      if (id === '') throw invalid('"id" must not be empty')
      const cutoff = request.publishedBefore === undefined ? undefined : requireDay(request.publishedBefore, 'publishedBefore')
      const merged = this.join(signal)
      const { payload, cached } = await this.cached(scholarCacheKey(request.source, 'lookup', { id }), request.source, 'lookup', 'paper', async () => ({
        kind: 'paper',
        paper: await lookup(this.contextFor(adapter, merged), id),
      }))
      const { paper } = payload
      if (applyCutoff([paper], cutoff).excluded > 0) throw new ScholarError('record is undated or published after "publishedBefore"', 'SCHOLAR_NOT_FOUND', { source: request.source })
      return { source: request.source, paper, cached }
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
      const { payload, cached } = await this.cached(scholarCacheKey('unpaywall', 'open-access', { doi }), 'unpaywall', 'open-access', 'open-access', async () => ({
        kind: 'open-access',
        openAccess: await openAccess(this.contextFor(adapter, merged), doi),
      }))
      return { openAccess: payload.openAccess, cached }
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
      const { payload, cached } = await this.cached(scholarCacheKey('huggingface', 'daily', { date, limit }), 'huggingface', 'daily', 'papers', async () => ({
        kind: 'papers',
        papers: await daily(this.contextFor(adapter, merged), date, limit),
      }))
      return { source: 'huggingface', papers: payload.papers, excluded: 0, cached }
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
      }
    })
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    if (this.lifetime.signal.aborted) throw new ScholarError('the scholar service is closed', 'SCHOLAR_CLOSED')
    return await run()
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

  private async cached<K extends ScholarCachePayload['kind']>(
    key: ScholarCacheKey,
    source: ScholarSource,
    operation: ScholarOperation,
    kind: K,
    load: () => Promise<Extract<ScholarCachePayload, { kind: K }>>,
  ): Promise<{ readonly payload: Extract<ScholarCachePayload, { kind: K }>; readonly cached: boolean }> {
    const hit = await this.cache.read(key)
    // A row of another kind under this key is unreadable here; it is replaced by a fresh load.
    if (hit?.kind === kind) return { payload: hit as Extract<ScholarCachePayload, { kind: K }>, cached: true }
    const payload = await load()
    await this.cache.write(key, source, operation, payload)
    return { payload, cached: false }
  }
}
