/**
 * Cantilune Search API provider: one direct request per search, without an
 * auxiliary model request.
 * @module @moonweaveai/cantilune-web-cantilune-api/search
 */
import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@moonweaveai/cantilune-web'
import {
  dispatchCantiluneWeb, hasCantiluneWebCredential, invalidResponse, isRecord,
  type CantiluneWebAuth, type CantiluneWebGuidance,
} from './transport.ts'

/** Stable id the Search API provider registers under in the search registry. */
export const CANTILUNE_SEARCH_API_PROVIDER_ID = 'cantilune-search-api'

/** Default Search and Fetch API base, including its `/v1/tools` prefix; `/search` and `/fetch` are appended. */
export const CANTILUNE_WEB_API_BASE_URL = 'https://api.deepseek.com/v1/tools'

/** Default Search API result count, the service's own default. */
export const CANTILUNE_DEFAULT_COUNT = 10

/** Longest `ori_question` the Search API accepts, in characters. */
const ORIGINAL_QUESTION_MAX_CHARS = 128

/** Settings named by endpoint failures of either API in this package. */
export const CANTILUNE_WEB_API_GUIDANCE: Omit<CantiluneWebGuidance, 'subject'> = {
  plugin: 'web-cantilune-api', field: 'baseURL', label: 'Search / Fetch API base URL', page: 'Web search',
}

/** Authentication, endpoint, and result settings snapshotted for one search. */
export interface CantiluneSearchApiOptions extends CantiluneWebAuth {
  /** API base including its path prefix; `/search` is appended. */
  baseURL: string
  /** Results requested per search, from 1 through 50; a smaller request bound wins. */
  count: number
  /** Read the user question that triggered the search; undefined or blank sends none. */
  originalQuestion?: () => string | undefined
}

/**
 * Validate a Search API response and project its sources into the web service.
 * @param response - untrusted JSON from the Search endpoint.
 * @returns sources with provider order and nullable publication dates preserved.
 * @throws {@link WebError} when the response does not contain valid search results.
 */
export function mapSearchResponse(response: unknown): WebSearchResult {
  if (!isRecord(response) || !Array.isArray(response.results)) throw invalidResponse()
  const sources = response.results.map((item: unknown) => {
    if (!isRecord(item) || typeof item.url !== 'string' || item.url.length === 0
      || typeof item.title !== 'string' || typeof item.snippet !== 'string'
      || (item.date !== null && typeof item.date !== 'string')) throw invalidResponse()
    return {
      url: item.url,
      ...item.title.length > 0 ? { title: item.title } : {},
      ...item.snippet.length > 0 ? { snippet: item.snippet } : {},
      ...item.date !== null && item.date.length > 0 ? { publishedAt: item.date } : {},
    }
  })
  return { sources, truncated: false }
}

/**
 * Search through the Cantilune Search API. HTTP redirects fail as `WEB_PROVIDER_ERROR`;
 * failures after dispatch name the endpoint and tell the model how the user can configure it.
 */
export class CantiluneSearchApiProvider implements WebSearchProvider {
  readonly id = CANTILUNE_SEARCH_API_PROVIDER_ID

  /**
   * @param resolveOptions - the options for the NEXT search, read once at each
   * search's entry so one search never mixes two settings sections.
   */
  constructor(private readonly resolveOptions: () => CantiluneSearchApiOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return hasCantiluneWebCredential(options) && URL.canParse(options.baseURL) && isPositiveInteger(options.count)
  }

  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const options = this.resolveOptions()
    const question = request.queryOnly ? undefined : boundedQuestion(options.originalQuestion?.())
    return dispatchCantiluneWeb(options, {
      endpoint: `${options.baseURL.replace(/\/+$/u, '')}/search`,
      body: {
        query: request.query,
        count: Math.min(options.count, request.maxResults ?? options.count),
        need_content: false,
        ...question === undefined ? {} : { ori_question: question },
      },
      decode: mapSearchResponse,
      guidance: { subject: 'Search', ...CANTILUNE_WEB_API_GUIDANCE },
    }, signal)
  }
}

/**
 * Bound the triggering question to what `ori_question` accepts: whitespace
 * collapses to single spaces and the first 128 characters remain.
 * @param question - the user question, when one exists.
 * @returns the bounded question, or undefined when nothing remains.
 */
function boundedQuestion(question: string | undefined): string | undefined {
  const collapsed = question?.replace(/\s+/gu, ' ').trim() ?? ''
  if (collapsed.length === 0) return undefined
  return Array.from(collapsed).slice(0, ORIGINAL_QUESTION_MAX_CHARS).join('')
}

/** True for positive integral request limits. */
function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}
