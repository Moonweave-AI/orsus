/** Bounded JSON and response capture for Chinese web clients that sign their own requests. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'

/** Project an untrusted JSON object, rejecting arrays and primitives. */
export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

/** Decode an upstream list whose presence distinguishes an empty result from a failure. */
export function list(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label} list`)
  return value
}

/** Normalize provider display text without interpreting it as HTML. */
export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalize opaque decimal IDs without rounding JSON numbers. */
export function decimal(value: unknown): string {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return /^[1-9][0-9]{0,30}$/.test(id) ? id : ''
}

/** Decode a Unix timestamp from a provider's declared time unit. */
export function date(value: unknown, multiplier: number): string | undefined {
  const raw = typeof value === 'number' ? value : Number(text(value))
  if (!Number.isFinite(raw) || raw <= 0 || raw * multiplier > 8.64e15) return undefined
  return new Date(raw * multiplier).toISOString()
}

/** Read JSON through the supplied browser-session transport. */
export async function json(
  fetcher: typeof fetch | null | undefined,
  url: string | URL,
  label: string,
  init?: RequestInit,
  preserveIds = false,
): Promise<Record<string, unknown>> {
  if (!fetcher) throw new Error(`${label} requires a platform window`)
  const response = await fetcher(url, init)
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`)
  return preserveIds ? parsedRecord(await response.text(), preserveIds) : record(await response.json())
}

function parsedRecord(body: string, preserveIds: boolean): Record<string, unknown> {
  const revive = (key: string, value: unknown, context?: { source?: string }) => {
    const source = context?.source
    return key === 'id' && typeof value === 'number' && !Number.isSafeInteger(value)
      && source && /^[1-9][0-9]{0,30}$/.test(source) ? source : value
  }
  return record(JSON.parse(body, preserveIds ? revive : undefined))
}

interface CaptureRoute {
  readonly origin: string
  readonly alternateOrigins?: readonly string[]
  readonly path: string
  readonly method: 'GET' | 'POST'
  readonly matches?: (url: URL) => boolean
  readonly matchesRequest?: (body: Record<string, unknown>) => boolean
  readonly acceptResponse?: (body: Record<string, unknown>, url: URL) => boolean | Promise<boolean>
  readonly jsonpCallback?: RegExp
  readonly waitForAuthRetry?: boolean
  readonly preserveIds?: boolean
}

/** Observe complete matching responses from a platform page action until the route accepts one.
 * @param page - Isolated platform document whose network capture stays in the worker.
 * @param route - Exact provider origin, endpoint and method for the read.
 * @param action - Navigation or interaction that lets the platform issue its own request.
 * @param signIn - Optional platform-specific logged-out check if no response arrives.
 * @returns Decoded response without request URL, cookies, headers or signature.
 */
export async function capture(
  page: IPage | null, route: CaptureRoute, action: (page: IPage) => Promise<void>,
  signIn?: (page: IPage) => Promise<boolean>,
): Promise<Record<string, unknown>> {
  if (!page?.startNetworkCapture || !page.readNetworkCapture || !await page.startNetworkCapture(route.path)) {
    throw new Error('Platform response capture is unavailable')
  }
  await action(page)
  let unauthorized = false
  for (let attempt = 0; attempt < 40; attempt++) {
    const responses = await page.readNetworkCapture({ retainIncomplete: true })
    for (const value of responses) {
      const response = record(value)
      if (response.captureComplete !== true || response.method !== route.method || typeof response.url !== 'string'
        || !URL.canParse(response.url)) continue
      const url = new URL(response.url)
      if ((url.origin !== route.origin && !route.alternateOrigins?.includes(url.origin))
        || url.pathname !== route.path || url.username || url.password || route.matches?.(url) === false) continue
      if (route.matchesRequest) {
        if (response.requestBodyTruncated !== false || typeof response.requestBodyPreview !== 'string') continue
        let body: unknown
        try {
          body = JSON.parse(response.requestBodyPreview)
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error
          continue
        }
        if (!route.matchesRequest(record(body))) continue
      }
      if (response.responseStatus === 401) {
        if (!route.waitForAuthRetry) throw new FeedAuthRequiredError()
        unauthorized = true
        continue
      }
      if (typeof response.responseStatus !== 'number' || response.responseStatus < 200 || response.responseStatus >= 300) {
        throw new Error('Platform response failed')
      }
      const type = route.jsonpCallback ? /^(?:application\/(?:x-)?javascript|text\/javascript)(?:;|$)/i
        : /^(?:application\/json|[^/]+\/[^;]+\+json)(?:;|$)/i
      if (response.responseBodyTruncated !== false || typeof response.responsePreview !== 'string'
        || typeof response.responseContentType !== 'string' || !type.test(response.responseContentType)) {
        throw new Error('Invalid captured JSON response')
      }
      let body = response.responsePreview.startsWith('base64:')
        ? Buffer.from(response.responsePreview.slice(7), 'base64').toString('utf8')
        : response.responsePreview
      if (route.jsonpCallback) {
        const callback = url.searchParams.get('callback')
        body = body.trim().replace(/;$/, '')
        if (!callback || !route.jsonpCallback.test(callback) || !body.startsWith(`${callback}(`) || !body.endsWith(')')) {
          throw new Error('Invalid captured JSONP response')
        }
        body = body.slice(callback.length + 1, -1)
      }
      const payload = parsedRecord(body, route.preserveIds === true)
      if (!route.acceptResponse || await route.acceptResponse(payload, url)) return payload
    }
    await page.sleep(0.25)
  }
  if (unauthorized || signIn && await signIn(page)) throw new FeedAuthRequiredError()
  throw new Error('Platform did not return the requested feed response')
}
