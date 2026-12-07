/**
 * Injectable ports for web search, scholarly search, source reading (`web_fetch`, browser, and S2-10 document
 * parsers), query planning, claim extraction, and optional citation judging.
 * @module @moonweaveai/cantilune-experimental-deep-research/ports
 */

import type { ParsedDocument } from '@moonweaveai/cantilune-experimental-environment-images'
import { hashContent } from '@moonweaveai/cantilune-experimental-evidence'
import type { ScholarPaper, ScholarService, ScholarSource } from '@moonweaveai/cantilune-experimental-scholar'
import { renderWebBody } from '@moonweaveai/cantilune-tool-web'
import type { WebRuntime } from '@moonweaveai/cantilune-web'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { evaluateCandidateCutoff, evaluateUrlFetchCutoff, type CutoffViolation } from './cutoff.ts'
import { deriveOriginKey } from './planner.ts'
import type { DeepResearchSettings } from './settings.ts'
import type {
  CandidateSource,
  ExtractedClaimCandidate,
  ReadSourceDocument,
  SubQuestion,
} from './types.ts'

/** Normalized web search hit returned by {@link WebSearchPort}. */
export interface WebSearchHit {
  /** Result URL. */
  readonly url: string
  /** Optional title. */
  readonly title?: string | undefined
  /** Optional snippet. */
  readonly snippet?: string | undefined
  /** Optional publication date string. */
  readonly publishedAt?: string | undefined
}

/** Port for breadth-first web search (default backed by `ctx.web.search`). */
export interface WebSearchPort {
  /**
   * Run a web search for one sub-question.
   * @param request - search query and upper bound on returned hits.
   * @param signal - aborts the search.
   * @returns matching web search hits.
   */
  search(request: { readonly query: string; readonly maxResults: number }, signal: AbortSignal): Promise<readonly WebSearchHit[]>
}

/** Port for scholarly literature search (default backed by `ctx.scholar.search`). */
export interface ScholarPort {
  /**
   * Search one scholarly backend.
   * @param request - backend, query, result cap, and optional publication date cutoff.
   * @param signal - aborts the search.
   * @returns matching normalized papers.
   */
  search(
    request: {
      readonly source: ScholarSource
      readonly query: string
      readonly limit: number
      readonly publishedBefore?: string | undefined
    },
    signal: AbortSignal,
  ): Promise<readonly ScholarPaper[]>
}

/** Result of one `web_fetch` read. */
export interface WebFetchReadResult {
  /** Final URL after redirects. */
  readonly url: string
  /** HTTP status code. */
  readonly statusCode: number
  /** Rendered plain text body. */
  readonly text: string
  /** Optional extracted title. */
  readonly title?: string | undefined
}

/** Port for HTTP page fetching (default backed by `ctx.web.fetch` + `renderWebBody`). */
export interface WebFetchPort {
  /**
   * Retrieve and render a URL as plain text.
   * @param url - target URL.
   * @param maxChars - maximum rendered characters.
   * @param signal - aborts the fetch.
   * @returns fetched status and rendered text.
   */
  fetch(url: string, maxChars: number, signal: AbortSignal): Promise<WebFetchReadResult>
}

/** Result of rendering a page through a browser backend. */
export interface BrowserReadResult {
  /** Final URL loaded in the browser. */
  readonly url: string
  /** Rendered text extracted from the live DOM. */
  readonly text: string
  /** Optional document title. */
  readonly title?: string | undefined
}

/** Port for reading JS-rendered pages through a browser runtime. */
export interface BrowserReadPort {
  /**
   * Load a URL in a browser and extract visible text.
   * @param url - target URL.
   * @param maxChars - maximum extracted characters.
   * @param signal - aborts navigation.
   * @returns rendered text and title.
   */
  readPage(url: string, maxChars: number, signal: AbortSignal): Promise<BrowserReadResult>
}

/** Result of parsing a document (PDF, Office, arXiv paper) through an S2-10 document parser. */
export interface DocumentParseResult {
  /** Parsed Markdown or plain text content. */
  readonly text: string
  /** Optional title. */
  readonly title?: string | undefined
  /** Optional S2-10 `ParsedDocument` metadata. */
  readonly parsedDocument?: ParsedDocument | undefined
  /** Optional one-based page number of the primary content. */
  readonly page?: number | undefined
  /** Optional section label. */
  readonly section?: string | undefined
  /** Optional figure or table label. */
  readonly figure?: string | undefined
}

/** Port for reading PDFs, papers, and local documents through S2-10 document parsers. */
export interface DocumentParserPort {
  /**
   * Parse a document identified by workspace path or URL.
   * @param request - source locator, optional fetch URL, and character bound.
   * @param signal - aborts parsing.
   * @returns parsed Markdown text and optional S2-10 metadata.
   */
  parseDocument(
    request: { readonly locator: string; readonly fetchUrl?: string | undefined; readonly maxChars: number },
    signal: AbortSignal,
  ): Promise<DocumentParseResult>
}

/** Input to {@link QueryPlannerPort.plan}. */
export interface QueryPlanInput {
  /** Primary research query. */
  readonly query: string
  /** Maximum sub-questions to generate. */
  readonly maxSubQuestions: number
  /** Optional point-in-time cutoff (`YYYY-MM-DD`). */
  readonly asOf?: string | undefined
}

/** Input to {@link QueryPlannerPort.expand}. */
export interface QueryExpandInput {
  /** Primary research query. */
  readonly query: string
  /** Current sub-question whose results are being inspected. */
  readonly parent: SubQuestion
  /** Candidate snippets discovered for `parent`. */
  readonly candidates: readonly CandidateSource[]
  /** Already planned sub-question texts (lowercase normalized) to avoid duplicates. */
  readonly existing: ReadonlySet<string>
  /** Remaining sub-question budget. */
  readonly remainingBudget: number
}

/** Port for decomposing a research query into breadth-first sub-questions. */
export interface QueryPlannerPort {
  /**
   * Decompose the root query into initial depth-0 sub-questions.
   * @param input - query and limits.
   * @param signal - aborts planning.
   * @returns ordered list of sub-question strings.
   */
  plan(input: QueryPlanInput, signal: AbortSignal): Promise<readonly string[]>

  /**
   * Optionally propose follow-up sub-questions for the next BFS depth.
   * @param input - parent sub-question, discovered candidates, and remaining budget.
   * @param signal - aborts expansion.
   * @returns ordered list of novel follow-up sub-question strings.
   */
  expand?(input: QueryExpandInput, signal: AbortSignal): Promise<readonly string[]>
}

/** Input to {@link ClaimExtractorPort.extract}. */
export interface ClaimExtractInput {
  /** Root research query. */
  readonly query: string
  /** Sub-question that discovered this source. */
  readonly subQuestion: SubQuestion
  /** Read document text and metadata. */
  readonly document: ReadSourceDocument
  /** Maximum claims to extract from this source. */
  readonly maxClaims: number
  /** Maximum UTF-16 code units allowed per excerpt. */
  readonly maxExcerptChars: number
}

/** Port for extracting claims with verbatim excerpts from a read source document. */
export interface ClaimExtractorPort {
  /**
   * Extract claims grounded in exact excerpts from `input.document.text`.
   * @param input - query, sub-question, read document, and bounds.
   * @param signal - aborts extraction.
   * @returns candidate claims with verbatim excerpts.
   */
  extract(input: ClaimExtractInput, signal: AbortSignal): Promise<readonly ExtractedClaimCandidate[]>
}

/** Optional semantic citation judge port layered on top of deterministic citation checks. */
export interface CitationJudgePort {
  /**
   * Judge whether `excerpt` supports `sentence`.
   * @param request - citing sentence and quoted source excerpt.
   * @param signal - aborts judging.
   * @returns support verdict, confidence in `[0, 1]`, and optional reason when rejected.
   */
  judgeSupport(
    request: { readonly sentence: string; readonly excerpt: string },
    signal: AbortSignal,
  ): Promise<{ readonly supported: boolean; readonly confidence: number; readonly reason?: string | undefined }>
}

/** Collection of ports wired into {@link DeepResearchServiceImpl}. */
export interface DeepResearchPorts {
  /** Web search port; absent when `ctx.web` is not mounted and no override is supplied. */
  readonly webSearch?: WebSearchPort | undefined
  /** Scholar search port; absent when `ctx.scholar` is not mounted and no override is supplied. */
  readonly scholar?: ScholarPort | undefined
  /** HTTP fetch port; absent when `ctx.web` is not mounted and no override is supplied. */
  readonly webFetch?: WebFetchPort | undefined
  /** Optional browser reader for JS-rendered pages. */
  readonly browser?: BrowserReadPort | undefined
  /** Optional S2-10 document parser for PDFs, papers, and workspace files. */
  readonly documentParser?: DocumentParserPort | undefined
  /** Query planner; defaults to the built-in deterministic planner. */
  readonly planner?: QueryPlannerPort | undefined
  /** Claim extractor; defaults to the built-in deterministic extractor. */
  readonly extractor?: ClaimExtractorPort | undefined
  /** Optional semantic citation judge. */
  readonly citationJudge?: CitationJudgePort | undefined
}

/** Lazy Cordis service lookup callbacks for building default ports. */
export interface CordisServiceLookups {
  readonly web: () => WebRuntime | undefined
  readonly scholar: () => ScholarService | undefined
}

/**
 * Build default web search, scholar search, and web fetch ports backed by Cordis services.
 * Services are looked up per call so hot-reloaded or late-mounted providers are observed immediately.
 * @param lookups - lazy getters for `ctx.web` and `ctx.scholar`.
 * @param settings - resolved deployment settings.
 * @returns default ports over Cordis services.
 */
export function lookupPorts(
  lookups: CordisServiceLookups,
  settings: DeepResearchSettings,
): Pick<DeepResearchPorts, 'webSearch' | 'scholar' | 'webFetch'> {
  const webSearch: WebSearchPort = {
    async search(request, signal) {
      const web = lookups.web()
      if (web === undefined) return []
      const result = await web.search({ query: request.query, maxResults: request.maxResults, queryOnly: true }, signal)
      return result.sources.map(source => ({
        url: source.url,
        ...source.title === undefined ? {} : { title: source.title },
        ...source.snippet === undefined ? {} : { snippet: source.snippet },
        ...source.publishedAt === undefined ? {} : { publishedAt: source.publishedAt },
      }))
    },
  }

  const scholar: ScholarPort = {
    async search(request, signal) {
      const service = lookups.scholar()
      if (service === undefined || !service.sources.includes(request.source)) return []
      const result = await service.search({
        source: request.source,
        query: request.query,
        limit: request.limit,
        ...request.publishedBefore === undefined ? {} : { publishedBefore: request.publishedBefore },
      }, signal)
      return result.papers
    },
  }

  const webFetch: WebFetchPort = {
    async fetch(url, maxChars, signal) {
      const web = lookups.web()
      if (web === undefined) {
        return { url, statusCode: 0, text: '' }
      }
      const cap = Math.min(maxChars, settings.maxDocumentChars)
      const result = await web.fetch({ url }, signal)
      const rendered = renderWebBody(result.body, cap)
      return {
        url: result.url,
        statusCode: result.statusCode,
        text: rendered.text,
      }
    },
  }

  return { webSearch, scholar, webFetch }
}

function isDocumentPath(candidate: CandidateSource): boolean {
  if (candidate.readerHint === 'document-parser') return true
  if (candidate.kind === 'file') return true
  const target = (candidate.fetchUrl ?? candidate.locator).toLowerCase()
  return target.endsWith('.pdf') || target.endsWith('.docx') || target.endsWith('.pptx') || target.endsWith('.xlsx')
}

function boundText(text: string, maxChars: number): string {
  const trimmed = text.trim()
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(0, maxChars)
}

/** Options controlling {@link readCandidateSource}. */
export interface ReadCandidateSourceOptions {
  /** Maximum retained characters from the read document. */
  readonly maxDocumentChars: number
  /** Clock used to stamp `retrievedAt`. */
  readonly clock: Clock
  /** Cancellation signal for reading operations. */
  readonly signal: AbortSignal
  /** Optional point-in-time cutoff (`YYYY-MM-DD`); refuses undated, post-cutoff, and live non-archive web fetches. */
  readonly asOf?: string | undefined
  /** Optional sink invoked whenever a candidate or fetch is refused under `asOf`. */
  readonly onCutoffViolation?: ((violation: CutoffViolation) => void) | undefined
}

/**
 * Read one candidate source by routing across the S2-10 document parser, browser reader,
 * `web_fetch`, and scholarly abstract fallback while enforcing an optional `asOf` cutoff.
 * @param candidate - deduplicated source candidate.
 * @param ports - configured reader ports.
 * @param options - character cap, clock, cancellation signal, and optional point-in-time cutoff.
 * @returns the normalized read document, or `undefined` when no reader could retrieve text or cutoff refused it.
 */
export async function readCandidateSource(
  candidate: CandidateSource,
  ports: Pick<DeepResearchPorts, 'webFetch' | 'browser' | 'documentParser'>,
  options: ReadCandidateSourceOptions,
): Promise<ReadSourceDocument | undefined> {
  const { maxDocumentChars, clock, signal, asOf, onCutoffViolation } = options
  signal.throwIfAborted()

  let effectivePublishedAt = candidate.publishedAt
  if (asOf !== undefined) {
    const candidateVerdict = evaluateCandidateCutoff(candidate, asOf)
    if (!candidateVerdict.ok) {
      onCutoffViolation?.(candidateVerdict.violation)
      return undefined
    }
    effectivePublishedAt ??= candidateVerdict.effectiveDate
  }

  const originKey = deriveOriginKey(candidate.kind, candidate.locator)
  const fallbackTitle = candidate.title ?? candidate.locator

  // 1. S2-10 document parser path for files, PDFs, Office documents, or explicit parser hints.
  if (isDocumentPath(candidate) && ports.documentParser !== undefined) {
    try {
      const parsed = await ports.documentParser.parseDocument({
        locator: candidate.locator,
        ...candidate.fetchUrl === undefined ? {} : { fetchUrl: candidate.fetchUrl },
        maxChars: maxDocumentChars,
      }, signal)
      const text = boundText(parsed.text, maxDocumentChars)
      if (text.length > 0) {
        return {
          kind: candidate.kind,
          locator: candidate.locator,
          title: parsed.title ?? fallbackTitle,
          text,
          contentHash: hashContent(text),
          readerUsed: 'document-parser',
          retrievedAt: clock.now().getTime(),
          originKey,
          subQuestionId: candidate.subQuestionId,
          ...effectivePublishedAt === undefined ? {} : { publishedAt: effectivePublishedAt },
          ...parsed.page === undefined ? {} : { page: parsed.page },
          ...parsed.section === undefined ? {} : { section: parsed.section },
          ...parsed.figure === undefined ? {} : { figure: parsed.figure },
          ...parsed.parsedDocument === undefined ? {} : { parsedDocument: parsed.parsedDocument },
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      // Fall through to web/browser/abstract channels when a document parser cannot handle this item.
      void error
    }
  }

  const targetUrl = candidate.fetchUrl ?? (candidate.kind === 'url' ? candidate.locator : undefined)
  let canFetchLiveOrArchiveUrl = targetUrl !== undefined
  if (targetUrl !== undefined && asOf !== undefined) {
    const fetchVerdict = evaluateUrlFetchCutoff(targetUrl, asOf)
    if (!fetchVerdict.ok) {
      onCutoffViolation?.(fetchVerdict.violation)
      canFetchLiveOrArchiveUrl = false
      // Refuse unarchived or post-cutoff web URLs outright rather than falling back to a search snippet.
      if (candidate.kind === 'url') {
        return undefined
      }
    }
  }

  const acceptFinalUrl = (finalUrl: string): boolean => {
    if (asOf === undefined || finalUrl.trim().length === 0) return true
    const finalVerdict = evaluateUrlFetchCutoff(finalUrl, asOf)
    if (!finalVerdict.ok) {
      onCutoffViolation?.(finalVerdict.violation)
      return false
    }
    return true
  }

  const buildReadDoc = (
    readerUsed: ReadSourceDocument['readerUsed'],
    title: string,
    text: string,
  ): ReadSourceDocument => ({
    kind: candidate.kind,
    locator: candidate.locator,
    title,
    text,
    contentHash: hashContent(text),
    readerUsed,
    retrievedAt: clock.now().getTime(),
    originKey,
    subQuestionId: candidate.subQuestionId,
    ...effectivePublishedAt === undefined ? {} : { publishedAt: effectivePublishedAt },
  })

  const tryReadBrowser = async (url: string): Promise<{ readonly doc?: ReadSourceDocument; readonly cutoffBlocked?: boolean }> => {
    if (ports.browser === undefined) return {}
    try {
      const rendered = await ports.browser.readPage(url, maxDocumentChars, signal)
      if (!acceptFinalUrl(rendered.url)) {
        return { cutoffBlocked: true }
      }
      const text = boundText(rendered.text, maxDocumentChars)
      if (text.length > 0) {
        return { doc: buildReadDoc('browser', rendered.title ?? fallbackTitle, text) }
      }
    } catch (error) {
      signal.throwIfAborted()
      void error
    }
    return {}
  }

  // 2. Explicit browser-hint path.
  if (candidate.readerHint === 'browser' && canFetchLiveOrArchiveUrl && targetUrl !== undefined) {
    const result = await tryReadBrowser(targetUrl)
    if (result.cutoffBlocked === true && candidate.kind === 'url') return undefined
    if (result.doc !== undefined) return result.doc
  }

  // 3. Primary HTTP `web_fetch` path, with automatic browser fallback when empty or non-2xx.
  if (canFetchLiveOrArchiveUrl && targetUrl !== undefined && ports.webFetch !== undefined) {
    try {
      const fetched = await ports.webFetch.fetch(targetUrl, maxDocumentChars, signal)
      if (!acceptFinalUrl(fetched.url)) {
        if (candidate.kind === 'url') return undefined
      } else {
        const text = boundText(fetched.text, maxDocumentChars)
        if (fetched.statusCode >= 200 && fetched.statusCode < 300 && text.length > 0) {
          return buildReadDoc('web-fetch', fetched.title ?? fallbackTitle, text)
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      void error
    }
  }

  // 4. Browser fallback when `web_fetch` returned no usable text.
  if (canFetchLiveOrArchiveUrl && targetUrl !== undefined && candidate.readerHint !== 'browser') {
    const result = await tryReadBrowser(targetUrl)
    if (result.cutoffBlocked === true && candidate.kind === 'url') return undefined
    if (result.doc !== undefined) return result.doc
  }

  // 5. Scholarly abstract / search snippet fallback (only when non-empty verbatim snippet exists).
  if (candidate.snippet !== undefined) {
    const text = boundText(candidate.snippet, maxDocumentChars)
    if (text.length > 0) {
      return buildReadDoc('abstract', fallbackTitle, text)
    }
  }

  return undefined
}
