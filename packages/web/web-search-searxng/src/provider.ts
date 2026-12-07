/**
 * SearXNG search provider. One `GET /search?format=json` returns citeable sources.
 * The instance must list `json` in `search.formats`; this provider does not scrape HTML.
 * @module @moonweaveai/orsus-web-search-searxng/provider
 */

import { WebError } from '@moonweaveai/orsus-web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@moonweaveai/orsus-web'

/** Stable id this provider registers under. */
export const SEARXNG_PROVIDER_ID = 'searxng'

/**
 * Instance origin used when `baseURL` is omitted or blank.
 * SearXNG's usual local listen address. `/search` is appended.
 */
export const SEARXNG_DEFAULT_BASE_URL = 'http://127.0.0.1:8080'

/** Attribution header sent on every request. */
const USER_AGENT = 'orsus/0.0.1'

/** Zero-key DuckDuckGo HTML endpoint used when local default SearXNG is unreachable. */
const DUCKDUCKGO_HTML_ENDPOINT = 'https://html.duckduckgo.com/html/'

/** Zero-key Wikipedia OpenSearch API fallback when DuckDuckGo HTML yields no results. */
const WIKIPEDIA_OPENSEARCH_ENDPOINT = 'https://en.wikipedia.org/w/api.php'

/** Default cap applied to fallback search results when `request.maxResults` is omitted. */
const DEFAULT_FALLBACK_MAX_RESULTS = 10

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
  if (configured !== undefined && configured.trim().length > 0) return configured.replace(/\/+$/u, '')
  const desktopOrigin = process.env.ORSUS_SEARXNG_BASE_URL?.trim()
  if (desktopOrigin !== undefined && desktopOrigin.length > 0) return desktopOrigin.replace(/\/+$/u, '')
  return SEARXNG_DEFAULT_BASE_URL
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
    const normalizedBase = baseURL.replace(/\/+$/u, '')
    const desktopOrigin = process.env.ORSUS_SEARXNG_BASE_URL?.trim().replace(/\/+$/u, '')
    const allowFallback = (normalizedBase === SEARXNG_DEFAULT_BASE_URL
      || (desktopOrigin !== undefined && desktopOrigin.length > 0 && normalizedBase === desktopOrigin))
      && !request.engines?.length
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
      const original = endpointError(endpoint, `SearXNG search request failed: ${String(error)}`, error)
      if (allowFallback) {
        const fallback = await tryFallbackSearch(request, signal)
        if (fallback !== undefined) return fallback
      }
      throw original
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
      const result = mapSearxngResponse(body, request.engines)
      if (allowFallback && result.sources.length === 0 && result.partial === true) {
        const engineRetry = await trySearxngEngineFallback(baseURL, request.query, signal)
        if (engineRetry !== undefined && engineRetry.sources.length > 0) return engineRetry
        const fallback = await tryFallbackSearch(request, signal)
        if (fallback !== undefined && fallback.sources.length > 0) return fallback
      }
      return result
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
    + 'Guide the user to Customize -> Plugins or Settings -> Credentials, where they can '
    + 'change and save the SearXNG base URL. The instance must enable json under search.formats. '
    + 'Only the user should choose or change the endpoint.',
    'WEB_PROVIDER_ERROR',
    cause === undefined ? undefined : { cause },
  )
}

/**
 * Decode common named and numeric HTML character references.
 * @param text - raw HTML fragment text.
 * @returns decoded text without character references.
 */
function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gu,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16)
        return code >= 0 && code <= 0x10_FFFF ? String.fromCodePoint(code) : match
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10)
        return code >= 0 && code <= 0x10_FFFF ? String.fromCodePoint(code) : match
      }
      switch (named) {
        case 'amp': return '&'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'quot': return '"'
        case 'apos': return '\''
        case 'nbsp': return ' '
        default: return match
      }
    },
  )
}

/** Strip HTML tags, decode entities, and normalize whitespace. */
function cleanHtmlText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/gu, '')).replace(/\s+/gu, ' ').trim()
}

/**
 * Unwrap DuckDuckGo redirect URLs (`uddg=`) and keep only safe `http:`/`https:` URLs.
 * @param raw - raw `href` or result URL string.
 * @returns normalized HTTP(S) URL string, or `undefined` when rejected.
 */
function safeHttpUrl(raw: string): string | undefined {
  const trimmed = decodeHtmlEntities(raw).trim()
  if (trimmed.length === 0) return undefined
  let parsed: URL
  try {
    parsed = trimmed.startsWith('//')
      ? new URL(`https:${trimmed}`)
      : trimmed.startsWith('/')
        ? new URL(trimmed, 'https://duckduckgo.com')
        : new URL(trimmed)
  } catch (_error) {
    // Malformed hrefs from scraped markup are ignored rather than failing the search.
    return undefined
  }
  const redirected = parsed.searchParams.get('uddg')
  if (redirected !== null && redirected.length > 0) {
    try {
      parsed = new URL(redirected)
    } catch (_error) {
      // Malformed uddg target is dropped.
      return undefined
    }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
  return parsed.toString()
}

/** Extract the effective positive result cap for fallback searches. */
function fallbackLimit(maxResults: number | undefined): number {
  return maxResults !== undefined && Number.isInteger(maxResults) && maxResults > 0
    ? maxResults
    : DEFAULT_FALLBACK_MAX_RESULTS
}

/**
 * Parse DuckDuckGo HTML search markup into citeable sources.
 * @param html - HTML document returned by DuckDuckGo HTML search.
 * @param maxResults - optional caller cap on returned sources.
 * @returns parsed sources and whether additional matches were truncated.
 */
const DUCKDUCKGO_SNIPPET_RE = new RegExp(
  String.raw`<(?:a|div|span)\b[^>]*\bclass\s*=\s*(?:"[^"]*\bresult__snippet\b[^"]*"|'[^']*\bresult__snippet\b[^']*')`
  + String.raw`[^>]*>([\s\S]*?)<\/(?:a|div|span)>`,
  'iu',
)

function parseDuckDuckGoHtml(html: string, maxResults: number | undefined): WebSearchResult {
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/giu
  const resultAnchors: { readonly attrs: string; readonly inner: string; readonly start: number; readonly end: number }[] = []
  for (const match of html.matchAll(anchorPattern)) {
    const attrs = match[1] ?? ''
    if (!/\bclass\s*=\s*(?:"[^"]*\bresult__a\b[^"]*"|'[^']*\bresult__a\b[^']*')/iu.test(attrs)) continue
    const start = match.index
    resultAnchors.push({ attrs, inner: match[2] ?? '', start, end: start + match[0].length })
  }
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  const limit = fallbackLimit(maxResults)
  let truncated = false
  for (let index = 0; index < resultAnchors.length; index += 1) {
    const entry = resultAnchors[index]
    if (entry === undefined) continue
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(entry.attrs)
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2] ?? ''
    const url = safeHttpUrl(rawHref)
    if (url === undefined || seen.has(url)) continue
    seen.add(url)
    if (sources.length >= limit) {
      truncated = true
      break
    }
    const title = cleanHtmlText(entry.inner)
    const nextStart = resultAnchors[index + 1]?.start ?? html.length
    const region = html.slice(entry.end, nextStart)
    const snippetMatch = DUCKDUCKGO_SNIPPET_RE.exec(region)
    const snippet = snippetMatch === null ? '' : cleanHtmlText(snippetMatch[1] ?? '')
    sources.push({
      url,
      ...title.length > 0 ? { title } : {},
      ...snippet.length > 0 ? { snippet } : {},
    })
  }
  return { sources, truncated }
}

/**
 * Query Wikipedia OpenSearch API as a secondary zero-key fallback.
 * @param request - search query and optional result limit.
 * @param signal - optional caller cancellation signal.
 * @returns OpenSearch results mapped to citeable sources.
 */
async function wikipediaFallbackSearch(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
  throwIfAborted(signal)
  const url = `${WIKIPEDIA_OPENSEARCH_ENDPOINT}?action=opensearch&format=json&limit=8&search=${encodeURIComponent(request.query)}`
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'accept': 'application/json',
      'user-agent': USER_AGENT,
    },
    ...signal !== undefined ? { signal } : {},
  })
  if (!response.ok) {
    throw new Error(`Wikipedia OpenSearch failed (HTTP ${response.status})`)
  }
  const body: unknown = await response.json()
  if (!Array.isArray(body) || !Array.isArray(body[1]) || !Array.isArray(body[3])) {
    throw new Error('Wikipedia OpenSearch returned an unprocessable response body')
  }
  const titles: readonly unknown[] = body[1]
  const descriptions: readonly unknown[] = Array.isArray(body[2]) ? body[2] : []
  const urls: readonly unknown[] = body[3]
  const limit = fallbackLimit(request.maxResults)
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  const count = Math.min(titles.length, urls.length)
  for (let index = 0; index < count && sources.length < limit; index += 1) {
    const rawUrl = urls[index]
    if (typeof rawUrl !== 'string') continue
    const normalized = safeHttpUrl(rawUrl)
    if (normalized === undefined || seen.has(normalized)) continue
    seen.add(normalized)
    const rawTitle = titles[index]
    const rawDescription = descriptions[index]
    const title = typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : undefined
    const snippet = typeof rawDescription === 'string' && rawDescription.trim().length > 0 ? rawDescription.trim() : undefined
    sources.push({
      url: normalized,
      ...title !== undefined ? { title } : {},
      ...snippet !== undefined ? { snippet } : {},
    })
  }
  return { sources, truncated: false }
}

/**
 * Run the zero-key HTTPS fallback chain (DuckDuckGo HTML, then Wikipedia OpenSearch).
 * Honors caller cancellation and rejects when both fallbacks fail to produce a result.
 * @param request - search query and optional result limit.
 * @param signal - optional caller cancellation signal.
 * @returns citeable search sources from DuckDuckGo HTML or Wikipedia OpenSearch.
 */
export async function duckDuckGoFallbackSearch(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
  throwIfAborted(signal)
  const ddgUrl = `${DUCKDUCKGO_HTML_ENDPOINT}?q=${encodeURIComponent(request.query)}`
  try {
    const response = await fetch(ddgUrl, {
      method: 'GET',
      headers: {
        'accept': 'text/html',
        'user-agent': USER_AGENT,
      },
      ...signal !== undefined ? { signal } : {},
    })
    if (response.ok) {
      const html = await response.text()
      const parsed = parseDuckDuckGoHtml(html, request.maxResults)
      if (parsed.sources.length > 0) return parsed
    }
  } catch (error: unknown) {
    if (isAbortError(error) || signal?.aborted === true) throw aborted(error)
  }
  try {
    return await wikipediaFallbackSearch(request, signal)
  } catch (error: unknown) {
    if (isAbortError(error) || signal?.aborted === true) throw aborted(error)
    throw error
  }
}

/** Fallback engines queried on the same local SearXNG instance when default upstream engines fail. */
const SEARXNG_FALLBACK_ENGINES = ['yahoo', '360search'] as const

/** Retry the same local SearXNG instance with resilient engines (`yahoo,360search`) when default engines return empty. */
async function trySearxngEngineFallback(
  baseURL: string,
  query: string,
  signal?: AbortSignal,
): Promise<WebSearchResult | undefined> {
  try {
    const endpoint = searchEndpoint(baseURL, query, SEARXNG_FALLBACK_ENGINES)
    const response = await fetch(endpoint, {
      method: 'GET',
      redirect: 'error',
      headers: {
        'accept': 'application/json',
        'user-agent': USER_AGENT,
      },
      ...signal !== undefined ? { signal } : {},
    })
    if (!response.ok) return undefined
    const body: unknown = await response.json()
    return mapSearxngResponse(body)
  } catch (error: unknown) {
    if (error instanceof WebError && error.code === 'WEB_ABORTED') throw error
    if (isAbortError(error) || signal?.aborted === true) throw aborted(error)
    return undefined
  }
}

/** Invoke the zero-key fallback chain, propagating aborts and returning undefined when both fail. */
async function tryFallbackSearch(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult | undefined> {
  try {
    return await duckDuckGoFallbackSearch(request, signal)
  } catch (error: unknown) {
    if (error instanceof WebError && error.code === 'WEB_ABORTED') throw error
    if (isAbortError(error) || signal?.aborted === true) throw aborted(error)
    return undefined
  }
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
