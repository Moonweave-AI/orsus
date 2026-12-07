/** Restricted HTTP transport for browser-free OpenCLI feed commands. */
import { boundedFetch } from '@moonweaveai/cantilune-feed-collector/bounded-fetch'

/** Create a fetch implementation constrained to declared origins and a shared request budget.
 * @param origins - Exact permitted HTTPS origins.
 * @param maxRequests - Maximum requests for this collection.
 * @param maxBytes - Maximum request and response size.
 * @param signal - Collection deadline.
 * @param transport - Native fetch, captured before installing this wrapper.
 * @returns A restricted fetch implementation.
 */
export function createFeedFetch(
  origins: readonly string[], maxRequests: number, maxBytes: number, signal: AbortSignal, transport: typeof fetch,
): typeof fetch {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) throw new Error('Invalid feed request limit')
  const allowed = new Set(origins.map((origin) => {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.origin !== origin) throw new Error('Invalid feed network origin')
    return origin
  }))
  let requests = 0
  return async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !allowed.has(url.origin)) throw new Error('Feed network origin blocked')
    if (++requests > maxRequests) throw new Error('Feed request limit exceeded')
    const combined = AbortSignal.any([signal, request.signal])
    return boundedFetch(request, undefined, combined, maxBytes, transport)
  }
}
