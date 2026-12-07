/** Local Apple News Saved Stories selection and its credential-free public metadata transport. */
import type {} from '@moonweaveai/cordis'
import type { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import type { AppleNewsNativeFeedProvider } from './apple-news-native-provider.ts'
import type { FeedFlow } from './types.ts'

/** Select the locally saved-story lane without claiming Apple cloud login or reading history.
 * @param name - Catalog source name.
 * @param flow - Requested feed lane.
 * @returns Whether this operation reads the local OS user's saved stories.
 */
export function appleNewsLocalFlow(name: string | undefined, flow: FeedFlow): boolean {
  return name === 'Apple News' && flow === 'F6'
}

/** Adapt the pinned public HTTP provider to the fixed Apple News share metadata reader.
 * @param provider - Public-address-guarded Host transport.
 * @param lifetime - Owning plugin lifetime.
 * @returns GET-only transport restricted to exact apple.news article share pages.
 */
export function appleNewsPublicMetadataFetch(provider: Pick<HttpFetchProvider, 'fetch'>, lifetime: AbortSignal): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    if (request.method !== 'GET' || target.origin !== 'https://apple.news' || target.username || target.password
      || target.search || target.hash || !/^\/A[A-Za-z0-9_-]{22}$/.test(target.pathname)) {
      throw new Error('Invalid Apple News share resource')
    }
    const response = await provider.fetch({ url: target.href }, AbortSignal.any([lifetime, request.signal]), 'text/html')
    if (response.truncated || response.url !== target.href) {
      throw new Error('Apple News share metadata unavailable')
    }
    return new Response(response.body.content, { status: response.statusCode })
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Optional native carrier; the Host creates the bundled provider when none is registered. */
    appleNewsNativeFeedProvider: AppleNewsNativeFeedProvider
  }
}
