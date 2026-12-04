/**
 * Default {@link ScholarTransport}: HTTPS GET over the runtime `fetch`. The repository's `ctx.web` fetch
 * seam returns decoded text without response headers and cannot carry the `User-Agent` and `Retry-After`
 * handling polite pools need or binary arXiv archives, so this module is the one place scholar requests
 * leave the process. It follows redirects only inside the request's allowed hosts and caps every body.
 * @module @moonweaveai/dsh-experimental-scholar/transport
 */

import { ScholarError } from './errors.ts'
import type { ScholarHttpRequest, ScholarHttpResponse, ScholarTransport } from './types.ts'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * Build a transport over a `fetch` implementation.
 * @param fetchImpl - `fetch`-compatible function; defaults to the runtime's global `fetch`, which honors the launcher's proxy policy.
 * @returns a transport that refuses non-HTTPS URLs, hosts outside `allowedHosts`, and bodies above `maxBytes`.
 */
export function createFetchTransport(fetchImpl?: typeof fetch): ScholarTransport {
  const send: typeof fetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  return async (request, signal) => {
    const combined = AbortSignal.any([...signal === undefined ? [] : [signal], AbortSignal.timeout(request.timeoutMs)])
    let url = request.url
    for (let hop = 0; ; hop += 1) {
      assertAllowed(url, request)
      const response = await attempt(send, url, request, combined, signal)
      const location = response.headers.get('location')
      if (!REDIRECT_STATUSES.has(response.status) || location === null) return await readResponse(response, request, signal)
      await response.body?.cancel()
      if (hop >= request.maxRedirects) throw new ScholarError('too many redirects', 'SCHOLAR_TRANSPORT_FAILED', { source: request.source })
      url = new URL(location, url).href
    }
  }
}

function assertAllowed(url: string, request: ScholarHttpRequest): void {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !request.allowedHosts.includes(parsed.hostname)) {
    throw new ScholarError('request or redirect leaves the hosts of the source', 'SCHOLAR_TRANSPORT_FAILED', { source: request.source })
  }
}

async function attempt(
  send: typeof fetch,
  url: string,
  request: ScholarHttpRequest,
  combined: AbortSignal,
  caller: AbortSignal | undefined,
): Promise<Response> {
  try {
    return await send(url, { method: 'GET', headers: request.headers, redirect: 'manual', signal: combined })
  } catch (error: unknown) {
    throw failure(error, request, caller)
  }
}

async function readResponse(
  response: Response,
  request: ScholarHttpRequest,
  caller: AbortSignal | undefined,
): Promise<ScholarHttpResponse> {
  const declared = Number(response.headers.get('content-length'))
  if (declared > request.maxBytes) {
    await response.body?.cancel()
    throw tooLarge(request)
  }
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    if (response.body !== null) {
      for await (const chunk of response.body) {
        total += chunk.byteLength
        if (total > request.maxBytes) throw tooLarge(request)
        chunks.push(chunk)
      }
    }
  } catch (error: unknown) {
    if (error instanceof ScholarError) throw error
    throw failure(error, request, caller)
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { status: response.status, headers: Object.fromEntries(response.headers), body }
}

function tooLarge(request: ScholarHttpRequest): ScholarError {
  return new ScholarError(`response exceeds ${request.maxBytes} bytes`, 'SCHOLAR_TOO_LARGE', { source: request.source })
}

function failure(error: unknown, request: ScholarHttpRequest, caller: AbortSignal | undefined): ScholarError {
  if (caller?.aborted === true) return new ScholarError('request aborted by the caller', 'SCHOLAR_ABORTED', { source: request.source, cause: error })
  return new ScholarError('request failed before a response arrived', 'SCHOLAR_TRANSPORT_FAILED', { source: request.source, cause: error })
}
