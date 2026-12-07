/**
 * Default {@link ZoteroTransport}: HTTPS over the runtime `fetch`. The request carries the API key in a header, so the
 * transport stays on one origin, follows no redirect, and caps every body.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/transport
 */

import { readBoundedBody } from '../body.ts'
import { ZoteroError } from './errors.ts'
import type { ZoteroHttpRequest, ZoteroHttpResponse, ZoteroTransport } from './types.ts'

/**
 * Build a transport over a `fetch` implementation.
 * @param fetchImpl - `fetch`-compatible function; defaults to the runtime's global `fetch`, which honors the launcher's proxy policy.
 * @returns a transport that refuses URLs outside the request's origin, treats a redirect as a failure, and rejects bodies above `maxBytes`.
 */
export function createZoteroFetchTransport(fetchImpl?: typeof fetch): ZoteroTransport {
  const send: typeof fetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  return async (request, signal) => {
    if (new URL(request.url).origin !== request.origin) {
      throw new ZoteroError('request leaves the configured Zotero origin', 'ZOTERO_TRANSPORT_FAILED')
    }
    const combined = AbortSignal.any([...signal === undefined ? [] : [signal], AbortSignal.timeout(request.timeoutMs)])
    const response = await attempt(send, request, combined, signal)
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      await response.body?.cancel()
      throw new ZoteroError('Zotero answered with a redirect, which is not followed', 'ZOTERO_TRANSPORT_FAILED', { status: response.status })
    }
    return await readResponse(response, request, signal)
  }
}

async function attempt(
  send: typeof fetch,
  request: ZoteroHttpRequest,
  combined: AbortSignal,
  caller: AbortSignal | undefined,
): Promise<Response> {
  try {
    return await send(request.url, {
      method: request.method,
      headers: request.headers,
      ...request.body === undefined ? {} : { body: request.body },
      redirect: 'manual',
      signal: combined,
    })
  } catch (error: unknown) {
    throw failure(error, caller)
  }
}

async function readResponse(
  response: Response,
  request: ZoteroHttpRequest,
  caller: AbortSignal | undefined,
): Promise<ZoteroHttpResponse> {
  const body = await readBoundedBody(response, request.maxBytes, () => tooLarge(request), error => failure(error, caller))
  return { status: response.status, headers: Object.fromEntries(response.headers), body }
}

function tooLarge(request: ZoteroHttpRequest): ZoteroError {
  return new ZoteroError(`response exceeds ${request.maxBytes} bytes`, 'ZOTERO_TOO_LARGE')
}

function failure(_error: unknown, caller: AbortSignal | undefined): ZoteroError {
  // The failure object can carry the request, whose headers hold the API key, so it is dropped rather than chained.
  if (caller?.aborted === true) return new ZoteroError('request aborted by the caller', 'ZOTERO_ABORTED')
  return new ZoteroError('request failed before a response arrived', 'ZOTERO_TRANSPORT_FAILED')
}
