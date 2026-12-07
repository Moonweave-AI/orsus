/**
 * Hop-by-hop header filtering shared by the credential gateway and the plain HTTP forward proxy.
 * @module @moonweaveai/cantilune-experimental-environment-egress/headers
 */

import type { IncomingHttpHeaders } from 'node:http'

/** Hop-by-hop headers a proxy must not forward (RFC 9110 section 7.6.1), plus `host` and `proxy-connection`. */
const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
])

/**
 * Copy the end-to-end headers of a parsed message, dropping hop-by-hop headers and every header the `Connection`
 * header names.
 * @param headers - parsed request or response headers; Node already lowercases the names.
 * @returns a new header record holding only end-to-end headers.
 */
export function endToEndHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const named = new Set(
    (headers.connection ?? '').split(',').map(token => token.trim().toLowerCase()).filter(token => token !== ''),
  )
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(headers)) {
    /* v8 ignore next -- parsed headers are never undefined; the type only marks them optional. */
    if (value === undefined) continue
    if (HOP_BY_HOP_HEADERS.has(key) || named.has(key)) continue
    out[key] = value
  }
  return out
}
