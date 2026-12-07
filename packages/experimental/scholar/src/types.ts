/**
 * Records, requests, the transport and cache ports, and the `ctx.scholar` service interface.
 * @module @moonweaveai/cantilune-experimental-scholar/types
 */

import type {} from '@moonweaveai/cordis'
import type { ScholarCacheKey, ScholarOperation, ScholarSource } from './ids.ts'

/** One scholarly work in the shape every source is normalized to. */
export interface ScholarPaper {
  /** Source that produced the record. */
  readonly source: ScholarSource
  /** Identifier inside that source (OpenAlex work id, arXiv id, PMID, OpenReview note id, DBLP key, and so on). */
  readonly id: string
  /** Title with whitespace collapsed. */
  readonly title: string
  /** Author names in source order. */
  readonly authors: readonly string[]
  /** Publication date as `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`; absent when the source gives none. */
  readonly publishedAt?: string | undefined
  /** Venue or journal name. */
  readonly venue?: string | undefined
  /** DOI without a resolver prefix, lowercase. */
  readonly doi?: string | undefined
  /** arXiv identifier without a version suffix. */
  readonly arxivId?: string | undefined
  /** PubMed identifier. */
  readonly pmid?: string | undefined
  /** PubMed Central identifier such as `PMC5523008`. */
  readonly pmcid?: string | undefined
  /** Abstract text as the source gives it. */
  readonly abstract?: string | undefined
  /** Landing page of the record. */
  readonly url?: string | undefined
  /** Location of a free full text the source reports. */
  readonly openAccessUrl?: string | undefined
  /** Citation count the source reports. */
  readonly citationCount?: number | undefined
}

/** Search request to one source. */
export interface ScholarSearchRequest {
  /** Source to query; `unpaywall` offers no search. */
  readonly source: ScholarSource
  /** Free-text query, trimmed and non-empty. */
  readonly query: string
  /** Most records to return; defaults to the configured `defaultLimit` and is capped by `maxLimit`. */
  readonly limit?: number | undefined
  /** Drop records published after this `YYYY-MM-DD` date and records with no date; periods count as ending on their last day. */
  readonly publishedBefore?: string | undefined
  /** `arxiv` only: keep records filed under any of these categories, such as `cs.LG`. With a category the query may be empty. */
  readonly categories?: readonly string[] | undefined
  /** `arxiv` only: first submission day, `YYYY-MM-DD`, inclusive. */
  readonly submittedAfter?: string | undefined
  /** `arxiv` only: last submission day, `YYYY-MM-DD`, inclusive. */
  readonly submittedBefore?: string | undefined
  /** `arxiv` only: `relevance` (default) or `submitted`, newest submission first. */
  readonly sort?: 'relevance' | 'submitted' | undefined
}

/** Result of a search, daily listing, venue listing, author listing, or citation listing. */
export interface ScholarSearchResult {
  /** Source that answered. */
  readonly source: ScholarSource
  /** Normalized records after the `publishedBefore` filter. */
  readonly papers: readonly ScholarPaper[]
  /** Number of records the `publishedBefore` filter removed. */
  readonly excluded: number
  /** Whether the records came from `scholar_cache` without a network request. */
  readonly cached: boolean
  /** ISO time the source answered: the time of this call, or the time the cache row was stored when `cached` is true. */
  readonly retrievedAt: string
}

/** Lookup of one record by its source-native identifier. */
export interface ScholarLookupRequest {
  /** Source to query; `dblp` and `unpaywall` offer no lookup. */
  readonly source: ScholarSource
  /** Identifier in the form the source documents; see the scholar subsystem page. */
  readonly id: string
  /** Refuse a record published after this `YYYY-MM-DD` date or with no date. */
  readonly publishedBefore?: string | undefined
}

/** Result of a lookup. */
export interface ScholarLookupResult {
  /** Source that answered. */
  readonly source: ScholarSource
  /** The normalized record. */
  readonly paper: ScholarPaper
  /** Whether the record came from `scholar_cache` without a network request. */
  readonly cached: boolean
  /** ISO time the source answered: the time of this call, or the time the cache row was stored when `cached` is true. */
  readonly retrievedAt: string
}

/** Listing of Hugging Face daily papers. */
export interface ScholarDailyRequest {
  /** Day to list as `YYYY-MM-DD`; the service's current day when omitted. */
  readonly date?: string | undefined
  /** Most records to return; defaults to the configured `defaultLimit`. */
  readonly limit?: number | undefined
}

/** Unpaywall DOI lookup request. */
export interface ScholarOpenAccessRequest {
  /** DOI with or without a resolver prefix. */
  readonly doi: string
}

/** One free full-text location. */
export interface ScholarOpenAccessLocation {
  /** Landing page or direct link. */
  readonly url: string
  /** Direct PDF link when known. */
  readonly pdfUrl?: string | undefined
  /** License label, such as `cc-by`. */
  readonly license?: string | undefined
  /** Article version, such as `publishedVersion`. */
  readonly version?: string | undefined
  /** Kind of host, such as `repository` or `publisher`. */
  readonly hostType?: string | undefined
}

/** Open-access status of one DOI. */
export interface ScholarOpenAccess {
  /** Normalized DOI. */
  readonly doi: string
  /** Whether a free full text exists. */
  readonly isOpenAccess: boolean
  /** Location Unpaywall ranks best, when one exists. */
  readonly best?: ScholarOpenAccessLocation | undefined
  /** Every reported location. */
  readonly locations: readonly ScholarOpenAccessLocation[]
}

/** Result of an Unpaywall lookup. */
export interface ScholarOpenAccessResult {
  /** The open-access status. */
  readonly openAccess: ScholarOpenAccess
  /** Whether the status came from `scholar_cache` without a network request. */
  readonly cached: boolean
  /** ISO time the source answered: the time of this call, or the time the cache row was stored when `cached` is true. */
  readonly retrievedAt: string
}

/** Download of one arXiv source archive. */
export interface ScholarArxivSourceRequest {
  /** arXiv identifier, with or without a version suffix. */
  readonly id: string
}

/** One downloaded arXiv source archive; archives are never cached. */
export interface ScholarArchive {
  /** Requested arXiv identifier. */
  readonly id: string
  /** Archive bytes, a gzip-compressed tar or a single gzip-compressed file as arXiv serves it. */
  readonly bytes: Uint8Array
  /** `content-type` header of the response, when present. */
  readonly contentType?: string | undefined
  /** Lowercase SHA-256 of `bytes`. */
  readonly sha256: string
  /** ISO time the archive was downloaded. */
  readonly retrievedAt: string
}

/** Listing of the notes of one OpenReview venue. */
export interface ScholarVenueRequest {
  /** OpenReview venue id such as `ICLR.cc/2025/Conference`. */
  readonly venueId: string
  /** Most records to return; defaults to the configured `defaultLimit`. */
  readonly limit?: number | undefined
  /** Drop records published after this `YYYY-MM-DD` date and records with no date. */
  readonly publishedBefore?: string | undefined
}

/** Listing of the papers of one Semantic Scholar author. */
export interface ScholarAuthorRequest {
  /** Semantic Scholar author id, digits only. */
  readonly authorId: string
  /** Most records to return; defaults to the configured `defaultLimit`. */
  readonly limit?: number | undefined
  /** Drop records published after this `YYYY-MM-DD` date and records with no date. */
  readonly publishedBefore?: string | undefined
}

/** Listing of the papers that cite one Semantic Scholar paper, or that it cites. */
export interface ScholarCitationsRequest {
  /** Semantic Scholar paper id in the forms {@link ScholarLookupRequest} accepts. */
  readonly paperId: string
  /** `citations` lists the papers that cite it (default); `references` lists the papers it cites. */
  readonly direction?: 'citations' | 'references' | undefined
  /** Most records to return; defaults to the configured `defaultLimit`. */
  readonly limit?: number | undefined
  /** Drop records published after this `YYYY-MM-DD` date and records with no date. */
  readonly publishedBefore?: string | undefined
}

/** The `ctx.scholar` service. */
export interface ScholarService {
  /** Sources the configuration enables, in canonical order. */
  readonly sources: readonly ScholarSource[]
  /**
   * Search one source.
   * @param request - source, query, limit, and optional publication cutoff.
   * @param signal - aborts waits and the request.
   * @returns normalized records.
   * @throws {@link ScholarError} on invalid input, a disabled or unsupporting source, or a failed request.
   */
  search(request: ScholarSearchRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
  /**
   * Fetch one record by its source-native identifier.
   * @param request - source, identifier, and optional publication cutoff.
   * @param signal - aborts waits and the request.
   * @returns the normalized record.
   * @throws {@link ScholarError} with `SCHOLAR_NOT_FOUND` when the source has no such record or the cutoff excludes it.
   */
  lookup(request: ScholarLookupRequest, signal?: AbortSignal): Promise<ScholarLookupResult>
  /**
   * Look up free full-text locations of a DOI through Unpaywall.
   * @param request - the DOI.
   * @param signal - aborts waits and the request.
   * @returns the open-access status.
   * @throws {@link ScholarError} when `unpaywall` is disabled or the request fails.
   */
  openAccess(request: ScholarOpenAccessRequest, signal?: AbortSignal): Promise<ScholarOpenAccessResult>
  /**
   * List the Hugging Face daily papers of one day.
   * @param request - optional day and limit.
   * @param signal - aborts waits and the request.
   * @returns normalized records.
   * @throws {@link ScholarError} when `huggingface` is disabled or the request fails.
   */
  dailyPapers(request: ScholarDailyRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
  /**
   * Download the source archive of one arXiv paper.
   * @param request - the arXiv identifier.
   * @param signal - aborts waits and the request.
   * @returns the archive bytes with their digest.
   * @throws {@link ScholarError} with `SCHOLAR_TOO_LARGE` when the archive exceeds `maxArchiveBytes`.
   */
  arxivSource(request: ScholarArxivSourceRequest, signal?: AbortSignal): Promise<ScholarArchive>
  /**
   * List the notes of one OpenReview venue, newest first.
   * @param request - venue id, limit, and optional publication cutoff.
   * @param signal - aborts waits and the request.
   * @returns normalized records.
   * @throws {@link ScholarError} when `openreview` is disabled, the venue id is malformed, or the request fails.
   */
  venuePapers(request: ScholarVenueRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
  /**
   * List the papers of one Semantic Scholar author.
   * @param request - author id, limit, and optional publication cutoff.
   * @param signal - aborts waits and the request.
   * @returns normalized records.
   * @throws {@link ScholarError} when `semantic-scholar` is disabled, the author id is malformed, or the request fails.
   */
  authorPapers(request: ScholarAuthorRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
  /**
   * List the papers that cite a Semantic Scholar paper, or the papers it cites.
   * @param request - paper id, direction, limit, and optional publication cutoff.
   * @param signal - aborts waits and the request.
   * @returns normalized records.
   * @throws {@link ScholarError} when `semantic-scholar` is disabled, the paper id is malformed, or the request fails.
   */
  citations(request: ScholarCitationsRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
}

/** One HTTPS GET the transport performs. */
export interface ScholarHttpRequest {
  /** Absolute `https:` URL. */
  readonly url: string
  /** Request headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Hosts the request and every redirect may reach. */
  readonly allowedHosts: readonly string[]
  /** Largest body, in bytes, the transport reads before failing with `SCHOLAR_TOO_LARGE`. */
  readonly maxBytes: number
  /** Milliseconds before the request is abandoned. */
  readonly timeoutMs: number
  /** Redirects the transport follows, each inside `allowedHosts`. */
  readonly maxRedirects: number
  /** Source the request belongs to, for error attribution. */
  readonly source: ScholarSource
}

/** Response of one {@link ScholarHttpRequest}. */
export interface ScholarHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Response headers with lowercase names. */
  readonly headers: Readonly<Record<string, string>>
  /** Response body. */
  readonly body: Uint8Array
}

/**
 * Port through which every network request leaves the service. The default implementation uses
 * the runtime `fetch`; tests and hosts substitute their own.
 * @param request - the request.
 * @param signal - aborts the request.
 * @returns the response, including non-2xx statuses.
 * @throws {@link ScholarError} with `SCHOLAR_TRANSPORT_FAILED`, `SCHOLAR_TOO_LARGE`, or `SCHOLAR_ABORTED`.
 */
export type ScholarTransport = (request: ScholarHttpRequest, signal?: AbortSignal) => Promise<ScholarHttpResponse>

/** Payload one cache row holds; the variant matches the operation that wrote it. */
export type ScholarCachePayload =
  | { readonly kind: 'papers'; readonly papers: readonly ScholarPaper[] }
  | { readonly kind: 'paper'; readonly paper: ScholarPaper }
  | { readonly kind: 'open-access'; readonly openAccess: ScholarOpenAccess }

/** One `scholar_cache` row. */
export interface ScholarCacheEntry {
  /** Source the entry came from. */
  readonly source: ScholarSource
  /** Operation that produced it. */
  readonly operation: ScholarOperation
  /** Epoch milliseconds of storage. */
  readonly storedAt: number
  /** Epoch milliseconds after which the entry is stale. */
  readonly expiresAt: number
  /** Cached normalized result. */
  readonly payload: ScholarCachePayload
}

/** Storage port of the response cache: the `scholar_cache` domain on the Host, memory inside an MCP server process. */
export interface ScholarCacheStore {
  /**
   * @param key - row key.
   * @returns the stored entry, or `undefined`.
   */
  get(key: ScholarCacheKey): ScholarCacheEntry | undefined
  /**
   * @param key - row key.
   * @param entry - entry to store, replacing any earlier one.
   * @returns resolution once the entry is stored.
   */
  put(key: ScholarCacheKey, entry: ScholarCacheEntry): Promise<void>
  /**
   * @param key - row key.
   * @returns resolution once the entry is gone.
   */
  delete(key: ScholarCacheKey): Promise<void>
  /** @returns every stored key with its `storedAt`, for eviction. */
  stored(): readonly { readonly key: ScholarCacheKey; readonly storedAt: number }[]
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Polite-pool scholarly metadata client with per-source rate limits and a durable response cache. */
    scholar: ScholarService
  }
}
