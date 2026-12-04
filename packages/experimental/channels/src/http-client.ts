/**
 * The default {@link ChannelHttpClient}: Node's `fetch`.
 * @module @moonweaveai/dsh-experimental-channels/http-client
 */

import type { ChannelHttpClient } from './types.ts'

/**
 * Send a request with `fetch`. Redirects are refused so a bot token in the URL is never forwarded.
 * @param request - the request.
 * @param signal - aborts the request.
 * @returns the status and body text.
 */
export const fetchHttpClient: ChannelHttpClient = async (request, signal) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: 'error',
    signal,
  })
  return { status: response.status, body: await response.text() }
}
