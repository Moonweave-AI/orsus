/**
 * The default {@link ChannelHttpClient}: Node's `fetch`.
 * @module @moonweaveai/cantilune-experimental-channels/http-client
 */

import type { ChannelHttpClient } from './types.ts'

/**
 * Send a request with `fetch`. Redirects are refused so a token in the URL or an authorization header is never forwarded.
 * @param request - the request.
 * @param signal - aborts the request.
 * @returns the status and body text.
 */
export const fetchHttpClient: ChannelHttpClient = async (request, signal) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    ...request.body === undefined ? {} : { body: request.body },
    redirect: 'error',
    signal,
  })
  return { status: response.status, body: await response.text() }
}
