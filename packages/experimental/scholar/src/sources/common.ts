/**
 * Shared vocabulary of the per-source adapters: the adapter interface, URL building, response parsing, and normalization helpers.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/common
 */

import { z } from 'zod'
import { ScholarError } from '../errors.ts'
import type { ScholarSource } from '../ids.ts'
import type { ScholarOpenAccess, ScholarPaper } from '../types.ts'

/** What an adapter may use to reach its source. */
export interface AdapterContext {
  /** Contact email for polite-pool parameters. */
  readonly contact: string
  /**
   * Rate-limited, cached-by-the-caller GET of one URL on the adapter's hosts.
   * @param url - absolute `https:` URL.
   * @returns the response body decoded as UTF-8.
   */
  getText(url: string): Promise<string>
}

/** Search filters only `arxiv` offers; the service validates dates and rejects them for other sources. */
export interface SearchFilters {
  /** Categories to match, any of them. */
  readonly categories?: readonly string[] | undefined
  /** First submission day, `YYYY-MM-DD`. */
  readonly submittedAfter?: string | undefined
  /** Last submission day, `YYYY-MM-DD`. */
  readonly submittedBefore?: string | undefined
  /** Result order. */
  readonly sort?: 'relevance' | 'submitted' | undefined
}

/** Request and response handling of one source. Methods are absent for operations the source does not offer. */
export interface SourceAdapter {
  /** Source the adapter serves. */
  readonly source: ScholarSource
  /** Hosts the adapter's requests and redirects may reach. */
  readonly hosts: readonly string[]
  /** Search by free text. */
  readonly search?: (context: AdapterContext, query: string, limit: number, filters: SearchFilters) => Promise<ScholarPaper[]>
  /** Fetch one record by native identifier. */
  readonly lookup?: (context: AdapterContext, id: string) => Promise<ScholarPaper>
  /** List one day's papers. */
  readonly daily?: (context: AdapterContext, date: string, limit: number) => Promise<ScholarPaper[]>
  /** List the notes of one venue. */
  readonly venue?: (context: AdapterContext, venueId: string, limit: number) => Promise<ScholarPaper[]>
  /** List the papers of one author. */
  readonly authorPapers?: (context: AdapterContext, authorId: string, limit: number) => Promise<ScholarPaper[]>
  /** List the papers that cite a paper, or that it cites. */
  readonly citations?: (context: AdapterContext, paperId: string, direction: 'citations' | 'references', limit: number) => Promise<ScholarPaper[]>
  /** Look up the open-access status of a DOI. */
  readonly openAccess?: (context: AdapterContext, doi: string) => Promise<ScholarOpenAccess>
}

/** Product token sent in `User-Agent`. */
export const USER_AGENT_PRODUCT = 'cantilune-scholar/1'

/**
 * Build a URL with an encoded query string.
 * @param base - URL without query.
 * @param params - query parameters.
 * @returns the absolute URL.
 */
export function buildUrl(base: string, params: Readonly<Record<string, string | number>>): string {
  const url = new URL(base)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value))
  return url.href
}

/**
 * Parse a JSON response body against a schema.
 * @param schema - schema of the fields the adapter reads.
 * @param text - response body.
 * @param source - source for error attribution.
 * @returns the parsed value.
 * @throws {@link ScholarError} with `SCHOLAR_RESPONSE_INVALID` when the body is not JSON or does not match.
 */
export function parseJson<T>(schema: z.ZodType<T>, text: string, source: ScholarSource): T {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error: unknown) {
    throw new ScholarError('response is not valid JSON', 'SCHOLAR_RESPONSE_INVALID', { source, cause: error })
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ScholarError('response fields do not match the documented format', 'SCHOLAR_RESPONSE_INVALID', { source, cause: parsed.error })
  return parsed.data
}

/**
 * Collapse runs of whitespace to single spaces and trim.
 * @param text - raw text.
 * @returns the collapsed text.
 */
export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Turn a nullable JSON field into an optional one.
 * @param value - field value.
 * @returns the value, or `undefined` for `null`.
 */
export function absent<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined
}

/**
 * Collapse a possibly missing text field to a string.
 * @param value - field value.
 * @returns the collapsed text, empty when the field is missing.
 */
export function textOf(value: string | null | undefined): string {
  return collapse(value ?? '')
}

/**
 * Collapse author names and drop blank ones.
 * @param values - names as the source gives them.
 * @returns the non-empty collapsed names in order.
 */
export function names(values: readonly (string | null | undefined)[]): string[] {
  return values.map(textOf).filter(name => name !== '')
}

/**
 * Collapse text and drop it when empty.
 * @param text - raw text, possibly absent.
 * @returns the collapsed text, or `undefined` when nothing remains.
 */
export function optionalText(text: string | null | undefined): string | undefined {
  if (text === undefined || text === null) return undefined
  const collapsed = collapse(text)
  return collapsed === '' ? undefined : collapsed
}

/**
 * Normalize a DOI by dropping a resolver prefix or `doi:` label and lowercasing.
 * @param value - DOI in any common written form, possibly absent.
 * @returns the bare lowercase DOI, or `undefined` when the value holds no `10.` DOI.
 */
export function normalizeDoi(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined
  const match = /10\.\d{4,9}\/\S+/i.exec(value)
  return match === null ? undefined : match[0].toLowerCase()
}

const MONTHS: Readonly<Record<string, string>> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

/**
 * Normalize a source's date text to `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`.
 * @param value - ISO timestamp, `YYYY-MM-DD`, `YYYY Mon DD`, or a partial form of those; possibly absent.
 * @returns the normalized date, or `undefined` when no year is recognizable.
 */
export function normalizeDate(value: string | number | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  const iso = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:T.*)?$/.exec(text)
  if (iso !== null) return [iso[1], iso[2], iso[3]].filter((part): part is string => part !== undefined).join('-')
  const written = /^(\d{4})(?:\s+([A-Za-z]{3})[a-z]*(?:\s+(\d{1,2}))?)?/.exec(text)
  if (written === null) return undefined
  const month = written[2] === undefined ? undefined : MONTHS[written[2].toLowerCase()]
  if (month === undefined) return written[1]
  return written[3] === undefined ? `${written[1]}-${month}` : `${written[1]}-${month}-${written[3].padStart(2, '0')}`
}

/**
 * Build a date from numeric parts, as Crossref reports them.
 * @param parts - `[year, month?, day?]`.
 * @returns the normalized date, or `undefined` without a year.
 */
export function dateFromParts(parts: readonly (number | null)[] | undefined): string | undefined {
  const [year, month, day] = parts ?? []
  if (year === undefined || year === null) return undefined
  const text = [year, month, day].filter((part): part is number => part !== undefined && part !== null)
  return text.map((part, index) => index === 0 ? String(part) : String(part).padStart(2, '0')).join('-')
}

/**
 * Last calendar day a normalized date can mean, as `YYYY-MM-DD`.
 * @param date - `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`.
 * @returns the latest day the period covers.
 */
export function latestDay(date: string): string {
  const year = date.slice(0, 4)
  if (date.length === 4) return `${year}-12-31`
  if (date.length > 7) return date
  const last = new Date(Date.UTC(Number(year), Number(date.slice(5, 7)), 0)).getUTCDate()
  return `${date}-${String(last).padStart(2, '0')}`
}

const ARXIV_DOI_PREFIX = '10.48550/arxiv.'

/**
 * Extract the arXiv identifier from a DataCite DOI such as `10.48550/arxiv.1706.03762`.
 * @param doi - normalized DOI, possibly absent.
 * @returns the arXiv identifier, or `undefined` when the DOI is not an arXiv DOI.
 */
export function arxivIdFromDoi(doi: string | undefined): string | undefined {
  return doi !== undefined && doi.startsWith(ARXIV_DOI_PREFIX) ? doi.slice(ARXIV_DOI_PREFIX.length) : undefined
}

/**
 * Percent-encode each segment of an identifier that may contain slashes, such as a DOI; colons stay literal.
 * @param id - identifier with `/` separators.
 * @returns the encoded path.
 */
export function encodePath(id: string): string {
  return id.split('/').map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':')).join('/')
}

/**
 * Build the refusal for a malformed identifier.
 * @param source - source the identifier was meant for.
 * @param expected - description of the accepted forms.
 * @returns the error to throw.
 */
export function invalidIdentifier(source: ScholarSource, expected: string): ScholarError {
  return new ScholarError(`identifier is not valid for ${source}; expected ${expected}`, 'SCHOLAR_INPUT_INVALID', { source })
}

/**
 * Build the error for a lookup that matched no record.
 * @param source - source that answered.
 * @returns the error to throw.
 */
export function noRecord(source: ScholarSource): ScholarError {
  return new ScholarError(`${source} has no such record`, 'SCHOLAR_NOT_FOUND', { source })
}

/**
 * Strip markup tags and entities-free angle brackets from a text field and collapse whitespace.
 * @param text - text that may hold JATS or HTML tags, possibly absent.
 * @returns the plain text, or `undefined` when nothing remains.
 */
export function stripTags(text: string | null | undefined): string | undefined {
  return optionalText(text?.replace(/<[^>]*>/g, ' '))
}
