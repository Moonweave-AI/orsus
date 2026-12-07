/**
 * Full-text extraction: tries the configured routes in order and returns the first that yields structured text.
 * The arXiv source archive comes before every PDF route because TeX source holds exact equations.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/extract
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { WebFetchResult } from '@moonweaveai/cantilune-web'
import type { LiteratureSpec } from './config.ts'
import { LiteratureError, failureCode } from './errors.ts'
import { parseJats } from './jats.ts'
import { extractArchive } from './tex.ts'
import type { ScholarService } from '../types.ts'
import type { ZoteroService } from '../zotero/types.ts'
import type { Candidate, ExtractedPaper, ExtractionRoute, PdfExtractor } from './types.ts'

/** Ports the routes read from. */
export interface ExtractionPorts {
  /** Scholar service for archives, open-access lookups, and PMCID search. */
  readonly scholar: Pick<ScholarService, 'arxivSource' | 'openAccess' | 'search'>
  /** Web fetch service for text documents. */
  readonly web: { fetch(request: { readonly url: string }, signal?: AbortSignal): Promise<WebFetchResult> }
  /** The owner's Zotero library; absent when none is installed. */
  readonly zotero?: Pick<ZoteroService, 'items' | 'children'> | undefined
  /** PDF reader; absent when none is installed. */
  readonly pdf?: PdfExtractor | undefined
}

/** Text of one paper and the route that found it. */
export interface Extraction {
  /** Route that supplied the text. */
  readonly route: ExtractionRoute
  /** The structured text. */
  readonly paper: ExtractedPaper
}

/** Marks a route that does not apply to the paper, which is not a failure. */
const NOT_APPLICABLE = Symbol('not-applicable')

async function readPdf(
  ports: ExtractionPorts, url: string | undefined, route: ExtractionRoute, signal: AbortSignal,
): Promise<ExtractedPaper> {
  if (url === undefined) throw new LiteratureError('the route found no PDF location', 'LITERATURE_NO_FULL_TEXT')
  if (ports.pdf === undefined) throw new LiteratureError('a PDF route needs a document extractor and none is installed', 'LITERATURE_EXTRACTOR_UNAVAILABLE')
  return ports.pdf.extract({ url, route }, signal)
}

const PMCID_ID = /^(?:PMC:)?(PMC\d+)$/iu
const PMCID_URL = /europepmc\.org\/articles?\/(PMC\d+)\b/iu

function barePmcid(value: string | undefined): string | undefined {
  const match = value === undefined ? null : PMCID_ID.exec(value.trim())
  return match?.[1]?.toUpperCase()
}

interface EuropePmcLike {
  readonly id?: string
  readonly pmcid?: string | undefined
  readonly openAccessUrl?: string | undefined
}

function pmcidFromEuropePmc(record: EuropePmcLike): string | undefined {
  return barePmcid(record.pmcid) ?? barePmcid(record.id) ?? PMCID_URL.exec(record.openAccessUrl ?? '')?.[1]?.toUpperCase()
}

async function pmcidOf(ports: ExtractionPorts, candidate: Candidate, signal: AbortSignal): Promise<string | undefined> {
  const direct = candidate.origin === 'europe-pmc' ? pmcidFromEuropePmc(candidate) : barePmcid(candidate.pmcid)
  if (direct !== undefined) return direct
  if (candidate.doi === undefined) return undefined
  const found = await ports.scholar.search({ source: 'europe-pmc', query: `DOI:"${candidate.doi}"`, limit: 1 }, signal)
  const paper = found.papers[0]
  return paper === undefined ? undefined : pmcidFromEuropePmc(paper)
}

async function fetchText(ports: ExtractionPorts, spec: LiteratureSpec, pmcid: string, signal: AbortSignal): Promise<string> {
  const url = spec.europePmcFullTextUrl.replace('{pmcid}', encodeURIComponent(pmcid))
  let result: WebFetchResult
  try {
    result = await ports.web.fetch({ url }, AbortSignal.any([signal, AbortSignal.timeout(spec.fetchTimeoutMs)]))
  } catch (error: unknown) {
    throw new LiteratureError(`the web fetch service failed with ${failureCode(error)}`, 'LITERATURE_FETCH_FAILED', { cause: error })
  }
  if (result.statusCode !== 200) throw new LiteratureError(`the full-text host answered status ${result.statusCode}`, 'LITERATURE_FETCH_FAILED')
  if (result.truncated || result.body.content.length > spec.maxFullTextChars) {
    throw new LiteratureError('the full text exceeds the configured size bound', 'LITERATURE_FETCH_FAILED')
  }
  return result.body.content
}

async function tryRoute(
  route: ExtractionRoute, ports: ExtractionPorts, spec: LiteratureSpec, candidate: Candidate, signal: AbortSignal,
): Promise<ExtractedPaper | typeof NOT_APPLICABLE> {
  switch (route) {
    case 'arxiv-source': {
      if (candidate.arxivId === undefined) return NOT_APPLICABLE
      const archive = await ports.scholar.arxivSource({ id: candidate.arxivId }, signal)
      return extractArchive(archive.bytes, { maxBytes: spec.maxFullTextChars, maxEntries: spec.maxArchiveEntries })
    }
    case 'unpaywall': {
      if (candidate.doi === undefined) return NOT_APPLICABLE
      const { openAccess } = await ports.scholar.openAccess({ doi: candidate.doi }, signal)
      const location = openAccess.best?.pdfUrl === undefined
        ? openAccess.locations.find(entry => entry.pdfUrl !== undefined)
        : openAccess.best
      return readPdf(ports, location?.pdfUrl, route, signal)
    }
    case 'europe-pmc': {
      const pmcid = await pmcidOf(ports, candidate, signal)
      if (pmcid === undefined) return NOT_APPLICABLE
      return parseJats(await fetchText(ports, spec, pmcid, signal))
    }
    case 'zotero': {
      const zotero = ports.zotero
      if (zotero === undefined || candidate.doi === undefined) return NOT_APPLICABLE
      const { items } = await zotero.items({ query: candidate.doi, limit: 5 }, signal)
      const parent = items.find(item => item.doi?.toLowerCase() === candidate.doi)
      if (parent === undefined) return NOT_APPLICABLE
      const children = await zotero.children(parent.key, signal)
      const pdf = children.items.find(item => item.attachment?.contentType === 'application/pdf' && item.attachment.url !== undefined)
      return readPdf(ports, pdf?.attachment?.url, route, signal)
    }
    /* v8 ignore next 2 -- closed union checked by the compiler. */
    default:
      return assertNever(route)
  }
}

/**
 * Extract a paper's full text through the configured routes in order.
 * A route that does not apply to the paper is skipped silently; a route that applies and fails is recorded and the next route runs.
 * @param ports - scholar, web fetch, Zotero, and PDF reader.
 * @param spec - route order, endpoint, and bounds.
 * @param candidate - the paper.
 * @param signal - aborts the work.
 * @returns the first route's text.
 * @throws {LiteratureError} `LITERATURE_NO_FULL_TEXT` when no route yields text; the message lists `route:code` for each failed route.
 */
export async function extractPaper(
  ports: ExtractionPorts, spec: LiteratureSpec, candidate: Candidate, signal: AbortSignal,
): Promise<Extraction> {
  const failed: string[] = []
  for (const route of spec.extractionOrder) {
    try {
      const paper = await tryRoute(route, ports, spec, candidate, signal)
      if (paper !== NOT_APPLICABLE) return { route, paper }
    } catch (error: unknown) {
      if (signal.aborted) throw error
      failed.push(`${route}:${failureCode(error)}`)
    }
  }
  throw new LiteratureError(
    failed.length === 0 ? 'no extraction route applies to the paper' : `every extraction route failed (${failed.join(', ')})`,
    'LITERATURE_NO_FULL_TEXT',
  )
}
