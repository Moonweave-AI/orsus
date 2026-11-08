/** Capture the account response that the provider's own browser client requests during startup. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from './feed-descriptor.ts'

/** Prepare a bounded first-party account capture before navigating the provider page.
 * @param page - Fresh browser guest used for the probe or the collection.
 * @param probe - Fixed provider page and optional startup account response.
 * @param signal - Probe or collection cancellation.
 * @returns A single deferred account read, if a startup response was declared.
 * @throws FeedUnavailableError when capture or complete account evidence is unavailable; FeedAuthRequiredError for rejected or
 * conflicting actors.
 */
export async function prepareFeedActorStartup(
  page: IPage, probe: FeedPageActor, signal: AbortSignal,
): Promise<(() => Promise<string | null>) | undefined> {
  const startup = probe.startup
  if (!startup) return undefined
  const endpoint = new URL(startup.url)
  signal.throwIfAborted()
  if (!page.startNetworkCapture || !page.readNetworkCapture || !await page.startNetworkCapture(startup.url)) {
    throw new FeedUnavailableError('Feed account startup capture is unavailable')
  }
  signal.throwIfAborted()
  const read = page.readNetworkCapture.bind(page)
  return async () => {
    const actors = new Set<string>()
    let outstanding = 0
    for (let attempt = 0; attempt < 20; attempt++) {
      signal.throwIfAborted()
      let pending = 0
      let completed = 0
      const captures = await read({ retainIncomplete: true })
      signal.throwIfAborted()
      for (const value of captures) {
        if (!value || typeof value !== 'object' || !('url' in value) || typeof value.url !== 'string'
          || !('method' in value) || value.method !== startup.method) continue
        const url = URL.parse(value.url)
        if (!url || url.origin !== endpoint.origin || url.pathname !== endpoint.pathname
          || url.username || url.password || url.hash || !startup.matchesRequest && value.url !== startup.url) continue
        if (!('captureComplete' in value) || value.captureComplete !== true) {
          pending++
          continue
        }
        completed++
        if (startup.matchesRequest) {
          if (!('requestBodyTruncated' in value) || value.requestBodyTruncated !== false
            || !('requestBodyPreview' in value) || typeof value.requestBodyPreview !== 'string') {
            throw new FeedUnavailableError('Invalid feed account startup request')
          }
          let requestBody: unknown
          try { requestBody = JSON.parse(value.requestBodyPreview) }
          catch (error) { throw new FeedUnavailableError('Invalid feed account startup request', { cause: error }) }
          if (!startup.matchesRequest(url, requestBody)) continue
        }
        if ('responseStatus' in value && value.responseStatus === 401) throw new FeedAuthRequiredError()
        if (!('responseStatus' in value) || value.responseStatus !== 200) {
          throw new FeedUnavailableError('Feed account startup response is unavailable')
        }
        if (!('responseBodyTruncated' in value) || value.responseBodyTruncated !== false
          || !('responseContentType' in value) || typeof value.responseContentType !== 'string'
          || !/^application\/json(?:\s*;|$)/iu.test(value.responseContentType)
          || !('responsePreview' in value) || typeof value.responsePreview !== 'string') {
          throw new FeedUnavailableError('Invalid feed account startup response')
        }
        let body: unknown
        try { body = JSON.parse(value.responsePreview) }
        catch (error) { throw new FeedUnavailableError('Invalid feed account startup response', { cause: error }) }
        const actor = startup.actor(body)
        if (!actor) throw new FeedAuthRequiredError()
        actors.add(actor)
      }
      if (actors.size > 1) throw new FeedAuthRequiredError()
      outstanding = Math.max(pending, outstanding - completed)
      const actor = actors.values().next().value
      if (!outstanding && actor !== undefined) return actor
      await page.sleep(0.125)
    }
    throw new FeedUnavailableError('Feed account startup response is unavailable')
  }
}
