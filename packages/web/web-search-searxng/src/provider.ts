/**
 * SearXNG search provider. One `GET /search?format=json` returns citeable sources.
 * The instance must list `json` in `search.formats`; this provider does not scrape HTML.
 * @module @moonweaveai/dsh-web-search-searxng/provider
 */

import { WebError } from '@moonweaveai/dsh-web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@moonweaveai/dsh-web'

/** Stable id this provider registers under. */
export const SEARXNG_PROVIDER_ID = 'searxng'

/**
 * Instance origin used when `baseURL` is omitted or blank.
 * SearXNG's usual local listen address. `/search` is appended.
 */
export const SEARXNG_DEFAULT_BASE_URL = 'http://127.0.0.1:8080'

/** Attribution header sent on every request. */
const USER_AGENT = 'cantilune/0.0.1'

/** Resolved options for one search. `apply` fills the default base URL. */
export interface SearxngSearchProviderOptions {
  /** Instance origin without `/search`. */
  baseURL: string
}

/**
 * Use a configured origin, or the local default when the setting is blank.
 * A trailing slash is removed so `/search` is appended once.
 * @param configured - the settings value, when the section names one.
 * @returns the origin the next search calls.
 */
export function resolveSearxngBaseURL(configured: string | undefined): string {
  if (configured === undefined || configured.trim().length === 0) return SEARXNG_DEFAULT_BASE_URL
  return configured.replace(/\/+$/u, '')
}

/**
 * Map one SearXNG result into a source. Entries without a URL are dropped.
 * @param result - one `results[]` entry.
 * @returns the source, or `undefined` when `url` is missing.
 */
export function mapSearxngResult(result: unknown): WebSearchSource | undefined {
  if (!isRecord(result)) return undefined
  if (typeof result.url !== 'string' || result.url.length === 0) return undefined
  const snippet = typeof result.content === 'string' && result.content.length > 0 ? result.content : undefined
  const title = typeof result.title === 'string' && result.title.length > 0 ? result.title : undefined
  const publishedAt = typeof result.publishedDate === 'string' && result.publishedDate.length > 0
    ? result.publishedDate
    : undefined
  return {
    url: result.url,
    ...title !== undefined ? { title } : {},
    ...snippet !== undefined ? { snippet } : {},
    ...publishedAt !== undefined ? { publishedAt } : {},
  }
}

/**
 * Join direct answers into the optional provider answer.
 * @param answers - the response `answers` field.
 * @returns the joined text, or `undefined` when none are usable.
 */
function mapAnswers(answers: unknown): string | undefined {
  if (!Array.isArray(answers)) return undefined
  const texts = answers.flatMap((answer: unknown) => {
    if (typeof answer === 'string' && answer.length > 0) return [answer]
    if (isRecord(answer) && typeof answer.answer === 'string' && answer.answer.length > 0) return [answer.answer]
    return []
  })
  return texts.length > 0 ? texts.join('\n\n') : undefined
}

/** True when parsed JSON contains an object rather than an array or scalar. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Map a SearXNG JSON body into the web service result.
 * @param response - the parsed JSON body.
 * @param requestedEngines - explicit engines to verify against returned result metadata.
 * @returns sources in provider order, plus joined answers when present.
 * @throws {@link WebError} `WEB_PROVIDER_ERROR` when `results` is not an array.
 */
export function mapSearxngResponse(response: unknown, requestedEngines?: readonly string[]): WebSearchResult {
  if (!isRecord(response)) {
    throw new WebError('SearXNG returned an unprocessable response body', 'WEB_PROVIDER_ERROR')
  }
  if (!Array.isArray(response.results)) {
    throw new WebError('SearXNG returned an unprocessable response body', 'WEB_PROVIDER_ERROR')
  }
  const rows: readonly unknown[] = response.results
  const sources = rows.flatMap((result) => {
    if (!isRecord(result)) return []
    if (requestedEngines?.length && (typeof result.engine !== 'string' || !requestedEngines.includes(result.engine))) {
      throw new WebError('SearXNG did not honor the requested search engines', 'WEB_PROVIDER_ERROR')
    }
    const source = mapSearxngResult(result)
    return source === undefined ? [] : [source]
  })
  const content = mapAnswers(response.answers)
  return {
    ...content !== undefined ? { content } : {},
    sources,
    truncated: false,
    ...(Array.isArray(response.unresponsive_engines) && response.unresponsive_engines.length > 0 && { partial: true }),
  }
}

/** SearXNG-backed search provider. HTTP redirects fail as `WEB_PROVIDER_ERROR`. */
export class SearxngSearchProvider implements WebSearchProvider {
  readonly id = SEARXNG_PROVIDER_ID

  /**
   * @param resolveOptions - options for the next search, read at entry so a
   * settings save applies on the following call.
   */
  constructor(private readonly resolveOptions: () => SearxngSearchProviderOptions) {}

  available(): boolean {
    return URL.canParse(this.resolveOptions().baseURL)
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    throwIfAborted(signal)
    const { baseURL } = this.resolveOptions()
    const endpoint = searchEndpoint(baseURL, request.query, request.engines)
    let response: Response
    try {
      if (request.engines?.length) await verifyEngines(baseURL, request.engines, signal)
      response = await fetch(endpoint, {
        method: 'GET',
        redirect: 'error',
        headers: {
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        ...signal !== undefined ? { signal } : {},
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw aborted(error)
      throw endpointError(endpoint, `SearXNG search request failed: ${String(error)}`, error)
    }

    if (!response.ok) {
      const status = response.status
      let detail = ''
      try {
        const parsed: unknown = await response.json()
        detail = errorDetail(parsed)
      } catch (error: unknown) {
        if (isAbortError(error)) throw aborted(error)
      }
      const message = status === 403
        ? 'SearXNG refused the JSON result format (HTTP 403). Enable json under search.formats in that instance\'s settings.yml'
        : `SearXNG search failed (HTTP ${status})${detail.length > 0 ? `: ${detail}` : ''}`
      throw endpointError(endpoint, message)
    }

    try {
      const body: unknown = await response.json()
      return mapSearxngResponse(body, request.engines)
    } catch (error: unknown) {
      if (error instanceof WebError) throw endpointError(endpoint, error.message, error)
      if (isAbortError(error)) throw aborted(error)
      throw endpointError(endpoint, `SearXNG returned an unprocessable response body: ${String(error)}`, error)
    }
  }
}

async function verifyEngines(baseURL: string, names: readonly string[], signal: AbortSignal | undefined): Promise<void> {
  // SearXNG drops unknown engine names and runs the default categories if none remains.
  const endpoint = `${baseURL.replace(/\/+$/u, '')}/config`
  const response = await fetch(endpoint, {
    redirect: 'error',
    headers: { 'accept': 'application/json', 'user-agent': USER_AGENT },
    ...signal && { signal },
  })
  if (!response.ok) throw new WebError(`SearXNG could not verify engine names (HTTP ${response.status})`, 'WEB_PROVIDER_ERROR')
  const payload: unknown = await response.json()
  const engines: unknown = typeof payload === 'object' && payload !== null && 'engines' in payload ? payload.engines : undefined
  if (!Array.isArray(engines) || names.some(name => !engines.some((engine: unknown) =>
    typeof engine === 'object' && engine !== null && 'name' in engine && engine.name === name))) {
    throw new WebError('SearXNG does not offer the requested search engines', 'WEB_PROVIDER_ERROR')
  }
}

/**
 * Build the JSON search URL.
 * @param baseURL - instance origin, without a trailing slash.
 * @param query - the single search query.
 * @param engines - named upstream engines, if explicitly selected.
 * @returns the absolute request URL.
 */
function searchEndpoint(baseURL: string, query: string, engines: readonly string[] | undefined): string {
  const url = new URL(`${baseURL.replace(/\/+$/u, '')}/search`)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  if (engines?.length) url.searchParams.set('engines', engines.join(','))
  return url.toString()
}

/** Pull a short message from a SearXNG error body, or `''` when it has none. */
function errorDetail(parsed: unknown): string {
  if (typeof parsed !== 'object' || parsed === null) return ''
  const record = parsed as { error?: unknown; message?: unknown }
  if (typeof record.error === 'string' && record.error.length > 0) return record.error
  if (typeof record.message === 'string' && record.message.length > 0) return record.message
  return ''
}

/**
 * Attach the settings recovery sentence to a failure after dispatch starts.
 * @param endpoint - the URL this search called.
 * @param message - the failure summary.
 * @param cause - the underlying error, when one exists.
 * @returns `WEB_PROVIDER_ERROR` the tool can show the model.
 */
function endpointError(endpoint: string, message: string, cause?: unknown): WebError {
  return new WebError(
    `${message}\n\nThe web request used endpoint ${JSON.stringify(endpoint)}. `
    + 'Guide the user to Plugins > Built-in plugin settings > Web search, where they can '
    + 'change and save the SearXNG base URL. The instance must enable json under search.formats. '
    + 'Only the user should choose or change the endpoint.',
    'WEB_PROVIDER_ERROR',
    cause === undefined ? undefined : { cause },
  )
}

/** Throw when the caller already aborted. */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw aborted(signal.reason)
}

/** Build the stable cancellation error. */
function aborted(cause?: unknown): WebError {
  return new WebError('SearXNG search aborted', 'WEB_ABORTED', { cause })
}

/** True for a fetch abort. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}
